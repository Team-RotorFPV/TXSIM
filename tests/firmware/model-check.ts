import assert from 'node:assert/strict';
import path from 'node:path';
import type { Browser } from 'playwright';
import type { RadioHandle, RadioView } from '../../src/radio/types.ts';

declare global {
  interface Window {
    txsimTestRadio: RadioHandle;
  }
}

/** Real production meshes, pointer handler and mixer running together. */
export async function checkRadioModel(browser: Browser, url: string) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const capture = process.env.TXSIM_RENDER_DIR;
  const canvas = page.locator('#radio canvas');
  const frame = () => page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const pose = async (view: RadioView) => {
    await page.selectOption('#camera-view', view);
    await frame();
    if (capture) await canvas.screenshot({ path: path.join(capture, view + '.png') });
  };
  const positions = () => page.evaluate(() => {
    const bounds = document.querySelector('#radio canvas')!.getBoundingClientRect();
    return Object.fromEntries(Object.entries(window.txsimTestRadio.getControlHitPositions!())
      .map(([id, p]) => [id, { ...p, x: p.x + bounds.left, y: p.y + bounds.top }]));
  });
  const checkFront = async () => {
    const hits = await positions();
    assert.equal(Object.keys(hits).length, 41);
    const misses = await page.evaluate(entries => {
      const canvas = document.querySelector('#radio canvas')!;
      const hint = document.getElementById('hint')!;
      const failures: string[] = [];
      for (const [id, p] of Object.entries(entries)) {
        canvas.dispatchEvent(new PointerEvent('pointermove', {
          clientX: Math.round(p.x), clientY: Math.round(p.y), pointerType: 'mouse', pointerId: 19,
        }));
        if (!p.visible || hint.textContent !== p.label) failures.push(id + ' picked ' + hint.textContent);
      }
      canvas.dispatchEvent(new PointerEvent('pointermove', {clientX: 2, clientY: 3}));
      return failures;
    }, hits);
    assert.deepEqual(misses, []);
    return hits;
  };
  const waitChannel = (index: number, low: number, high: number) =>
    page.waitForFunction(({ index, low, high }) => {
      const v = Number(document.querySelectorAll('#channels output.channel-value')[index]?.textContent);
      return v >= low && v <= high;
    }, { index, low, high }, { timeout: 5000 });
  const sample = () => page.locator('canvas.lcd').first().evaluate((lcd: HTMLCanvasElement) => {
    const data = lcd.getContext('2d')!.getImageData(0, 0, lcd.width, lcd.height).data;
    const pixels: number[] = [];
    for (let i = 0; i < data.length; i += 76) pixels.push(data[i] + data[i + 1] + data[i + 2]);
    return pixels;
  });
  const expectScreenChange = async (before: number[], action: string) => {
    const until = Date.now() + 4500;
    while (Date.now() < until) {
      await frame();
      const after = await sample();
      const diffs = after.filter((n, i) => Math.abs(n - before[i]) > 24);
      if (diffs.length > before.length * 0.055) return;
    }
    assert.fail('EdgeTX did not respond to ' + action);
  };
  try {
    await page.goto(url);
    await page.waitForSelector('#status[data-phase="on"]', {timeout: 20_000});
    await page.waitForFunction(() => !!window.txsimTestRadio, null, { timeout: 8_000 });
    await waitChannel(2, 960, 1040);
    await frame();
    const start = await checkFront();
    if (capture) {
      await page.waitForFunction(() => parseInt(document.querySelector('.rate')!.textContent!) >= 30);
      await page.screenshot({ path: path.join(capture, 'simulator.png') });
      await page.locator('canvas.lcd').first().screenshot({ path: path.join(capture, 'lcd.png') });
      await pose('front');
    }
    for (const view of ['left', 'right'] as const) {
      await pose(view);
      const hits = await positions();
      const [id, index] = view === 'left' ? ['LS', 7] as const : ['RS', 8] as const;
      const p = hits[id];
      assert.ok(p.visible, id + ' reachable from ' + view);
      await page.mouse.move(p.x, p.y);
      await page.mouse.down();
      await page.mouse.move(p.x, p.y - 42);
      await waitChannel(index, 1730, 1930);
      await page.mouse.move(p.x, p.y);
      await page.mouse.up();
      await waitChannel(index, 1496, 1504);
    }
    await pose('rear');
    const fromBack = await positions();
    for (const id of ['SYS','SIX_1','MDL','lcd','gimbal-left','wheel','POWER']) {
      assert.ok(!fromBack[id].visible, id + ' should be occluded');
      await page.mouse.move(fromBack[id].x, fromBack[id].y);
      assert.equal(await page.locator('#hint.active').count(), 0, 'visible through case: ' + id);
    }
    await pose('detail');
    const close = await checkFront();
    assert.ok(close['gimbal-right'].x - close['gimbal-left'].x >
      1.3 * (start['gimbal-right'].x - start['gimbal-left'].x), 'control view should enlarge the sticks');
    const stick = close['gimbal-right'];
    await page.mouse.move(stick.x, stick.y);
    await page.mouse.down();
    await page.mouse.move(stick.x + 43, stick.y - 34);
    await waitChannel(0, 1660, 2015);
    await waitChannel(1, 975, 1370);
    await page.mouse.up();
    await waitChannel(0, 1495, 1505);
    await waitChannel(1, 1495, 1505);
    await page.mouse.click(close.SIX_4.x, close.SIX_4.y);
    await waitChannel(4, 1520, 1590);
    const sh = close.SH;
    await page.mouse.move(sh.x, sh.y);
    await page.mouse.down();
    await waitChannel(15, 1900, 2020);
    await page.mouse.up();
    await waitChannel(15, 970, 1050);
    // Tap the menu and its Radio Setup tile directly on the model's glass.
    const home = await sample();
    await page.mouse.click(close.SYS.x, close.SYS.y);
    await expectScreenChange(home, 'the 3D SYS key');
    await page.waitForTimeout(260);
    const menu = await sample();
    const pxPerMm = (close.MDL.x - close.SYS.x) / 130;
    const scale = pxPerMm * 94.5 / 480;
    await page.mouse.click(close.lcd.x + (200-240)*scale, close.lcd.y + (80-136)*scale);
    await expectScreenChange(menu, 'the recessed 3D touchscreen');
    if (capture) await page.screenshot({ path: path.join(capture, 'radio-setup.png') });
    await page.mouse.click(close.RTN.x, close.RTN.y);
    await page.setViewportSize({ width: 375, height: 812 });
    await frame();
    await page.selectOption('#camera-view', 'front');
    await frame();
    await checkFront();
    if (capture) await page.screenshot({ path: path.join(capture, 'mobile.png') });
    await page.setViewportSize({ width: 360, height: 1000 });
    await page.selectOption('#camera-view', 'detail');
    await frame();
    await checkFront();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}
