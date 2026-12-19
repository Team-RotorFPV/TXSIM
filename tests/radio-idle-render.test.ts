import assert from 'node:assert/strict';
import test from 'node:test';
import { LcdCanvas } from '../src/firmware/lcd.ts';
import { LCD_HEIGHT, LCD_WIDTH } from '../src/firmware/tx16s.ts';
import { LCD_FRAME_EVENT } from '../src/lcd-event.ts';
import { createRenderScheduler, type RenderFlags } from '../src/radio/index.ts';

function createFakeLcdCanvas() {
  const target = new EventTarget();
  const putImageDataCalls: Array<{ x: number; y: number }> = [];
  const ctx = {
    createImageData(width: number, height: number) {
      return {
        width,
        height,
        data: new Uint8ClampedArray(width * height * 4),
      };
    },
    putImageData(_imageData: ImageData, x: number, y: number) {
      putImageDataCalls.push({ x, y });
    },
  };
  const canvas = {
    getContext(type: string) {
      return type === '2d' ? ctx : null;
    },
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    putImageDataCalls,
  };
}

function createSchedulerHarness(options?: { powerOn?: boolean; hidden?: boolean; lcdThrottleMs?: number }) {
  let nowMs = 1000;
  let hidden = options?.hidden ?? false;
  let powerOn = options?.powerOn ?? true;
  let poseActive = false;
  let orbitActive = false;
  let nextFrameId = 1;
  let nextTimerId = 1;
  const frames = new Map<number, (now: number) => void>();
  const timers = new Map<number, { cb: () => void; at: number }>();
  const renders: Array<{ at: number; flags: RenderFlags }> = [];

  const scheduler = createRenderScheduler(
    {
      now: () => nowMs,
      isHidden: () => hidden,
      isPowerOn: () => powerOn,
      stepAnimation: () => ({ poseActive, orbitActive }),
      render: (flags) => renders.push({ at: nowMs, flags }),
      requestFrame: (cb) => {
        const id = nextFrameId++;
        frames.set(id, cb);
        return id;
      },
      cancelFrame: (id) => {
        frames.delete(id);
      },
      setTimer: (cb, ms) => {
        const id = nextTimerId++;
        timers.set(id, { cb, at: nowMs + ms });
        return id;
      },
      clearTimer: (id) => {
        timers.delete(id);
      },
    },
    options?.lcdThrottleMs ?? 100,
  );

  const flushFrame = (dtMs = 16) => {
    nowMs += dtMs;
    const entries = [...frames.entries()];
    frames.clear();
    for (const [, cb] of entries) {
      cb(nowMs);
    }
  };

  const advanceTo = (targetMs: number) => {
    nowMs = targetMs;
    for (const [id, timer] of [...timers.entries()]) {
      if (timer.at <= nowMs) {
        timers.delete(id);
        timer.cb();
      }
    }
  };

  return {
    scheduler,
    renders,
    frames,
    timers,
    flushFrame,
    advanceTo,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    setHidden: (val: boolean) => {
      hidden = val;
    },
    setPowerOn: (val: boolean) => {
      powerOn = val;
    },
    setAnimation: (pose: boolean, orbit: boolean) => {
      poseActive = pose;
      orbitActive = orbit;
    },
  };
}

test('LcdCanvas.draw dispatches LCD_FRAME_EVENT after putImageData and ignores short frames', () => {
  const { canvas, putImageDataCalls } = createFakeLcdCanvas();
  const lcd = new LcdCanvas(canvas);
  let events = 0;
  let putCountAtEvent = -1;

  canvas.addEventListener(LCD_FRAME_EVENT, () => {
    events += 1;
    putCountAtEvent = putImageDataCalls.length;
  });

  // Too short -> neither putImageData nor event
  lcd.draw(new ArrayBuffer(100));
  assert.equal(putImageDataCalls.length, 0);
  assert.equal(events, 0);

  // Valid frame -> putImageData then event
  lcd.draw(new ArrayBuffer(LCD_WIDTH * LCD_HEIGHT * 2));
  assert.equal(putImageDataCalls.length, 1);
  assert.equal(events, 1);
  assert.equal(putCountAtEvent, 1);
});

