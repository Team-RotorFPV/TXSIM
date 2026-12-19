import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test, type TestContext } from 'node:test';
import { DEFAULT_PORT, DIST, ROOT, parseCliOptions } from '../../server/index.ts';
import {
  SITL_DEFAULTS,
  TXSIM_PARM_CONTENT,
  buildSitlArgs,
  defaultArduCopterPath,
  defaultSitlWorkDir,
  findBusyPorts,
  isTcpPortFree,
  parseLauncherOptions,
  prepareSitlWorkDir,
} from '../../server/sitl-launcher.ts';

function runCli(script: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: ROOT,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += String(chunk)));
    child.stderr.on('data', (chunk) => (stderr += String(chunk)));
    child.once('error', reject);
    child.once('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

async function freeTcpPort(): Promise<number> {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

async function freeUdpPort(): Promise<number> {
  const socket = dgram.createSocket('udp4');
  socket.bind(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise<void>((done) => socket.close(() => done()));
  return port;
}

describe('server CLI options and launcher', () => {
  test('parses defaults and overrides including --no-open and --no-build', () => {
    const defaults = parseCliOptions([]);
    assert.equal(defaults.port, DEFAULT_PORT);
    assert.equal(defaults.open, false);
    assert.equal(defaults.build, true);
    assert.equal(defaults.bridge.sitlPort, 5501);
    assert.deepEqual(defaults.bridge.telemetry, { kind: 'udp', port: 14551 });

    const custom = parseCliOptions([
      '--open',
      '--no-open',
      '--no-build',
      '--port',
      '5719',
      '--sitl-port',
      '5561',
      '--telemetry',
      'udp:15461',
    ]);
    assert.equal(custom.port, 5719);
    assert.equal(custom.open, false);
    assert.equal(custom.build, false);
    assert.equal(custom.bridge.sitlPort, 5561);
    assert.deepEqual(custom.bridge.telemetry, { kind: 'udp', port: 15461 });

    assert.throws(() => parseCliOptions(['--port', '70000']), /--port must be a port number/);
  });

  test('server CLI prints help and rejects bad options', async () => {
    const help = await runCli('server/index.ts', ['--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /--sitl-port N/);
    assert.match(help.stdout, /--no-open/);

    const bad = await runCli('server/index.ts', ['--port', 'nope']);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /--port must be a port number/);
  });

  test('server CLI serves built dist when present or reports missing dist with --no-build', async (t: TestContext) => {
    const port = await freeTcpPort();
    if (!existsSync(path.join(DIST, 'index.html'))) {
      const missing = await runCli('server/index.ts', ['--no-build', '--no-open', '--port', String(port)]);
      assert.equal(missing.code, 1);
      assert.match(missing.stderr, /There is no dist folder/);
      return;
    }

    const child = spawn(
      process.execPath,
      ['server/index.ts', '--no-build', '--no-open', '--port', String(port), '--telemetry', 'off'],
      { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    t.after(() => child.kill('SIGKILL'));
    let output = '';
    child.stdout.on('data', (chunk) => (output += String(chunk)));
    for (let i = 0; i < 60 && !output.includes(`http://127.0.0.1:${port}/`); i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.match(output, new RegExp(`127\\.0\\.0\\.1:${port}`));

    const meta = await fetch(`http://127.0.0.1:${port}/__txsim`);
    assert.equal(meta.status, 200);
    assert.equal(meta.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.deepEqual(await meta.json(), { app: 'txsim' });

    const exitPromise = once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>;
    child.kill('SIGTERM');
    const [code, signal] = await exitPromise;
    if (process.platform === 'win32') {
      assert.equal(code, null);
      assert.equal(signal, 'SIGTERM');
    } else {
      assert.equal(code, 0);
      assert.equal(signal, null);
    }
    assert.equal(await isTcpPortFree(port), true, `server port ${port} is still listening after exit`);
  });
});

describe('isolated SITL launcher helpers', () => {
  const temps: string[] = [];
  after(() => Promise.all(temps.map((dir) => rm(dir, { recursive: true, force: true }))));

  test('builds the verified ArduCopter args and isolated appdata paths', async () => {
    const env = {
      USERPROFILE: 'C:\\Users\\pilot',
      LOCALAPPDATA: 'C:\\Users\\pilot\\AppData\\Local',
    };
    assert.equal(
      defaultArduCopterPath(env),
      path.join('C:\\Users\\pilot', 'Documents', 'Mission Planner', 'sitl', 'ArduCopter.exe'),
    );
    assert.equal(
      defaultSitlWorkDir(env),
      path.join('C:\\Users\\pilot\\AppData\\Local', 'TXSIM', 'sitl'),
    );

    const opts = parseLauncherOptions(['--no-open', '--no-build'], env);
    assert.equal(opts.webPort, SITL_DEFAULTS.webPort);
    assert.equal(opts.rcInPort, SITL_DEFAULTS.rcInPort);
    assert.equal(opts.telemetryPort, SITL_DEFAULTS.telemetryPort);
    assert.equal(opts.open, false);
    assert.equal(opts.build, false);

    assert.deepEqual(buildSitlArgs(opts), [
      '-M',
      'quad',
      '-I6',
      '--serial0=udpclient:127.0.0.1:15461',
      '--serial1=none',
      '--serial2=none',
      '--rc-in-port=5561',
      '--defaults=txsim.parm',
      '--sysid=196',
      '--sim-address=127.0.0.1',
    ]);

    const workDir = await mkdtemp(path.join(tmpdir(), 'txsim-sitl-dir-'));
    temps.push(workDir);
    const parmPath = prepareSitlWorkDir(workDir);
    assert.equal(await readFile(parmPath, 'utf8'), TXSIM_PARM_CONTENT);
    assert.match(TXSIM_PARM_CONTENT, /^MAV1_RC_CHAN 12\r?\n$/);
  });

  test('detects busy TCP and UDP ports without touching listeners', async (t: TestContext) => {
    const tcpServer = net.createServer();
    tcpServer.listen(0, '127.0.0.1');
    await once(tcpServer, 'listening');
    t.after(() => new Promise<void>((done) => tcpServer.close(() => done())));
    const busyTcp = (tcpServer.address() as net.AddressInfo).port;

    const udpSocket = dgram.createSocket('udp4');
    udpSocket.bind({ port: 0, address: '127.0.0.1', exclusive: true });
    await once(udpSocket, 'listening');
    t.after(() => new Promise<void>((done) => udpSocket.close(() => done())));
    const busyUdp = udpSocket.address().port;

    const freeUdp = await freeUdpPort();
    const busy = await findBusyPorts({ webPort: busyTcp, rcInPort: busyUdp, telemetryPort: freeUdp });
    assert.equal(busy.length, 2);
    assert.match(busy[0]!, new RegExp(`TCP ${busyTcp}`));
    assert.match(busy[1]!, new RegExp(`UDP ${busyUdp}`));

    const allFree = await findBusyPorts({
      webPort: await freeTcpPort(),
      rcInPort: await freeUdpPort(),
      telemetryPort: await freeUdpPort(),
    });
    assert.deepEqual(allFree, []);
  });

  test('SITL launcher CLI prints help and refuses when ArduCopter.exe is absent', async () => {
    const help = await runCli('server/sitl-launcher.ts', ['--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /15461/);

    const fakeProfile = await mkdtemp(path.join(tmpdir(), 'txsim-no-sitl-'));
    temps.push(fakeProfile);
    const missing = await runCli('server/sitl-launcher.ts', ['--no-open', '--no-build'], {
      ...process.env,
      USERPROFILE: fakeProfile,
      LOCALAPPDATA: path.join(fakeProfile, 'LocalAppData'),
    });
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /Could not find Mission Planner ArduCopter SITL/);
  });
});
