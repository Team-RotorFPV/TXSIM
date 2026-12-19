import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SdFlushQueue } from '../../src/firmware/persist.ts';
import { SdCard } from '../../src/firmware/sdcard.ts';
import {
  AXIS_INDEX,
  KEY_INDEX,
  MIN_PRESS_MS,
  MIN_RELEASE_MS,
  PressScheduler,
  SWITCH_INDEX,
  TRIM_INDEX,
  axisToAdc,
  initAnalogs,
  mapEventToHardware,
  mapKeyOrTrim,
  sixToAdc,
} from '../../src/firmware/tx16s.ts';
import { parseMemoryImport } from '../../src/firmware/wasi.ts';
import { readZip } from '../../src/firmware/zip.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('firmware unit tests', () => {
  test('parses env.memory limits from the real TX16S WASM module', () => {
    const wasm = new Uint8Array(readFileSync(path.join(ROOT, 'public/firmware/edgetx-tx16s-simulator.wasm')));
    const mem = parseMemoryImport(wasm);
    assert.deepEqual(mem, { initial: 123, maximum: 32768 });
  });

  test('reads and inflates entries from bundled c480x272.zip', async () => {
    const raw = readFileSync(path.join(ROOT, 'public/firmware/c480x272.zip'));
    const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const entries = readZip(buf);
    assert.ok(entries.length > 100);
    const version = entries.find((e) => e.path === 'edgetx.sdcard.version');
    assert.ok(version);
    const text = new TextDecoder().decode(await version.read()).trim();
    assert.ok(text.length > 0);
  });

  test('SdCard preserves defaults over zip and restored changes over defaults', async () => {
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
    const changed: string[] = [];
    const sd = new SdCard({
      memory,
      changed: (p) => changed.push(p),
      print: () => {},
    });

    const enc = new TextEncoder();
    sd.addDefault('RADIO/radio.yml', enc.encode('default-radio'), 1000);
    sd.mount([
      {
        path: 'RADIO/radio.yml',
        directory: false,
        size: 3,
        mtime: 500,
        read: async () => enc.encode('zip'),
      },
      {
        path: 'MODELS/extra.txt',
        directory: false,
        size: 5,
        mtime: 500,
        read: async () => enc.encode('extra'),
      },
    ]);
    sd.restore([
      { path: 'RADIO/radio.yml', kind: 'file', mtime: 2000, data: enc.encode('user-saved') },
      { path: 'MODELS/extra.txt', kind: 'gone', mtime: 2000 },
    ]);

    assert.equal(new TextDecoder().decode(sd.saved('RADIO/radio.yml')?.data), 'user-saved');
    assert.equal(sd.saved('MODELS/extra.txt')?.kind, 'gone');
    assert.deepEqual(changed, []);
  });

  test('TX16S axis, switch, key and physical trim mappings match EdgeTX', () => {
    assert.deepEqual(AXIS_INDEX, { rud: 0, thr: 1, ail: 3, ele: 2, S1: 4, S2: 6, LS: 7, RS: 8 });
    assert.deepEqual(SWITCH_INDEX, { SA: 0, SB: 1, SC: 2, SD: 3, SE: 4, SF: 5, SG: 6, SH: 7 });
    assert.equal(KEY_INDEX.SYS, 13);
    assert.equal(KEY_INDEX.MDL, 11);
    assert.equal(KEY_INDEX.TELE, 12);
    assert.equal(KEY_INDEX['PAGE-'], 3);
    assert.equal(KEY_INDEX['PAGE+'], 4);
    assert.equal(KEY_INDEX.ENTER, 2);
    assert.equal(KEY_INDEX.RTN, 1);

    // Physical trim rockers: T4=0, T3=1, T2=2, T1=3, T5=4, T6=5
    assert.equal(TRIM_INDEX['T4-'], 0);
    assert.equal(TRIM_INDEX['T4+'], 1);
    assert.equal(TRIM_INDEX['T3-'], 2);
    assert.equal(TRIM_INDEX['T3+'], 3);
    assert.equal(TRIM_INDEX['T2-'], 4);
    assert.equal(TRIM_INDEX['T2+'], 5);
    assert.equal(TRIM_INDEX['T1-'], 6);
    assert.equal(TRIM_INDEX['T1+'], 7);
    assert.equal(TRIM_INDEX['T5-'], 8);
    assert.equal(TRIM_INDEX['T6+'], 11);

    assert.equal(axisToAdc(-1), 0);
    assert.equal(axisToAdc(0), 2048);
    assert.equal(axisToAdc(1), 4096);
    assert.equal(sixToAdc(1), 0);
    assert.equal(sixToAdc(6), 4096);

    const analogs = initAnalogs(new SharedArrayBuffer(32 * 4));
    assert.equal(analogs[AXIS_INDEX.thr], 0);
    assert.equal(analogs[AXIS_INDEX.ail], 2048);
    assert.equal(analogs[5], 0);

    assert.deepEqual(mapKeyOrTrim('T4+', true), { type: 'trim', index: 1, down: true });
    assert.deepEqual(mapKeyOrTrim('SYS', false), { type: 'key', index: 13, down: false });
    assert.equal(mapKeyOrTrim('POWER', true), null);
    assert.deepEqual(mapEventToHardware({ type: 'touch', phase: 'down', x: 500, y: -5 }), {
      type: 'touch',
      down: true,
      x: 479,
      y: 0,
    });
  });

  test('PressScheduler enforces minimum hold, immediate release after hold, and inter-click gap', async () => {
    const events: { id: string; down: boolean; at: number }[] = [];
    const start = performance.now();
    const scheduler = new PressScheduler((id, down) => {
      events.push({ id, down, at: performance.now() - start });
    });

    // Fast click: down then up in 2ms -> release delayed >= MIN_PRESS_MS
    scheduler.send('SYS', true);
    scheduler.send('SYS', false);
    // Second click right away -> press delayed >= MIN_RELEASE_MS after first release
    scheduler.send('SYS', true);
    scheduler.send('SYS', false);

    await new Promise((r) => setTimeout(r, MIN_PRESS_MS * 2 + MIN_RELEASE_MS + 60));
    scheduler.clear();

    assert.equal(events.length, 4);
    assert.deepEqual(
      events.map((e) => e.down),
      [true, false, true, false],
    );
    assert.ok(events[1]!.at - events[0]!.at >= MIN_PRESS_MS - 10);
    assert.ok(events[2]!.at - events[1]!.at >= MIN_RELEASE_MS - 10);
    assert.ok(events[3]!.at - events[2]!.at >= MIN_PRESS_MS - 10);
  });

  test('bundles official English sound pack with SOUNDS/en layout and non-interfering lazy mount', async () => {
    const raw = readFileSync(path.join(ROOT, 'public/firmware/edgetx-sdcard-sounds-en-2.12.3.zip'));
    const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const entries = readZip(buf);
    assert.ok(entries.length > 700);
    assert.ok(entries.every((e) => e.path.startsWith('SOUNDS/en/')));
    assert.ok(entries.some((e) => e.path === 'SOUNDS/en/SYSTEM/0000.wav'));

    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
    const changed: string[] = [];
    const sd = new SdCard({
      memory,
      changed: (p) => changed.push(p),
      print: () => {},
    });

    const enc = new TextEncoder();
    sd.mount([
      { path: 'SOUNDS', directory: true, size: 0, mtime: 500, read: async () => new Uint8Array(0) },
    ]);
    let resolveSounds!: () => void;
    const arrival = new Promise<void>((resolve) => {
      resolveSounds = resolve;
    }).then(() => {
      sd.mount(entries);
    });
    sd.mountLater('SOUNDS', arrival);
    sd.restore([
      { path: 'SOUNDS/en/SYSTEM/0000.wav', kind: 'file', mtime: 2000, data: enc.encode('custom-wav') },
    ]);

    resolveSounds();
    await arrival;

    assert.equal(new TextDecoder().decode(sd.saved('SOUNDS/en/SYSTEM/0000.wav')?.data), 'custom-wav');
    assert.deepEqual(changed, []);
  });

  test('default model1.yml maps CH1-CH16 intact and adds SG on CH17 (destCh 16)', () => {
    const yml = readFileSync(path.join(ROOT, 'public/firmware/defaults/MODELS/model1.yml'), 'utf8');
    assert.match(yml, /destCh:\s*15[\s\S]*?srcRaw:\s*"SH"/);
    assert.match(yml, /destCh:\s*16[\s\S]*?srcRaw:\s*"SG"/);
  });

  test('SdFlushQueue preserves pending writes on failure and retries on subsequent flush', async () => {
    let failNext = true;
    const savedBatches: string[][] = [];
    const queue = new SdFlushQueue(async (paths) => {
      if (failNext) {
        failNext = false;
        throw new Error('indexeddb write failed');
      }
      savedBatches.push([...paths].sort());
    }, 10);

    queue.mark('MODELS/model1.yml');
    await assert.rejects(() => queue.flush(), /indexeddb write failed/);
    assert.equal(queue.pendingCount, 1, 'failed paths must stay queued for retry');

    queue.mark('RADIO/radio.yml');
    await queue.flush();
    assert.equal(queue.pendingCount, 0);
    assert.deepEqual(savedBatches, [['MODELS/model1.yml', 'RADIO/radio.yml']]);
  });

  test('SdFlushQueue serializes overlapping flushes and commits writes added mid-save', async () => {
    const savedBatches: string[][] = [];
    let releaseFirst!: () => void;
    let markFirstEntered!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      markFirstEntered = resolve;
    });
    let firstCall = true;
    const queue = new SdFlushQueue(async (paths) => {
      if (firstCall) {
        firstCall = false;
        markFirstEntered();
        await new Promise<void>((r) => {
          releaseFirst = r;
        });
      }
      savedBatches.push([...paths].sort());
    }, 1000);

    queue.mark('MODELS/model1.yml');
    const firstFlush = queue.flush();
    await firstEntered;

    // While first save is still in flight, another path becomes dirty and shutdown calls flush().
    queue.mark('RADIO/radio.yml');
    let secondSettled = false;
    const secondFlush = queue.flush().then(() => {
      secondSettled = true;
    });

    await new Promise<void>((r) => setImmediate(r));
    assert.equal(secondSettled, false, 'second flush must wait until first commit finishes');

    releaseFirst();
    await Promise.all([firstFlush, secondFlush]);
    assert.equal(secondSettled, true);
    assert.equal(queue.pendingCount, 0);
    assert.deepEqual(savedBatches, [['MODELS/model1.yml'], ['RADIO/radio.yml']]);
  });
});
