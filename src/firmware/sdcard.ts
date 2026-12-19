import type { FileCall } from './protocol.ts';
import type { ZipEntry } from './zip.ts';

/**
 * The radio's SD card: a FAT-like tree in memory that answers WASI file calls
 * straight from the firmware's memory. The archives from EdgeTX are the base.
 * Whatever the firmware writes goes on top and is handed to `save`.
 */

/** One path that differs from the base image. */
export interface SavedFile {
  path: string;
  kind: 'file' | 'dir' | 'gone';
  mtime: number;
  data?: Uint8Array<ArrayBuffer>;
}

interface Entry {
  ino: number;
  name: string;
  parent: Entry | null;
  /** Children by lower-case name, as FAT ignores case. Null for a file. */
  children: Map<string, Entry> | null;
  data: Uint8Array<ArrayBuffer>;
  size: number;
  mtime: number;
  /** Fetches the contents of a file that still sits in an archive. */
  load: (() => Promise<Uint8Array<ArrayBuffer>>) | null;
  /** A directory whose archive is still downloading. */
  pending: Promise<void> | null;
}

interface OpenFile {
  entry: Entry;
  position: number;
  append: boolean;
  /** Directory listing, taken when reading starts. */
  listing: Entry[] | null;
}

const ESUCCESS = 0;
const EBADF = 8;
const EEXIST = 20;
const EINVAL = 28;
const EIO = 29;
const EISDIR = 31;
const ENOENT = 44;
const ENOTDIR = 54;
const ENOTEMPTY = 55;
const EPERM = 63;

const TYPE_CHARACTER_DEVICE = 2;
const TYPE_DIRECTORY = 3;
const TYPE_FILE = 4;

const O_CREAT = 1;
const O_DIRECTORY = 2;
const O_EXCL = 4;
const O_TRUNC = 8;
const FDFLAG_APPEND = 1;

const ROOT_FD = 3;
const FIRST_FREE_FD = 4;
const EMPTY = new Uint8Array(0);

class Errno extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`errno ${code}`);
    this.code = code;
  }
}

export interface SdCardOptions {
  memory: WebAssembly.Memory;
  /** Called with paths that no longer match what was saved. */
  changed: (path: string) => void;
  /** Receives what the firmware prints. */
  print: (text: string) => void;
}

export class SdCard {
  #options: SdCardOptions;
  #nextIno = 1;
  #root: Entry;
  #open = new Map<number, OpenFile>();
  #nextFd = FIRST_FREE_FD;
  #base = new Set<string>();
  #gone = new Set<string>();
  #decoder = new TextDecoder();
  #encoder = new TextEncoder();

  constructor(options: SdCardOptions) {
    this.#options = options;
    this.#root = this.#make('', null, true);
  }

  // Filling the card

