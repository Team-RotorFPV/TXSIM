import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { after, before, describe, test, type TestContext } from 'node:test';
import { WebSocket } from 'ws';
import { attachSimulator, validateSettings, type SimulatorController, type SimulatorOps } from '../../server/simulator.ts';
import { createAppServer } from '../../server/http.ts';
import { ELRS_PATH, ELRS_PROTOCOL } from '../../src/app/elrs-protocol.ts';
import {
  DEFAULT_SIMULATOR_SETTINGS,
  SIMULATOR_CONFIG_PATH,
  SIMULATOR_RETRY_PATH,
  SIMULATOR_STATE_PATH,
  SIMULATOR_STOP_PATH,
  cloneSettings,
  resolveRadioProfile,
  type SimulatorState,
} from '../../src/app/simulator-config.ts';
import { SITL_PATH, SITL_PROTOCOL } from '../../src/app/sitl-protocol.ts';
import { PROFILE_DBS, applyProfileDefault } from '../../src/firmware/profiles.ts';
import { ROOT } from '../../server/index.ts';

let root: string;
before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'txsim-sim-test-'));
  await writeFile(path.join(root, 'index.html'), '<!doctype html><title>t</title>');
});
after(() => rm(root, { recursive: true, force: true }));

function fakeChild(pid = 4242) {
  const proc = new EventEmitter() as EventEmitter & {
    pid: number;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    stdin: PassThrough;
    kill: () => boolean;
    killed: boolean;
  };
  proc.pid = pid;
  proc.exitCode = null;
  proc.signalCode = null;
  proc.stdin = new PassThrough();
  proc.killed = false;
  proc.kill = () => {
    if (proc.exitCode !== null) return false;
    proc.killed = true;
    proc.exitCode = 0;
    proc.emit('exit', 0, null);
    return true;
  };
  proc.stdin.on('finish', () => {
    if (proc.exitCode === null) {
      proc.exitCode = 0;
      proc.emit('exit', 0, null);
    }
  });
  return proc;
}

