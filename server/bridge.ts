import dgram from 'node:dgram';
import type { IncomingMessage, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  CLOSE,
  FRAME_BYTES,
  MESSAGE_BYTES,
  SITL_PATH,
  SITL_PROTOCOL,
  STALE_AFTER_MS,
  decodeMessage,
  type PeerState,
  type SitlStatus,
} from '../src/app/sitl-protocol.ts';
import { LOOPBACK, checkUpgrade } from './guard.ts';
import type { MavlinkEvent } from './mavlink.ts';
import { Telemetry, type TelemetrySource } from './telemetry.ts';
import { isUdpPortHeld } from './udp-port.ts';

export interface BridgeOptions {
  /** UDP port SITL reads RC from. Always on 127.0.0.1. */
  sitlPort: number;
  telemetry: TelemetrySource | null;
  /** Leave upgrades for other paths alone, so Vite can have them. */
  shareUpgrades?: boolean;
  /** Set false when a central upgrade router dispatches /sitl. */
  autoRegister?: boolean;
}

export interface BridgeHandle {
  close(): Promise<void>;
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
}

export const DEFAULT_BRIDGE: BridgeOptions = {
  sitlPort: 5501,
  telemetry: { kind: 'udp', port: 14551 },
};

const STATUS_MS = 500;
const PORT_CHECK_MS = 2000;
const FLOWING_MS = 400;
/** How long a piece of evidence about the far end stays good. */
const EVIDENCE_MS = 3000;
/** Telemetry lags, so an echo may match any frame sent this recently. */
const ECHO_WINDOW_MS = 2000;
/** The mixer runs at 50 Hz or less here. Far above that is not a radio. */
const MAX_FRAMES_PER_SECOND = 300;
/** UDP may drop a datagram, so the closing neutral frame goes out a few times. */
const NEUTRAL_REPEATS = 3;
const NEUTRAL_GAP_MS = 20;

/**
 * Adds the SITL link to an HTTP server. Opening the WebSocket is the opt-in:
 * until a page does that, no UDP socket exists. One page at a time.
 */
export function attachBridge(server: Server, options: BridgeOptions): BridgeHandle {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: MESSAGE_BYTES,
    perMessageDeflate: false,
    handleProtocols: (offered) => (offered.has(SITL_PROTOCOL) ? SITL_PROTOCOL : false),
  });
  let active: Link | null = null;
  let closed = false;

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pathname = (req.url ?? '').split('?')[0];
    if (pathname !== SITL_PATH) {
      if (!options.shareUpgrades) refuse(socket, '404 Not Found');
      return;
    }
    if (closed) {
      refuse(socket, '503 Service Unavailable');
      return;
    }
    const port = (server.address() as AddressInfo | null)?.port ?? 0;
    const offered = (req.headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim());
    if (checkUpgrade(req, port) || !offered.includes(SITL_PROTOCOL)) {
      refuse(socket, '403 Forbidden');
      return;
    }
    sockets.handleUpgrade(req, socket, head, async (ws) => {
      ws.on('error', () => ws.terminate());
      // A page that reconnects at once must not lose to its own old link. Frames
      // it sends while it waits are dropped, and the next one is 25 ms away.
      while (active?.closing) await active.closing;
      // This page may itself have gone while it waited.
      if (ws.readyState !== ws.OPEN) return;
      if (closed) {
        ws.close(1001, 'bridge stopping');
        return;
      }
      if (active) {
        ws.close(CLOSE.busy, 'another TXSIM window has the link');
        return;
      }
      const link = new Link(ws, options, () => {
        if (active === link) active = null;
      });
      active = link;
    });
  };
  if (options.autoRegister !== false) server.on('upgrade', onUpgrade);

  return {
    handleUpgrade: onUpgrade,
    async close() {
      closed = true;
      if (options.autoRegister !== false) server.off('upgrade', onUpgrade);
      await active?.close(1001, 'server stopping');
      for (const ws of sockets.clients) ws.terminate();
      sockets.close();
    },
  };
}

