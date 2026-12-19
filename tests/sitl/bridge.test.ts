import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import WebSocket from 'ws';
import { attachBridge } from '../../server/bridge.ts';
import { createAppServer } from '../../server/http.ts';
import {
  CLOSE,
  SITL_PATH,
  SITL_PROTOCOL,
  STALE_AFTER_MS,
  decodeMessage,
  encodeMessage,
  type SitlStatus,
} from '../../src/app/sitl-protocol.ts';
import { heartbeat, rcChannels } from './mavlink-writer.ts';

const NEUTRAL = [1500, 1500, 988, 1500, ...new Array<number>(12).fill(1500)];
const live = (first: number) => [first, ...NEUTRAL.slice(1)];

let root: string;
before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'txsim-test-'));
  await writeFile(path.join(root, 'index.html'), '<!doctype html><title>t</title>');
  await writeFile(path.join(root, 'a.wasm'), 'x');
});
after(() => rm(root, { recursive: true, force: true }));

/** A UDP socket where ArduPilot would be. */
async function receiver(t: TestContext) {
  const socket = dgram.createSocket('udp4');
  const datagrams: Buffer[] = [];
  socket.on('message', (data) => datagrams.push(data));
  socket.bind(0, '127.0.0.1');
  await once(socket, 'listening');
  t.after(() => new Promise<void>((done) => socket.close(() => done())));
  return { port: socket.address().port, datagrams };
}

