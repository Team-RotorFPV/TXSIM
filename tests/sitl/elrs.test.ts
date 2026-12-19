import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, test } from 'node:test';
import { WebSocket } from 'ws';
import { ELRS_PATH, ELRS_PROTOCOL, LinkStatsReader, crsfCrc, type ElrsStatus } from '../../src/app/elrs-protocol.ts';
import { summarizeElrs } from '../../src/app/elrs-view.ts';
import { attachElrs, metres, parseWorld } from '../../server/elrs-link.ts';
import { elrsModel, elrsRadio, listeningPorts } from '../../server/elrs-launcher.ts';
import { createAppServer } from '../../server/http.ts';
import { ROOT } from '../../server/index.ts';
import { MavlinkReader } from '../../server/mavlink.ts';
import { position } from './mavlink-writer.ts';

const bundled = (name: string) => readFileSync(path.join(ROOT, 'public/firmware/defaults', name), 'utf8');

function frame(type: number, ...payload: number[]): Buffer {
  const body = Uint8Array.from([type, ...payload]);
  return Buffer.from([0xc8, body.length + 1, ...body, crsfCrc(body)]);
}
const STATS = frame(0x14, 256 - 72, 0, 98, 9, 0, 28, 3, 256 - 80, 91, 7);

async function listen(): Promise<{ server: net.Server; port: number; next: () => Promise<net.Socket> }> {
  const waiting: net.Socket[] = [];
  const server = net.createServer((socket) => waiting.push(socket.on('error', () => {})));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const next = async () => {
    while (!waiting.length) await new Promise((r) => setTimeout(r, 10));
    return waiting.shift()!;
  };
  return { server, port: (server.address() as AddressInfo).port, next };
}

describe('ExpressLRS link', () => {
  test('the radio gets an internal CRSF module, with Yaapu before the bundled screen', () => {
    const model = elrsModel(bundled('MODELS/model1.yml'));
    assert.match(model, /^moduleData:\n {3}0:\n {6}type: TYPE_CROSSFIRE/m);
    assert.match(model, /^screenData:\n {3}0:\n {6}LayoutId: Layout1x1AM[\s\S]+"Yaapu"[\s\S]+\n {3}1:\n {6}LayoutId: Layout2P1/m);
    assert.throws(() => elrsModel(model), /changed|no mixer line/);
    const radio = elrsRadio(bundled('RADIO/radio.yml'));
    assert.match(radio, /^internalModule: TYPE_CROSSFIRE/m);
    assert.match(radio, /^checksum: 0/m);
  });

  test('link statistics are found in any chunking, and bad frames are skipped', () => {
    const broken = Buffer.from(STATS);
    broken[5]! ^= 1;
    const stream = Buffer.concat([Buffer.from([1, 0xc8, 2]), broken, frame(0x02, 1, 2, 3), STATS]);
    const reader = new LinkStatsReader();
    const found = [...stream].map((byte) => reader.push(Uint8Array.of(byte))).filter(Boolean);
    assert.deepEqual(found, [{ rssi: -72, quality: 98, snr: 9, rate: 333, power: 100, backRssi: -80, backQuality: 91 }]);
  });

  test('listening ports are read from /proc/net/tcp', () => {
    const proc = '  0: 00000000:1690 00000000:0000 0A 0\n  1: 0100007F:169E 0100007F:C000 01 0\n';
    assert.deepEqual([...listeningPorts(proc)], [5776]);
  });

  test('only sensible world settings are accepted', () => {
    assert.deepEqual(parseWorld('{"loss":40,"cut":false}'), { loss: 40, cut: false });
    for (const bad of ['', '{}', '{"loss":-1,"cut":false}', '{"loss":"1\\nlink 0","cut":false}', '{"loss":1}']) {
      assert.equal(parseWorld(bad), null, bad);
    }
  });

  test('the panel never claims that sticks arrive when ArduPilot says otherwise', () => {
    const stats = { rssi: -40, quality: 100, snr: 12, rate: 333, power: 100, backRssi: -40, backQuality: 100 };
    const base: ElrsStatus = { type: 'elrs', module: true, stats, sticks: true, distance: 3 };
    assert.equal(summarizeElrs(base).tone, 'good');
    assert.match(summarizeElrs(base).detail, /receives your sticks/);
    assert.equal(summarizeElrs({ ...base, sticks: false }).tone, 'bad');
    assert.doesNotMatch(summarizeElrs({ ...base, sticks: null }).detail, /receives/);
    assert.equal(summarizeElrs({ ...base, stats: null }).button, 'ELRS: no receiver');
    assert.equal(summarizeElrs({ ...base, module: false }).button, 'No ELRS module');
  });

  test('positions are read from MAVLink', () => {
    const [event] = new MavlinkReader().push(position(-35.363262, 149.165237, 8.2));
    assert.deepEqual(event, { type: 'position', system: 1, lat: -35.363262, lon: 149.165237, height: 8.2 });
    assert.ok(Math.abs(metres({ lat: 0, lon: 0 }, { lat: 0.001, lon: 0 }) - 111.3) < 0.1);
  });

  test('bytes pass both ways, the drone flies away, and leaving silences the module', async () => {
    const module = await listen();
    const world = await listen();
    const mavlink = await listen();
    const http = createAppServer(ROOT, {}, 'elrs');
    http.listen(0, '127.0.0.1');
    await once(http, 'listening');
    const host = `127.0.0.1:${(http.address() as AddressInfo).port}`;
    const link = attachElrs(http, {
      modulePort: module.port,
      worldPort: world.port,
      telemetry: { kind: 'tcp', port: mavlink.port },
    });
    const open = (origin = `http://${host}`) => new WebSocket(`ws://${host}${ELRS_PATH}`, ELRS_PROTOCOL, { origin });
    try {
      assert.deepEqual(await (await fetch(`http://${host}/__txsim`)).json(), { app: 'txsim', module: 'elrs' });
      const stranger = open('http://example.com');
      assert.match(String((await once(stranger, 'error'))[0]), /403/);

      const page = open();
      const statuses: ElrsStatus[] = [];
      const received: Buffer[] = [];
      page.on('message', (data, binary) => (binary ? received.push(data as Buffer) : statuses.push(JSON.parse(String(data)))));
      const bay = await module.next();
      const sent: Buffer[] = [];
      bay.on('data', (data: Buffer) => sent.push(data));
      while (!statuses.some((s) => s.module)) await once(page, 'message');
      page.send(frame(0x16, 1, 2, 3));
      bay.write(STATS);
      while (!statuses.some((s) => s.stats)) await once(page, 'message');
      assert.deepEqual(Buffer.concat(sent), frame(0x16, 1, 2, 3));
      assert.deepEqual(Buffer.concat(received), STATS);

      const second = open();
      assert.equal((await once(second, 'close'))[0], 4009);

      const air = await world.next();
      let told = '';
      air.on('data', (data) => (told += data));
      const autopilot = await mavlink.next();
      autopilot.write(position(10, 0.001, 0));
      autopilot.write(position(10.001, 0.001, 0));
      page.send(JSON.stringify({ loss: 25, cut: true }));
      while (!/loss 25\nlink 0\ndistance 114\.3/.test(told)) await new Promise((r) => setTimeout(r, 10));

      page.close();
      await once(bay, 'close');
    } finally {
      await link.close();
      http.closeAllConnections();
      for (const { server } of [module, world, mavlink]) server.close();
      http.close();
    }
  });
});
