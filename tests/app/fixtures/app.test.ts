import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test, type TestContext } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { build } from 'vite';
import { attachBridge } from '../../../server/bridge.ts';
import { createAppServer } from '../../../server/http.ts';
import { attachSimulator, type SimulatorController } from '../../../server/simulator.ts';
import { DEFAULT_SIMULATOR_SETTINGS } from '../../../src/app/simulator-config.ts';
import { heartbeat, rcChannels } from '../../sitl/mavlink-writer.ts';
import { fixtureBuild } from './vite.ts';

let outDir: string;
let browser: Browser;

before(async () => {
  outDir = await mkdtemp(path.join(tmpdir(), 'txsim-fixture-app-'));
  await build(fixtureBuild(outDir));
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch {
    browser = await chromium.launch({ headless: true });
  }
});

after(async () => {
  await browser?.close();
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

async function freeUdpPort(): Promise<number> {
  const socket = dgram.createSocket('udp4');
  socket.bind(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise<void>((done) => socket.close(() => done()));
  return port;
}

async function startFixtureServer(t: TestContext) {
  const sitl = dgram.createSocket('udp4');
  const datagrams: Buffer[] = [];
  sitl.on('message', (data) => datagrams.push(data));
  sitl.bind(0, '127.0.0.1');
  await once(sitl, 'listening');
  t.after(() => new Promise<void>((done) => sitl.close(() => done())));

  const telemetryPort = await freeUdpPort();
  const server = createAppServer(outDir);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const bridge = attachBridge(server, {
    sitlPort: sitl.address().port,
    telemetry: { kind: 'udp', port: telemetryPort },
  });
  t.after(async () => {
    await bridge.close();
    server.closeAllConnections();
    server.close();
  });

  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    datagrams,
    telemetryPort,
  };
}

async function assertCleanLayout(page: Page, label: string, minKeyWidth = 30) {
  const metrics = await page.evaluate(() => {
    const vw = window.innerWidth;
    const docOverflow = document.documentElement.scrollWidth - vw;
    const bar = document.querySelector('.topbar')!.getBoundingClientRect();
    const panel = document.querySelector('.panel')!;
    const panelRect = panel.getBoundingClientRect();
    const panelOverflow = panel.scrollWidth - panel.clientWidth;
    const status = document.querySelector('#status')!.getBoundingClientRect();
    const statusText = document.querySelector('#status-text')!;
    const statusTextRect = statusText.getBoundingClientRect();
    const keys = [...document.querySelectorAll('.keys .key')].map((el) => {
      const r = el.getBoundingClientRect();
      return { text: el.getAttribute('aria-label') || el.textContent?.trim(), w: r.width, h: r.height, right: r.right };
    });
    const tools = [...document.querySelectorAll('.tools button')]
      .filter((el) => !(el as HTMLElement).hidden)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.id, w: r.width, h: r.height, right: r.right };
      });
    const channelBars = [...document.querySelectorAll('.channel .channel-bar')].map((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, height: r.height };
    });
    const barNeedles = [...document.querySelectorAll('.channel .bar-needle')].map((el) => {
      const r = el.getBoundingClientRect();
      return { height: r.height };
    });
    return {
      vw,
      docOverflow,
      barBottom: bar.bottom,
      panelRight: panelRect.right,
      panelOverflow,
      statusWidth: status.width,
      statusTextWidth: statusTextRect.width,
      statusTextHeight: statusTextRect.height,
      statusContent: statusText.textContent,
      keys,
      tools,
      channelBars,
      barNeedles,
    };
  });

  assert.ok(metrics.docOverflow <= 0, `${label}: horizontal overflow ${metrics.docOverflow}px`);
  assert.ok(metrics.panelRight <= metrics.vw + 0.5, `${label}: .panel right ${metrics.panelRight} > vw ${metrics.vw}`);
  assert.ok(metrics.panelOverflow <= 1, `${label}: .panel internal overflow ${metrics.panelOverflow}px`);
  assert.ok(metrics.statusTextWidth >= 12 && metrics.statusTextHeight >= 10, `${label}: status text clipped (${metrics.statusTextWidth}x${metrics.statusTextHeight})`);
  for (const key of metrics.keys) {
    assert.ok(key.w >= minKeyWidth && key.h >= 34, `${label}: key "${key.text}" too small (${key.w}x${key.h})`);
    assert.ok(key.right <= metrics.vw + 0.5, `${label}: key "${key.text}" overflows viewport`);
  }
  for (const tool of metrics.tools) {
    assert.ok(tool.w >= 34 && tool.h >= 32, `${label}: tool #${tool.id} too small (${tool.w}x${tool.h})`);
    assert.ok(tool.right <= metrics.vw + 0.5, `${label}: tool #${tool.id} overflows viewport`);
  }
  assert.equal(metrics.channelBars.length, 16, `${label}: expected 16 channel bars`);
  assert.equal(metrics.barNeedles.length, 16, `${label}: expected 16 channel needles`);
  for (let i = 0; i < metrics.channelBars.length; i++) {
    const meter = metrics.channelBars[i]!;
    const needle = metrics.barNeedles[i]!;
    assert.ok(meter.height >= 5.5 && meter.height <= 6.5, `${label}: CH${i + 1} bar height ${meter.height}px !== 6px`);
    assert.ok(needle.height >= 11 && needle.height <= 13, `${label}: CH${i + 1} needle height ${needle.height}px !== ~12px`);
  }
  for (const start of [0, 8]) {
    for (let i = start; i < start + 7; i++) {
      const curr = metrics.channelBars[i]!;
      const next = metrics.channelBars[i + 1]!;
      assert.ok(
        next.top > curr.bottom + 1,
        `${label}: CH${i + 1} bottom (${curr.bottom}) touches CH${i + 2} top (${next.top})`,
      );
    }
  }
  return metrics;
}

