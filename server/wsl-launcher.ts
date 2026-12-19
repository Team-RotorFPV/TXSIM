import { execFile } from 'node:child_process';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ADDC_SWITCHES, addcModel } from '../src/firmware/profiles.ts';
import { LOOPBACK } from './guard.ts';
import { ROOT, startServer } from './index.ts';
import { procHasPort } from './udp-port.ts';

export { ADDC_SWITCHES, addcModel };

/** What ADDC's sim/pi.sh uses: SITL instance 15 and its spare telemetry port. */
export const WSL_DEFAULTS = {
  distro: 'Ubuntu',
  // The browser keeps a saved radio card per port, so a new switch layout needs a new port.
  webPort: 5721,
  rcPort: 5501 + 10 * 15,
  telemetryPort: 5775,
} as const;

const HELP = `TXSIM for the ADDC Gazebo simulation, whose ArduCopter runs inside WSL

  node server/wsl-launcher.ts [options]

  --open / --no-open   open the default browser (default: open)
  --no-build           serve dist as it is
  --distro NAME        WSL distribution, default ${WSL_DEFAULTS.distro}
  --port N             web port, default ${WSL_DEFAULTS.webPort}
  --help

Start the simulator first, in WSL: bash sim/pi.sh`;

/** WSL's address on this computer, and whether something there is listening for RC. */
export function findSitl(distro: string, rcPort: number): Promise<{ address: string; running: boolean }> {
  return new Promise((resolve, reject) => {
    const args = ['-d', distro, '--exec', 'sh', '-c', 'hostname -I; cat /proc/net/udp'];
    execFile('wsl.exe', args, { windowsHide: true, timeout: 20_000 }, (error, stdout) => {
      const address = stdout.trim().split(/\s+/)[0] ?? '';
      if (error || !isIPv4(address)) reject(new Error(`Could not reach WSL (${distro}).`));
      else resolve({ address, running: procHasPort(stdout, rcPort) });
    });
  });
}

/**
 * Passes RC frames on from loopback to WSL. Windows forwards loopback TCP into
 * WSL but not UDP, so the bridge keeps sending to 127.0.0.1 and this carries on.
 */
export async function relayRc(port: number, address: string, targetPort = port): Promise<() => Promise<void>> {
  const input = dgram.createSocket('udp4');
  const output = dgram.createSocket('udp4');
  // SITL may not be up yet, or may have just stopped.
  output.on('error', () => {});
  input.on('message', (frame) => output.send(frame, targetPort, address, () => {}));
  input.bind({ port, address: LOOPBACK, exclusive: true });
  await once(input, 'listening');
  return async () => {
    // The bridge's closing neutral frames may still be on their way through.
    await new Promise((resolve) => setTimeout(resolve, 100));
    input.close();
    output.close();
  };
}

async function run(): Promise<void> {
  const { values } = parseArgs({
    allowNegative: true,
    options: {
      open: { type: 'boolean', default: true },
      build: { type: 'boolean', default: true },
      distro: { type: 'string', default: WSL_DEFAULTS.distro },
      port: { type: 'string', default: String(WSL_DEFAULTS.webPort) },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(HELP);
    return;
  }
  const { rcPort, telemetryPort } = WSL_DEFAULTS;
  const sitl = await findSitl(values.distro, rcPort);
  if (!sitl.running) {
    throw new Error(`No SITL is listening for RC on UDP ${rcPort} in WSL.\nStart the simulator first: bash sim/pi.sh`);
  }
  const model = await readFile(path.join(ROOT, 'public/firmware/defaults/MODELS/model1.yml'), 'utf8');
  const stopRelay = await relayRc(rcPort, sitl.address);
  console.log(`RC goes on to the Gazebo SITL in WSL at ${sitl.address}:${rcPort}`);
  console.log('SF up = KILL, down = motors allowed   SA = mode (up POSHOLD, middle LOITER, down LAND)   SD = start');
  await startServer(
    {
      open: values.open,
      build: values.build,
      help: false,
      port: Number(values.port),
      bridge: { sitlPort: rcPort, telemetry: { kind: 'tcp', port: telemetryPort } },
      replace: { '/firmware/defaults/MODELS/model1.yml': addcModel(model) },
    },
    stopRelay,
  );
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1]!)).href;
if (isMain) {
  await run().catch((error: Error) => {
    console.error(`\n${error.message}\n`);
    process.exit(1);
  });
}