async function startSimServer(t: TestContext, ops: SimulatorOps = {}) {
  let sim: SimulatorController | null = null;
  const server = createAppServer(
    root,
    {},
    () => sim?.activeModule(),
    (req, res, pathname, port) => (sim ? sim.handleApi(req, res, pathname, port) : false),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  sim = attachSimulator(server, { ops });
  t.after(async () => {
    await sim?.close();
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, wsBase: `ws://127.0.0.1:${port}`, sim };
}

describe('unified simulator config and profiles', () => {
  test('resolves radio profiles and applies defaults per profile', () => {
    assert.equal(resolveRadioProfile('auto', 'udp'), 'txsim');
    assert.equal(resolveRadioProfile('auto', 'local-sitl'), 'txsim');
    assert.equal(resolveRadioProfile('auto', 'wsl-gazebo'), 'addc');
    assert.equal(resolveRadioProfile('auto', 'elrs'), 'elrs');
    assert.equal(resolveRadioProfile('addc', 'udp'), 'addc');

    assert.equal(PROFILE_DBS.txsim, 'txsim-edgetx-sd');
    assert.notEqual(PROFILE_DBS.addc, PROFILE_DBS.txsim);
    assert.notEqual(PROFILE_DBS.elrs, PROFILE_DBS.addc);

    const modelBytes = new TextEncoder().encode(
      readFileSync(path.join(ROOT, 'public/firmware/defaults/MODELS/model1.yml'), 'utf8'),
    ) as Uint8Array<ArrayBuffer>;
    const addcOut = new TextDecoder().decode(applyProfileDefault('addc', 'MODELS/model1.yml', modelBytes));
    assert.match(addcOut, /name: "ADDC"/);
    const elrsOut = new TextDecoder().decode(applyProfileDefault('elrs', 'MODELS/model1.yml', modelBytes));
    assert.match(elrsOut, /type: TYPE_CROSSFIRE/);
    assert.match(elrsOut, /"Yaapu"/);
  });

  test('validates settings and rejects invalid ports, telemetry, or distro names', () => {
    const valid = validateSettings(DEFAULT_SIMULATOR_SETTINGS);
    assert.equal(valid.mode, 'udp');
    assert.throws(() => validateSettings({ mode: 'bogus' }), /Invalid link mode/);
    assert.throws(() => validateSettings({ udp: { sitlPort: 99999, telemetry: 'off' } }), /port number/);
    assert.throws(() => validateSettings({ udp: { sitlPort: 5501, telemetry: 'bad' } }), /Telemetry must be/);
    assert.throws(() => validateSettings({ wslGazebo: { distro: 'Ubuntu; rm -rf /' } }), /WSL distro name/);
  });

  test('enforces same-origin on state-changing API requests', async (t) => {
    const { base } = await startSimServer(t);
    const stateRes = await fetch(`${base}${SIMULATOR_STATE_PATH}`);
    assert.equal(stateRes.status, 200);
    const state = (await stateRes.json()) as SimulatorState;
    assert.equal(state.configurable, true);
    assert.equal(state.settings.mode, 'udp');

    const badPost = await fetch(`${base}${SIMULATOR_CONFIG_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify(DEFAULT_SIMULATOR_SETTINGS),
    });
    assert.equal(badPost.status, 403);

    const noOriginPost = await fetch(`${base}${SIMULATOR_CONFIG_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(DEFAULT_SIMULATOR_SETTINGS),
    });
    assert.equal(noOriginPost.status, 403);
  });

  test('switches cleanly between udp, local-sitl, wsl-gazebo, and elrs in one server', async (t) => {
    const localChild = fakeChild(101);
    const elrsChild = fakeChild(202);
    let relayStopped = false;
    let sitlRunningInWsl = false;

    const { base, wsBase } = await startSimServer(t, {
      arduCopterExists: () => true,
      arduCopterPath: () => 'C:\\fake\\ArduCopter.exe',
      sitlWorkDir: () => root,
      findBusySitlPorts: async () => [],
      spawnLocalSitl: () => localChild as never,
      findWslSitl: async () => ({ address: '172.20.0.5', running: sitlRunningInWsl }),
      relayRc: async () => async () => {
        relayStopped = true;
      },
      wslExec: async (_distro, cmd) => {
        if (cmd === 'wslpath') return '/mnt/d/TXSIM/elrs/run.sh\n';
        return '  0: 00000000:1690 00000000:0000 0A 0\n\nmode=mavlink\n';
      },
      spawnElrs: () => elrsChild as never,
    });

    const post = async (endpoint: string, body?: unknown) => {
      const res = await fetch(`${base}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, data: (await res.json()) as SimulatorState };
    };

    // 1. Switch to Built-in ArduCopter SITL.
    const s1 = cloneSettings(DEFAULT_SIMULATOR_SETTINGS);
    s1.mode = 'local-sitl';
    const r1 = await post(SIMULATOR_CONFIG_PATH, s1);
    assert.equal(r1.status, 200);
    assert.equal(r1.data.backend.phase, 'ready');
    assert.equal(r1.data.backend.processRunning, true);
    assert.equal(localChild.killed, false);

    // /sitl WebSocket is active in local-sitl mode; /elrs is refused.
    const elrsRefused = new WebSocket(`${wsBase}${ELRS_PATH}`, ELRS_PROTOCOL, { origin: base });
    elrsRefused.on('error', () => {});
    const [, resp] = await once(elrsRefused, 'unexpected-response');
    assert.equal(resp.statusCode, 409);

    // 2. Switch to WSL Gazebo (initially not running -> clear error, cleans up localChild!).
    const s2 = cloneSettings(s1);
    s2.mode = 'wsl-gazebo';
    const r2 = await post(SIMULATOR_CONFIG_PATH, s2);
    assert.equal(r2.status, 200);
    assert.equal(localChild.exitCode, 0);
    assert.equal(r2.data.backend.phase, 'error');
    assert.match(r2.data.backend.message ?? '', /not running/);

    // Now start WSL SITL and Retry -> becomes ready.
    sitlRunningInWsl = true;
    const r2Retry = await post(SIMULATOR_RETRY_PATH);
    assert.equal(r2Retry.data.backend.phase, 'ready');
    assert.equal(r2Retry.data.backend.wslAddress, '172.20.0.5');

    // 3. Switch to ExpressLRS -> tears down relay, starts elrsChild, updates /__txsim module.
    const s3 = cloneSettings(s2);
    s3.mode = 'elrs';
    const r3 = await post(SIMULATOR_CONFIG_PATH, s3);
    assert.equal(relayStopped, true);
    assert.equal(r3.data.backend.phase, 'ready');
    assert.equal(r3.data.backend.elrsLink, 'mavlink');
    assert.equal(r3.data.backend.usbPort, 5791);
    assert.deepEqual(await (await fetch(`${base}/__txsim`)).json(), { app: 'txsim', module: 'elrs' });

    // /elrs WebSocket works and /sitl WebSocket is refused in elrs mode.
    const sitlRefused = new WebSocket(`${wsBase}${SITL_PATH}`, SITL_PROTOCOL, { origin: base });
    sitlRefused.on('error', () => {});
    const [, sitlResp] = await once(sitlRefused, 'unexpected-response');
    assert.equal(sitlResp.statusCode, 409);

    const elrsWs = new WebSocket(`${wsBase}${ELRS_PATH}`, ELRS_PROTOCOL, { origin: base });
    await once(elrsWs, 'open');
    elrsWs.close();
    await once(elrsWs, 'close');

    // Stop backend stops elrsChild cleanly.
    const rStop = await post(SIMULATOR_STOP_PATH);
    assert.equal(rStop.data.backend.processRunning, false);
    assert.equal(elrsChild.exitCode, 0);

    // 4. Switch back to udp -> /__txsim clears module.
    const s4 = cloneSettings(s3);
    s4.mode = 'udp';
    const r4 = await post(SIMULATOR_CONFIG_PATH, s4);
    assert.equal(r4.data.backend.phase, 'ready');
    assert.deepEqual(await (await fetch(`${base}/__txsim`)).json(), { app: 'txsim' });
  });
});
