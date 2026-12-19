import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { build } from 'vite';
import { createAppServer } from '../../server/http.ts';
import { checkRadioModel } from './model-check.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function launchBrowser(): Promise<Browser> {
  for (const options of [{ channel: 'msedge' as const }, { channel: 'chrome' as const }, {}]) {
    try {
      return await chromium.launch(options);
    } catch {
      // Try next installed browser.
    }
  }
  throw new Error('No Chromium/Edge/Chrome browser available for Playwright.');
}

async function readChannels(page: Page): Promise<number[]> {
  return page.locator('#channels output.channel-value').evaluateAll((els) =>
    els.map((el) => Number(el.textContent?.trim())),
  );
}

async function waitForChannel(
  page: Page,
  index: number,
  predicate: (us: number) => boolean,
  timeoutMs = 3000,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let last = NaN;
  while (Date.now() < deadline) {
    const ch = await readChannels(page);
    last = ch[index] ?? NaN;
    if (Number.isFinite(last) && predicate(last)) return last;
    await page.waitForTimeout(30);
  }
  throw new Error(`CH${index + 1} did not satisfy predicate within ${timeoutMs}ms (last=${last})`);
}

async function snapshotLcd(page: Page): Promise<number[]> {
  return page.locator('canvas.lcd').evaluate((canvas: HTMLCanvasElement) => {
    const ctx = canvas.getContext('2d')!;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    // Sample every 16th byte for fast comparison and non-uniformity checks.
    const sample: number[] = [];
    for (let i = 0; i < data.length; i += 64) sample.push(data[i]!, data[i + 1]!, data[i + 2]!);
    return sample;
  });
}

async function snapshotLcdRegion(page: Page, x: number, y: number, w: number, h: number): Promise<number[]> {
  return page.locator('canvas.lcd').evaluate(
    (canvas: HTMLCanvasElement, rect) => {
      const ctx = canvas.getContext('2d')!;
      const data = ctx.getImageData(rect.x, rect.y, rect.w, rect.h).data;
      const sample: number[] = [];
      for (let i = 0; i < data.length; i += 16) sample.push(data[i]!, data[i + 1]!, data[i + 2]!);
      return sample;
    },
    { x, y, w, h },
  );
}

function diffRatio(a: number[], b: number[]): number {
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i]! - b[i]!) > 8) diff++;
  }
  return diff / a.length;
}

