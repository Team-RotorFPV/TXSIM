import type { HardwareEvent, HostMessage, ThreadSetup, ToHost } from './protocol.ts';
import { ProcExit, createWasiImports } from './wasi.ts';

const LCD_WIDTH = 480;
const LCD_HEIGHT = 272;
const LCD_BYTES = LCD_WIDTH * LCD_HEIGHT * 2;
const CHANNEL_COUNT = 16;
const MODULE_BYTES = 512;
const TICK_MS = 25; // 40 Hz mixer & LCD poll
const BOOT_TIMEOUT_MS = 10_000;

interface HostExports {
  memory: WebAssembly.Memory;
  malloc: (size: number) => number;
  free: (ptr: number) => void;
  _initialize: () => void;
  simuInit: () => void;
  simuFatfsSetPaths: (sdPath: number, settingsPath: number) => void;
  simuStartAsync: (tests: number, utcOffset: number) => void;
  simuStop: () => void;
  simuIsBootComplete: () => number;
  simuLcdChanged: () => number;
  simuLcdCopy: (buf: number, maxLen: number) => number;
  simuLcdFlushed: () => void;
  simuCopyChannelOutputs: (buf: number, maxCount: number) => number;
  simuSetKey: (key: number, state: number) => void;
  simuSetTrim: (trim: number, state: number) => void;
  simuSetSwitch: (swtch: number, state: number) => void;
  simuRotaryEncoderEvent: (steps: number) => void;
  simuTouchDown: (x: number, y: number) => void;
  simuTouchUp: () => void;
  simuModuleReceive: (module: number, buf: number, len: number) => void;
}

const encoder = new TextEncoder();

let ex: HostExports | null = null;
let lcdBuf = 0;
let chBuf = 0;
let moduleBuf = 0;
let loopTimer: ReturnType<typeof setInterval> | null = null;
let stopping = false;

function post(message: HostMessage, transfer: Transferable[] = []): void {
  self.postMessage(message, { transfer });
}

function allocCStr(exports: HostExports, text: string): number {
  const bytes = encoder.encode(text);
  const ptr = exports.malloc(bytes.length + 1);
  if (!ptr) throw new Error('WASM malloc failed during boot.');
  const view = new Uint8Array(exports.memory.buffer);
  view.set(bytes, ptr);
  view[ptr + bytes.length] = 0;
  return ptr;
}

function pumpLcd(exports: HostExports): void {
  if (!lcdBuf || !exports.simuLcdChanged()) return;
  const copied = exports.simuLcdCopy(lcdBuf, LCD_BYTES);
  if (copied === LCD_BYTES) {
    const pixels = new Uint8Array(exports.memory.buffer, lcdBuf, copied).slice().buffer;
    exports.simuLcdFlushed();
    post({ type: 'frame', pixels }, [pixels]);
  } else {
    exports.simuLcdFlushed();
  }
}

function emitChannels(exports: HostExports): void {
  if (!chBuf) return;
  const count = exports.simuCopyChannelOutputs(chBuf, CHANNEL_COUNT);
  if (count <= 0) return;
  const raw = new Int16Array(exports.memory.buffer, chBuf, count);
  const us = new Array<number>(CHANNEL_COUNT);
  for (let i = 0; i < CHANNEL_COUNT; i++) {
    const v = i < count ? raw[i]! : 0;
    const pulse = Math.round(1500 + v / 2);
    us[i] = pulse < 500 ? 500 : pulse > 2500 ? 2500 : pulse;
  }
  post({ type: 'channels', us });
}

/** Hands the firmware what its internal RF module sent. */
function receiveModule(bytes: Uint8Array): void {
  if (!ex || !moduleBuf || stopping) return;
  for (let at = 0; at < bytes.length; at += MODULE_BYTES) {
    const part = bytes.subarray(at, at + MODULE_BYTES);
    new Uint8Array(ex.memory.buffer).set(part, moduleBuf);
    ex.simuModuleReceive(0, moduleBuf, part.length);
  }
}

