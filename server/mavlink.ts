/**
 * A receive-only MAVLink reader for three messages. It answers "did ArduPilot
 * get our sticks?" and "how far away is it?", and has no way to send anything.
 */

const MSG_HEARTBEAT = 0;
const MSG_GLOBAL_POSITION = 33;
const MSG_RC_CHANNELS = 65;

/** Full payload length and CRC seed for each message we read. */
const KNOWN: Record<number, { length: number; seed: number }> = {
  [MSG_HEARTBEAT]: { length: 9, seed: 50 },
  [MSG_GLOBAL_POSITION]: { length: 28, seed: 104 },
  [MSG_RC_CHANNELS]: { length: 42, seed: 118 },
};

const MAV_AUTOPILOT_ARDUPILOTMEGA = 3;

export type MavlinkEvent =
  | { type: 'heartbeat'; system: number; ardupilot: boolean }
  | { type: 'position'; system: number; lat: number; lon: number; height: number }
  | { type: 'rc'; system: number; channels: number[] };

/** CRC-16/MCRF4XX over the message, then over its seed byte. */
export function x25(bytes: Uint8Array, seed: number): number {
  let crc = 0xffff;
  const add = (byte: number) => {
    let t = (byte ^ (crc & 0xff)) & 0xff;
    t = (t ^ (t << 4)) & 0xff;
    crc = ((crc >> 8) ^ (t << 8) ^ (t << 3) ^ (t >> 4)) & 0xffff;
  };
  for (const byte of bytes) add(byte);
  add(seed);
  return crc;
}

export class MavlinkReader {
  #pending: Uint8Array = new Uint8Array(0);

  /** Feed bytes in any chunking. Returns the messages they completed. */
  push(chunk: Uint8Array): MavlinkEvent[] {
    const data = new Uint8Array(this.#pending.length + chunk.length);
    data.set(this.#pending);
    data.set(chunk, this.#pending.length);

    const events: MavlinkEvent[] = [];
    let at = 0;
    while (at < data.length) {
      const magic = data[at];
      if (magic !== 0xfe && magic !== 0xfd) {
        at++;
        continue;
      }
      const v2 = magic === 0xfd;
      const header = v2 ? 10 : 6;
      if (data.length - at < header) break;

      const length = data[at + 1]!;
      const signature = v2 && (data[at + 2]! & 1) !== 0 ? 13 : 0;
      const total = header + length + 2 + signature;
      if (data.length - at < total) break;

      const id = v2
        ? data[at + 7]! | (data[at + 8]! << 8) | (data[at + 9]! << 16)
        : data[at + 5]!;
      const known = KNOWN[id];
      if (!known) {
        // No CRC seed for this one, so trust its length only if another
        // message starts right after it.
        const next = data[at + total];
        at += next === 0xfe || next === 0xfd ? total : 1;
        continue;
      }

      const end = at + header + length;
      const crc = data[end]! | (data[end + 1]! << 8);
      if (x25(data.subarray(at + 1, end), known.seed) !== crc) {
        at++;
        continue;
      }

      // MAVLink 2 drops trailing zero bytes, so pad back to full length.
      const payload = new Uint8Array(known.length);
      payload.set(data.subarray(at + header, Math.min(end, at + header + known.length)));
      events.push(decode(id, data[at + (v2 ? 5 : 3)]!, payload));
      at += total;
    }
    this.#pending = data.slice(at);
    return events;
  }
}

function decode(id: number, system: number, payload: Uint8Array): MavlinkEvent {
  if (id === MSG_HEARTBEAT) {
    return { type: 'heartbeat', system, ardupilot: payload[5] === MAV_AUTOPILOT_ARDUPILOTMEGA };
  }
  const view = new DataView(payload.buffer);
  if (id === MSG_GLOBAL_POSITION) {
    return {
      type: 'position',
      system,
      lat: view.getInt32(4, true) / 1e7,
      lon: view.getInt32(8, true) / 1e7,
      height: view.getInt32(16, true) / 1000,
    };
  }
  const channels = Array.from({ length: 16 }, (_, i) => view.getUint16(4 + i * 2, true));
  return { type: 'rc', system, channels };
}