async function assertEnlargedScreenFits(page: Page, label: string, minKeyWidth = 30) {
  const m = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    const dialog = document.querySelector('.screen-dialog') as HTMLDialogElement | null;
    const frame = dialog?.querySelector('.lcd-frame')?.getBoundingClientRect();
    const canvas = dialog?.querySelector('canvas.lcd') as HTMLCanvasElement | null;
    const canvasRect = canvas?.getBoundingClientRect();
    const dialogRect = dialog?.getBoundingClientRect();
    const keys = [...(dialog?.querySelectorAll('.keys .key') ?? [])].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        label: el.getAttribute('aria-label') || el.textContent?.trim() || '',
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        w: r.width,
        h: r.height,
      };
    });
    return {
      vw,
      vh,
      open: Boolean(dialog?.open),
      dialogRect: dialogRect ? { left: dialogRect.left, top: dialogRect.top, right: dialogRect.right, bottom: dialogRect.bottom } : null,
      frameRect: frame ? { width: frame.width, height: frame.height } : null,
      canvasRect: canvasRect ? { left: canvasRect.left, right: canvasRect.right, width: canvasRect.width, height: canvasRect.height } : null,
      imageRendering: canvas?.style.imageRendering ?? '',
      keys,
    };
  });

  assert.equal(m.open, true, `${label}: enlarged screen dialog should be open`);
  assert.ok(m.dialogRect && m.frameRect && m.canvasRect, `${label}: missing dialog/frame/canvas geometry`);
  assert.ok(
    m.dialogRect.left >= -0.5 &&
      m.dialogRect.top >= -0.5 &&
      m.dialogRect.right <= m.vw + 0.5 &&
      m.dialogRect.bottom <= m.vh + 0.5,
    `${label}: dialog ${JSON.stringify(m.dialogRect)} overflows viewport ${m.vw}x${m.vh}`,
  );
  assert.ok(
    Math.abs(m.canvasRect.width / m.canvasRect.height - 480 / 272) < 0.02,
    `${label}: LCD aspect ratio distorted (${m.canvasRect.width}x${m.canvasRect.height})`,
  );
  assert.ok(
    Math.abs(m.frameRect.width - m.canvasRect.width) <= 1 && Math.abs(m.frameRect.height - m.canvasRect.height) <= 1,
    `${label}: .lcd-frame (${m.frameRect.width}x${m.frameRect.height}) does not match canvas (${m.canvasRect.width}x${m.canvasRect.height})`,
  );
  assert.ok(
    Math.abs((m.canvasRect.left + m.canvasRect.right) / 2 - m.vw / 2) <= 2,
    `${label}: LCD not centered horizontally`,
  );
  assert.ok(m.keys.length >= 10, `${label}: expected all screen keys in dialog, got ${m.keys.length}`);
  for (const key of m.keys) {
    assert.ok(key.w >= minKeyWidth && key.h >= 34, `${label}: key "${key.label}" too small (${key.w}x${key.h})`);
    assert.ok(
      key.left >= -0.5 && key.top >= -0.5 && key.right <= m.vw + 0.5 && key.bottom <= m.vh + 0.5,
      `${label}: key "${key.label}" overflows viewport ${m.vw}x${m.vh} (${key.left}..${key.right}, ${key.top}..${key.bottom})`,
    );
    assert.ok(
      key.right <= m.dialogRect.right + 0.5 && key.bottom <= m.dialogRect.bottom + 0.5,
      `${label}: key "${key.label}" overflows dialog`,
    );
  }
  return m;
}

