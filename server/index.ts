import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import type { Server } from 'node:http';
import { release } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DEFAULT_BRIDGE, type BridgeOptions } from './bridge.ts';
import type { ElrsOptions } from './elrs-link.ts';
import { LOOPBACK } from './guard.ts';
import { APP_PATH, createAppServer } from './http.ts';
import { attachSimulator, type SimulatorController } from './simulator.ts';
import { parseTelemetry } from './telemetry.ts';
import {
  DEFAULT_SIMULATOR_SETTINGS,
  cloneSettings,
  type LinkMode,
} from '../src/app/simulator-config.ts';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DIST = path.join(ROOT, 'dist');
export const DEFAULT_PORT = 5716;

export const HELP = `TXSIM, a TX16S running EdgeTX in the browser

  npm start -- [options]

  --open               open the default browser
  --no-open            do not open a browser
  --port N             web port, default ${DEFAULT_PORT}
  --mode MODE          initial link mode: udp (default), local-sitl, wsl-gazebo, or elrs
  --sitl-port N        Direct UDP SITL RC port, default ${DEFAULT_BRIDGE.sitlPort}
  --telemetry SOURCE   where to overhear MAVLink in udp mode:
                       udp:14551 (default), tcp:5762, or off
  --distro NAME        WSL distribution for wsl-gazebo / elrs, default Ubuntu
  --no-build           serve dist as it is
  --help

All link modes and radio profiles can also be changed live in the browser.
Everything stays on ${LOOPBACK}. The host cannot be changed.`;

export interface CliOptions {
  open: boolean;
  build: boolean;
  help: boolean;
  port: number;
  mode?: LinkMode;
  distro?: string;
  bridge: BridgeOptions;
  /** Text to serve instead of a built file, by URL path. */
  replace?: Record<string, string>;
  /** Puts a simulated ExpressLRS module in the radio, in place of the direct SITL link. */
  elrs?: ElrsOptions;
}

function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

function readPort(text: string | undefined, fallback: number, name: string): number {
  if (text === undefined) return fallback;
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`--${name} must be a port number, not "${text}"`);
  }
  return port;
}

export function parseCliOptions(argv: string[] = process.argv.slice(2)): CliOptions {
  const { values } = parseArgs({
    args: argv,
    allowNegative: true,
    options: {
      open: { type: 'boolean', default: false },
      build: { type: 'boolean', default: true },
      port: { type: 'string' },
      'sitl-port': { type: 'string' },
      telemetry: { type: 'string' },
      mode: { type: 'string' },
      distro: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  const mode = values.mode;
  if (mode !== undefined && !['udp', 'local-sitl', 'wsl-gazebo', 'elrs'].includes(mode)) {
    throw new Error(`--mode must be udp, local-sitl, wsl-gazebo, or elrs, not "${mode}"`);
  }
  return {
    open: values.open,
    build: values.build,
    help: values.help,
    port: readPort(values.port, DEFAULT_PORT, 'port'),
    mode: mode as LinkMode | undefined,
    distro: values.distro,
    bridge: {
      sitlPort: readPort(values['sitl-port'], DEFAULT_BRIDGE.sitlPort, 'sitl-port'),
      telemetry: values.telemetry ? parseTelemetry(values.telemetry) : DEFAULT_BRIDGE.telemetry,
    },
  };
}

function readOptions(): CliOptions {
  try {
    return parseCliOptions();
  } catch (error) {
    return fail(`${(error as Error).message}\n\n${HELP}`);
  }
}

/** Newest modification time under a file or folder. */
function newest(target: string): number {
  if (!existsSync(target)) return 0;
  const info = statSync(target);
  if (!info.isDirectory()) return info.mtimeMs;
  return readdirSync(target).reduce(
    (max, name) => Math.max(max, newest(path.join(target, name))),
    info.mtimeMs,
  );
}

export async function buildIfNeeded(): Promise<void> {
  const output = path.join(DIST, 'index.html');
  const inputs = ['src', 'public', 'index.html', 'vite.config.ts', 'package-lock.json'];
  const source = Math.max(...inputs.map((name) => newest(path.join(ROOT, name))));
  if (existsSync(output) && statSync(output).mtimeMs >= source) return;
  console.log('Building TXSIM...');
  const { build } = await import('vite');
  await build({ root: ROOT, logLevel: 'warn' });
}

function listen(server: Server, port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE' || error.code === 'EACCES') resolve(false);
      else reject(error);
    });
    server.listen(port, LOOPBACK, () => resolve(true));
  });
}

