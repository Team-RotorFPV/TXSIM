import dgram from 'node:dgram';
import net from 'node:net';
import { LOOPBACK } from './guard.ts';
import { MavlinkReader, type MavlinkEvent } from './mavlink.ts';

export type TelemetrySource = { kind: 'udp' | 'tcp'; port: number };

export function parseTelemetry(text: string): TelemetrySource | null {
  if (text === 'off') return null;
  const match = /^(udp|tcp):(\d{1,5})$/.exec(text);
  const port = Number(match?.[2]);
  if (!match || port < 1 || port > 65535) {
    throw new Error(`Telemetry must be udp:PORT, tcp:PORT or off, not "${text}"`);
  }
  return { kind: match[1] as 'udp' | 'tcp', port };
}

const RECONNECT_MS = 2000;

/**
 * Listens to MAVLink on loopback. UDP waits for MAVProxy to send us a copy.
 * TCP connects to one of SITL's spare serial ports. Neither ever writes.
 */
export class Telemetry {
  readonly label: string;
  error: string | null = null;
  #stop: () => void;

  constructor(source: TelemetrySource, onEvent: (event: MavlinkEvent) => void) {
    this.label = `${source.kind.toUpperCase()} ${LOOPBACK}:${source.port}`;
    this.#stop = source.kind === 'udp' ? this.#udp(source.port, onEvent) : this.#tcp(source.port, onEvent);
  }

  close(): void {
    this.#stop();
  }

  #udp(port: number, onEvent: (event: MavlinkEvent) => void): () => void {
    const socket = dgram.createSocket('udp4');
    const reader = new MavlinkReader();
    socket.on('message', (data) => reader.push(data).forEach(onEvent));
    socket.on('error', (error: NodeJS.ErrnoException) => {
      this.error =
        error.code === 'EADDRINUSE' ? `another program is using UDP port ${port}` : error.message;
    });
    socket.bind({ port, address: LOOPBACK, exclusive: true });
    return () => {
      try {
        socket.close();
      } catch {
        // Already closed after a failed bind.
      }
    };
  }

  #tcp(port: number, onEvent: (event: MavlinkEvent) => void): () => void {
    let socket: net.Socket | null = null;
    let retry: NodeJS.Timeout | null = null;
    let stopped = false;
    const open = () => {
      const reader = new MavlinkReader();
      socket = net.connect({ port, host: LOOPBACK });
      socket.on('connect', () => (this.error = null));
      socket.on('data', (data) => reader.push(data as Buffer).forEach(onEvent));
      socket.on('error', (error: NodeJS.ErrnoException) => {
        this.error = error.code === 'ECONNREFUSED' ? `nothing is listening on TCP port ${port}` : error.message;
      });
      socket.on('close', () => {
        if (!stopped) retry = setTimeout(open, RECONNECT_MS);
      });
    };
    open();
    return () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      socket?.destroy();
    };
  }
}
