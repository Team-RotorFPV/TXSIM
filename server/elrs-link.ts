import type { IncomingMessage, Server } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  ELRS_MAX_BYTES,
  ELRS_PATH,
  ELRS_PROTOCOL,
  LinkStatsReader,
  type ElrsStatus,
  type ElrsWorld,
  type LinkStats,
} from '../src/app/elrs-protocol.ts';
import { CLOSE } from '../src/app/sitl-protocol.ts';
import { LOOPBACK, checkUpgrade } from './guard.ts';
import type { MavlinkEvent } from './mavlink.ts';
import { Telemetry, type TelemetrySource } from './telemetry.ts';

export interface ElrsOptions {
  /** The transmitter module's serial port, see elrs/run.sh. */
  modulePort: number;
  /** Where the module's simulated air takes the distance and losses. */
  worldPort: number;
  /** MAVLink straight from SITL, for where the drone really is. Never shown as telemetry. */
  telemetry: TelemetrySource | null;
  /** Leave upgrades for other paths alone. */
  shareUpgrades?: boolean;
  /** Set false when a central upgrade router dispatches /elrs. */
  autoRegister?: boolean;
}

export interface ElrsHandle {
  close(): Promise<void>;
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
}

const STATUS_MS = 500;
const RETRY_MS = 1000;
const STATS_FRESH_MS = 2000;
const STICKS_FRESH_MS = 2000;
/** How far the pilot stands from the take-off point. */
const PILOT_M = 3;

/** A loopback TCP connection that comes back by itself. */
class Line {
  connected = false;
  #port: number;
  #onData: (data: Buffer) => void;
  #onUp: () => void;
  #socket: net.Socket | null = null;
  #retry: NodeJS.Timeout | null = null;
  #closed = false;

  constructor(port: number, onData: (data: Buffer) => void, onUp: () => void = () => {}) {
    this.#port = port;
    this.#onData = onData;
    this.#onUp = onUp;
    this.#open();
  }

  send(data: Buffer | string): void {
    // Old stick positions are worthless, so nothing is kept for later.
    if (this.connected && this.#socket!.writableLength < 4096) this.#socket!.write(data);
  }

  close(): void {
    this.#closed = true;
    if (this.#retry) clearTimeout(this.#retry);
    this.#socket?.destroy();
  }

  #open(): void {
    const socket = net.connect({ port: this.#port, host: LOOPBACK, noDelay: true });
    this.#socket = socket;
    socket.on('connect', () => {
      this.connected = true;
      this.#onUp();
    });
    socket.on('data', this.#onData);
    socket.on('error', () => {});
    socket.on('close', () => {
      this.connected = false;
      if (!this.#closed) this.#retry = setTimeout(() => this.#open(), RETRY_MS);
    });
  }
}

/** Metres between two positions close to each other. */
export function metres(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const north = (b.lat - a.lat) * 111_320;
  const east = (b.lon - a.lon) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(north, east);
}

/**
 * Connects the radio on the page to a simulated ExpressLRS transmitter module, the way the
 * module bay does: raw bytes both ways. There is no other way for the sticks to reach SITL.
 */
export function attachElrs(server: Server, options: ElrsOptions): ElrsHandle {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: ELRS_MAX_BYTES,
    perMessageDeflate: false,
    handleProtocols: (offered) => (offered.has(ELRS_PROTOCOL) ? ELRS_PROTOCOL : false),
  });
  let page: WebSocket | null = null;
  let module: Line | null = null;
  let stats: { at: number; value: LinkStats } | null = null;
  let home: { lat: number; lon: number } | null = null;
  let distance: number | null = null;
  let sticks: { at: number; live: boolean } | null = null;
  let world: ElrsWorld = { loss: 0, cut: false };
  let closed = false;

  const tellWorld = () => {
    const lines = [`loss ${world.loss}`, `link ${world.cut ? 0 : 1}`];
    if (distance !== null) lines.push(`distance ${distance.toFixed(1)}`);
    worldLine.send(`${lines.join('\n')}\n`);
  };
  const worldLine = new Line(options.worldPort, () => {}, tellWorld);

  const onTelemetry = (event: MavlinkEvent) => {
    // Without a receiver, ArduPilot reports zeros.
    if (event.type === 'rc') sticks = { at: Date.now(), live: event.channels.slice(0, 4).every((us) => us > 0) };
    // No position yet: ArduPilot reports zeros until GPS works.
    if (event.type !== 'position' || (event.lat === 0 && event.lon === 0)) return;
    home ??= event;
    distance = Math.hypot(metres(home, event) + PILOT_M, event.height);
    tellWorld();
  };
  const telemetry = options.telemetry ? new Telemetry(options.telemetry, onTelemetry) : null;

  const report = () => {
    if (page?.readyState !== page?.OPEN) return;
    const fresh = stats !== null && Date.now() - stats.at < STATS_FRESH_MS;
    const status: ElrsStatus = {
      type: 'elrs',
      module: module?.connected ?? false,
      stats: fresh ? stats!.value : null,
      sticks: sticks && Date.now() - sticks.at < STICKS_FRESH_MS ? sticks.live : null,
      distance,
    };
    page?.send(JSON.stringify(status));
  };
  const timer = setInterval(report, STATUS_MS);

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pathname = (req.url ?? '').split('?')[0];
    if (pathname !== ELRS_PATH) {
      if (!options.shareUpgrades) {
        socket.on('error', () => socket.destroy());
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      }
      return;
    }
    if (closed) {
      socket.on('error', () => socket.destroy());
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const port = (server.address() as AddressInfo | null)?.port ?? 0;
    const offered = (req.headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim());
    if (checkUpgrade(req, port) || !offered.includes(ELRS_PROTOCOL)) {
      socket.on('error', () => socket.destroy());
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => ws.terminate());
      if (closed) {
        ws.close(1001, 'bridge stopping');
        return;
      }
      if (page) {
        ws.close(CLOSE.busy, 'another TXSIM window has the module');
        return;
      }
      page = ws;
      const reader = new LinkStatsReader();
      // Connected only while a radio is there, so switching the radio off silences the module
      // and the receiver goes into its real failsafe.
      const line = new Line(options.modulePort, (data) => {
        const found = reader.push(data);
        if (found) stats = { at: Date.now(), value: found };
        if (ws.readyState === ws.OPEN) ws.send(data);
      });
      module = line;
      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          line.send(data as Buffer);
          return;
        }
        const wanted = parseWorld(String(data));
        if (!wanted) return ws.close(CLOSE.policy, 'not a setting');
        world = wanted;
        tellWorld();
      });
      ws.on('close', () => {
        line.close();
        page = null;
        module = null;
        stats = null;
      });
      report();
    });
  };
  if (options.autoRegister !== false) server.on('upgrade', onUpgrade);

  return {
    handleUpgrade: onUpgrade,
    async close() {
      closed = true;
      if (options.autoRegister !== false) server.off('upgrade', onUpgrade);
      clearInterval(timer);
      page?.close(1001, 'server stopping');
      module?.close();
      worldLine.close();
      telemetry?.close();
      for (const ws of sockets.clients) ws.terminate();
      sockets.close();
    },
  };
}

export function parseWorld(text: string): ElrsWorld | null {
  try {
    const { loss, cut } = JSON.parse(text) as Partial<ElrsWorld>;
    if (typeof loss !== 'number' || !(loss >= 0 && loss <= 200) || typeof cut !== 'boolean') return null;
    return { loss, cut };
  } catch {
    return null;
  }
}
