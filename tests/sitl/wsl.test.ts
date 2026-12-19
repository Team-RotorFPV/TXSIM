import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, test } from 'node:test';
import { createAppServer } from '../../server/http.ts';
import { ROOT } from '../../server/index.ts';
import { ADDC_SWITCHES, addcModel, relayRc } from '../../server/wsl-launcher.ts';

const bundled = readFileSync(path.join(ROOT, 'public/firmware/defaults/MODELS/model1.yml'), 'utf8');

/** Channel -> [source, weight, offset] for every mixer line. */
function mixer(model: string): Map<number, string[]> {
  const lines = /destCh: (\d+)\r?\n\s+srcRaw: "(\w+)"[\s\S]*?weight: (\S+)\s+offset: (\S+)/g;
  return new Map([...model.matchAll(lines)].map((m) => [Number(m[1]) + 1, m.slice(2, 5)]));
}

async function udpSocket(): Promise<{ socket: dgram.Socket; port: number }> {
  const socket = dgram.createSocket('udp4');
  socket.bind(0, '127.0.0.1');
  await once(socket, 'listening');
  return { socket, port: socket.address().port };
}

describe('Gazebo SITL in WSL', () => {
  test('the ADDC model moves only the kill, mode and start channels onto switches', () => {
    const before = mixer(bundled);
    const after = mixer(addcModel(bundled));
    assert.equal(before.size, 17);
    for (const [channel, line] of before) {
      const source = ADDC_SWITCHES[channel];
      assert.deepEqual(after.get(channel), source ? [source, '100', '0'] : line, `CH${channel}`);
    }
    assert.match(addcModel(bundled), /name: "ADDC"/);
    assert.throws(() => addcModel('name: "TXSIM"'), /no mixer line/);
  });

  test('the relay passes frames on, including ones sent just before it stops', async () => {
    const { socket: sitl, port: sitlPort } = await udpSocket();
    const spare = await udpSocket();
    spare.socket.close();
    const stop = await relayRc(spare.port, '127.0.0.1', sitlPort);
    const bridge = dgram.createSocket('udp4');
    const received: string[] = [];
    sitl.on('message', (frame) => received.push(frame.toString()));
    bridge.send('live', spare.port, '127.0.0.1');
    await once(sitl, 'message');
    bridge.send('neutral', spare.port, '127.0.0.1');
    await stop();
    assert.deepEqual(received, ['live', 'neutral']);
    bridge.close();
    sitl.close();
  });

  test('the web server can serve a replacement for one file', async () => {
    const server = createAppServer(path.join(ROOT, 'public'), { '/favicon.svg': 'replaced' });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    assert.equal(await (await fetch(`${url}/favicon.svg`)).text(), 'replaced');
    assert.match(await (await fetch(`${url}/firmware/manifest.json`)).text(), /"version"/);
    server.close();
    server.closeAllConnections();
  });
});