test('renderScheduler produces zero idle renders and no 400ms boost after initial render or idle requestRender', () => {
  const h = createSchedulerHarness();
  h.scheduler.renderInitial();

  assert.equal(h.renders.length, 1);
  assert.deepEqual(h.renders[0]!.flags, {
    updatePose: true,
    updateOrbit: true,
    updateShadow: true,
    uploadLcd: true,
  });
  assert.equal(h.frames.size, 0);
  assert.equal(h.timers.size, 0);

  // Single requestRender with no animation performs 1 render and stops (no 400ms boost).
  h.scheduler.requestRender({ orbit: true });
  assert.equal(h.frames.size, 1);
  h.flushFrame(16);
  assert.equal(h.renders.length, 2);
  assert.deepEqual(h.renders[1]!.flags, {
    updatePose: false,
    updateOrbit: true,
    updateShadow: false,
    uploadLcd: false,
  });
  assert.equal(h.frames.size, 0);
  assert.equal(h.timers.size, 0);
});

test('renderScheduler coalesces and throttles LCD-only frames without pose or shadow work', () => {
  const h = createSchedulerHarness({ lcdThrottleMs: 100 });
  h.scheduler.renderInitial();

  // Rapid LCD frames right after initial render are coalesced and throttled until +100ms.
  h.setNow(1020);
  h.scheduler.notifyLcdFrame();
  h.setNow(1040);
  h.scheduler.notifyLcdFrame();
  assert.equal(h.frames.size, 0);
  assert.equal(h.timers.size, 1);

  h.advanceTo(1100);
  assert.equal(h.frames.size, 1);
  h.flushFrame(16);

  assert.equal(h.renders.length, 2);
  assert.deepEqual(h.renders[1]!.flags, {
    updatePose: false,
    updateOrbit: false,
    updateShadow: false,
    uploadLcd: true,
  });
  assert.equal(h.frames.size, 0);
  assert.equal(h.timers.size, 0);

  // Isolated LCD frame after >= 100ms renders on the next frame immediately.
  h.setNow(1500);
  h.scheduler.notifyLcdFrame();
  assert.equal(h.frames.size, 1);
  h.flushFrame(16);
  assert.equal(h.renders.length, 3);
  assert.equal(h.renders[2]!.flags.uploadLcd, true);
});

test('renderScheduler queues LCD upload while powered off or hidden and repaints on restore', () => {
  const h = createSchedulerHarness({ powerOn: false });
  h.scheduler.renderInitial();
  assert.equal(h.renders[0]!.flags.uploadLcd, false);

  // LCD frame while powered off does not schedule a render.
  h.scheduler.notifyLcdFrame();
  assert.equal(h.frames.size, 0);
  assert.equal(h.timers.size, 0);

  // Powering on uploads the queued LCD frame.
  h.setPowerOn(true);
  h.scheduler.requestRender({ pose: true, lcd: true });
  h.flushFrame(16);
  assert.equal(h.renders.length, 2);
  assert.deepEqual(h.renders[1]!.flags, {
    updatePose: true,
    updateOrbit: false,
    updateShadow: false,
    uploadLcd: true,
  });

  // Hiding cancels pending work; restoring visibility repaints and uploads queued LCD.
  h.setHidden(true);
  h.scheduler.handleVisibilityChange();
  h.scheduler.notifyLcdFrame();
  assert.equal(h.frames.size, 0);

  h.setHidden(false);
  h.scheduler.handleVisibilityChange();
  assert.equal(h.frames.size, 1);
  h.flushFrame(16);
  assert.equal(h.renders.length, 3);
  assert.equal(h.renders[2]!.flags.uploadLcd, true);
});

test('renderScheduler animates pose/orbit until settled and destroy cancels pending timers and frames', () => {
  const h = createSchedulerHarness();
  h.scheduler.renderInitial();

  h.setAnimation(true, false);
  h.scheduler.requestRender({ pose: true });
  h.flushFrame(16);
  assert.equal(h.renders.length, 2);
  assert.equal(h.renders[1]!.flags.updateShadow, true);
  assert.equal(h.frames.size, 1);

  h.setAnimation(false, false);
  h.flushFrame(16);
  // Final tick sees settled state and stops without extra render or rAF.
  assert.equal(h.renders.length, 2);
  assert.equal(h.frames.size, 0);

  // Pending LCD timer + rAF are cancelled on destroy.
  h.setNow(1050);
  h.scheduler.notifyLcdFrame();
  assert.equal(h.timers.size, 1);
  h.scheduler.destroy();
  assert.equal(h.timers.size, 0);
  assert.equal(h.frames.size, 0);
});