  /** Adds archive files. Anything already on the card, or deleted from it, stays that way. */
  mount(entries: ZipEntry[]): void {
    for (const { path, directory, size, mtime, read } of entries) {
      const key = keyOf(path);
      this.#base.add(key);
      if (this.#isGone(key) || this.#find(path)) continue;
      const entry = this.#put(path, directory);
      entry.mtime = mtime;
      if (directory) continue;
      entry.size = size;
      entry.load = read;
    }
  }

  /** Marks a directory as still downloading. Calls below it wait. */
  mountLater(path: string, arrival: Promise<void>): void {
    const entry = this.#find(path) ?? this.#put(path, true);
    entry.pending = arrival.finally(() => {
      entry.pending = null;
    });
  }

  /** Adds a file to the base image, over an archive's copy of it. */
  addDefault(path: string, data: Uint8Array<ArrayBuffer>, mtime: number): void {
    this.#base.add(keyOf(path));
    this.#write({ path, kind: 'file', mtime, data });
  }

  /** Puts back what an earlier session changed. */
  restore(files: SavedFile[]): void {
    for (const file of files) if (file.kind === 'gone') this.#gone.add(keyOf(file.path));
    for (const file of files) this.#write(file);
  }

  /** What to save for a path, or null when the base image already says it all. */
  saved(path: string): SavedFile | null {
    const entry = this.#find(path);
    if (!entry) {
      return this.#base.has(keyOf(path)) ? { path, kind: 'gone', mtime: Date.now() } : null;
    }
    if (entry.children) return { path, kind: 'dir', mtime: entry.mtime };
    return { path, kind: 'file', mtime: entry.mtime, data: entry.data.slice(0, entry.size) };
  }

  // Calls from the firmware

  /** Answers one WASI call with its errno. Only waits for files that are not in memory yet. */
  handle(call: FileCall, args: number[]): number | Promise<number> {
    try {
      const wait = this.#waitFor(call, args);
      if (!wait) return this.#run(call, args);
      return wait.then(
        () => this.handle(call, args),
        () => EIO,
      );
    } catch (error) {
      if (error instanceof Errno) return error.code;
      throw error;
    }
  }

  #waitFor(call: FileCall, args: number[]): Promise<unknown> | null {
    if (!call.startsWith('path_')) return null;
    const [pointer, length] = call === 'path_filestat_get' || call === 'path_open' || call === 'path_filestat_set_times'
      ? [args[2]!, args[3]!]
      : [args[1]!, args[2]!];
    const path = this.#absolute(args[0]!, this.#text(pointer, length));
    let entry: Entry | undefined = this.#root;
    for (const part of split(path)) {
      if (entry?.pending) return entry.pending;
      entry = entry?.children?.get(part.toLowerCase());
    }
    if (entry?.pending) return entry.pending;
    if (call === 'path_open' && entry?.load && !(args[4]! & O_TRUNC)) {
      const target = entry;
      return target.load!().then((data) => {
        if (!target.load) return;
        target.data = data;
        target.size = data.length;
        target.load = null;
      });
    }
    return null;
  }

