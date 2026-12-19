import type { PowerFirmwareOptions, Firmware } from '../app/power.ts';
import type { ResolvedProfile } from '../app/simulator-config.ts';
import type { RadioEvent } from '../types.ts';
import { AudioPlayer } from './audio.ts';
import { LcdCanvas } from './lcd.ts';
import { eraseSd } from './persist.ts';
import { PROFILE_DBS } from './profiles.ts';
import {
  MAILBOX_BYTES,
  type HostMessage,
  type Manifest,
  type SdMessage,
  type ThreadMessage,
  type ThreadSetup,
  type ToHost,
  type ToSd,
  type ToThread,
} from './protocol.ts';
import {
  ANALOG_SLOTS,
  AXIS_INDEX,
  PressScheduler,
  SIX_POS_ANALOG_INDEX,
  axisToAdc,
  initAnalogs,
  mapEventToHardware,
  mapKeyOrTrim,
  sixToAdc,
} from './tx16s.ts';
import { parseMemoryImport } from './wasi.ts';

const INITIAL_THREAD_POOL = 6;
const BOOT_TIMEOUT_MS = 15_000;
const STOP_TIMEOUT_MS = 5000;
const FLUSH_TIMEOUT_MS = 5000;

interface ThreadSlot {
  worker: Worker;
  busy: boolean;
}

let closing: Promise<void> = Promise.resolve();

async function awaitPreviousShutdown(): Promise<void> {
  const pending = closing;
  try {
    await pending;
  } catch (error) {
    if (closing === pending) closing = Promise.resolve();
    throw error;
  }
}

export async function resetProfileSd(profile: ResolvedProfile): Promise<void> {
  await awaitPreviousShutdown();
  if (typeof indexedDB !== 'undefined') await eraseSd(PROFILE_DBS[profile]);
}

