/**
 * What travels over the loopback WebSocket between the page and the local
 * server. Both sides import this file.
 *
 * Page to server: one binary message per mixer frame. It holds two sets of 16
 * unsigned 16-bit little-endian microsecond values. The first is the live
 * frame, byte for byte the datagram ArduPilot SITL reads on its RC port. The
 * second is the neutral frame, which the server sends when the link ends.
 * SITL holds the last sticks it got forever, so without that a closed tab
 * would leave a simulated aircraft banking. Nothing else is accepted.
 *
 * Server to page: JSON `SitlStatus` text messages.
 */

export const SITL_PATH = '/sitl';
export const SITL_PROTOCOL = 'txsim.rc.v1';
export const CHANNEL_COUNT = 16;
export const FRAME_BYTES = CHANNEL_COUNT * 2;
export const MESSAGE_BYTES = FRAME_BYTES * 2;

/**
 * Pulse widths outside this range cannot come out of the EdgeTX mixer. Zero
 * matters most: ArduPilot reads a zero as "leave this channel alone".
 */
export const PULSE_MIN = 500;
export const PULSE_MAX = 2500;

/** The server closes the link after this long without a frame. */
export const STALE_AFTER_MS = 1500;

export const CLOSE = {
  policy: 1008,
  stale: 4008,
  busy: 4009,
  udp: 4010,
} as const;

/**
 * What the server can prove about the far end. UDP never acknowledges, so
 * sending alone proves nothing.
 *
 * - confirmed: ArduPilot's own RC_CHANNELS telemetry repeats a frame we sent
 * - mismatch: ArduPilot reports RC values that are not ours
 * - heartbeat: ArduPilot is running, but has not reported its RC input
 * - listening: some process holds the RC port
 * - absent: no process holds the RC port
 * - unknown: no evidence either way
 */
export type PeerState = 'confirmed' | 'mismatch' | 'heartbeat' | 'listening' | 'absent' | 'unknown';

export interface SitlStatus {
  type: 'status';
  /** Where the datagrams go, for example 127.0.0.1:5501. */
  target: string;
  /** Datagrams handed to the operating system on this link. */
  sent: number;
  /** Datagrams in the last second. */
  rate: number;
  /** False when no mixer frame arrived recently, so nothing is being sent. */
  flowing: boolean;
  peer: PeerState;
  /** Telemetry source being watched, or null when switched off. */
  telemetry: string | null;
  /** Why the telemetry source could not be opened, if it could not. */
  telemetryError: string | null;
}

export function isChannelFrame(us: readonly number[]): boolean {
  return (
    us.length === CHANNEL_COUNT &&
    us.every((v) => Number.isInteger(v) && v >= PULSE_MIN && v <= PULSE_MAX)
  );
}

export function encodeMessage(live: readonly number[], neutral: readonly number[]): ArrayBuffer {
  const buffer = new ArrayBuffer(MESSAGE_BYTES);
  const view = new DataView(buffer);
  [...live, ...neutral].forEach((value, i) => view.setUint16(i * 2, value, true));
  return buffer;
}

/** Returns both frames, or null if the bytes are not a valid message. */
export function decodeMessage(bytes: Uint8Array): { live: number[]; neutral: number[] } | null {
  if (bytes.byteLength !== MESSAGE_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const read = (from: number) =>
    Array.from({ length: CHANNEL_COUNT }, (_, i) => view.getUint16(from + i * 2, true));
  const live = read(0);
  const neutral = read(FRAME_BYTES);
  return isChannelFrame(live) && isChannelFrame(neutral) ? { live, neutral } : null;
}