  #run(call: FileCall, a: number[]): number {
    switch (call) {
      case 'fd_close':
        return this.#open.delete(a[0]!) ? ESUCCESS : EBADF;
      case 'fd_fdstat_get':
        return this.#fdStat(a[0]!, a[1]!);
      case 'fd_fdstat_set_flags':
        this.#file(a[0]!).append = (a[1]! & FDFLAG_APPEND) !== 0;
        return ESUCCESS;
      case 'fd_filestat_get':
        return this.#stat(this.#file(a[0]!).entry, a[1]!);
      case 'fd_filestat_set_size':
        return this.#resize(this.#file(a[0]!).entry, a[1]!);
      case 'fd_prestat_get':
        if (a[0] !== ROOT_FD) return EBADF;
        this.#view().setUint32(a[1]!, 0, true);
        this.#view().setUint32(a[1]! + 4, 1, true);
        return ESUCCESS;
      case 'fd_prestat_dir_name':
        if (a[0] !== ROOT_FD) return EBADF;
        this.#bytes().set(this.#encoder.encode('/'), a[1]!);
        return ESUCCESS;
      case 'fd_read':
        return this.#read(this.#file(a[0]!), a[1]!, a[2]!, a[3]!);
      case 'fd_readdir':
        return this.#readDirectory(this.#file(a[0]!), a[1]!, a[2]!, a[3]!, a[4]!);
      case 'fd_seek':
        return this.#seek(this.#file(a[0]!), a[1]!, a[2]!, a[3]!);
      case 'fd_write':
        if (a[0] === 1 || a[0] === 2) return this.#print(a[1]!, a[2]!, a[3]!);
        return this.#writeTo(this.#file(a[0]!), a[1]!, a[2]!, a[3]!);
      case 'path_create_directory': {
        const path = this.#absolute(a[0]!, this.#text(a[1]!, a[2]!));
        if (this.#find(path)) return EEXIST;
        if (!this.#find(parentOf(path))) return ENOENT;
        this.#put(path, true);
        this.#options.changed(path);
        return ESUCCESS;
      }
      case 'path_filestat_get':
        return this.#stat(this.#existing(a[0]!, a[2]!, a[3]!), a[4]!);
      case 'path_filestat_set_times': {
        const entry = this.#existing(a[0]!, a[2]!, a[3]!);
        const flags = a[6]!;
        if (flags & 4) entry.mtime = a[5]! / 1e6;
        if (flags & 8) entry.mtime = Date.now();
        this.#options.changed(pathOf(entry));
        return ESUCCESS;
      }
      case 'path_open':
        return this.#openPath(a);
      case 'path_remove_directory': {
        const entry = this.#existing(a[0]!, a[1]!, a[2]!);
        if (!entry.children) return ENOTDIR;
        if (entry.children.size > 0) return ENOTEMPTY;
        return this.#remove(entry);
      }
      case 'path_rename':
        return this.#rename(this.#existing(a[0]!, a[1]!, a[2]!), this.#absolute(a[3]!, this.#text(a[4]!, a[5]!)));
      case 'path_unlink_file': {
        const entry = this.#existing(a[0]!, a[1]!, a[2]!);
        return entry.children ? EISDIR : this.#remove(entry);
      }
    }
  }

  #openPath(a: number[]): number {
    const path = this.#absolute(a[0]!, this.#text(a[2]!, a[3]!));
    const flags = a[4]!;
    let entry = this.#find(path);
    if (entry) {
      if (flags & O_CREAT && flags & O_EXCL) return EEXIST;
      if (flags & O_DIRECTORY && !entry.children) return ENOTDIR;
      if (flags & O_TRUNC && !entry.children) {
        entry.load = null;
        this.#resize(entry, 0);
      }
    } else {
      if (!(flags & O_CREAT)) return ENOENT;
      if (!this.#find(parentOf(path))?.children) return ENOENT;
      entry = this.#put(path, false);
      this.#options.changed(path);
    }
    const fd = this.#nextFd++;
    this.#open.set(fd, { entry, position: 0, append: (a[7]! & FDFLAG_APPEND) !== 0, listing: null });
    this.#view().setUint32(a[8]!, fd, true);
    return ESUCCESS;
  }

  #read(file: OpenFile, vectors: number, count: number, result: number): number {
    const { entry } = file;
    if (entry.children) return EISDIR;
    const memory = this.#bytes();
    let total = 0;
    for (const [pointer, length] of this.#vectors(vectors, count)) {
      const chunk = entry.data.subarray(file.position, Math.min(entry.size, file.position + length));
      memory.set(chunk, pointer);
      file.position += chunk.length;
      total += chunk.length;
      if (chunk.length < length) break;
    }
    this.#view().setUint32(result, total, true);
    return ESUCCESS;
  }

