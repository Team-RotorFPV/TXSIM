import type { ThreadMessage, ToThread } from './protocol.ts';
import { ProcExit, createWasiImports } from './wasi.ts';

interface ThreadExports {
  wasi_thread_start: (tid: number, arg: number) => void;
}

let ready: Promise<ThreadExports> | null = null;

function post(message: ThreadMessage, transfer: Transferable[] = []): void {
  self.postMessage(message, { transfer });
}

self.onmessage = (event: MessageEvent<ToThread>) => {
  const message = event.data;
  if (message.type === 'setup') {
    const { setup } = message;
    ready = WebAssembly.instantiate(
      setup.module,
      createWasiImports(setup, {
        onSpawn: (tid, arg) => post({ type: 'spawn', tid, arg }),
        onAudio: (samples) => post({ type: 'audio', samples }, [samples.buffer]),
        onTrace: (text) => post({ type: 'trace', text }),
        onModule: (bytes) => post({ type: 'module', bytes }, [bytes.buffer]),
      }),
    )
      .then((instance) => instance.exports as unknown as ThreadExports)
      .catch((error) => {
        post({ type: 'crashed', message: error instanceof Error ? error.message : String(error) });
        throw error;
      });
    return;
  }

  if (message.type === 'run') {
    const { tid, arg } = message;
    if (!ready) {
      post({ type: 'crashed', message: 'Firmware thread started before setup.' });
      return;
    }
    void ready.then((exports) => {
      try {
        exports.wasi_thread_start(tid, arg);
      } catch (error) {
        if (!(error instanceof ProcExit)) {
          post({ type: 'crashed', message: error instanceof Error ? error.message : String(error) });
        }
      } finally {
        post({ type: 'idle' });
      }
    });
  }
};
