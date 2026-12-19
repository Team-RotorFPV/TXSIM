import type { ResolvedProfile } from '../app/simulator-config.ts';

/**
 * What the firmware's workers share.
 *
 * EdgeTX runs as a WASI threads module, so every firmware thread is a worker
 * with its own instance on one shared memory. File calls are the only part
 * that needs an owner: a thread writes the call into its mailbox, wakes the SD
 * worker and sleeps until the answer is there.
 */

/** WASI calls the SD worker answers. The index is the number on the wire. */
export const FILE_CALLS = [
  'fd_close',
  'fd_fdstat_get',
  'fd_fdstat_set_flags',
  'fd_filestat_get',
  'fd_filestat_set_size',
  'fd_prestat_get',
  'fd_prestat_dir_name',
  'fd_read',
  'fd_readdir',
  'fd_seek',
  'fd_write',
  'path_create_directory',
  'path_filestat_get',
  'path_filestat_set_times',
  'path_open',
  'path_remove_directory',
  'path_rename',
  'path_unlink_file',
] as const;

export type FileCall = (typeof FILE_CALLS)[number];

/** Mailbox words: 0 is set when the answer is ready, then the call and its errno. */
const READY = 0;
const CALL = 1;
const ERRNO = 2;
const ARGS_OFFSET = 16;
const MAX_ARGS = 9;

export const MAILBOX_BYTES = ARGS_OFFSET + MAX_ARGS * 8;

/** The firmware thread's end. Blocks, so never use it on the page's thread. */
export function callSd(mailbox: SharedArrayBuffer, wake: () => void, call: number, args: (number | bigint)[]): number {
  const words = new Int32Array(mailbox, 0, 4);
  const slots = new Float64Array(mailbox, ARGS_OFFSET, MAX_ARGS);
  for (let i = 0; i < args.length; i++) slots[i] = Number(args[i]);
  Atomics.store(words, CALL, call);
  Atomics.store(words, READY, 0);
  wake();
  Atomics.wait(words, READY, 0);
  return Atomics.load(words, ERRNO);
}

/** The SD worker's end. */
export function readCall(mailbox: SharedArrayBuffer): { call: FileCall; args: number[] } {
  const words = new Int32Array(mailbox, 0, 4);
  return {
    call: FILE_CALLS[Atomics.load(words, CALL)]!,
    args: Array.from(new Float64Array(mailbox, ARGS_OFFSET, MAX_ARGS)),
  };
}

export function answerCall(mailbox: SharedArrayBuffer, errno: number): void {
  const words = new Int32Array(mailbox, 0, 4);
  Atomics.store(words, ERRNO, errno);
  Atomics.store(words, READY, 1);
  Atomics.notify(words, READY);
}

/** Everything a worker needs to run firmware code. */
export interface ThreadSetup {
  module: WebAssembly.Module;
  memory: WebAssembly.Memory;
  mailbox: SharedArrayBuffer;
  /** Wakes the SD worker. */
  sd: MessagePort;
  /** One 0..4096 reading per ADC input. The page writes, the mixer reads. */
  analogs: SharedArrayBuffer;
  /** Counts WASI thread ids. */
  threadIds: SharedArrayBuffer;
  trace: boolean;
}

/** Sent by any worker that runs firmware code. */
export type ThreadMessage =
  | { type: 'spawn'; tid: number; arg: number }
  | { type: 'idle' }
  | { type: 'audio'; samples: Int16Array<ArrayBuffer> }
  | { type: 'trace'; text: string }
  /** Bytes the radio sends to its internal RF module. */
  | { type: 'module'; bytes: Uint8Array<ArrayBuffer> }
  | { type: 'crashed'; message: string };

export type ToThread = { type: 'setup'; setup: ThreadSetup } | { type: 'run'; tid: number; arg: number };

export type HardwareEvent =
  | { type: 'key'; index: number; down: boolean }
  | { type: 'trim'; index: number; down: boolean }
  | { type: 'switch'; index: number; state: number }
  | { type: 'wheel'; steps: number }
  | { type: 'touch'; down: boolean; x: number; y: number };

export type ToHost =
  | { type: 'boot'; setup: ThreadSetup; utcOffset: number }
  | { type: 'input'; event: HardwareEvent }
  /** Bytes from the internal RF module. */
  | { type: 'module'; bytes: Uint8Array<ArrayBuffer> }
  | { type: 'stop' };

export type HostMessage =
  | ThreadMessage
  | { type: 'running' }
  | { type: 'channels'; us: number[] }
  | { type: 'frame'; pixels: ArrayBuffer }
  | { type: 'stopped' };

export interface Manifest {
  version: string;
  module: string;
  sdcard: string;
  /** More archives for the card, over the first one. */
  extras?: string[];
  sounds: string;
  /** Files written over the SD image, as paths below `defaults/`. */
  defaults: string[];
}

export type ToSd =
  | { type: 'open'; base: string; manifest: Manifest; memory: WebAssembly.Memory; trace: boolean; profile?: ResolvedProfile }
  | { type: 'thread'; mailbox: SharedArrayBuffer; port: MessagePort }
  | { type: 'flush'; close?: boolean };

export type SdMessage =
  | { type: 'ready' }
  | { type: 'failed'; message: string }
  | { type: 'flushed' }
  | { type: 'flush-failed'; message: string }
  | { type: 'trace'; text: string };