describe('fixture app browser tests', () => {
  test('desktop layout, physical trims, accessible park button, and SITL confirmation', async (t) => {
    const srv = await startFixtureServer(t);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    t.after(() => context.close());
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto(srv.url);
    await page.waitForFunction(() => document.querySelector('#status')?.getAttribute('data-phase') === 'on');
    await assertCleanLayout(page, 'desktop 1280x800');

    const status = await page.textContent('#status-text');
    assert.match(status ?? '', /test fixture/);

    // Verify Shift + stick keys press the physical TX16S trim rockers (T4 LH, T3 LV, T2 RV, T1 RH).
    const trimExpectations = [
      ['KeyA', 'T4-'],
      ['KeyD', 'T4+'],
      ['KeyS', 'T3-'],
      ['KeyW', 'T3+'],
      ['ArrowDown', 'T2-'],
      ['ArrowUp', 'T2+'],
      ['ArrowLeft', 'T1-'],
      ['ArrowRight', 'T1+'],
    ] as const;

    for (const [key, trimId] of trimExpectations) {
      const before = await page.evaluate(() => window.probe.inputs.length);
      await page.keyboard.down('ShiftLeft');
      await page.keyboard.press(key);
      await page.keyboard.up('ShiftLeft');
      const slice = await page.evaluate((from) => window.probe.inputs.slice(from), before);
      assert.deepEqual(slice, [
        { type: 'key', id: trimId, down: true },
        { type: 'key', id: trimId, down: false },
      ]);
    }

    // Raise throttle, confirm Center sticks button activates, refuses SITL, then parks and connects.
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(250);
    await page.keyboard.up('KeyW');
    assert.equal(await page.isDisabled('#park-sticks'), false);

    await page.click('#sitl');
    const detail = await page.textContent('.sitl-detail');
    assert.match(detail ?? '', /Center the sticks and lower the throttle/);
    await page.keyboard.press('Escape');

    await page.click('#park-sticks');
    assert.equal(await page.isDisabled('#park-sticks'), true);

    // Wait for NeutralFrame settle window (250ms) and connect SITL.
    await page.waitForTimeout(300);
    await page.click('#sitl');
    for (let i = 0; i < 150 && srv.datagrams.length < 1; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(srv.datagrams.length >= 1, 'expected at least one UDP datagram');
    const liveFrame = Array.from({ length: 16 }, (_, i) => srv.datagrams[0]!.readUInt16LE(i * 2));
    assert.equal(liveFrame[2], 988);

    const telem = dgram.createSocket('udp4');
    t.after(() => telem.close());
    const sendTelem = (...packets: Buffer[]) => telem.send(Buffer.concat(packets), srv.telemetryPort, '127.0.0.1');

    // Mixed system ID (196 heartbeat + 197 RC) must NOT falsely confirm.
    const interval = setInterval(() => {
      sendTelem(heartbeat(2, 3, 196), rcChannels(liveFrame, 2, 197));
    }, 100);
    t.after(() => clearInterval(interval));
    await page.waitForFunction(() => document.querySelector('#sitl-text')?.textContent === 'Sending');
    await page.waitForTimeout(700);
    assert.equal(await page.textContent('#sitl-text'), 'Sending');

    // Same system ID (196 heartbeat + 196 RC) confirms.
    clearInterval(interval);
    const confirmInterval = setInterval(() => {
      sendTelem(heartbeat(2, 3, 196), rcChannels(liveFrame, 2, 196));
    }, 100);
    t.after(() => clearInterval(confirmInterval));
    await page.waitForFunction(() => document.querySelector('#sitl-text')?.textContent === 'SITL confirmed');

    // Toggle mute, help dialog, enlarged screen, and 6-position selector.
    await page.click('#sound');
    assert.equal(await page.getAttribute('#sound', 'aria-pressed'), 'true');
    assert.equal(await page.textContent('#sound-text'), 'Sound on');

    await page.click('#keyboard');
    assert.equal(await page.evaluate(() => (document.getElementById('help') as HTMLDialogElement).open), true);
    await page.click('#help-close');
    assert.equal(await page.evaluate(() => (document.getElementById('help') as HTMLDialogElement).open), false);

    await page.keyboard.press('KeyN');
    const desktopEnlarged = await assertEnlargedScreenFits(page, 'desktop enlarged 1280x800');
    assert.equal(desktopEnlarged.imageRendering, 'pixelated');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(50);
    await assertEnlargedScreenFits(page, 'desktop->mobile enlarged 390x844', 36);
    await page.click('.screen-dialog button[aria-label="Shrink the screen"]');
    assert.equal(await page.evaluate(() => document.querySelector('.screen-dialog')?.hasAttribute('open')), false);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(50);

    await page.click('.six input[value="4"]');
    const sixApplied = await page.evaluate(() =>
      window.probe.inputs.filter((e) => e.type === 'six').map((e) => e.value),
    );
    assert.equal(sixApplied.at(-1), 4);

    // Disconnect via popover button and verify neutral frame delivery.
    await page.click('#sitl');
    // Resizing from desktop to mobile while SITL popover is open keeps it below the wrapped header.
    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(50);
    const resizedPop = await page.evaluate(() => ({
      popTop: document.querySelector('#sitl-popover')!.getBoundingClientRect().top,
      barBottom: document.querySelector('.topbar')!.getBoundingClientRect().bottom,
    }));
    assert.ok(
      resizedPop.popTop >= resizedPop.barBottom,
      `resized popover top ${resizedPop.popTop} overlaps bar bottom ${resizedPop.barBottom}`,
    );
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(50);
    await page.click('.sitl-popover footer .button');
    await page.waitForFunction(() => document.querySelector('#sitl')?.getAttribute('data-phase') === 'off');
    await page.waitForTimeout(150);
    const last = srv.datagrams.at(-1)!;
    assert.deepEqual(
      Array.from({ length: 4 }, (_, i) => last.readUInt16LE(i * 2)),
      [1500, 1500, 988, 1500],
    );
    assert.deepEqual(errors, []);
  });

  for (const viewport of [
    { width: 375, height: 812 },
    { width: 360, height: 740 },
  ]) {
    test(`mobile layout at ${viewport.width}x${viewport.height} has no overflow, clipped status, or tiny buttons`, async (t) => {
      const srv = await startFixtureServer(t);
      const context = await browser.newContext({ viewport });
      t.after(() => context.close());
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (err) => errors.push(err.message));

      await page.goto(srv.url);
      await page.waitForFunction(() => document.querySelector('#status')?.getAttribute('data-phase') === 'on');
      const metrics = await assertCleanLayout(page, `mobile ${viewport.width}x${viewport.height}`, 36);

      // Open SITL popover and verify it clears the wrapped header bar and stays in viewport.
      await page.click('#sitl');
      const pop = await page.evaluate(() => {
        const r = document.querySelector('#sitl-popover')!.getBoundingClientRect();
        return { top: r.top, left: r.left, right: r.right, width: r.width };
      });
      assert.ok(pop.top >= metrics.barBottom, `popover top ${pop.top} overlaps bar bottom ${metrics.barBottom}`);
      assert.ok(pop.left >= 0 && pop.right <= viewport.width + 0.5, `popover overflows viewport`);
      await page.click('.sitl-close');

      // Enlarged screen dialog fits narrow portrait, landscape resize, and closes via Shrink button.
      await page.click('button[aria-label="Enlarge the screen"]');
      await assertEnlargedScreenFits(page, `mobile enlarged ${viewport.width}x${viewport.height}`, 36);
      await page.setViewportSize({ width: viewport.height, height: viewport.width });
      await page.waitForTimeout(50);
      await assertEnlargedScreenFits(page, `mobile enlarged landscape ${viewport.height}x${viewport.width}`);
      await page.setViewportSize(viewport);
      await page.waitForTimeout(50);
      await assertEnlargedScreenFits(page, `mobile enlarged restored ${viewport.width}x${viewport.height}`, 36);
      await page.click('.screen-dialog button[aria-label="Shrink the screen"]');
      assert.equal(await page.evaluate(() => document.querySelector('.screen-dialog')?.hasAttribute('open')), false);
      assert.deepEqual(errors, []);
    });
  }

  test('unified mode & profile switching works in desktop and mobile views', async (t) => {
    const sitl = dgram.createSocket('udp4');
    sitl.bind(0, '127.0.0.1');
    await once(sitl, 'listening');
    t.after(() => new Promise<void>((done) => sitl.close(() => done())));
    const sitlPort = sitl.address().port;

    let sim: SimulatorController | null = null;
    const server = createAppServer(
      outDir,
      {},
      () => sim?.activeModule(),
      (req, res, pathname, port) => (sim ? sim.handleApi(req, res, pathname, port) : false),
    );
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    sim = attachSimulator(server, {
      initial: {
        ...DEFAULT_SIMULATOR_SETTINGS,
        udp: { sitlPort, telemetry: 'off' },
      },
      ops: {
        arduCopterExists: () => false,
        wslExec: async () => '  0: 00000000:1690 00000000:0000 0A 0\n\nmode=crsf\n',
        spawnElrs: () => {
          throw new Error('not spawned in browser test');
        },
      },
    });
    t.after(async () => {
      await sim?.close();
      server.closeAllConnections();
      server.close();
    });

    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    t.after(() => context.close());
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('#status')?.getAttribute('data-phase') === 'on');
    await page.waitForFunction(() => !(document.querySelector('#link-settings') as HTMLElement).hidden);
    await assertCleanLayout(page, 'unified desktop 1280x800');

    // Open settings without auto-connecting.
    await page.click('#link-settings');
    assert.equal(await page.textContent('#sitl-text'), 'Connect SITL');
    assert.equal(await page.isVisible('#link-mode'), true);

    // Clicking form controls inside the popover must keep focus (not blur on pointerup) and allow typing.
    await page.click('#link-mode');
    await page.waitForTimeout(50);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'link-mode');
    await page.click('input[aria-label="Direct SITL RC UDP port"]');
    await page.waitForTimeout(50);
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
      'Direct SITL RC UDP port',
    );
    await page.keyboard.press('Backspace');
    await page.keyboard.type('9');
    const expectedPort = `${Math.floor(sitlPort / 10)}9`;
    assert.equal(await page.isVisible('.config-actions .mini-link-btn.primary'), true);
    await page.click('.config-actions .mini-link-btn.primary');
    await page.waitForFunction(
      (portText) => (document.querySelector('.sitl-detail')?.textContent ?? '').includes(portText),
      expectedPort,
    );

    // Switch to Built-in ArduCopter SITL (shows clear error when ArduCopter.exe is absent).
    await page.selectOption('#link-mode', 'local-sitl');
    await page.waitForFunction(() => /could not find/i.test(document.querySelector('.sitl-detail')?.textContent ?? ''));
    assert.equal(await page.textContent('#sitl-text'), 'ArduCopter SITL not found');

    // Switch radio profile to ADDC -> restarts fixture firmware cleanly.
    const startsBefore = await page.evaluate(() => window.probe.starts);
    await page.selectOption('#radio-profile', 'addc');
    await page.waitForFunction((prev) => window.probe.starts > prev, startsBefore);
    await page.waitForFunction(() => document.querySelector('#status')?.getAttribute('data-phase') === 'on');

    // Switch back to udp mode and verify mobile 360x740 layout with #link-settings visible.
    await page.selectOption('#link-mode', 'udp');
    await page.waitForFunction(() => document.querySelector('#sitl-text')?.textContent === 'Connect SITL');
    await page.click('.sitl-close');

    await page.setViewportSize({ width: 360, height: 740 });
    await page.waitForTimeout(50);
    await assertCleanLayout(page, 'unified mobile 360x740', 36);
    assert.deepEqual(errors, []);
  });
});
