import { x25 } from '../../server/mavlink.ts';

/** Builds MAVLink packets, for tests to play the part of ArduPilot. */
function packet(id: number, seed: number, payload: Buffer, version: 1 | 2, system = 1): Buffer {
  let body: Buffer;
  if (version === 1) {
    body = Buffer.concat([Buffer.from([payload.length, 0, system, 1, id]), payload]);
  } else {
    let end = payload.length;
    while (end > 1 && payload[end - 1] === 0) end--;
    body = Buffer.concat([Buffer.from([end, 0, 0, 0, system, 1, id, 0, 0]), payload.subarray(0, end)]);
  }
  const crc = x25(body, seed);
  return Buffer.concat([Buffer.from([version === 1 ? 0xfe : 0xfd]), body, Buffer.from([crc & 0xff, crc >> 8])]);
}

export function heartbeat(version: 1 | 2, autopilot = 3, system = 1): Buffer {
  return packet(0, 50, Buffer.from([0, 0, 0, 0, 2, autopilot, 81, 3, 3]), version, system);
}

export function rcChannels(us: readonly number[], version: 1 | 2, system = 1): Buffer {
  const payload = Buffer.alloc(42);
  payload.writeUInt32LE(1234, 0);
  us.forEach((value, i) => payload.writeUInt16LE(value, 4 + i * 2));
  payload[40] = 16;
  return packet(65, 118, payload, version, system);
}

export function position(lat: number, lon: number, height: number, system = 1): Buffer {
  const payload = Buffer.alloc(28);
  payload.writeInt32LE(Math.round(lat * 1e7), 4);
  payload.writeInt32LE(Math.round(lon * 1e7), 8);
  payload.writeInt32LE(Math.round(height * 1000), 16);
  return packet(33, 104, payload, 2, system);
}