  #writeTo(file: OpenFile, vectors: number, count: number, result: number): number {
    const { entry } = file;
    if (entry.children) return EISDIR;
    if (file.append) file.position = entry.size;
    const memory = this.#bytes();
    let total = 0;
    for (const [pointer, length] of this.#vectors(vectors, count)) {
      const end = file.position + length;
      if (end > entry.data.length) {
        const grown = new Uint8Array(Math.max(end, entry.data.length * 2, 1024));
        grown.set(entry.data.subarray(0, entry.size));
        entry.data = grown;
      }
      if (file.position > entry.size) entry.data.fill(0, entry.size, file.position);
      entry.data.set(memory.subarray(pointer, pointer + length), file.position);
      file.position = end;
      entry.size = Math.max(entry.size, end);
      total += length;
    }
    this.#view().setUint32(result, total, true);
    this.#touch(entry);
    return ESUCCESS;
  }

  #seek(file: OpenFile, offset: number, whence: number, result: number): number {
    const from = whence === 0 ? 0 : whence === 1 ? file.position : file.entry.size;
    if (from + offset < 0) return EINVAL;
    file.position = from + offset;
    this.#view().setBigUint64(result, BigInt(file.position), true);
    return ESUCCESS;
  }

  #readDirectory(file: OpenFile, buffer: number, length: number, cookie: number, result: number): number {
    const { children } = file.entry;
    if (!children) return ENOTDIR;
    if (cookie === 0 || !file.listing) file.listing = [...children.values()];
    let used = 0;
    for (let i = cookie; i < file.listing.length && used < length; i++) {
      const entry = file.listing[i]!;
      const name = this.#encoder.encode(entry.name);
      const record = new Uint8Array(24 + name.length);
      const view = new DataView(record.buffer);
      view.setBigUint64(0, BigInt(i + 1), true);
      view.setBigUint64(8, BigInt(entry.ino), true);
      view.setUint32(16, name.length, true);
      view.setUint8(20, entry.children ? TYPE_DIRECTORY : TYPE_FILE);
      record.set(name, 24);
      // A record cut short at the end of the buffer tells the caller to ask for more.
      const fits = record.subarray(0, length - used);
      this.#bytes().set(fits, buffer + used);
      used += fits.length;
    }
    this.#view().setUint32(result, used, true);
    return ESUCCESS;
  }

  #rename(entry: Entry, target: string): number {
    const parent = this.#find(parentOf(target));
    if (!parent?.children || !entry.parent) return ENOENT;
    const old = this.#find(target);
    if (old && old !== entry) {
      if (old.children ? old.children.size > 0 : entry.children) return old.children ? ENOTEMPTY : ENOTDIR;
      this.#detach(old);
    }
    const before = pathsBelow(entry);
    this.#detach(entry);
    entry.name = split(target).at(-1)!;
    entry.parent = parent;
    parent.children.set(entry.name.toLowerCase(), entry);
    for (const path of [...before, ...pathsBelow(entry)]) this.#options.changed(path);
    return ESUCCESS;
  }

  #remove(entry: Entry): number {
    if (!entry.parent) return EPERM;
    const path = pathOf(entry);
    this.#detach(entry);
    this.#options.changed(path);
    return ESUCCESS;
  }

  #resize(entry: Entry, size: number): number {
    if (entry.children) return EISDIR;
    if (size > entry.data.length) {
      const grown = new Uint8Array(size);
      grown.set(entry.data.subarray(0, entry.size));
      entry.data = grown;
    } else if (size > entry.size) {
      entry.data.fill(0, entry.size, size);
    }
    entry.size = size;
    this.#touch(entry);
    return ESUCCESS;
  }

  #fdStat(fd: number, result: number): number {
    const stdio = fd < ROOT_FD;
    const entry = stdio ? null : this.#file(fd).entry;
    const view = this.#view();
    this.#bytes().fill(0, result, result + 24);
    view.setUint8(result, stdio ? TYPE_CHARACTER_DEVICE : entry!.children ? TYPE_DIRECTORY : TYPE_FILE);
    if (!stdio && this.#open.get(fd)?.append) view.setUint16(result + 2, FDFLAG_APPEND, true);
    view.setBigUint64(result + 8, 0xffffffffffffffffn, true);
    view.setBigUint64(result + 16, 0xffffffffffffffffn, true);
    return ESUCCESS;
  }

  #stat(entry: Entry, result: number): number {
    const view = this.#view();
    const time = BigInt(Math.max(0, Math.round(entry.mtime))) * 1_000_000n;
    this.#bytes().fill(0, result, result + 64);
    view.setBigUint64(result + 8, BigInt(entry.ino), true);
    view.setUint8(result + 16, entry.children ? TYPE_DIRECTORY : TYPE_FILE);
    view.setBigUint64(result + 24, 1n, true);
    view.setBigUint64(result + 32, BigInt(entry.size), true);
    view.setBigUint64(result + 40, time, true);
    view.setBigUint64(result + 48, time, true);
    view.setBigUint64(result + 56, time, true);
    return ESUCCESS;
  }

  #print(vectors: number, count: number, result: number): number {
    let total = 0;
    for (const [pointer, length] of this.#vectors(vectors, count)) {
      this.#options.print(this.#text(pointer, length));
      total += length;
    }
    this.#view().setUint32(result, total, true);
    return ESUCCESS;
  }

  // The firmware's memory. It can grow between calls, so never keep a view.

  #view(): DataView {
    return new DataView(this.#options.memory.buffer);
  }

  #bytes(): Uint8Array {
    return new Uint8Array(this.#options.memory.buffer);
  }

  #text(pointer: number, length: number): string {
    return this.#decoder.decode(this.#bytes().slice(pointer, pointer + length));
  }

  #vectors(pointer: number, count: number): [number, number][] {
    const view = this.#view();
    return Array.from({ length: count }, (_, i) => [
      view.getUint32(pointer + i * 8, true),
      view.getUint32(pointer + i * 8 + 4, true),
    ]);
  }

  // The tree

  #file(fd: number): OpenFile {
    if (fd === ROOT_FD && !this.#open.has(fd)) {
      this.#open.set(fd, { entry: this.#root, position: 0, append: false, listing: null });
    }
    const file = this.#open.get(fd);
    if (!file) throw new Errno(EBADF);
    return file;
  }

  #absolute(fd: number, path: string): string {
    const base = this.#file(fd).entry;
    return split(path.startsWith('/') ? path : `${pathOf(base)}/${path}`).join('/');
  }

  #existing(fd: number, pointer: number, length: number): Entry {
    const entry = this.#find(this.#absolute(fd, this.#text(pointer, length)));
    if (!entry) throw new Errno(ENOENT);
    return entry;
  }

  #find(path: string): Entry | undefined {
    let entry: Entry | undefined = this.#root;
    for (const part of split(path)) entry = entry?.children?.get(part.toLowerCase());
    return entry;
  }

  #make(name: string, parent: Entry | null, directory: boolean): Entry {
    return {
      ino: this.#nextIno++,
      name,
      parent,
      children: directory ? new Map() : null,
      data: EMPTY,
      size: 0,
      mtime: Date.now(),
      load: null,
      pending: null,
    };
  }

  /** Creates a path and any directory missing above it. */
  #put(path: string, directory: boolean): Entry {
    const parts = split(path);
    let entry = this.#root;
    parts.forEach((part, i) => {
      const key = part.toLowerCase();
      let next = entry.children!.get(key);
      if (!next) {
        next = this.#make(part, entry, directory || i < parts.length - 1);
        entry.children!.set(key, next);
      }
      entry = next;
    });
    return entry;
  }

  #write({ path, kind, mtime, data }: SavedFile): void {
    const old = this.#find(path);
    if (kind === 'gone') {
      if (old?.parent) this.#detach(old);
      return;
    }
    if (old && (old.children !== null) !== (kind === 'dir')) this.#detach(old);
    const entry = this.#put(path, kind === 'dir');
    entry.mtime = mtime;
    if (kind === 'dir') return;
    entry.data = data ?? EMPTY;
    entry.size = entry.data.length;
    entry.load = null;
  }

  #detach(entry: Entry): void {
    entry.parent?.children?.delete(entry.name.toLowerCase());
    entry.parent = null;
  }

  #touch(entry: Entry): void {
    entry.mtime = Date.now();
    if (entry.parent) this.#options.changed(pathOf(entry));
  }

  #isGone(key: string): boolean {
    for (let at = key; at; at = parentOf(at)) if (this.#gone.has(at)) return true;
    return false;
  }
}

function split(path: string): string[] {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '' && part !== '.') parts.push(part);
  }
  return parts;
}

function keyOf(path: string): string {
  return split(path).join('/').toLowerCase();
}

function parentOf(path: string): string {
  return split(path).slice(0, -1).join('/');
}

function pathOf(entry: Entry): string {
  return entry.parent ? `${pathOf(entry.parent)}/${entry.name}`.replace(/^\//, '') : entry.name;
}

function pathsBelow(entry: Entry): string[] {
  return [pathOf(entry), ...[...(entry.children?.values() ?? [])].flatMap(pathsBelow)];
}
