import { FILE_CALLS, callSd, type ThreadSetup } from './protocol.ts';

export class ProcExit extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`proc_exit(${code})`);
    this.code = code;
  }
}

export interface WasiHooks {
  onSpawn: (tid: number, arg: number) => void;
  onLcdNotify?: () => void;
  onAudio?: (samples: Int16Array<ArrayBuffer>) => void;
  onTrace?: (text: string) => void;
  onModule?: (bytes: Uint8Array<ArrayBuffer>) => void;
  onExit?: (code: number) => void;
}

const decoder = new TextDecoder();

export function readCStr(memory: WebAssembly.Memory, ptr: number): string {
  const bytes = new Uint8Array(memory.buffer);
  let end = ptr;
  while (end < bytes.length && bytes[end] !== 0) end++;
  return decoder.decode(bytes.slice(ptr, end));
}

/** Parses the `env.memory` import limits from a compiled WASM binary. */
export function parseMemoryImport(bytes: Uint8Array): { initial: number; maximum: number } {
  let offset = 8; // skip magic + version
  const readU32 = () => {
    let result = 0;
    let shift = 0;
    while (offset < bytes.length) {
      const byte = bytes[offset++]!;
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result >>> 0;
      shift += 7;
    }
    return result >>> 0;
  };
  const readName = () => {
    const length = readU32();
    const name = decoder.decode(bytes.subarray(offset, offset + length));
    offset += length;
    return name;
  };

  while (offset < bytes.length) {
    const sectionId = bytes[offset++]!;
    const sectionLen = readU32();
    const sectionEnd = offset + sectionLen;
    if (sectionId !== 2) {
      offset = sectionEnd;
      continue;
    }
    const count = readU32();
    for (let i = 0; i < count; i++) {
      const mod = readName();
      const name = readName();
      const kind = bytes[offset++]!;
      if (kind === 2) {
        const flags = readU32();
        const initial = readU32();
        const maximum = flags & 1 ? readU32() : 32768;
        if (mod === 'env' && name === 'memory') {
          return { initial, maximum };
        }
      } else if (kind === 0 || kind === 4) {
        readU32();
      } else if (kind === 1) {
        offset++;
        const flags = readU32();
        readU32();
        if (flags & 1) readU32();
      } else if (kind === 3) {
        offset += 2;
      }
    }
    break;
  }
  return { initial: 123, maximum: 32768 };
}

/** Builds WASI preview1, WASI threads, and EdgeTX simulator imports for a worker instance. */
export function createWasiImports(setup: ThreadSetup, hooks: WasiHooks): WebAssembly.Imports {
  const analogs = new Int32Array(setup.analogs);
  const threadIds = new Int32Array(setup.threadIds);
  const wakeSd = () => setup.sd.postMessage(null);

  const wasiSnapshot: Record<string, (...args: never[]) => unknown> = {
    environ_get: () => 0,
    environ_sizes_get: (countPtr: number, bufSizePtr: number): number => {
      const view = new DataView(setup.memory.buffer);
      view.setUint32(countPtr, 0, true);
      view.setUint32(bufSizePtr, 0, true);
      return 0;
    },
    clock_time_get: (clockId: number, _precision: bigint, timePtr: number): number => {
      // Split integer/fractional ms to avoid precision loss past 2^53 when converting epoch ms to ns.
      const ms = clockId === 0 ? Date.now() : performance.timeOrigin + performance.now();
      const wholeMs = Math.floor(ms);
      const ns = BigInt(wholeMs) * 1_000_000n + BigInt(Math.round((ms - wholeMs) * 1_000_000));
      new DataView(setup.memory.buffer).setBigUint64(timePtr, ns, true);
      return 0;
    },
    proc_exit: (code: number): never => {
      hooks.onExit?.(code);
      throw new ProcExit(code);
    },
    sched_yield: () => 0,
  };

  for (let i = 0; i < FILE_CALLS.length; i++) {
    const name = FILE_CALLS[i]!;
    wasiSnapshot[name] = (...args: (number | bigint)[]) => callSd(setup.mailbox, wakeSd, i, args);
  }

  return {
    wasi_snapshot_preview1: wasiSnapshot as WebAssembly.ModuleImports,
    wasi: {
      'thread-spawn': (startArg: number): number => {
        const tid = Atomics.add(threadIds, 0, 1) + 1;
        hooks.onSpawn(tid, startArg);
        return tid;
      },
    },
    env: {
      memory: setup.memory,
      simuGetAnalog: (idx: number): number => Atomics.load(analogs, idx),
      simuQueueAudio: (buf: number, len: number): void => {
        if (!hooks.onAudio || len <= 0) return;
        const copy = new Int16Array(setup.memory.buffer, buf, len >>> 1).slice();
        hooks.onAudio(copy);
      },
      simuTrace: (ptr: number): void => {
        if (!setup.trace || !hooks.onTrace) return;
        hooks.onTrace(readCStr(setup.memory, ptr));
      },
      simuLcdNotify: (): void => {
        hooks.onLcdNotify?.();
      },
      simuAuxSerialStart: () => {},
      simuAuxSerialStop: () => {},
      simuAuxSerialSetBaudrate: () => {},
      simuAuxSerialSendBuffer: () => {},
      simuModuleStart: () => {},
      simuModuleStop: () => {},
      simuModuleSendBuffer: (_module: number, buf: number, len: number): void => {
        hooks.onModule?.(new Uint8Array(setup.memory.buffer, buf, len).slice());
      },
    },
  };
}