async function freeUdpPort(): Promise<number> {
  const socket = dgram.createSocket('udp4');
  socket.bind(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise<void>((done) => socket.close(() => done()));
  return port;
}

async function serve(t: TestContext, sitlPort: number, telemetryPort: number | null = null) {
  const server = createAppServer(root);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const bridge = attachBridge(server, {
    sitlPort,
    telemetry: telemetryPort === null ? null : { kind: 'udp', port: telemetryPort },
  });
  t.after(async () => {
    await bridge.close();
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return { host: `127.0.0.1:${port}`, port, bridge };
}

interface DialOptions {
  origin?: string | undefined;
  headers?: Record<string, string>;
  protocol?: string;
  path?: string;
}

function dial(host: string, options: DialOptions = {}): WebSocket {
  const { origin = `http://${host}`, headers, protocol = SITL_PROTOCOL, path: at = SITL_PATH } = options;
  return new WebSocket(`ws://${host}${at}`, protocol, { origin, ...(headers && { headers }) });
}

async function connect(t: TestContext, host: string) {
  const ws = dial(host);
  const statuses: SitlStatus[] = [];
  ws.on('message', (data) => statuses.push(JSON.parse(String(data)) as SitlStatus));
  await once(ws, 'open');
  t.after(() => ws.terminate());
  return { ws, statuses };
}

/** Streams a frame at 50 Hz, the way the page does. */
function stream(t: TestContext, ws: WebSocket, us: number[]) {
  const timer = setInterval(() => {
    if (ws.readyState === ws.OPEN) ws.send(encodeMessage(us, NEUTRAL));
  }, 20);
  t.after(() => clearInterval(timer));
  return () => clearInterval(timer);
}

async function until(what: string, check: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await wait(10);
  }
  assert.fail(`timed out waiting for ${what}`);
}

const values = (datagram: Buffer) => Array.from({ length: 16 }, (_, i) => datagram.readUInt16LE(i * 2));

describe('message format', () => {
  test('round trips both frames', () => {
    const decoded = decodeMessage(new Uint8Array(encodeMessage(live(1234), NEUTRAL)));
    assert.deepEqual(decoded, { live: live(1234), neutral: NEUTRAL });
  });

  test('rejects wrong lengths and impossible pulses', () => {
    assert.equal(decodeMessage(new Uint8Array(32)), null);
    assert.equal(decodeMessage(new Uint8Array(64)), null, 'zero means "ignore" to ArduPilot');
    assert.equal(decodeMessage(new Uint8Array(encodeMessage(live(2600), NEUTRAL))), null);
    assert.equal(decodeMessage(new Uint8Array(encodeMessage(NEUTRAL, live(100)))), null);
  });
});

describe('sitl link', { concurrency: true }, () => {
  test('forwards frames as 32-byte little-endian datagrams', async (t) => {
    const sitl = await receiver(t);
    const { host } = await serve(t, sitl.port);
    const { ws } = await connect(t, host);
    const us = Array.from({ length: 16 }, (_, i) => 1000 + i * 64);
    ws.send(encodeMessage(us, NEUTRAL));
    await until('a datagram', () => sitl.datagrams.length === 1);
    const datagram = sitl.datagrams[0]!;
    assert.equal(datagram.length, 32);
    assert.deepEqual([datagram[0], datagram[1]], [1000 & 0xff, 1000 >> 8]);
    assert.deepEqual(values(datagram), us);
  });

  test('sends nothing until a page connects, and never repeats a frame', async (t) => {
    const sitl = await receiver(t);
    const { host } = await serve(t, sitl.port);
    await wait(150);
    assert.equal(sitl.datagrams.length, 0);
    const { ws } = await connect(t, host);
    ws.send(encodeMessage(live(1600), NEUTRAL));
    await wait(300);
    assert.equal(sitl.datagrams.length, 1);
  });

  for (const how of ['close', 'terminate'] as const) {
    test(`leaves SITL on the neutral frame after a ${how}`, async (t) => {
      const sitl = await receiver(t);
      const { host } = await serve(t, sitl.port);
      const { ws } = await connect(t, host);
      ws.send(encodeMessage(live(1900), NEUTRAL));
      await until('the live frame', () => sitl.datagrams.length === 1);
      ws[how]();
      await until('the neutral frames', () => sitl.datagrams.length === 4);
      assert.deepEqual(values(sitl.datagrams.at(-1)!), NEUTRAL);
      await wait(100);
      assert.equal(sitl.datagrams.length, 4);
    });
  }

  test('closes a link whose frames stop, then sends neutral', async (t) => {
    const sitl = await receiver(t);
    const { host } = await serve(t, sitl.port);
    const { ws, statuses } = await connect(t, host);
    ws.send(encodeMessage(live(1900), NEUTRAL));
    const [code] = (await once(ws, 'close')) as [number];
    assert.equal(code, CLOSE.stale);
    assert.ok(statuses.some((s) => s.sent === 1 && !s.flowing), 'reported that frames had stopped');
    await until('the neutral frames', () => sitl.datagrams.length === 4);
    assert.deepEqual(values(sitl.datagrams.at(-1)!), NEUTRAL);
  });

  test('sends neutral when the server shuts down', async (t) => {
    const sitl = await receiver(t);
    const { host, bridge } = await serve(t, sitl.port);
    const { ws } = await connect(t, host);
    ws.send(encodeMessage(live(1900), NEUTRAL));
    await until('the live frame', () => sitl.datagrams.length === 1);
    await bridge.close();
    await until('the neutral frames', () => sitl.datagrams.length === 4);
  });

  test('pages that connect and vanish do not hold the link', async (t) => {
    const sitl = await receiver(t);
    const { host } = await serve(t, sitl.port);
    for (let i = 0; i < 25; i++) {
      const ws = dial(host);
      await once(ws, 'open');
      ws.send(encodeMessage(live(1900), NEUTRAL));
      ws.terminate();
      await once(ws, 'close');
    }
    // The next page must get the link at once, not after the stale timeout.
    const { ws } = await connect(t, host);
    stream(t, ws, live(1600));
    const started = Date.now();
    await until('frames on the next link', () => sitl.datagrams.some((d) => values(d)[0] === 1600));
    assert.ok(Date.now() - started < STALE_AFTER_MS, 'waited for a dead link to time out');
    assert.equal(ws.readyState, ws.OPEN);
  });

  test('refuses malformed messages', async (t) => {
    const sitl = await receiver(t);
    const { host } = await serve(t, sitl.port);
    for (const bad of [Buffer.alloc(64), Buffer.alloc(10, 1), 'arm throttle']) {
      const { ws } = await connect(t, host);
      ws.send(bad);
      const [code] = (await once(ws, 'close')) as [number];
      assert.equal(code, CLOSE.policy);
    }
    assert.equal(sitl.datagrams.length, 0);
  });

  test('gives the link to one page at a time', async (t) => {
    const { host } = await serve(t, (await receiver(t)).port);
    const first = await connect(t, host);
    stream(t, first.ws, live(1500));
    const second = dial(host);
    const [code] = (await once(second, 'close')) as [number];
    assert.equal(code, CLOSE.busy);
    first.ws.close();
    await once(first.ws, 'close');
    const third = await connect(t, host);
    await until('a status', () => third.statuses.length > 0);
    assert.equal(third.ws.readyState, third.ws.OPEN);
  });

  test('reports an empty port as absent and a held one as unproven', async (t) => {
    if (process.platform !== 'win32' && process.platform !== 'linux') return t.skip('no port check here');
    const empty = await connect(t, (await serve(t, await freeUdpPort())).host);
    stream(t, empty.ws, live(1500));
    const held = await connect(t, (await serve(t, (await receiver(t)).port)).host);
    stream(t, held.ws, live(1500));
    // Asking the operating system takes a moment, and "unknown" is right until then.
    const answered = ({ statuses }: typeof empty) => (statuses.at(-1)?.peer ?? 'unknown') !== 'unknown';
    await until('both answers', () => answered(empty) && answered(held));
    assert.equal(empty.statuses.at(-1)!.peer, 'absent');
    assert.equal(held.statuses.at(-1)!.peer, 'listening');
  });

  test('confirms only when ArduPilot repeats our own values', async (t) => {
    const telemetryPort = await freeUdpPort();
    const { host } = await serve(t, (await receiver(t)).port, telemetryPort);
    const { ws, statuses } = await connect(t, host);
    const ours = live(1777);
    stream(t, ws, ours);
    const ardupilot = dgram.createSocket('udp4');
    t.after(() => ardupilot.close());
    const say = (...packets: Buffer[]) => ardupilot.send(Buffer.concat(packets), telemetryPort, '127.0.0.1');
    const peer = () => statuses.at(-1)?.peer;

    await until('unproven', () => peer() === 'listening');
    say(heartbeat(2));
    await until('a heartbeat', () => peer() === 'heartbeat');
    say(heartbeat(2), rcChannels(live(1778), 2));
    await until('a mismatch', () => peer() === 'mismatch');
    say(heartbeat(2), rcChannels(ours, 2));
    await until('confirmation', () => peer() === 'confirmed');
  });

  test('never mixes heartbeat and RC_CHANNELS across different system IDs', async (t) => {
    const telemetryPort = await freeUdpPort();
    const { host } = await serve(t, (await receiver(t)).port, telemetryPort);
    const { ws, statuses } = await connect(t, host);
    const ours = live(1765);
    stream(t, ws, ours);
    const ardupilot = dgram.createSocket('udp4');
    t.after(() => ardupilot.close());
    const say = (...packets: Buffer[]) => ardupilot.send(Buffer.concat(packets), telemetryPort, '127.0.0.1');
    const peer = () => statuses.at(-1)?.peer;

    await until('listening', () => peer() === 'listening');
    // System 196 sends ArduPilot heartbeat; system 197 sends matching RC (plus non-ArduPilot heartbeat).
    say(heartbeat(2, 3, 196), heartbeat(2, 12, 197), rcChannels(ours, 2, 197));
    await until('heartbeat only', () => peer() === 'heartbeat');
    await wait(600);
    assert.equal(peer(), 'heartbeat', 'must not confirm from a different system ID');

    // System 197 sending mismatching RC must not report mismatch for system 196 either.
    say(heartbeat(2, 3, 196), rcChannels(live(1222), 2, 197));
    await wait(600);
    assert.equal(peer(), 'heartbeat', 'must not mismatch from a different system ID');

    // Only matching RC from the same system ID (196) confirms.
    say(heartbeat(2, 3, 196), rcChannels(ours, 2, 196));
    await until('confirmation from same system', () => peer() === 'confirmed');
  });
});

describe('who may connect', () => {
  async function refusal(ws: WebSocket): Promise<number> {
    ws.on('error', () => {});
    const [, response] = (await once(ws, 'unexpected-response')) as [unknown, http.IncomingMessage];
    ws.terminate();
    return response.statusCode!;
  }

  test('only the page this server sent', async (t) => {
    const { host, port } = await serve(t, 5999);
    assert.equal(await refusal(dial(host, { origin: 'https://example.com' })), 403);
    assert.equal(await refusal(dial(host, { origin: 'http://127.0.0.1:1' })), 403);
    assert.equal(await refusal(dial(host, { origin: 'null' })), 403);
    const rebound = { origin: `http://evil.test:${port}`, headers: { Host: `evil.test:${port}` } };
    assert.equal(await refusal(dial(host, rebound)), 403);
    assert.equal(await refusal(dial(host, { protocol: 'other' })), 403);
    assert.equal(await refusal(dial(host, { path: '/else' })), 404);
    const bare = new WebSocket(`ws://${host}${SITL_PATH}`, SITL_PROTOCOL);
    assert.equal(await refusal(bare), 403, 'no Origin at all');
  });

  test('the server listens on loopback only', async (t) => {
    const { port } = await serve(t, 5999);
    const request = http.get({ host: '127.0.0.1', port, path: '/' });
    const [response] = (await once(request, 'response')) as [http.IncomingMessage];
    assert.equal(response.socket.localAddress, '127.0.0.1');
    response.resume();
  });
});

describe('web server', () => {
  async function get(host: string, at: string, headers: Record<string, string> = {}) {
    const [hostname, port] = host.split(':');
    const request = http.get({ host: hostname, port, path: at, headers });
    const [response] = (await once(request, 'response')) as [http.IncomingMessage];
    response.resume();
    return response;
  }

  test('sends the isolation headers the firmware needs', async (t) => {
    const { host } = await serve(t, 5999);
    const page = await get(host, '/');
    assert.equal(page.statusCode, 200);
    assert.equal(page.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(page.headers['cross-origin-embedder-policy'], 'require-corp');
    assert.equal((await get(host, '/a.wasm')).headers['content-type'], 'application/wasm');
    const again = await get(host, '/a.wasm', { 'If-None-Match': (await get(host, '/a.wasm')).headers.etag! });
    assert.equal(again.statusCode, 304);
  });

  test('stays inside its folder and answers only to localhost', async (t) => {
    const { host } = await serve(t, 5999);
    assert.equal((await get(host, '/../package.json')).statusCode, 404);
    assert.equal((await get(host, '/..%2f..%2fpackage.json')).statusCode, 404);
    assert.equal((await get(host, '/%zz')).statusCode, 400);
    assert.equal((await get(host, '/', { Host: 'evil.test' })).statusCode, 403);
  });
});
