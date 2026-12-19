/**
 * What travels between the page and the local server when the radio's internal module is a
 * simulated ExpressLRS one. Binary messages are raw bytes on the module's serial line, both
 * ways. Text messages are JSON: `ElrsStatus` to the page, `ElrsWorld` to the server.
 */

export const ELRS_PATH = '/elrs';
export const ELRS_PROTOCOL = 'txsim.crsf.v1';
/** Far more than one CRSF frame, so a longer message is not from the radio. */
export const ELRS_MAX_BYTES = 512;

/** CRSF link statistics, as the module reports them to the radio. */
export interface LinkStats {
  /** Percent of packets that arrive at the drone. 0 without a connection. */
  quality: number;
  /** Signal strength at the drone, in dBm. */
  rssi: number;
  snr: number;
  /** Transmit power in mW. */
  power: number;
  /** Packets per second. */
  rate: number;
  /** The same for the way back, at the radio. */
  backQuality: number;
  backRssi: number;
}

export interface ElrsStatus {
  type: 'elrs';
  /** The module firmware is running and its serial port is connected. */
  module: boolean;
  stats: LinkStats | null;
  /** Whether ArduPilot reports stick positions, or null when it cannot be asked. */
  sticks: boolean | null;
  /** Metres from the radio to the drone, or null before the first position. */
  distance: number | null;
}

export interface ElrsWorld {
  /** Extra attenuation in dB, as from a building or a tree. */
  loss: number;
  /** Nothing gets through at all. */
  cut: boolean;
}

/** `power` codes from the CRSF specification. */
const POWER_MW = [0, 10, 25, 100, 500, 1000, 2000, 250, 50];
/** ExpressLRS packet rates by its `rf_mode` number, 2.4 GHz. */
const RATE_HZ: Record<number, number> = {
  20: 25, 21: 50, 22: 100, 23: 100, 24: 150, 25: 200, 26: 200, 27: 250, 28: 333, 29: 500,
  30: 250, 31: 500, 32: 500, 33: 1000,
};

const FRAME_LINK_STATISTICS = 0x14;

export function crsfCrc(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 0x80 ? ((crc << 1) ^ 0xd5) & 0xff : (crc << 1) & 0xff;
  }
  return crc;
}

/** Picks the link statistics out of the bytes a module sends. */
export class LinkStatsReader {
  #pending = new Uint8Array(0);

  /** Returns the newest statistics in this chunk, if there are any. */
  push(chunk: Uint8Array): LinkStats | null {
    const data = new Uint8Array(this.#pending.length + chunk.length);
    data.set(this.#pending);
    data.set(chunk, this.#pending.length);
    let found: LinkStats | null = null;
    let at = 0;
    while (data.length - at >= 4) {
      const total = data[at + 1]! + 2;
      if ((data[at] !== 0xc8 && data[at] !== 0xea) || total < 4 || total > 64) {
        at++;
        continue;
      }
      if (data.length - at < total) break;
      const frame = data.subarray(at, at + total);
      if (crsfCrc(frame.subarray(2, total - 1)) !== frame[total - 1]) {
        at++;
        continue;
      }
      if (frame[2] === FRAME_LINK_STATISTICS) found = decodeStats(frame.subarray(3));
      at += total;
    }
    this.#pending = data.slice(at);
    return found;
  }
}

function decodeStats(p: Uint8Array): LinkStats {
  const signed = (value: number) => (value > 127 ? value - 256 : value);
  // ExpressLRS sends dBm as a negative byte, other systems without the sign.
  const dbm = (value: number) => -Math.abs(signed(value));
  return {
    rssi: dbm(p[p[4] ? 1 : 0]!),
    quality: p[2]!,
    snr: signed(p[3]!),
    rate: RATE_HZ[p[5]!] ?? 0,
    power: POWER_MW[p[6]!] ?? 0,
    backRssi: dbm(p[7]!),
    backQuality: p[8]!,
  };
}