async function isTxsim(port: number): Promise<boolean> {
  try {
    const reply = await fetch(`http://${LOOPBACK}:${port}${APP_PATH}`, {
      signal: AbortSignal.timeout(1500),
    });
    return ((await reply.json()) as { app?: string }).app === 'txsim';
  } catch {
    return false;
  }
}

export function openBrowser(url: string): void {
  const wsl = process.platform === 'linux' && /microsoft/i.test(release());
  const [command, ...args] =
    process.platform === 'win32'
      ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
      : process.platform === 'darwin'
        ? ['open', url]
        : [wsl ? 'explorer.exe' : 'xdg-open', url];
  const child = spawn(command!, args, { stdio: 'ignore', detached: true, windowsHide: true });
  child.on('error', () => console.log('Could not open a browser. Use the address above.'));
  child.unref();
}

export async function startServer(
  options: CliOptions,
  onStop?: () => Promise<void> | void,
): Promise<void> {
  if (options.help) {
    console.log(HELP);
    return;
  }

  // The literal address, because Windows can take seconds to give up on ::1.
  const url = `http://${LOOPBACK}:${options.port}/`;
  if (await isTxsim(options.port)) {
    console.log(`TXSIM is already running at ${url}`);
    if (options.open) openBrowser(url);
    return;
  }

  if (options.build) {
    await buildIfNeeded().catch((error: Error) => fail(`The build failed.\n${error.message}`));
  }
  if (!existsSync(path.join(DIST, 'index.html'))) {
    fail('There is no dist folder. Run npm run build first.');
  }

  const initial = cloneSettings(DEFAULT_SIMULATOR_SETTINGS);
  initial.udp.sitlPort = options.bridge.sitlPort;
  initial.udp.telemetry = options.bridge.telemetry
    ? `${options.bridge.telemetry.kind}:${options.bridge.telemetry.port}`
    : 'off';
  if (options.mode) initial.mode = options.mode;
  else if (options.elrs) initial.mode = 'elrs';
  if (options.distro) {
    initial.wslGazebo.distro = options.distro;
    initial.elrs.distro = options.distro;
  }
  if (options.elrs) {
    initial.elrs.modulePort = options.elrs.modulePort;
    initial.elrs.worldPort = options.elrs.worldPort;
    if (options.elrs.telemetry) initial.elrs.telemetryPort = options.elrs.telemetry.port;
  }

  let simulator: SimulatorController | null = null;
  const server = createAppServer(
    DIST,
    options.replace,
    () => simulator?.activeModule(),
    (req, res, pathname, port) => (simulator ? simulator.handleApi(req, res, pathname, port) : false),
  );
  if (!(await listen(server, options.port))) {
    fail(`Another program has port ${options.port}. Try npm start -- --port ${options.port + 1}`);
  }
  simulator = attachSimulator(server, { initial });

  console.log(`TXSIM is running at ${url}`);
  console.log(`Link mode: ${initial.mode} (switch between Direct UDP, Built-in SITL, WSL Gazebo, and ExpressLRS in the browser).`);
  console.log('Press Ctrl+C to stop.');
  if (options.open) openBrowser(url);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await simulator?.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await onStop?.();
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) {
    process.on(signal, () => void stop());
  }
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1]!)).href;
if (isMain) {
  await startServer(readOptions());
}