function refuse(socket: Duplex, status: string): void {
  socket.on('error', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

class Link {
  #ws: WebSocket;
  #options: BridgeOptions;
  #udp = dgram.createSocket('udp4');
  #udpReady = false;
  /** The newest frame that arrived before the UDP socket was ready. */
  #early: Buffer | null = null;
  #telemetry: Telemetry | null = null;
  #timers: NodeJS.Timeout[] = [];
  #onClosed: () => void;
  /** Settles once the link has fully shut down. Null while it is up. */
  closing: Promise<void> | null = null;

  #sent = 0;
  /** Recent frames, newest last. Used for the rate and to match echoes. */
  #recent: { at: number; us: number[] }[] = [];
  #lastFrameAt = Date.now();
  #neutral: Buffer | null = null;

  #portHeld: boolean | null = null;
  #refusedAt = -Infinity;
  #systems = new Map<number, { heartbeatAt: number; echo?: { at: number; ours: boolean } }>();

  constructor(ws: WebSocket, options: BridgeOptions, onClosed: () => void) {
    this.#ws = ws;
    this.#options = options;
    this.#onClosed = onClosed;

    ws.on('message', (data, isBinary) => this.#onMessage(data as Buffer, isBinary));
    ws.on('close', () => void this.#dispose());

    this.#udp.on('error', (error: NodeJS.ErrnoException) => {
      // ICMP "port unreachable" for an earlier datagram. Not fatal, because
      // SITL may simply not be up yet.
      if (error.code === 'ECONNREFUSED' || error.code === 'ECONNRESET') this.#refusedAt = Date.now();
      else void this.close(CLOSE.udp, error.code ?? 'UDP error');
    });
    this.#udp.connect(options.sitlPort, LOOPBACK, () => {
      this.#udpReady = true;
      if (this.#early && !this.closing) this.#forward(this.#early);
      this.#early = null;
    });

    if (options.telemetry) {
      this.#telemetry = new Telemetry(options.telemetry, (event) => this.#onTelemetry(event));
    }
    this.#timers.push(
      setInterval(() => this.#tick(), STATUS_MS),
      setInterval(() => void this.#checkPort(), PORT_CHECK_MS),
    );
    void this.#checkPort().then(() => this.#tick());
  }

  close(code: number, reason: string): Promise<void> {
    this.#ws.close(code, reason);
    return this.#dispose();
  }

  #onMessage(data: Buffer, isBinary: boolean): void {
    if (this.closing) return;
    const message = isBinary ? decodeMessage(data) : null;
    if (!message) {
      void this.close(CLOSE.policy, 'not a channel frame');
      return;
    }
    const now = Date.now();
    this.#lastFrameAt = now;
    this.#recent = this.#recent.filter((frame) => now - frame.at < ECHO_WINDOW_MS);
    if (this.#rate(now) >= MAX_FRAMES_PER_SECOND) {
      void this.close(CLOSE.policy, 'too many frames');
      return;
    }
    this.#recent.push({ at: now, us: message.live });
    this.#neutral = Buffer.from(data.subarray(FRAME_BYTES));
    if (this.#udpReady) this.#forward(data);
    else this.#early = data;
  }

  /** Sends a frame once and never repeats it, so a stalled radio cannot look alive. */
  #forward(data: Buffer): void {
    this.#udp.send(data.subarray(0, FRAME_BYTES), (error) => {
      if (!error) this.#sent++;
      else if ((error as NodeJS.ErrnoException).code === 'ECONNREFUSED') this.#refusedAt = Date.now();
    });
  }

  #onTelemetry(event: MavlinkEvent): void {
    const now = Date.now();
    const entry = this.#systems.get(event.system) ?? { heartbeatAt: -Infinity };
    this.#systems.set(event.system, entry);
    if (event.type === 'heartbeat') {
      entry.heartbeatAt = event.ardupilot ? now : -Infinity;
      return;
    }
    if (event.type !== 'rc') return;
    const ours = this.#recent.some(
      (frame) =>
        now - frame.at < ECHO_WINDOW_MS && frame.us.every((value, i) => value === event.channels[i]),
    );
    entry.echo = { at: now, ours };
  }

  async #checkPort(): Promise<void> {
    this.#portHeld = await isUdpPortHeld(this.#options.sitlPort);
  }

  #rate(now: number): number {
    return this.#recent.filter((frame) => now - frame.at < 1000).length;
  }

  #peer(now: number): PeerState {
    let hasArdupilot = false;
    let hasConfirmed = false;
    let hasMismatch = false;
    for (const [system, entry] of this.#systems) {
      const heartbeatFresh = now - entry.heartbeatAt < EVIDENCE_MS;
      const echoFresh = entry.echo !== undefined && now - entry.echo.at < EVIDENCE_MS;
      if (!heartbeatFresh && !echoFresh) {
        this.#systems.delete(system);
        continue;
      }
      if (!heartbeatFresh) continue;
      hasArdupilot = true;
      if (echoFresh) {
        if (entry.echo!.ours) hasConfirmed = true;
        else hasMismatch = true;
      }
    }
    if (hasConfirmed) return 'confirmed';
    if (hasMismatch) return 'mismatch';
    if (this.#portHeld === false || now - this.#refusedAt < EVIDENCE_MS) return 'absent';
    if (hasArdupilot) return 'heartbeat';
    return this.#portHeld ? 'listening' : 'unknown';
  }

  #tick(): void {
    if (this.closing) return;
    const now = Date.now();
    if (now - this.#lastFrameAt > STALE_AFTER_MS) {
      void this.close(CLOSE.stale, 'no channel data');
      return;
    }
    const status: SitlStatus = {
      type: 'status',
      target: `${LOOPBACK}:${this.#options.sitlPort}`,
      sent: this.#sent,
      rate: this.#rate(now),
      flowing: this.#sent > 0 && now - this.#lastFrameAt < FLOWING_MS,
      peer: this.#peer(now),
      telemetry: this.#telemetry?.label ?? null,
      telemetryError: this.#telemetry?.error ?? null,
    };
    if (this.#ws.readyState === this.#ws.OPEN) this.#ws.send(JSON.stringify(status));
  }

  #dispose(): Promise<void> {
    this.closing ??= (async () => {
      for (const timer of this.#timers) clearInterval(timer);
      this.#telemetry?.close();
      await this.#sendNeutral();
      this.#udp.close();
      this.#onClosed();
    })();
    return this.closing;
  }

  /** Whatever ended the link, leave SITL with centered sticks and no throttle. */
  async #sendNeutral(): Promise<void> {
    const neutral = this.#neutral;
    // With the socket still opening, SITL has heard nothing from this link.
    if (!neutral || !this.#udpReady) return;
    for (let i = 0; i < NEUTRAL_REPEATS; i++) {
      this.#udp.send(neutral, () => {});
      await new Promise((resolve) => setTimeout(resolve, NEUTRAL_GAP_MS));
    }
  }
}
