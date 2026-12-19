import { SdFlushQueue, SdStore } from './persist.ts';
import { PROFILE_DBS, applyProfileDefault } from './profiles.ts';
import { answerCall, readCall, type SdMessage, type ToSd } from './protocol.ts';
import { SdCard, type SavedFile } from './sdcard.ts';
import { readZip } from './zip.ts';

const EIO = 29;
const FLUSH_DELAY_MS = 250;

let card: SdCard | null = null;
let store: SdStore | null = null;

const flusher = new SdFlushQueue(async (paths) => {
  if (!card) return;
  if (!store) {
    if (typeof indexedDB !== 'undefined') {
      throw new Error('IndexedDB store is unavailable; cannot persist SD card changes.');
    }
    return;
  }
  const changes = new Map<string, SavedFile | null>();
  for (const path of paths) {
    changes.set(path, card.saved(path));
  }
  await store.save(changes);
}, FLUSH_DELAY_MS);

function post(message: SdMessage): void {
  self.postMessage(message);
}

async function openCard(message: Extract<ToSd, { type: 'open' }>): Promise<void> {
  const { base, manifest, memory, trace, profile = 'txsim' } = message;
  try {
    if (typeof indexedDB !== 'undefined') {
      store = await SdStore.open(PROFILE_DBS[profile]);
    } else {
      console.warn('IndexedDB unavailable; SD card changes will not persist.');
      store = null;
    }

    const sd = new SdCard({
      memory,
      changed: (path) => {
        flusher.mark(path, (error) => {
          console.warn('Could not save SD card changes.', error);
        });
      },
      print: (text) => {
        if (trace) post({ type: 'trace', text });
      },
    });
    card = sd;

    const now = Date.now();
    await Promise.all(
      manifest.defaults.map(async (rel) => {
        const res = await fetch(`${base}defaults/${rel}`);
        if (!res.ok) throw new Error(`Failed to load default SD file ${rel}: ${res.status}`);
        const raw = new Uint8Array(await res.arrayBuffer());
        const data = applyProfileDefault(profile, rel, raw);
        sd.addDefault(rel, data, now);
      }),
    );

    for (const name of manifest.extras ?? []) {
      const res = await fetch(`${base}${name}`);
      if (!res.ok) throw new Error(`Failed to load SD card archive ${name}: ${res.status}`);
      sd.mount(readZip(await res.arrayBuffer()));
    }
    const sdRes = await fetch(`${base}${manifest.sdcard}`);
    if (!sdRes.ok) throw new Error(`Failed to load SD card archive ${manifest.sdcard}: ${sdRes.status}`);
    sd.mount(readZip(await sdRes.arrayBuffer()));

    if (manifest.sounds) {
      const arrival = fetch(`${base}${manifest.sounds}`)
        .then(async (res) => {
          if (!res.ok) throw new Error(`Failed to load sounds archive: ${res.status}`);
          sd.mount(readZip(await res.arrayBuffer()));
        })
        .catch((error) => {
          console.warn('Could not mount sound pack.', error);
        });
      sd.mountLater('SOUNDS', arrival);
    }

    if (store) {
      const saved = await store.load();
      sd.restore(saved);
    }

    post({ type: 'ready' });
  } catch (error) {
    store?.close();
    store = null;
    post({ type: 'failed', message: error instanceof Error ? error.message : String(error) });
  }
}

async function handleMailbox(mailbox: SharedArrayBuffer): Promise<void> {
  if (!card) {
    answerCall(mailbox, EIO);
    return;
  }
  const { call, args } = readCall(mailbox);
  try {
    const errno = await card.handle(call, args);
    answerCall(mailbox, errno);
  } catch {
    answerCall(mailbox, EIO);
  }
}

self.onmessage = (event: MessageEvent<ToSd>) => {
  const message = event.data;
  switch (message.type) {
    case 'open':
      void openCard(message);
      break;
    case 'thread':
      message.port.onmessage = () => void handleMailbox(message.mailbox);
      break;
    case 'flush':
      void flusher.flush().then(
        () => {
          if (message.close) {
            store?.close();
            store = null;
          }
          post({ type: 'flushed' });
        },
        (error) => {
          if (message.close) {
            store?.close();
            store = null;
          }
          post({
            type: 'flush-failed',
            message: error instanceof Error ? error.message : String(error),
          });
        },
      );
      break;
  }
};
