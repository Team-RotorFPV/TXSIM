import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { MavlinkReader } from '../../server/mavlink.ts';
import { netstatHasPort, procHasPort } from '../../server/udp-port.ts';
import { parseTelemetry } from '../../server/telemetry.ts';
import { heartbeat, rcChannels } from './mavlink-writer.ts';

const VALUES = Array.from({ length: 16 }, (_, i) => 1100 + i * 50);

describe('mavlink reader', () => {
  for (const version of [1, 2] as const) {
    test(`reads heartbeat and RC_CHANNELS, version ${version}`, () => {
      const reader = new MavlinkReader();
      const events = reader.push(Buffer.concat([heartbeat(version), rcChannels(VALUES, version)]));
      assert.deepEqual(events, [
        { type: 'heartbeat', system: 1, ardupilot: true },
        { type: 'rc', system: 1, channels: VALUES },
      ]);
    });
  }

  test('survives any chunking and leading noise', () => {
    const stream = Buffer.concat([Buffer.from([1, 2, 0xfd, 3]), heartbeat(2), rcChannels(VALUES, 2), heartbeat(1)]);
    const reader = new MavlinkReader();
    const events = [...stream].flatMap((byte) => reader.push(Uint8Array.of(byte)));
    assert.deepEqual(events.map((e) => e.type), ['heartbeat', 'rc', 'heartbeat']);
  });

  test('rejects a corrupted packet', () => {
    const bytes = rcChannels(VALUES, 2);
    bytes[20]! ^= 1;
    assert.deepEqual(new MavlinkReader().push(bytes), []);
  });

  test('ignores a heartbeat that is not from ArduPilot', () => {
    assert.deepEqual(new MavlinkReader().push(heartbeat(2, 12)), [
      { type: 'heartbeat', system: 1, ardupilot: false },
    ]);
  });

  test('tracks distinct MAVLink system IDs', () => {
    const reader = new MavlinkReader();
    const events = reader.push(Buffer.concat([heartbeat(2, 3, 196), rcChannels(VALUES, 2, 197)]));
    assert.deepEqual(events, [
      { type: 'heartbeat', system: 196, ardupilot: true },
      { type: 'rc', system: 197, channels: VALUES },
    ]);
  });
});

test('finds a UDP port in netstat output', () => {
  const output = [
    '  Proto  Local Address          Foreign Address        State',
    '  UDP    0.0.0.0:5501           *:*',
    '  UDP    127.0.0.1:15501        *:*',
    '  UDP    192.168.1.5:5601       *:*',
  ].join('\r\n');
  assert.equal(netstatHasPort(output, 5501), true);
  assert.equal(netstatHasPort(output, 501), false);
  assert.equal(netstatHasPort(output, 5601), false, 'not reachable on loopback');
});

test('finds a UDP port in /proc/net/udp', () => {
  const output = [
    '  sl  local_address rem_address   st tx_queue rx_queue',
    '  12: 00000000:157D 00000000:0000 07 00000000:00000000',
    '  13: 0100007F:38D7 00000000:0000 07 00000000:00000000',
  ].join('\n');
  assert.equal(procHasPort(output, 5501), true);
  assert.equal(procHasPort(output, 14551), true);
  assert.equal(procHasPort(output, 5502), false);
});

test('telemetry sources cannot name a host', () => {
  assert.deepEqual(parseTelemetry('tcp:5762'), { kind: 'tcp', port: 5762 });
  assert.equal(parseTelemetry('off'), null);
  for (const bad of ['udp:10.0.0.4:14550', '14551', 'udp:0', 'udp:99999']) {
    assert.throws(() => parseTelemetry(bad), /Telemetry must be/);
  }
});
