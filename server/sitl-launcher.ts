import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import dgram from 'node:dgram';
import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { LOOPBACK } from './guard.ts';
import { buildIfNeeded, startServer, type CliOptions } from './index.ts';
import { isUdpPortHeld } from './udp-port.ts';

export const SITL_DEFAULTS = {
  webPort: 5719,
  rcInPort: 5561,
  telemetryPort: 15461,
  instance: 6,
  sysid: 196,
} as const;

export const TXSIM_PARM_CONTENT = 'MAV1_RC_CHAN 12\n';

const HELP = `TXSIM with isolated ArduCopter SITL

  node server/sitl-launcher.ts [options]

  --open / --no-open   open the default browser (default: open)
  --no-build           serve dist as it is
  --port N             web port, default ${SITL_DEFAULTS.webPort}
  --sitl-port N        isolated SITL RC input UDP port, default ${SITL_DEFAULTS.rcInPort}
  --telemetry-port N   isolated SITL telemetry UDP port, default ${SITL_DEFAULTS.telemetryPort}
  --help`;

export interface SitlLauncherOptions {
  open: boolean;
  build: boolean;
  help: boolean;
  webPort: number;
  rcInPort: number;
  telemetryPort: number;
  arduCopterPath: string;
  workDir: string;
}

export function defaultArduCopterPath(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.USERPROFILE || homedir();
  return path.join(base, 'Documents', 'Mission Planner', 'sitl', 'ArduCopter.exe');
}

export function defaultSitlWorkDir(env: NodeJS.ProcessEnv = process.env): string {
  const localAppData = env.LOCALAPPDATA || path.join(env.USERPROFILE || homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'TXSIM', 'sitl');
}

export function buildSitlArgs(
  opts: { instance?: number; rcInPort: number; telemetryPort: number; sysid?: number },
): string[] {
  const instance = opts.instance ?? SITL_DEFAULTS.instance;
  const sysid = opts.sysid ?? SITL_DEFAULTS.sysid;
  return [
    '-M',
    'quad',
    `-I${instance}`,
    `--serial0=udpclient:${LOOPBACK}:${opts.telemetryPort}`,
    '--serial1=none',
    '--serial2=none',
    `--rc-in-port=${opts.rcInPort}`,
    '--defaults=txsim.parm',
    `--sysid=${sysid}`,
    `--sim-address=${LOOPBACK}`,
  ];
}

function readPort(text: string | undefined, fallback: number, name: string): number {
  if (text === undefined) return fallback;
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`--${name} must be a port number, not "${text}"`);
  }
  return port;
}

export function parseLauncherOptions(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): SitlLauncherOptions {
  const { values } = parseArgs({
    args: argv,
    allowNegative: true,
    options: {
      open: { type: 'boolean', default: true },
      build: { type: 'boolean', default: true },
      port: { type: 'string' },
      'sitl-port': { type: 'string' },
      'telemetry-port': { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  return {
    open: values.open,
    build: values.build,
    help: values.help,
    webPort: readPort(values.port, SITL_DEFAULTS.webPort, 'port'),
    rcInPort: readPort(values['sitl-port'], SITL_DEFAULTS.rcInPort, 'sitl-port'),
    telemetryPort: readPort(values['telemetry-port'], SITL_DEFAULTS.telemetryPort, 'telemetry-port'),
    arduCopterPath: defaultArduCopterPath(env),
    workDir: defaultSitlWorkDir(env),
  };
}

export function isTcpPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, LOOPBACK, () => {
      server.close(() => resolve(true));
    });
  });
}

export async function isUdpPortFree(port: number): Promise<boolean> {
  if ((await isUdpPortHeld(port)) === true) return false;
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    socket.once('error', () => {
      try {
        socket.close();
      } catch {
        // Ignore already-closed socket.
      }
      resolve(false);
    });
    socket.bind({ port, address: LOOPBACK, exclusive: true }, () => {
      socket.close(() => resolve(true));
    });
  });
}

export async function findBusySitlPorts(ports: { rcInPort: number; telemetryPort: number }): Promise<string[]> {
  const [rcFree, telemetryFree] = await Promise.all([
    isUdpPortFree(ports.rcInPort),
    isUdpPortFree(ports.telemetryPort),
  ]);
  const busy: string[] = [];
  if (!rcFree) busy.push(`UDP ${ports.rcInPort} (SITL RC input)`);
  if (!telemetryFree) busy.push(`UDP ${ports.telemetryPort} (SITL MAVLink telemetry)`);
  return busy;
}

