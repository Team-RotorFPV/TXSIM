/** Reads the official SD card archives in place. Nothing is inflated until it is opened. */

export interface ZipEntry {
  path: string;
  directory: boolean;
  size: number;
  /** Milliseconds since the epoch. */
  mtime: number;
  read: () => Promise<Uint8Array<ArrayBuffer>>;
}

const END_SIGNATURE = 0x06054b50;
const ENTRY_SIGNATURE = 0x02014b50;
const STORED = 0;
const DEFLATED = 8;

export function readZip(archive: ArrayBuffer): ZipEntry[] {
  const view = new DataView(archive);
  let end = archive.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== END_SIGNATURE) end--;
  if (end < 0) throw new Error('The SD card archive is damaged: it has no directory.');

  const entries: ZipEntry[] = [];
  const decoder = new TextDecoder();
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  for (let i = 0; i < count; i++) {
    if (view.getUint32(at, true) !== ENTRY_SIGNATURE) throw new Error('The SD card archive is damaged.');
    const method = view.getUint16(at + 10, true);
    const packed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(new Uint8Array(archive, at + 46, nameLength));
    entries.push({
      path: name.replace(/\/$/, ''),
      directory: name.endsWith('/'),
      size: view.getUint32(at + 24, true),
      mtime: dosTime(view.getUint16(at + 14, true), view.getUint16(at + 12, true)),
      read: () => inflate(archive, local, packed, method),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

async function inflate(
  archive: ArrayBuffer,
  local: number,
  packed: number,
  method: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const view = new DataView(archive);
  const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
  const bytes = new Uint8Array(archive, start, packed);
  if (method === STORED) return bytes.slice();
  if (method !== DEFLATED) throw new Error(`The SD card archive uses compression method ${method}.`);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function dosTime(date: number, time: number): number {
  return Date.UTC(
    1980 + (date >> 9),
    ((date >> 5) & 15) - 1,
    date & 31,
    time >> 11,
    (time >> 5) & 63,
    (time & 31) * 2,
  );
}
