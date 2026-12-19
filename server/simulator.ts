import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, openSync } from 'node:fs';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { ELRS_PATH } from '../src/app/elrs-protocol.ts';
import {
  DEFAULT_SIMULATOR_SETTINGS,
  SIMULATOR_CONFIG_PATH,
  SIMULATOR_RETRY_PATH,
  SIMULATOR_STATE_PATH,
  SIMULATOR_STOP_PATH,
  cloneSettings,
  type BackendState,
  type ElrsLinkProtocol,
  type LinkMode,
  type RadioProfile,
  type SimulatorSettings,
  type SimulatorState,
} from '../src/app/simulator-config.ts';
import { SITL_PATH } from '../src/app/sitl-protocol.ts';
import { attachBridge, type BridgeHandle } from './bridge.ts';
import { listeningPorts, wslExec } from './elrs-launcher.ts';
import { attachElrs, type ElrsHandle } from './elrs-link.ts';
import { LOOPBACK, checkSameOrigin } from './guard.ts';
import {
  SITL_DEFAULTS,
  buildSitlArgs,
  defaultArduCopterPath,
  defaultSitlWorkDir,
  findBusySitlPorts,
  killSpawnedChild,
  prepareSitlWorkDir,
} from './sitl-launcher.ts';
import { parseTelemetry } from './telemetry.ts';
import { findSitl, relayRc } from './wsl-launcher.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BODY_BYTES = 16 * 1024;
const DISTRO_RE = /^[A-Za-z0-9._-]+$/;

const LINK_MODES: readonly LinkMode[] = ['udp', 'local-sitl', 'wsl-gazebo', 'elrs'];
const RADIO_PROFILES: readonly RadioProfile[] = ['auto', 'txsim', 'addc', 'elrs'];
const ELRS_PROTOCOLS: readonly ElrsLinkProtocol[] = ['auto', 'mavlink', 'crsf'];

export interface SimulatorOps {
  arduCopterExists?: (exePath: string) => boolean;
  arduCopterPath?: () => string;
  sitlWorkDir?: () => string;
  findBusySitlPorts?: typeof findBusySitlPorts;
  spawnLocalSitl?: (exePath: string, args: string[], workDir: string, logPath: string) => ChildProcess;
  findWslSitl?: typeof findSitl;
  relayRc?: typeof relayRc;
  wslExec?: typeof wslExec;
  spawnElrs?: (distro: string, env: Record<string, string>, scriptPath: string) => ChildProcess;
}

export interface SimulatorOptions {
  initial?: SimulatorSettings;
  shareUpgrades?: boolean;
  registerUpgrades?: boolean;
  ops?: SimulatorOps;
}

export interface SimulatorController {
  getState(): SimulatorState;
  activeModule(): 'elrs' | undefined;
  setSettings(next: SimulatorSettings): Promise<SimulatorState>;
  retry(): Promise<SimulatorState>;
  stopBackend(): Promise<SimulatorState>;
  handleApi(req: IncomingMessage, res: ServerResponse, pathname: string, port: number): Promise<boolean>;
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
  close(): Promise<void>;
}