export async function startFirmware(
  lcd: HTMLCanvasElement,
  onChannels: (us: number[]) => void,
  onModule: (bytes: Uint8Array<ArrayBuffer>) => void = () => {},
  options: PowerFirmwareOptions = {},
): Promise<Firmware> {
  if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
    throw new Error('EdgeTX firmware requires cross-origin isolation (COOP/COEP) for SharedArrayBuffer.');
  }

  await awaitPreviousShutdown();

  const trace = new URLSearchParams(location.search).has('trace');
  const base = new URL('/firmware/', location.href).href;

  const manifestRes = await fetch(`${base}manifest.json`);
  if (!manifestRes.ok) {
    throw new Error(`Could not load firmware manifest (${manifestRes.status}).`);
  }
  const manifest = (await manifestRes.json()) as Manifest;

  const wasmRes = await fetch(`${base}${manifest.module}`);
  if (!wasmRes.ok) {
    throw new Error(`Could not load firmware module ${manifest.module} (${wasmRes.status}).`);
  }
  const wasmBytes = new Uint8Array(await wasmRes.arrayBuffer());
  const { initial, maximum } = parseMemoryImport(wasmBytes);
  const module = await WebAssembly.compile(wasmBytes);

  const memory = new WebAssembly.Memory({ initial, maximum, shared: true });
  const analogsBuffer = new SharedArrayBuffer(ANALOG_SLOTS * 4);
  const analogs = initAnalogs(analogsBuffer);
  const threadIds = new SharedArrayBuffer(4);
  new Int32Array(threadIds)[0] = 1;

  const renderer = new LcdCanvas(lcd);
  const audio = new AudioPlayer();

  const sdWorker = new Worker(new URL('./sd-worker.ts', import.meta.url), { type: 'module' });
  const hostWorker = new Worker(new URL('./host-worker.ts', import.meta.url), { type: 'module' });
  const threadPool: ThreadSlot[] = [];

  let destroyed = false;
  let running = false;
  let bootTimer: ReturnType<typeof setTimeout> | null = null;
  let touchUpTimer: ReturnType<typeof setTimeout> | null = null;

  const clearBootTimer = () => {
    if (bootTimer !== null) {
      clearTimeout(bootTimer);
      bootTimer = null;
    }
  };

  const clearTouchTimer = () => {
    if (touchUpTimer !== null) {
      clearTimeout(touchUpTimer);
      touchUpTimer = null;
    }
  };

  const presses = new PressScheduler((id, down) => {
    if (destroyed) return;
    const hw = mapKeyOrTrim(id, down);
    if (hw) hostWorker.postMessage({ type: 'input', event: hw } satisfies ToHost);
  });

  const terminateAll = () => {
    hostWorker.terminate();
    for (const slot of threadPool) slot.worker.terminate();
    threadPool.length = 0;
    sdWorker.terminate();
  };

  const registerSdChannel = (): { mailbox: SharedArrayBuffer; port: MessagePort } => {
    const mailbox = new SharedArrayBuffer(MAILBOX_BYTES);
    const channel = new MessageChannel();
    const msg: ToSd = { type: 'thread', mailbox, port: channel.port1 };
    sdWorker.postMessage(msg, [channel.port1]);
    return { mailbox, port: channel.port2 };
  };

  const createThreadSlot = (onThreadCrash: (message: string) => void): ThreadSlot => {
    const worker = new Worker(new URL('./thread-worker.ts', import.meta.url), { type: 'module' });
    const slot: ThreadSlot = { worker, busy: false };
    const { mailbox, port } = registerSdChannel();
    const setup: ThreadSetup = {
      module,
      memory,
      mailbox,
      sd: port,
      analogs: analogsBuffer,
      threadIds,
      trace,
    };
    const msg: ToThread = { type: 'setup', setup };
    worker.postMessage(msg, [port]);

    worker.onmessage = (event: MessageEvent<ThreadMessage>) => {
      const data = event.data;
      switch (data.type) {
        case 'spawn':
          spawnThread(data.tid, data.arg, onThreadCrash);
          break;
        case 'idle':
          slot.busy = false;
          break;
        case 'audio':
          if (!destroyed) audio.push(data.samples);
          break;
        case 'module':
          if (running && !destroyed) onModule(data.bytes);
          break;
        case 'trace':
          if (trace) console.debug('[edgetx]', data.text.trimEnd());
          break;
        case 'crashed':
          slot.busy = false;
          onThreadCrash(data.message);
          break;
      }
    };
    worker.onerror = (error) => {
      slot.busy = false;
      onThreadCrash(error.message || 'Firmware thread worker error.');
    };

    threadPool.push(slot);
    return slot;
  };

  const spawnThread = (tid: number, arg: number, onThreadCrash: (message: string) => void) => {
    if (destroyed) return;
    let slot = threadPool.find((candidate) => !candidate.busy);
    if (!slot) slot = createThreadSlot(onThreadCrash);
    slot.busy = true;
    const msg: ToThread = { type: 'run', tid, arg };
    slot.worker.postMessage(msg);
  };

  let rejectSdOpen: ((error: Error) => void) | null = null;
  let rejectBoot: ((error: Error) => void) | null = null;

  const handleCrash = (message: string) => {
    if (destroyed) return;
    if (!running) {
      rejectSdOpen?.(new Error(message));
      rejectBoot?.(new Error(message));
      return;
    }
    destroyed = true;
    presses.clear();
    clearTouchTimer();
    audio.destroy();
    terminateAll();
    console.error('EdgeTX firmware error:', message);
  };

  try {
    bootTimer = setTimeout(() => {
      bootTimer = null;
      handleCrash('EdgeTX firmware boot timed out.');
    }, BOOT_TIMEOUT_MS);

    await new Promise<void>((resolve, reject) => {
      rejectSdOpen = reject;
      const cleanup = () => {
        sdWorker.removeEventListener('message', onMessage);
        sdWorker.removeEventListener('error', onError);
        rejectSdOpen = null;
      };
      const onMessage = (event: MessageEvent<SdMessage>) => {
        const msg = event.data;
        if (msg.type === 'ready') {
          cleanup();
          resolve();
        } else if (msg.type === 'failed') {
          cleanup();
          reject(new Error(msg.message));
        } else if (msg.type === 'trace' && trace) {
          console.debug('[sd]', msg.text.trimEnd());
        }
      };
      const onError = (error: ErrorEvent) => {
        cleanup();
        reject(new Error(error.message || 'SD worker error.'));
      };
      sdWorker.addEventListener('message', onMessage);
      sdWorker.addEventListener('error', onError);
      const openMsg: ToSd = { type: 'open', base, manifest, memory, trace, profile: options.profile };
      sdWorker.postMessage(openMsg);
    });

    sdWorker.onerror = (error) => {
      handleCrash(error.message || 'SD worker error.');
    };

    for (let i = 0; i < INITIAL_THREAD_POOL; i++) {
      createThreadSlot(handleCrash);
    }

    await new Promise<void>((resolve, reject) => {
      rejectBoot = reject;
      const { mailbox, port } = registerSdChannel();
      const setup: ThreadSetup = {
        module,
        memory,
        mailbox,
        sd: port,
        analogs: analogsBuffer,
        threadIds,
        trace,
      };

      hostWorker.onmessage = (event: MessageEvent<HostMessage>) => {
        const msg = event.data;
        switch (msg.type) {
          case 'spawn':
            spawnThread(msg.tid, msg.arg, handleCrash);
            break;
          case 'running':
            running = true;
            rejectBoot = null;
            clearBootTimer();
            resolve();
            break;
          case 'frame':
            if (!destroyed) renderer.draw(msg.pixels);
            break;
          case 'channels':
            if (running && !destroyed) onChannels(msg.us);
            break;
          case 'audio':
            if (!destroyed) audio.push(msg.samples);
            break;
          case 'module':
            if (running && !destroyed) onModule(msg.bytes);
            break;
          case 'trace':
            if (trace) console.debug('[edgetx]', msg.text.trimEnd());
            break;
          case 'crashed':
            handleCrash(msg.message);
            break;
          case 'stopped':
            break;
        }
      };
      hostWorker.onerror = (error) => {
        handleCrash(error.message || 'Firmware host worker error.');
      };

      const bootMsg: ToHost = {
        type: 'boot',
        setup,
        utcOffset: -new Date().getTimezoneOffset() * 60,
      };
      hostWorker.postMessage(bootMsg, [port]);
    });
  } catch (error) {
    clearBootTimer();
    destroyed = true;
    presses.clear();
    clearTouchTimer();
    audio.destroy();
    terminateAll();
    throw error;
  }

  const MIN_TOUCH_MS = 50;
  let touchDownAt = -Infinity;

  const input = (event: RadioEvent): void => {
    if (destroyed) return;
    if (event.type === 'axis') {
      Atomics.store(analogs, AXIS_INDEX[event.id], axisToAdc(event.value));
      return;
    }
    if (event.type === 'six') {
      Atomics.store(analogs, SIX_POS_ANALOG_INDEX, sixToAdc(event.value));
      return;
    }
    if (event.type === 'key') {
      if (mapKeyOrTrim(event.id, event.down)) {
        presses.send(event.id, event.down);
      }
      return;
    }
    if (event.type === 'touch') {
      const hw = mapEventToHardware(event);
      if (!hw) return;
      clearTouchTimer();
      if (event.phase === 'up') {
        const remaining = touchDownAt + MIN_TOUCH_MS - performance.now();
        if (remaining > 0) {
          touchUpTimer = setTimeout(() => {
            touchUpTimer = null;
            if (!destroyed) hostWorker.postMessage({ type: 'input', event: hw } satisfies ToHost);
          }, remaining);
          return;
        }
      } else {
        if (event.phase === 'down') touchDownAt = performance.now();
      }
      hostWorker.postMessage({ type: 'input', event: hw } satisfies ToHost);
      return;
    }
    const hw = mapEventToHardware(event);
    if (hw) hostWorker.postMessage({ type: 'input', event: hw } satisfies ToHost);
  };

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    presses.clear();
    clearTouchTimer();
    audio.destroy();

    const stopHost = () =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error('EdgeTX firmware did not stop before power off timed out.'));
        }, STOP_TIMEOUT_MS);
        const onMessage = (event: MessageEvent<HostMessage>) => {
          const msg = event.data;
          if (msg.type === 'stopped') {
            cleanup();
            resolve();
          } else if (msg.type === 'crashed') {
            cleanup();
            reject(new Error(msg.message));
          }
        };
        const onError = (error: ErrorEvent) => {
          cleanup();
          reject(new Error(error.message || 'Firmware host worker error during shutdown.'));
        };
        const cleanup = () => {
          clearTimeout(timer);
          hostWorker.removeEventListener('message', onMessage);
          hostWorker.removeEventListener('error', onError);
        };
        hostWorker.addEventListener('message', onMessage);
        hostWorker.addEventListener('error', onError);
        hostWorker.postMessage({ type: 'stop' } satisfies ToHost);
      });

    const flushSd = () =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error('Timed out saving SD card changes to IndexedDB.'));
        }, FLUSH_TIMEOUT_MS);
        const onMessage = (event: MessageEvent<SdMessage>) => {
          const msg = event.data;
          if (msg.type === 'flushed') {
            cleanup();
            resolve();
          } else if (msg.type === 'flush-failed') {
            cleanup();
            reject(new Error(msg.message));
          }
        };
        const onError = (error: ErrorEvent) => {
          cleanup();
          reject(new Error(error.message || 'SD worker error during shutdown flush.'));
        };
        const cleanup = () => {
          clearTimeout(timer);
          sdWorker.removeEventListener('message', onMessage);
          sdWorker.removeEventListener('error', onError);
        };
        sdWorker.addEventListener('message', onMessage);
        sdWorker.addEventListener('error', onError);
        sdWorker.postMessage({ type: 'flush', close: true } satisfies ToSd);
      });

    closing = (async () => {
      let stopError: unknown = null;
      try {
        await stopHost();
      } catch (error) {
        stopError = error;
      }
      try {
        await flushSd();
      } catch (flushError) {
        throw stopError ?? flushError;
      } finally {
        terminateAll();
      }
      if (stopError) throw stopError;
    })();
    closing.catch(() => {});
  };

  return {
    input,
    receiveModule: (bytes) => {
      if (!destroyed) hostWorker.postMessage({ type: 'module', bytes } satisfies ToHost, [bytes.buffer]);
    },
    destroy,
    setMuted: (muted: boolean) => audio.setMuted(muted),
    version: manifest.version,
  };
}
