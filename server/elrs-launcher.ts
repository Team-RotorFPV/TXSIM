import { execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { elrsModel, elrsRadio } from '../src/firmware/profiles.ts';
import { ROOT, startServer } from './index.ts';
import { WSL_DEFAULTS, addcModel } from './wsl-launcher.ts';

export { elrsModel, elrsRadio };

export const ELRS_DEFAULTS = {
  distro: WSL_DEFAULTS.distro,
  // The browser keeps a saved radio card per port, so this layout gets its own.
  webPort: 5722,
  telemetryPort: WSL_DEFAULTS.telemetryPort,
  /** SITL's serial port for the receiver, opened by ADDC's sim/pi.sh. */
  receiverPort: 5776,
  modulePort: 5790,
  usbPort: 5791,
  worldPort: 5792,
} as const;
const DEFAULTS = ELRS_DEFAULTS;

const HELP = `TXSIM with a simulated ExpressLRS link to the ADDC Gazebo simulation

  node server/elrs-launcher.ts [options]

  --open / --no-open   open the default browser (default: open)
  --no-build           serve dist as it is
  --distro NAME        WSL distribution, default ${DEFAULTS.distro}
  --port N             web port, default ${DEFAULTS.webPort}
  --help

Start the simulator first, in WSL: bash sim/pi.sh
The first start downloads and builds the ExpressLRS firmware, which takes a few minutes.`;

/** TCP ports with a listener, from the contents of /proc/net/tcp and tcp6. */
export function listeningPorts(proc: string): Set<number> {
  const found = new Set<number>();
  for (const line of proc.split('\n')) {
    const match = /^\s*\d+: [0-9A-F]+:([0-9A-F]{4}) [0-9A-F]+:[0-9A-F]{4} 0A /.exec(line);
    if (match) found.add(parseInt(match[1]!, 16));
  }
  return found;
}

export function wslExec(distro: string, ...args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('wsl.exe', ['-d', distro, '--exec', ...args], { windowsHide: true, timeout: 20_000 }, (error, stdout) =>
      error ? reject(new Error(`Could not reach WSL (${distro}).`)) : resolve(stdout),
    );
  });
}
const wsl = wslExec;

async function run(): Promise<void> {
  const { values } = parseArgs({
    allowNegative: true,
    options: {
      open: { type: 'boolean', default: true },
      build: { type: 'boolean', default: true },
      distro: { type: 'string', default: DEFAULTS.distro },
      port: { type: 'string', default: String(DEFAULTS.webPort) },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(HELP);
    return;
  }
  const { receiverPort, modulePort, usbPort, worldPort, telemetryPort } = DEFAULTS;
  const state = await wsl(values.distro, 'sh', '-c', 'cat /proc/net/tcp /proc/net/tcp6; echo; echo "mode=$(cat ~/addc-sim/elrs-mode)"');
  const listening = listeningPorts(state);
  if (!listening.has(receiverPort)) {
    throw new Error(
      `No SITL with an ExpressLRS receiver port (TCP ${receiverPort}) is running in WSL.\nStart the simulator first: bash sim/pi.sh`,
    );
  }
  if (listening.has(modulePort)) throw new Error('An ExpressLRS module is already running. Close the other TXSIM window first.');
  const mode = /^mode=crsf$/m.test(state) ? 'crsf' : 'mavlink';

  const script = (await wsl(values.distro, 'wslpath', '-a', path.join(ROOT, 'elrs', 'run.sh').replaceAll('\\', '/'))).trim();
  // run.sh stops when its input closes, so nothing is left behind however this ends.
  const module = spawn('wsl.exe', ['-d', values.distro, '--exec', 'env', `ELRS_LINK=${mode}`, 'ELRS_WATCH=1', 'bash', script], {
    stdio: ['pipe', 'inherit', 'inherit'],
    windowsHide: true,
  });
  module.on('exit', (code) => {
    if (code !== null) console.error(`The ExpressLRS simulation stopped (code ${code}). Start TXSIM again to restart it.`);
  });

  console.log(`ExpressLRS ${mode === 'mavlink' ? 'in MAVLink mode' : 'in CRSF mode'}`);
  if (mode === 'mavlink') console.log(`Mission Planner over the radio link: TCP 127.0.0.1, port ${usbPort}`);
  console.log('SF up = KILL, down = motors allowed   SA = mode (up POSHOLD, middle LOITER, down LAND)   SD = start');
  const defaults = path.join(ROOT, 'public/firmware/defaults');
  await startServer(
    {
      open: values.open,
      build: values.build,
      help: false,
      port: Number(values.port),
      bridge: { sitlPort: 0, telemetry: null },
      elrs: { modulePort, worldPort, telemetry: { kind: 'tcp', port: telemetryPort } },
      replace: {
        '/firmware/defaults/MODELS/model1.yml': elrsModel(await readFile(path.join(defaults, 'MODELS/model1.yml'), 'utf8')),
        '/firmware/defaults/RADIO/radio.yml': elrsRadio(await readFile(path.join(defaults, 'RADIO/radio.yml'), 'utf8')),
      },
    },
    () => void module.stdin.end(),
  );
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1]!)).href;
if (isMain) {
  await run().catch((error: Error) => {
    console.error(`\n${error.message}\n`);
    process.exit(1);
  });
}