describe('EdgeTX real WASM browser verification', { timeout: 180_000 }, () => {
  let server: ReturnType<typeof createAppServer>;
  let baseUrl = '';
  let browser: Browser;
  let tempDist = '';

  before(async () => {
    tempDist = mkdtempSync(path.join(tmpdir(), 'txsim-fw-dist-'));
    await build({
      root: ROOT,
      build: { outDir: tempDist, emptyOutDir: true },
      logLevel: 'silent',
      // Read control projections from the mounted transmitter in the test build only.
      plugins: [{
        name: 'txsim-test-radio',
        enforce: 'pre',
        transform(code, id) {
          if (id.endsWith('/src/main.ts')) {
            return code + "\nObject.defineProperty(window, 'txsimTestRadio', {get: () => radio});";
          }
        },
      }],
    });
    server = createAppServer(tempDist);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
    browser = await launchBrowser();
  });

  after(async () => {
    await browser?.close();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    if (tempDist) rmSync(tempDist, { recursive: true, force: true });
  });

  test('the 3D transmitter routes all 41 front controls and moves real EdgeTX channels', async () => {
    await checkRadioModel(browser, baseUrl);
  });

  test('boots TX16S EdgeTX, responds to sticks/switches/6pos/trims/menus/touch, persists settings, and power cycles', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    const errors: string[] = [];
    let soundsStatus = 0;
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    page.on('response', (res) => {
      if (res.url().endsWith('/firmware/edgetx-sdcard-sounds-en-2.12.3.zip')) {
        soundsStatus = res.status();
      }
    });

    await page.goto(baseUrl);
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'on',
      null,
      { timeout: 20_000 },
    );

    const statusText = await page.locator('#status-text').textContent();
    assert.equal(statusText, 'EdgeTX 3.0.0-rc1');
    assert.equal(await page.evaluate(() => globalThis.crossOriginIsolated), true);

    // Wait for steady-state 1-second channel stream rate (~25-50 Hz)
    await page.waitForFunction(
      () => {
        const text = document.querySelector('#channels .rate')?.textContent ?? '';
        const m = text.match(/(\d+)\s*Hz/);
        return m !== null && Number(m[1]) >= 25;
      },
      null,
      { timeout: 5000 },
    );
    const rateText = (await page.locator('#channels .rate').textContent()) ?? '';
    const hz = parseInt(rateText, 10);
    assert.ok(hz >= 25 && hz <= 55, `Expected ~25-50 Hz channel rate, got ${rateText}`);

    // Verify boot channels (Mode 2 AETR, thr low, switches up, six=1)
    await waitForChannel(page, 2, (v) => v <= 1000);
    const boot = await readChannels(page);
    assert.equal(boot.length, 16);
    assert.ok(boot.every((v) => Number.isInteger(v) && v >= 500 && v <= 2500));
    assert.ok(Math.abs(boot[0]! - 1500) <= 5, `CH1 boot=${boot[0]}`);
    assert.ok(Math.abs(boot[1]! - 1500) <= 5, `CH2 boot=${boot[1]}`);
    assert.ok(boot[2]! <= 1000, `CH3 thr boot=${boot[2]}`);
    assert.ok(Math.abs(boot[3]! - 1500) <= 5, `CH4 boot=${boot[3]}`);
    assert.ok(boot[4]! <= 1230, `CH5 six=1 boot=${boot[4]}`);

    // LCD has real rendered non-uniform EdgeTX graphics
    const homeLcd = await snapshotLcd(page);
    const uniqueBytes = new Set(homeLcd).size;
    assert.ok(uniqueBytes > 20, `Expected rich EdgeTX LCD image, unique samples=${uniqueBytes}`);

    // Sound toggle starts off and local sound pack loads without blocking startup
    assert.equal(await page.locator('#sound').isHidden(), false);
    assert.equal(await page.locator('#sound-text').textContent(), 'Sound off');
    await page.locator('#sound').click();
    assert.equal(await page.locator('#sound-text').textContent(), 'Sound on');
    await page.locator('#sound').click();
    assert.equal(await page.locator('#sound-text').textContent(), 'Sound off');
    assert.equal(soundsStatus, 200, 'Expected local edgetx-sdcard-sounds-en-2.12.3.zip to load with 200 OK');

    // Mode 2 sticks: AIL right increases CH1, ELE forward decreases CH2, THR up increases & holds CH3, RUD right increases CH4
    await page.keyboard.down('ArrowRight');
    const ch1High = await waitForChannel(page, 0, (v) => v > 1800);
    assert.ok(ch1High > 1800);
    await page.keyboard.up('ArrowRight');
    await waitForChannel(page, 0, (v) => Math.abs(v - 1500) <= 10);

    await page.keyboard.down('ArrowUp');
    const ch2Low = await waitForChannel(page, 1, (v) => v < 1200);
    assert.ok(ch2Low < 1200, `Pitch forward must decrease CH2, got ${ch2Low}`);
    await page.keyboard.up('ArrowUp');
    await waitForChannel(page, 1, (v) => Math.abs(v - 1500) <= 10);

    await page.keyboard.down('KeyW');
    const ch3Mid = await waitForChannel(page, 2, (v) => v > 1300);
    await page.keyboard.up('KeyW');
    await page.waitForTimeout(200);
    const ch3Held = (await readChannels(page))[2]!;
    assert.ok(ch3Held >= ch3Mid - 10 && ch3Held > 1300, `Throttle must hold after release (${ch3Held})`);
    await page.keyboard.down('KeyS');
    await waitForChannel(page, 2, (v) => v <= 1000);
    await page.keyboard.up('KeyS');

    await page.keyboard.down('KeyD');
    const ch4High = await waitForChannel(page, 3, (v) => v > 1800);
    assert.ok(ch4High > 1800);
    await page.keyboard.up('KeyD');
    await waitForChannel(page, 3, (v) => Math.abs(v - 1500) <= 10);

    // 6-position selector: verify all 6 ArduPilot Copter flight mode bands on CH5
    const bands: [number, number][] = [
      [500, 1230],
      [1231, 1360],
      [1361, 1490],
      [1491, 1620],
      [1621, 1749],
      [1750, 2500],
    ];
    for (let pos = 1; pos <= 6; pos++) {
      await page.locator(`#controls input[name="six"][value="${pos}"]`).check();
      const [min, max] = bands[pos - 1]!;
      const val = await waitForChannel(page, 4, (v) => v >= min && v <= max);
      assert.ok(val >= min && val <= max, `6POS ${pos} CH5=${val} not in ${min}..${max}`);
    }
    await page.locator('#controls input[name="six"][value="1"]').check();
    await waitForChannel(page, 4, (v) => v <= 1230);

    // Knobs, sliders, switches & momentary SH
    await page.locator('#controls input[aria-label="S1, left knob"]').fill('1');
    await page.locator('#controls input[aria-label="S1, left knob"]').dispatchEvent('input');
    await waitForChannel(page, 5, (v) => v > 1900);

    await page.locator('#controls input[aria-label="LS, left slider"]').fill('-1');
    await page.locator('#controls input[aria-label="LS, left slider"]').dispatchEvent('input');
    await waitForChannel(page, 7, (v) => v < 1100);

    await page.locator('#controls button[aria-label="Switch SH, hold for down"]').dispatchEvent('pointerdown', { button: 0, pointerId: 1 });
    await waitForChannel(page, 15, (v) => v > 1900);
    await page.locator('#controls button[aria-label="Switch SH, hold for down"]').dispatchEvent('lostpointercapture', { pointerId: 1 });
    await waitForChannel(page, 15, (v) => v < 1100);

    // SG -> CH17 post-mixer response visible in EdgeTX Channel Monitor (CHANNELS 17-24)
    const teleKey = page.locator('button.key', { hasText: 'TELE' });
    await teleKey.dispatchEvent('pointerdown', { button: 0, pointerId: 1 });
    await page.waitForTimeout(900);
    await teleKey.dispatchEvent('lostpointercapture', { pointerId: 1 });
    await page.waitForTimeout(300);
    await page.locator('button[aria-label="Next page (PAGE+)"]').click();
    await page.waitForTimeout(250);
    await page.locator('button[aria-label="Next page (PAGE+)"]').click();
    await page.waitForTimeout(300);

    const ch17RightUp = await snapshotLcdRegion(page, 130, 58, 100, 30);
    await page.keyboard.press('Digit7');
    await page.waitForTimeout(150);
    await page.keyboard.press('Digit7');
    await page.waitForTimeout(300);
    const ch17RightDown = await snapshotLcdRegion(page, 130, 58, 100, 30);
    assert.ok(diffRatio(ch17RightUp, ch17RightDown) > 0.3, 'CH17 bar on EdgeTX Channel Monitor must respond to SG');

    await page.keyboard.down('ShiftLeft');
    await page.keyboard.press('Digit7');
    await page.waitForTimeout(150);
    await page.keyboard.press('Digit7');
    await page.keyboard.up('ShiftLeft');
    await page.waitForTimeout(200);
    await page.locator('button.key', { hasText: 'RTN' }).click();
    await page.waitForTimeout(250);

    // Menu navigation with keys, rotary encoder wheel, and touchscreen
    await page.locator('button.key', { hasText: 'MDL' }).click();
    await page.waitForTimeout(250);
    const mdlLcd = await snapshotLcd(page);
    assert.ok(diffRatio(homeLcd, mdlLcd) > 0.15, 'MDL button should open Model Setup on LCD');

    await page.locator('button[aria-label="Wheel forward"]').click();
    await page.waitForTimeout(150);
    await page.locator('button[aria-label="Next page (PAGE+)"]').click();
    await page.waitForTimeout(250);
    const pageLcd = await snapshotLcd(page);
    assert.ok(diffRatio(mdlLcd, pageLcd) > 0.05, 'PAGE+ should change Model menu page on LCD');

    // Return home via RTN
    await page.locator('button.key', { hasText: 'RTN' }).click();
    await page.waitForTimeout(250);
    const backHomeLcd = await snapshotLcd(page);
    assert.ok(diffRatio(homeLcd, backHomeLcd) < 0.08, 'RTN should return to home screen');

    // Open Quick Menu via SYS and tap touchscreen
    await page.locator('button.key', { hasText: 'SYS' }).click();
    let sysLcd = await snapshotLcd(page);
    for (let i = 0; i < 10 && diffRatio(homeLcd, sysLcd) <= 0.1; i++) {
      await page.waitForTimeout(150);
      sysLcd = await snapshotLcd(page);
    }
    assert.ok(diffRatio(homeLcd, sysLcd) > 0.1, 'SYS button should open menu on LCD');

    // Touch tap on LCD ("Radio Setup" tile around x=200, y=80 on 480x272)
    const lcdBox = await page.locator('canvas.lcd').boundingBox();
    assert.ok(lcdBox);
    await page.mouse.click(lcdBox.x + lcdBox.width * (200 / 480), lcdBox.y + lcdBox.height * (80 / 272));
    await page.waitForTimeout(300);
    const touchLcd = await snapshotLcd(page);
    assert.ok(diffRatio(sysLcd, touchLcd) > 0.05, 'Touch tap on LCD should activate item');

    await page.locator('button.key', { hasText: 'RTN' }).click();
    await page.waitForTimeout(200);
    await page.locator('button.key', { hasText: 'RTN' }).click();
    await page.waitForTimeout(200);

    // Physical trim short clicks (Shift+ArrowRight = T1+ -> CH1, Shift+KeyD = T4+ -> CH4) + IndexedDB persistence
    for (const key of ['ArrowRight', 'KeyD']) {
      await page.keyboard.down('ShiftLeft');
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press(key);
        await page.waitForTimeout(180);
      }
      await page.keyboard.up('ShiftLeft');
      await page.waitForTimeout(100);
    }
    const trimmedCh1 = await waitForChannel(page, 0, (v) => v >= 1506);
    const trimmedCh4 = await waitForChannel(page, 3, (v) => v >= 1506);
    assert.ok(trimmedCh1 >= 1506, `Expected trimmed CH1 >= 1506, got ${trimmedCh1}`);
    assert.ok(trimmedCh4 >= 1506, `Expected trimmed CH4 >= 1506, got ${trimmedCh4}`);

    // Power cycle off -> on (startFirmware awaits previous destroy's SD flush)
    await page.locator('button[aria-label="Power"]').click();
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'off',
      null,
      { timeout: 10_000 },
    );
    assert.equal(await page.locator('#channels output.channel-value').first().textContent(), '····');

    await page.locator('button[aria-label="Power"]').click();
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'on',
      null,
      { timeout: 20_000 },
    );
    const afterPowerCycleCh1 = await waitForChannel(page, 0, (v) => v >= 1506);
    const afterPowerCycleCh4 = await waitForChannel(page, 3, (v) => v >= 1506);
    assert.ok(afterPowerCycleCh1 >= 1506, `Expected CH1 >= 1506 after power cycle, got ${afterPowerCycleCh1}`);
    assert.ok(afterPowerCycleCh4 >= 1506, `Expected CH4 >= 1506 after power cycle, got ${afterPowerCycleCh4}`);

    // Reload the entire page and verify trimmed CH1 & CH4 persist from IndexedDB
    await page.reload();
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'on',
      null,
      { timeout: 20_000 },
    );
    const persistedCh1 = await waitForChannel(page, 0, (v) => v >= 1506);
    const persistedCh4 = await waitForChannel(page, 3, (v) => v >= 1506);
    assert.ok(persistedCh1 >= 1506, `Expected persisted trimmed CH1 >= 1506 after reload, got ${persistedCh1}`);
    assert.ok(persistedCh4 >= 1506, `Expected persisted trimmed CH4 >= 1506 after reload, got ${persistedCh4}`);

    assert.deepEqual(errors, [], `Unexpected console/page errors: ${errors.join('; ')}`);
    await context.close();
  });

  test('stops forwarding channels and terminates workers on runtime crash, then recovers via power cycle', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await context.addInitScript(() => {
      const OrigWorker = window.Worker;
      const tracked: { url: string; worker: Worker }[] = [];
      (window as unknown as { __trackedWorkers: typeof tracked }).__trackedWorkers = tracked;
      window.Worker = class extends OrigWorker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options);
          tracked.push({ url: String(url), worker: this });
        }
      };
    });

    const page = await context.newPage();
    await page.goto(baseUrl);
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'on',
      null,
      { timeout: 20_000 },
    );
    await waitForChannel(page, 2, (v) => v <= 1000);

    // Simulate a runtime error on a firmware thread worker after startup
    await page.evaluate(() => {
      const tracked = (window as unknown as { __trackedWorkers: { url: string; worker: Worker }[] }).__trackedWorkers;
      const target = tracked.find((w) => w.url.includes('thread-worker'));
      if (!target) throw new Error('No thread-worker found');
      target.worker.dispatchEvent(new ErrorEvent('error', { message: 'simulated runtime crash' }));
    });

    // Stale detection must mark the channel link as Stalled/idle once forwarding stops
    await page.waitForFunction(
      () =>
        document.querySelector('#channels .rate')?.textContent?.trim() === 'Stalled' &&
        document.querySelector('#channels')?.classList.contains('idle'),
      null,
      { timeout: 5000 },
    );

    // Power cycle off -> on recovers cleanly with fresh workers
    await page.locator('button[aria-label="Power"]').click();
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'off',
      null,
      { timeout: 5000 },
    );
    await page.locator('button[aria-label="Power"]').click();
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'on',
      null,
      { timeout: 20_000 },
    );
    const recoveredCh3 = await waitForChannel(page, 2, (v) => v <= 1000);
    assert.ok(recoveredCh3 <= 1000);
    await context.close();
  });

  test('times out bounded hung startup and recovers via power cycle', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();

    let stallSd = true;
    await page.route('**/firmware/c480x272.zip', async (route) => {
      if (stallSd) return; // Hold open until boot timeout fires
      await route.continue();
    });

    await page.goto(baseUrl);
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'failed',
      null,
      { timeout: 25_000 },
    );

    // Unblock SD card asset and power cycle to recover
    stallSd = false;
    await page.locator('button[aria-label="Power"]').click();
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'on',
      null,
      { timeout: 20_000 },
    );
    const ch3 = await waitForChannel(page, 2, (v) => v <= 1000);
    assert.ok(ch3 <= 1000);
    await context.close();
  });

  test('awaits delayed stop (>2s) and delayed SD flush (>1s) before rebooting on immediate restart and survives reload', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await context.addInitScript(() => {
      const OrigWorker = window.Worker;
      const log: string[] = [];
      (window as unknown as { __fwLifecycle: string[] }).__fwLifecycle = log;
      let hostCount = 0;
      let sdCount = 0;

      window.Worker = class extends OrigWorker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options);
          const urlStr = String(url);
          if (urlStr.includes('host-worker')) {
            const id = ++hostCount;
            const origPost = this.postMessage.bind(this);
            this.postMessage = (msg: unknown, transfer?: Transferable[]) => {
              if (id === 1 && msg && typeof msg === 'object' && (msg as { type?: string }).type === 'stop') {
                log.push('host1:stop-delayed');
                setTimeout(() => (transfer !== undefined ? origPost(msg, transfer) : origPost(msg)), 2500);
                return;
              }
              if (transfer !== undefined) origPost(msg, transfer);
              else origPost(msg);
            };
            this.addEventListener('message', (event) => {
              if (id === 1 && event.data?.type === 'stopped') {
                log.push('host1:stopped');
              }
            });
          } else if (urlStr.includes('sd-worker')) {
            const id = ++sdCount;
            const origPost = this.postMessage.bind(this);
            this.postMessage = (msg: unknown, transfer?: Transferable[]) => {
              const type = msg && typeof msg === 'object' ? (msg as { type?: string }).type : undefined;
              if (id === 2 && type === 'open') {
                log.push('sd2:open');
              }
              if (id === 1 && type === 'flush') {
                log.push('sd1:flush-delayed');
                setTimeout(() => (transfer !== undefined ? origPost(msg, transfer) : origPost(msg)), 1500);
                return;
              }
              if (transfer !== undefined) origPost(msg, transfer);
              else origPost(msg);
            };
            this.addEventListener('message', (event) => {
              if (id === 1 && event.data?.type === 'flushed') {
                log.push('sd1:flushed');
              }
            });
          }
        }
      };
    });

    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.goto(baseUrl);
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'on',
      null,
      { timeout: 20_000 },
    );
    await waitForChannel(page, 2, (v) => v <= 1000);

    // Apply physical trim on CH1 so model1.yml must persist across shutdown.
    await page.keyboard.down('ShiftLeft');
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(180);
    }
    await page.keyboard.up('ShiftLeft');
    const trimmedCh1 = await waitForChannel(page, 0, (v) => v >= 1506);
    assert.ok(trimmedCh1 >= 1506);

    // Power off and immediately restart while stop (2.5s) and flush (1.5s) are delayed.
    await page.locator('button[aria-label="Power"]').click();
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'off',
      null,
      { timeout: 1000 },
    );
    await page.locator('button[aria-label="Power"]').click();
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'on',
      null,
      { timeout: 25_000 },
    );

    const lifecycle = await page.evaluate(() => (window as unknown as { __fwLifecycle: string[] }).__fwLifecycle);
    const flushedAt = lifecycle.indexOf('sd1:flushed');
    const secondOpenAt = lifecycle.indexOf('sd2:open');
    assert.ok(flushedAt !== -1, `Expected sd1:flushed in lifecycle: ${lifecycle.join(', ')}`);
    assert.ok(secondOpenAt > flushedAt, `Expected sd2:open after sd1:flushed, got: ${lifecycle.join(', ')}`);

    const afterRestartCh1 = await waitForChannel(page, 0, (v) => v >= 1506);
    assert.ok(afterRestartCh1 >= 1506, `Expected CH1 >= 1506 after delayed shutdown restart, got ${afterRestartCh1}`);

    // Full page reload must also read the committed IndexedDB state.
    await page.reload();
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'on',
      null,
      { timeout: 20_000 },
    );
    const afterReloadCh1 = await waitForChannel(page, 0, (v) => v >= 1506);
    assert.ok(afterReloadCh1 >= 1506, `Expected CH1 >= 1506 after reload, got ${afterReloadCh1}`);

    assert.deepEqual(errors, [], `Unexpected console/page errors: ${errors.join('; ')}`);
    await context.close();
  });

  test('reports persistence failure on reboot when shutdown flush times out instead of silently loading an older card', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await context.addInitScript(() => {
      const OrigWorker = window.Worker;
      let sdCount = 0;

      window.Worker = class extends OrigWorker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options);
          if (String(url).includes('sd-worker')) {
            const id = ++sdCount;
            const origPost = this.postMessage.bind(this);
            this.postMessage = (msg: unknown, transfer?: Transferable[]) => {
              if (id === 1 && msg && typeof msg === 'object' && (msg as { type?: string }).type === 'flush') {
                // Simulate hung IndexedDB commit on first shutdown only.
                return;
              }
              if (transfer !== undefined) origPost(msg, transfer);
              else origPost(msg);
            };
          }
        }
      };
    });

    const page = await context.newPage();
    await page.goto(baseUrl);
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'on',
      null,
      { timeout: 20_000 },
    );
    await waitForChannel(page, 2, (v) => v <= 1000);

    await page.locator('button[aria-label="Power"]').click();
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'off',
      null,
      { timeout: 1000 },
    );

    // Immediate restart must surface the flush timeout failure rather than silently booting an older card.
    await page.locator('button[aria-label="Power"]').click();
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'failed',
      null,
      { timeout: 15_000 },
    );
    const detail = (await page.locator('.lcd-message.failed .detail').textContent()) ?? '';
    assert.match(detail, /IndexedDB|saving SD card/i);

    // Explicit retry after acknowledging the failure recovers cleanly.
    await page.locator('button[aria-label="Power"]').click();
    await page.waitForFunction(
      () => document.querySelector('#status')?.getAttribute('data-phase') === 'on',
      null,
      { timeout: 20_000 },
    );
    const ch3 = await waitForChannel(page, 2, (v) => v <= 1000);
    assert.ok(ch3 <= 1000);
    await context.close();
  });
});