function applyInput(event: HardwareEvent): void {
  if (!ex || stopping) return;
  switch (event.type) {
    case 'key':
      ex.simuSetKey(event.index, event.down ? 1 : 0);
      break;
    case 'trim':
      ex.simuSetTrim(event.index, event.down ? 1 : 0);
      break;
    case 'switch':
      ex.simuSetSwitch(event.index, event.state);
      break;
    case 'wheel':
      ex.simuRotaryEncoderEvent(event.steps);
      break;
    case 'touch':
      if (event.down) ex.simuTouchDown(event.x, event.y);
      else ex.simuTouchUp();
      break;
  }
}

async function boot(setup: ThreadSetup, utcOffset: number): Promise<void> {
  try {
    const instance = await WebAssembly.instantiate(
      setup.module,
      createWasiImports(setup, {
        onSpawn: (tid, arg) => post({ type: 'spawn', tid, arg }),
        onAudio: (samples) => post({ type: 'audio', samples }, [samples.buffer]),
        onTrace: (text) => post({ type: 'trace', text }),
        onModule: (bytes) => post({ type: 'module', bytes }, [bytes.buffer]),
      }),
    );
    const exports = instance.exports as unknown as HostExports;
    ex = exports;

    exports._initialize();
    exports.simuInit();

    const sdPtr = allocCStr(exports, '/');
    const settingsPtr = allocCStr(exports, '/');
    exports.simuFatfsSetPaths(sdPtr, settingsPtr);
    exports.free(sdPtr);
    exports.free(settingsPtr);

    for (let i = 0; i < 8; i++) exports.simuSetSwitch(i, -1);

    lcdBuf = exports.malloc(LCD_BYTES);
    chBuf = exports.malloc(CHANNEL_COUNT * 2);
    moduleBuf = exports.malloc(MODULE_BYTES);
    if (!lcdBuf || !chBuf || !moduleBuf) throw new Error('WASM malloc failed for simulator buffers.');

    exports.simuStartAsync(0, utcOffset);

    const deadline = performance.now() + BOOT_TIMEOUT_MS;
    while (!stopping && exports.simuIsBootComplete() === 0) {
      pumpLcd(exports);
      if (performance.now() > deadline) {
        throw new Error('EdgeTX firmware boot timed out.');
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    if (stopping) return;

    pumpLcd(exports);
    post({ type: 'running' });
    emitChannels(exports);

    loopTimer = setInterval(() => {
      if (stopping || !ex) return;
      try {
        pumpLcd(ex);
        emitChannels(ex);
      } catch (error) {
        if (loopTimer !== null) {
          clearInterval(loopTimer);
          loopTimer = null;
        }
        if (!(error instanceof ProcExit)) {
          post({ type: 'crashed', message: error instanceof Error ? error.message : String(error) });
        }
      }
    }, TICK_MS);
  } catch (error) {
    if (!(error instanceof ProcExit)) {
      post({ type: 'crashed', message: error instanceof Error ? error.message : String(error) });
    }
  }
}

function stop(): void {
  stopping = true;
  if (loopTimer !== null) {
    clearInterval(loopTimer);
    loopTimer = null;
  }
  if (ex) {
    try {
      ex.simuStop();
    } catch {
      // Shutdown may trap if firmware threads are already unwinding.
    }
    try {
      if (lcdBuf) ex.free(lcdBuf);
      if (chBuf) ex.free(chBuf);
      if (moduleBuf) ex.free(moduleBuf);
    } catch {
      // Best-effort buffer cleanup before worker termination.
    }
    lcdBuf = 0;
    chBuf = 0;
    moduleBuf = 0;
    ex = null;
  }
  post({ type: 'stopped' });
}

self.onmessage = (event: MessageEvent<ToHost>) => {
  const message = event.data;
  switch (message.type) {
    case 'boot':
      void boot(message.setup, message.utcOffset);
      break;
    case 'input':
      applyInput(message.event);
      break;
    case 'module':
      receiveModule(message.bytes);
      break;
    case 'stop':
      stop();
      break;
  }
};