export async function findBusyPorts(ports: {
  webPort: number;
  rcInPort: number;
  telemetryPort: number;
}): Promise<string[]> {
  const [webFree, sitlBusy] = await Promise.all([
    isTcpPortFree(ports.webPort),
    findBusySitlPorts(ports),
  ]);
  const busy: string[] = [];
  if (!webFree) busy.push(`TCP ${ports.webPort} (TXSIM web server)`);
  return [...busy, ...sitlBusy];
}

export function prepareSitlWorkDir(workDir: string): string {
  mkdirSync(workDir, { recursive: true });
  const parmPath = path.join(workDir, 'txsim.parm');
  writeFileSync(parmPath, TXSIM_PARM_CONTENT, 'utf8');
  return parmPath;
}

export function killSpawnedChild(child: ChildProcess | null): void {
  const pid = child?.pid;
  if (!child || !pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill();
  } catch {
    // Ignore if already exited.
  }
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 3000,
      });
    } catch {
      // Process already exited.
    }
  }
}

async function run(): Promise<void> {
  let options: SitlLauncherOptions;
  try {
    options = parseLauncherOptions();
  } catch (error) {
    console.error(`\n${(error as Error).message}\n\n${HELP}\n`);
    process.exit(1);
  }

  if (options.help) {
    console.log(HELP);
    process.exit(0);
  }

  if (!existsSync(options.arduCopterPath)) {
    console.error(
      `\nCould not find Mission Planner ArduCopter SITL at:\n  ${options.arduCopterPath}\n\nUse "Start TXSIM.cmd" for TXSIM without SITL, or install Mission Planner SITL first.\n`,
    );
    process.exit(1);
  }

  const busy = await findBusyPorts(options);
  if (busy.length > 0) {
    console.error(
      `\nCannot start isolated SITL because required port(s) are already in use:\n  ${busy.join('\n  ')}\n\nTXSIM will not stop Mission Planner or other programs. Close the conflicting listener or use different ports.\n`,
    );
    process.exit(1);
  }

  if (options.build) {
    try {
      await buildIfNeeded();
    } catch (error) {
      console.error(`\nThe build failed.\n${(error as Error).message}\n`);
      process.exit(1);
    }
  }

  prepareSitlWorkDir(options.workDir);
  const logPath = path.join(options.workDir, 'sitl.log');
  const logFd = openSync(logPath, 'w');
  const sitlArgs = buildSitlArgs(options);

  let sitlChild: ChildProcess | null = null;
  const cleanup = () => {
    killSpawnedChild(sitlChild);
    sitlChild = null;
  };
  process.on('exit', cleanup);

  try {
    sitlChild = spawn(options.arduCopterPath, sitlArgs, {
      cwd: options.workDir,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
    });
  } finally {
    closeSync(logFd);
  }

  let sitlExitedEarly = false;
  sitlChild.once('error', (error) => {
    sitlExitedEarly = true;
    console.error(`\nFailed to start ArduCopter SITL: ${error.message}\n`);
  });
  sitlChild.once('exit', (code, signal) => {
    if (sitlChild !== null) {
      sitlExitedEarly = true;
      console.error(
        `\nIsolated ArduCopter SITL stopped unexpectedly (${signal ?? `code ${code}`}). Check ${logPath}\n`,
      );
    }
  });

  await new Promise((resolve) => setTimeout(resolve, 250));
  if (sitlExitedEarly) {
    cleanup();
    process.exit(1);
  }

  console.log(`Isolated ArduCopter SITL started (PID ${sitlChild.pid}, disarmed, sysid ${SITL_DEFAULTS.sysid}).`);
  console.log(`Working directory: ${options.workDir}`);
  console.log(`Telemetry output: UDP ${LOOPBACK}:${options.telemetryPort}`);
  console.log('No RC packets are sent until you click "Connect SITL" in the browser.');

  const serverOptions: CliOptions = {
    open: options.open,
    build: false,
    help: false,
    port: options.webPort,
    bridge: {
      sitlPort: options.rcInPort,
      telemetry: { kind: 'udp', port: options.telemetryPort },
    },
  };
  await startServer(serverOptions, cleanup);
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1]!)).href;
if (isMain) {
  await run();
}
