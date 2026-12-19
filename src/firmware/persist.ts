import type { SavedFile } from './sdcard.ts';

/** Keeps what the firmware wrote to its SD card between visits. */

const DATABASE = 'txsim-edgetx-sd';
const STORE = 'files';

export class SdStore {
  #database: IDBDatabase;

  private constructor(database: IDBDatabase) {
    this.#database = database;
  }

  static async open(dbName = DATABASE): Promise<SdStore> {
    const request = indexedDB.open(dbName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'path' });
    const database = await done(request);
    database.onversionchange = () => database.close();
    return new SdStore(database);
  }

  load(): Promise<SavedFile[]> {
    return done(this.#database.transaction(STORE).objectStore(STORE).getAll() as IDBRequest<SavedFile[]>);
  }

  /** Stores each path's new state. Null forgets the path. */
  async save(changes: Map<string, SavedFile | null>): Promise<void> {
    const transaction = this.#database.transaction(STORE, 'readwrite');
    const store = transaction.objectStore(STORE);
    for (const [path, file] of changes) {
      if (file) store.put(file);
      else store.delete(path);
    }
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted.'));
    });
  }

  close(): void {
    this.#database.close();
  }
}

/**
 * Coalesces dirty SD paths and serializes flushes without dropping paths on failure.
 */
export class SdFlushQueue {
  #dirty = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #chain: Promise<void> = Promise.resolve();
  #delayMs: number;
  #flush: (paths: string[]) => Promise<void>;

  constructor(flush: (paths: string[]) => Promise<void>, delayMs = 250) {
    this.#flush = flush;
    this.#delayMs = delayMs;
  }

  get pendingCount(): number {
    return this.#dirty.size;
  }

  mark(path: string, onBackgroundError?: (error: unknown) => void): void {
    this.#dirty.add(path);
    if (this.#timer !== null) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.flush().catch((error) => onBackgroundError?.(error));
    }, this.#delayMs);
  }

  flush(): Promise<void> {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    const run = this.#chain.catch(() => {}).then(() => this.#drain());
    this.#chain = run.catch(() => {});
    return run;
  }

  async #drain(): Promise<void> {
    while (this.#dirty.size > 0) {
      const paths = [...this.#dirty];
      this.#dirty.clear();
      try {
        await this.#flush(paths);
      } catch (error) {
        for (const path of paths) this.#dirty.add(path);
        throw error;
      }
    }
  }
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Wipes the card back to the bundled image. Only while the radio is off. */
export function eraseSd(dbName = DATABASE): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(dbName);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}