function asPort(value: unknown, label: string): number {
  const port = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${label} must be a port number between 1 and 65535.`);
  }
  return port;
}

function asDistro(value: unknown): string {
  if (typeof value !== 'string') throw new Error('WSL distro must be a string.');
  const trimmed = value.trim();
  if (!trimmed || !DISTRO_RE.test(trimmed)) {
    throw new Error('WSL distro name may only contain letters, numbers, ".", "_" and "-".');
  }
  return trimmed;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

export function validateSettings(raw: unknown): SimulatorSettings {
  const root = asRecord(raw, 'Settings');
  const base = cloneSettings(DEFAULT_SIMULATOR_SETTINGS);

  const mode = root.mode ?? base.mode;
  if (typeof mode !== 'string' || !LINK_MODES.includes(mode as LinkMode)) {
    throw new Error(`Invalid link mode "${String(mode)}".`);
  }
  const profile = root.profile ?? base.profile;
  if (typeof profile !== 'string' || !RADIO_PROFILES.includes(profile as RadioProfile)) {
    throw new Error(`Invalid radio profile "${String(profile)}".`);
  }

  const udpRaw = root.udp !== undefined ? asRecord(root.udp, 'udp') : {};
  const telemetry = typeof udpRaw.telemetry === 'string' ? udpRaw.telemetry.trim() : base.udp.telemetry;
  parseTelemetry(telemetry);

  const localRaw = root.localSitl !== undefined ? asRecord(root.localSitl, 'localSitl') : {};
  const wslRaw = root.wslGazebo !== undefined ? asRecord(root.wslGazebo, 'wslGazebo') : {};
  const elrsRaw = root.elrs !== undefined ? asRecord(root.elrs, 'elrs') : {};

  const elrsLink = elrsRaw.link ?? base.elrs.link;
  if (typeof elrsLink !== 'string' || !ELRS_PROTOCOLS.includes(elrsLink as ElrsLinkProtocol)) {
    throw new Error(`Invalid ExpressLRS link protocol "${String(elrsLink)}".`);
  }

  return {
    mode: mode as LinkMode,
    profile: profile as RadioProfile,
    udp: {
      sitlPort: asPort(udpRaw.sitlPort ?? base.udp.sitlPort, 'Direct SITL RC port'),
      telemetry,
    },
    localSitl: {
      sitlPort: asPort(localRaw.sitlPort ?? base.localSitl.sitlPort, 'Local SITL RC port'),
      telemetryPort: asPort(localRaw.telemetryPort ?? base.localSitl.telemetryPort, 'Local SITL telemetry port'),
    },
    wslGazebo: {
      distro: asDistro(wslRaw.distro ?? base.wslGazebo.distro),
      sitlPort: asPort(wslRaw.sitlPort ?? base.wslGazebo.sitlPort, 'WSL Gazebo RC port'),
      telemetryPort: asPort(wslRaw.telemetryPort ?? base.wslGazebo.telemetryPort, 'WSL Gazebo telemetry port'),
    },
    elrs: {
      distro: asDistro(elrsRaw.distro ?? base.elrs.distro),
      link: elrsLink as ElrsLinkProtocol,
      receiverPort: asPort(elrsRaw.receiverPort ?? base.elrs.receiverPort, 'ELRS receiver port'),
      telemetryPort: asPort(elrsRaw.telemetryPort ?? base.elrs.telemetryPort, 'ELRS telemetry port'),
      modulePort: asPort(elrsRaw.modulePort ?? base.elrs.modulePort, 'ELRS module port'),
      usbPort: asPort(elrsRaw.usbPort ?? base.elrs.usbPort, 'ELRS USB port'),
      worldPort: asPort(elrsRaw.worldPort ?? base.elrs.worldPort, 'ELRS world port'),
    },
  };
}

function defaultSpawnLocalSitl(exePath: string, args: string[], workDir: string, logPath: string): ChildProcess {
  const logFd = openSync(logPath, 'w');
  try {
    return spawn(exePath, args, {
      cwd: workDir,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
    });
  } finally {
    closeSync(logFd);
  }
}

function defaultSpawnElrs(distro: string, env: Record<string, string>, scriptPath: string): ChildProcess {
  const pairs = Object.entries(env).map(([k, v]) => `${k}=${v}`);
  return spawn('wsl.exe', ['-d', distro, '--exec', 'env', ...pairs, 'bash', scriptPath], {
    stdio: ['pipe', 'inherit', 'inherit'],
    windowsHide: true,
  });
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) {
        reject(new Error('Request body is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('Request body must be valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function refuseUpgrade(socket: Duplex, status: string): void {
  socket.on('error', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export function attachSimulator(server: Server, options: SimulatorOptions = {}): SimulatorController {
  const ops: Required<SimulatorOps> = {
    arduCopterExists: options.ops?.arduCopterExists ?? existsSync,
    arduCopterPath: options.ops?.arduCopterPath ?? (() => defaultArduCopterPath()),
    sitlWorkDir: options.ops?.sitlWorkDir ?? (() => defaultSitlWorkDir()),
    findBusySitlPorts: options.ops?.findBusySitlPorts ?? findBusySitlPorts,
    spawnLocalSitl: options.ops?.spawnLocalSitl ?? defaultSpawnLocalSitl,
    findWslSitl: options.ops?.findWslSitl ?? findSitl,
    relayRc: options.ops?.relayRc ?? relayRc,
    wslExec: options.ops?.wslExec ?? wslExec,
    spawnElrs: options.ops?.spawnElrs ?? defaultSpawnElrs,
  };

  let settings = cloneSettings(options.initial ?? DEFAULT_SIMULATOR_SETTINGS);
  let backend: BackendState = {
    phase: 'ready',
    message: null,
    detail: null,
    processRunning: false,
    elrsLink: null,
    usbPort: null,
    wslAddress: null,
  };

  let bridge: BridgeHandle | null = null;
  let elrs: ElrsHandle | null = null;
  let stopRelay: (() => Promise<void>) | null = null;
  let sitlChild: ChildProcess | null = null;
  let elrsChild: ChildProcess | null = null;
  let generation = 0;
  let closed = false;
  let queue: Promise<void> = Promise.resolve();

  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.catch(() => {}).then(fn);
    queue = run.then(
      () => {},
      () => {},
    );
    return run;
  };

  const teardown = async () => {
    generation++;
    const activeBridge = bridge;
    const activeElrs = elrs;
    const relay = stopRelay;
    const sitl = sitlChild;
    const elrsProc = elrsChild;

    bridge = null;
    elrs = null;
    stopRelay = null;
    sitlChild = null;
    elrsChild = null;

    if (activeBridge) await activeBridge.close();
    if (activeElrs) await activeElrs.close();
    if (relay) await relay();
    if (sitl) killSpawnedChild(sitl);
    if (elrsProc) {
      try {
        elrsProc.stdin?.end();
      } catch {
        // Ignore if already closed.
      }
      if (elrsProc.exitCode === null && elrsProc.signalCode === null) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            killSpawnedChild(elrsProc);
            resolve();
          }, 1500);
          elrsProc.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    }
  };

  const applyMode = async (next: SimulatorSettings): Promise<void> => {
    if (closed) return;
    await teardown();
    if (closed) return;

    settings = cloneSettings(next);
    const myGen = generation;

    if (next.mode === 'udp') {
      const telemetry = parseTelemetry(next.udp.telemetry);
      bridge = attachBridge(server, {
        sitlPort: next.udp.sitlPort,
        telemetry,
        autoRegister: false,
        shareUpgrades: true,
      });
      backend = {
        phase: 'ready',
        message: 'Direct UDP SITL ready',
        detail: `Sends RC to UDP ${LOOPBACK}:${next.udp.sitlPort} when connected.`,
        processRunning: false,
        elrsLink: null,
        usbPort: null,
        wslAddress: null,
      };
      return;
    }

    if (next.mode === 'local-sitl') {
      const exePath = ops.arduCopterPath();
      if (!ops.arduCopterExists(exePath)) {
        backend = {
          phase: 'error',
          message: 'ArduCopter SITL not found',
          detail: `Could not find Mission Planner ArduCopter.exe at ${exePath}. Install Mission Planner SITL or switch to Direct UDP SITL.`,
          processRunning: false,
          elrsLink: null,
          usbPort: null,
          wslAddress: null,
        };
        return;
      }

      const busy = await ops.findBusySitlPorts({
        rcInPort: next.localSitl.sitlPort,
        telemetryPort: next.localSitl.telemetryPort,
      });
      if (myGen !== generation || closed) return;
      if (busy.length > 0) {
        backend = {
          phase: 'error',
          message: 'SITL ports are busy',
          detail: `Cannot start ArduCopter SITL because ${busy.join(' and ')} ${busy.length === 1 ? 'is' : 'are'} already in use.`,
          processRunning: false,
          elrsLink: null,
          usbPort: null,
          wslAddress: null,
        };
        return;
      }

      const workDir = ops.sitlWorkDir();
      prepareSitlWorkDir(workDir);
      const logPath = path.join(workDir, 'sitl.log');
      const args = buildSitlArgs({
        rcInPort: next.localSitl.sitlPort,
        telemetryPort: next.localSitl.telemetryPort,
      });

      let child: ChildProcess;
      try {
        child = ops.spawnLocalSitl(exePath, args, workDir, logPath);
      } catch (error) {
        backend = {
          phase: 'error',
          message: 'Could not start ArduCopter SITL',
          detail: error instanceof Error ? error.message : String(error),
          processRunning: false,
          elrsLink: null,
          usbPort: null,
          wslAddress: null,
        };
        return;
      }

      sitlChild = child;
      let exitedEarly: string | null = null;
      child.once('error', (error) => {
        exitedEarly = error.message;
        if (myGen === generation && sitlChild === child) {
          sitlChild = null;
          backend = {
            phase: 'error',
            message: 'ArduCopter SITL failed',
            detail: error.message,
            processRunning: false,
            elrsLink: null,
            usbPort: null,
            wslAddress: null,
          };
        }
      });
      child.once('exit', (code, signal) => {
        const reason = signal ? `signal ${signal}` : `code ${code}`;
        exitedEarly = reason;
        if (myGen === generation && sitlChild === child) {
          sitlChild = null;
          backend = {
            phase: 'error',
            message: 'ArduCopter SITL stopped',
            detail: `ArduCopter exited unexpectedly (${reason}). Check ${logPath}`,
            processRunning: false,
            elrsLink: null,
            usbPort: null,
            wslAddress: null,
          };
        }
      });

      await new Promise((resolve) => setTimeout(resolve, 250));
      if (myGen !== generation || closed) {
        killSpawnedChild(child);
        return;
      }
      if (exitedEarly !== null || child.exitCode !== null || child.signalCode !== null) {
        sitlChild = null;
        backend = {
          phase: 'error',
          message: 'ArduCopter SITL stopped early',
          detail: `Check ${logPath}`,
          processRunning: false,
          elrsLink: null,
          usbPort: null,
          wslAddress: null,
        };
        return;
      }

      bridge = attachBridge(server, {
        sitlPort: next.localSitl.sitlPort,
        telemetry: { kind: 'udp', port: next.localSitl.telemetryPort },
        autoRegister: false,
        shareUpgrades: true,
      });
      backend = {
        phase: 'ready',
        message: 'ArduCopter SITL running',
        detail: `Isolated ArduCopter (PID ${child.pid ?? '?'}, disarmed, sysid ${SITL_DEFAULTS.sysid}) on UDP ${next.localSitl.sitlPort}.`,
        processRunning: true,
        elrsLink: null,
        usbPort: null,
        wslAddress: null,
      };
      return;
    }

    if (next.mode === 'wsl-gazebo') {
      let sitl: { address: string; running: boolean };
      try {
        sitl = await ops.findWslSitl(next.wslGazebo.distro, next.wslGazebo.sitlPort);
      } catch (error) {
        if (myGen !== generation || closed) return;
        backend = {
          phase: 'error',
          message: 'Could not reach WSL',
          detail: `${error instanceof Error ? error.message : String(error)} Start WSL and the Gazebo simulation, then click Retry.`,
          processRunning: false,
          elrsLink: null,
          usbPort: null,
          wslAddress: null,
        };
        return;
      }
      if (myGen !== generation || closed) return;

      if (!sitl.running) {
        backend = {
          phase: 'error',
          message: 'WSL Gazebo SITL not running',
          detail: `No SITL is listening for RC on UDP ${next.wslGazebo.sitlPort} in WSL (${next.wslGazebo.distro}). Start it (e.g. bash sim/pi.sh), then click Retry.`,
          processRunning: false,
          elrsLink: null,
          usbPort: null,
          wslAddress: sitl.address,
        };
        return;
      }

      try {
        stopRelay = await ops.relayRc(next.wslGazebo.sitlPort, sitl.address);
      } catch (error) {
        if (myGen !== generation || closed) return;
        backend = {
          phase: 'error',
          message: 'Could not open RC relay',
          detail: error instanceof Error ? error.message : String(error),
          processRunning: false,
          elrsLink: null,
          usbPort: null,
          wslAddress: sitl.address,
        };
        return;
      }
      if (myGen !== generation || closed) {
        await stopRelay?.();
        stopRelay = null;
        return;
      }

      bridge = attachBridge(server, {
        sitlPort: next.wslGazebo.sitlPort,
        telemetry: { kind: 'tcp', port: next.wslGazebo.telemetryPort },
        autoRegister: false,
        shareUpgrades: true,
      });
      backend = {
        phase: 'ready',
        message: 'WSL Gazebo relay active',
        detail: `Relaying RC to WSL ${sitl.address}:${next.wslGazebo.sitlPort}, telemetry TCP ${next.wslGazebo.telemetryPort}.`,
        processRunning: true,
        elrsLink: null,
        usbPort: null,
        wslAddress: sitl.address,
      };
      return;
    }

    // next.mode === 'elrs'
    let wslState = '';
    try {
      wslState = await ops.wslExec(
        next.elrs.distro,
        'sh',
        '-c',
        'cat /proc/net/tcp /proc/net/tcp6; echo; echo "mode=$(cat ~/addc-sim/elrs-mode 2>/dev/null || true)"',
      );
    } catch (error) {
      if (myGen !== generation || closed) return;
      backend = {
        phase: 'error',
        message: 'Could not reach WSL',
        detail: `${error instanceof Error ? error.message : String(error)} Start WSL and SITL, then click Retry.`,
        processRunning: false,
        elrsLink: null,
        usbPort: null,
        wslAddress: null,
      };
      return;
    }
    if (myGen !== generation || closed) return;

    const listening = listeningPorts(wslState);
    if (!listening.has(next.elrs.receiverPort)) {
      backend = {
        phase: 'error',
        message: 'No ExpressLRS receiver in WSL',
        detail: `No SITL with an ExpressLRS receiver port (TCP ${next.elrs.receiverPort}) is running in WSL (${next.elrs.distro}). Start it (e.g. ELRS=mavlink bash sim/pi.sh), then click Retry.`,
        processRunning: false,
        elrsLink: null,
        usbPort: null,
        wslAddress: null,
      };
      return;
    }
    if (listening.has(next.elrs.modulePort)) {
      backend = {
        phase: 'error',
        message: 'ExpressLRS module port is busy',
        detail: `TCP ${next.elrs.modulePort} is already open in WSL (${next.elrs.distro}). Close any other ExpressLRS simulation first.`,
        processRunning: false,
        elrsLink: null,
        usbPort: null,
        wslAddress: null,
      };
      return;
    }

    const activeElrsLink: 'mavlink' | 'crsf' =
      next.elrs.link !== 'auto' ? next.elrs.link : /^mode=crsf$/m.test(wslState) ? 'crsf' : 'mavlink';

    let scriptPath: string;
    try {
      scriptPath = (
        await ops.wslExec(next.elrs.distro, 'wslpath', '-a', path.join(ROOT, 'elrs', 'run.sh').replaceAll('\\', '/'))
      ).trim();
    } catch (error) {
      if (myGen !== generation || closed) return;
      backend = {
        phase: 'error',
        message: 'Could not locate elrs/run.sh in WSL',
        detail: error instanceof Error ? error.message : String(error),
        processRunning: false,
        elrsLink: null,
        usbPort: null,
        wslAddress: null,
      };
      return;
    }
    if (myGen !== generation || closed) return;

    const child = ops.spawnElrs(
      next.elrs.distro,
      {
        ELRS_LINK: activeElrsLink,
        ELRS_WATCH: '1',
        ELRS_FC: `127.0.0.1:${next.elrs.receiverPort}`,
        ELRS_HANDSET: `listen:${next.elrs.modulePort}`,
        ELRS_USB: `listen:${next.elrs.usbPort}`,
        ELRS_WORLD: `listen:${next.elrs.worldPort}`,
      },
      scriptPath,
    );
    elrsChild = child;
    child.once('exit', (code) => {
      if (myGen === generation && elrsChild === child) {
        elrsChild = null;
        backend = {
          phase: 'error',
          message: 'ExpressLRS simulation stopped',
          detail: `The ExpressLRS simulation exited (code ${code ?? '?'}). Click Retry to start it again.`,
          processRunning: false,
          elrsLink: activeElrsLink,
          usbPort: activeElrsLink === 'mavlink' ? next.elrs.usbPort : null,
          wslAddress: null,
        };
      }
    });

    elrs = attachElrs(server, {
      modulePort: next.elrs.modulePort,
      worldPort: next.elrs.worldPort,
      telemetry: { kind: 'tcp', port: next.elrs.telemetryPort },
      autoRegister: false,
      shareUpgrades: true,
    });
    backend = {
      phase: 'ready',
      message: `ExpressLRS (${activeElrsLink.toUpperCase()}) active`,
      detail:
        activeElrsLink === 'mavlink'
          ? `Simulated 2.4 GHz link to TCP ${next.elrs.receiverPort}. Mission Planner: TCP ${LOOPBACK}:${next.elrs.usbPort}.`
          : `Simulated 2.4 GHz CRSF link to TCP ${next.elrs.receiverPort}.`,
      processRunning: true,
      elrsLink: activeElrsLink,
      usbPort: activeElrsLink === 'mavlink' ? next.elrs.usbPort : null,
      wslAddress: null,
    };
  };

  // Initialize synchronously for 'udp', or enqueue for other initial modes.
  if (settings.mode === 'udp') {
    const telemetry = parseTelemetry(settings.udp.telemetry);
    bridge = attachBridge(server, {
      sitlPort: settings.udp.sitlPort,
      telemetry,
      autoRegister: false,
      shareUpgrades: true,
    });
    backend = {
      phase: 'ready',
      message: 'Direct UDP SITL ready',
      detail: `Sends RC to UDP ${LOOPBACK}:${settings.udp.sitlPort} when connected.`,
      processRunning: false,
      elrsLink: null,
      usbPort: null,
      wslAddress: null,
    };
  } else {
    void enqueue(() => applyMode(settings));
  }

  const getState = (): SimulatorState => ({
    settings: cloneSettings(settings),
    backend: { ...backend },
    configurable: true,
  });

  const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pathname = (req.url ?? '').split('?')[0];
    if (pathname === SITL_PATH) {
      if (bridge) bridge.handleUpgrade(req, socket, head);
      else refuseUpgrade(socket, '409 Conflict');
      return;
    }
    if (pathname === ELRS_PATH) {
      if (elrs) elrs.handleUpgrade(req, socket, head);
      else refuseUpgrade(socket, '409 Conflict');
      return;
    }
    if (!options.shareUpgrades) refuseUpgrade(socket, '404 Not Found');
  };

  if (options.registerUpgrades !== false) server.on('upgrade', handleUpgrade);

  const handleApi = async (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    port: number,
  ): Promise<boolean> => {
    if (pathname === SIMULATOR_STATE_PATH) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: 'Method not allowed.' });
        return true;
      }
      sendJson(res, 200, getState());
      return true;
    }

    if (
      pathname !== SIMULATOR_CONFIG_PATH &&
      pathname !== SIMULATOR_RETRY_PATH &&
      pathname !== SIMULATOR_STOP_PATH
    ) {
      return false;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed.' });
      return true;
    }
    const originError = checkSameOrigin(req, port);
    if (originError) {
      sendJson(res, 403, { error: `Forbidden: ${originError}.` });
      return true;
    }

    if (pathname === SIMULATOR_CONFIG_PATH) {
      let validated: SimulatorSettings;
      try {
        validated = validateSettings(await readJsonBody(req));
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        return true;
      }
      const nextState = await enqueue(async () => {
        await applyMode(validated);
        return getState();
      });
      sendJson(res, 200, nextState);
      return true;
    }

    if (pathname === SIMULATOR_RETRY_PATH) {
      const nextState = await enqueue(async () => {
        await applyMode(settings);
        return getState();
      });
      sendJson(res, 200, nextState);
      return true;
    }

    // SIMULATOR_STOP_PATH
    const nextState = await enqueue(async () => {
      await teardown();
      backend = {
        phase: 'error',
        message: 'Stopped',
        detail: 'Click Retry to start this mode again, or choose another mode.',
        processRunning: false,
        elrsLink: null,
        usbPort: null,
        wslAddress: null,
      };
      return getState();
    });
    sendJson(res, 200, nextState);
    return true;
  };

  return {
    getState,
    activeModule: () => (settings.mode === 'elrs' ? 'elrs' : undefined),
    setSettings: (next) =>
      enqueue(async () => {
        const validated = validateSettings(next);
        await applyMode(validated);
        return getState();
      }),
    retry: () =>
      enqueue(async () => {
        await applyMode(settings);
        return getState();
      }),
    stopBackend: () =>
      enqueue(async () => {
        await teardown();
        backend = {
          phase: 'error',
          message: 'Stopped',
          detail: 'Click Retry to start this mode again, or choose another mode.',
          processRunning: false,
          elrsLink: null,
          usbPort: null,
          wslAddress: null,
        };
        return getState();
      }),
    handleApi,
    handleUpgrade,
    close: async () => {
      closed = true;
      if (options.registerUpgrades !== false) server.off('upgrade', handleUpgrade);
      await enqueue(() => teardown());
    },
  };
}
