import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Controls } from '../../src/app/controls.ts';
import { Keyboard, type AppAction, type KeyPress } from '../../src/app/keyboard.ts';
import { NeutralFrame } from '../../src/app/neutral.ts';
import type { RadioEvent } from '../../src/types.ts';

function setup() {
  const controls = new Controls();
  const events: RadioEvent[] = [];
  const actions: AppAction[] = [];
  const dispatch = (raw: RadioEvent) => {
    const event = controls.accept(raw);
    if (event) events.push(event);
  };
  const keyboard = new Keyboard({ controls, dispatch, act: (a) => actions.push(a), isTaken: () => false });
  const press = (code: string, more: Partial<KeyPress> = {}) =>
    keyboard.press({
      code,
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      repeat: false,
      target: null,
      preventDefault() {},
      ...more,
    });
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += 0.01) keyboard.tick(0.01);
  };
  return { controls, events, actions, dispatch, keyboard, press, run };
}

describe('controls', () => {
  test('start with throttle low, switches up and selector on 1', () => {
    const { controls } = setup();
    assert.equal(controls.axes.thr, -1);
    assert.equal(controls.axes.rud, 0);
    assert.deepEqual(new Set(Object.values(controls.switches)), new Set([-1]));
    assert.equal(controls.six, 1);
    assert.equal(controls.parked, true);
  });

  test('clamp values and drop events that change nothing', () => {
    const { controls } = setup();
    assert.deepEqual(controls.accept({ type: 'axis', id: 'ail', value: 4 }), { type: 'axis', id: 'ail', value: 1 });
    assert.equal(controls.accept({ type: 'axis', id: 'ail', value: 1 }), null);
    assert.equal(controls.accept({ type: 'axis', id: 'ail', value: NaN }), null);
    assert.equal(controls.accept({ type: 'six', value: 0 }), null);
    assert.equal(controls.accept({ type: 'touch', phase: 'move', x: 1, y: 1 }), null);
    assert.deepEqual(controls.accept({ type: 'touch', phase: 'down', x: 480, y: -3 }), {
      type: 'touch',
      phase: 'down',
      x: 479,
      y: 0,
    });
  });

  test('never put a two-way switch in the middle', () => {
    const { controls } = setup();
    controls.accept({ type: 'switch', id: 'SF', value: 1 });
    assert.equal(controls.accept({ type: 'switch', id: 'SF', value: 0 })?.type, 'switch');
    assert.equal(controls.switches.SF, -1);
  });

  test('release lets go of everything held but leaves the throttle', () => {
    const { controls, dispatch } = setup();
    dispatch({ type: 'key', id: 'ENTER', down: true });
    dispatch({ type: 'touch', phase: 'down', x: 10, y: 20 });
    dispatch({ type: 'axis', id: 'ail', value: 0.5 });
    dispatch({ type: 'axis', id: 'thr', value: 0.2 });
    dispatch({ type: 'axis', id: 'S1', value: 0.7 });
    dispatch({ type: 'switch', id: 'SH', value: 1 });
    dispatch({ type: 'switch', id: 'SA', value: 1 });
    controls.release().forEach(dispatch);
    assert.deepEqual(controls.release(), []);
    assert.equal(controls.isHeld('ENTER'), false);
    assert.equal(controls.axes.ail, 0);
    assert.equal(controls.axes.thr, 0.2);
    assert.equal(controls.axes.S1, 0.7);
    assert.equal(controls.switches.SH, -1);
    assert.equal(controls.switches.SA, 1);
    controls.park().forEach(dispatch);
    assert.equal(controls.parked, true);
  });
});

describe('keyboard', () => {
  test('throttle moves while held and stays', () => {
    const { controls, press, keyboard, run } = setup();
    press('KeyW');
    run(0.5);
    const held = controls.axes.thr;
    assert.ok(held > -0.7 && held < -0.4, `throttle was ${held}`);
    keyboard.lift('KeyW');
    run(1);
    assert.equal(controls.axes.thr, held);
  });

  test('yaw, pitch and roll spring back to exactly zero', () => {
    const { controls, press, keyboard, run } = setup();
    for (const [code, id, value] of [
      ['KeyA', 'rud', -1],
      ['ArrowUp', 'ele', 1],
      ['ArrowRight', 'ail', 1],
    ] as const) {
      press(code);
      run(0.5);
      assert.equal(controls.axes[id], value);
      keyboard.lift(code);
      run(0.5);
      assert.equal(controls.axes[id], 0);
    }
  });

  test('opposite keys cancel out', () => {
    const { controls, press, run } = setup();
    press('KeyA');
    press('KeyD');
    run(0.5);
    assert.equal(controls.axes.rud, 0);
  });

  test('a hand on the model wins over a returning spring', () => {
    const { controls, press, keyboard, run, dispatch } = setup();
    press('ArrowRight');
    run(0.5);
    keyboard.lift('ArrowRight');
    keyboard.yieldAxis('ail');
    dispatch({ type: 'axis', id: 'ail', value: 0.4 });
    run(0.5);
    assert.equal(controls.axes.ail, 0.4);
  });

  test('Shift turns stick keys into physical trims, and releasing Shift first is safe', () => {
    const { events, press, keyboard, run } = setup();
    const expected = [
      ['KeyA', 'T4-'],
      ['KeyD', 'T4+'],
      ['KeyS', 'T3-'],
      ['KeyW', 'T3+'],
      ['ArrowDown', 'T2-'],
      ['ArrowUp', 'T2+'],
      ['ArrowLeft', 'T1-'],
      ['ArrowRight', 'T1+'],
    ] as const;
    for (const [code, id] of expected) {
      events.length = 0;
      press(code, { shiftKey: true });
      keyboard.lift('ShiftLeft');
      keyboard.lift(code);
      run(0.05);
      assert.deepEqual(events, [
        { type: 'key', id, down: true },
        { type: 'key', id, down: false },
      ]);
    }
  });

  test('number keys step switches and stop at the end', () => {
    const { controls, press, keyboard } = setup();
    for (const expected of [0, 1, 1]) {
      press('Digit1');
      keyboard.lift('Digit1');
      assert.equal(controls.switches.SA, expected);
    }
    press('Digit1', { shiftKey: true });
    assert.equal(controls.switches.SA, 0);
    press('Digit6');
    assert.equal(controls.switches.SF, 1);
    press('Digit8');
    assert.equal(controls.switches.SH, 1);
    keyboard.lift('Digit8');
    assert.equal(controls.switches.SH, -1);
    press('Digit0');
    assert.equal(controls.six, 2);
  });

  test('a held radio key sends one down and one up', () => {
    const { events, press, keyboard } = setup();
    press('Enter');
    press('Enter', { repeat: true });
    press('Enter', { repeat: true });
    keyboard.lift('Enter');
    assert.deepEqual(events, [
      { type: 'key', id: 'ENTER', down: true },
      { type: 'key', id: 'ENTER', down: false },
    ]);
  });

  test('the wheel repeats', () => {
    const { events, press } = setup();
    press('Period');
    press('Period', { repeat: true });
    press('Comma');
    assert.deepEqual(events.map((e) => e.type === 'wheel' && e.delta), [1, 1, -1]);
  });

  test('browser shortcuts pass through', () => {
    const { events, press } = setup();
    press('KeyW', { ctrlKey: true });
    press('ArrowLeft', { altKey: true });
    press('KeyP', { metaKey: true });
    assert.deepEqual(events, []);
  });

  test('reset forgets held keys', () => {
    const { controls, press, keyboard, run } = setup();
    press('KeyW');
    run(0.1);
    keyboard.reset();
    const at = controls.axes.thr;
    run(0.5);
    assert.equal(controls.axes.thr, at);
  });
});

describe('neutral frame', () => {
  const frame = (first: number) => [first, first, first, first, ...new Array<number>(12).fill(1700)];

  test('uses real stick values from when the sticks were parked', () => {
    const neutral = new NeutralFrame(0);
    assert.equal(neutral.next(frame(1500), 100), null, 'the mixer has not settled yet');
    assert.deepEqual(neutral.next(frame(1500), 300), frame(1500));
    neutral.moved(false, 400);
    const live = [1900, 1100, 1800, 1200, ...new Array<number>(12).fill(1300)];
    assert.deepEqual(neutral.next(live, 420), [1500, 1500, 1500, 1500, ...new Array<number>(12).fill(1300)]);
  });

  test('does not trust a frame mixed before the sticks came to rest', () => {
    const neutral = new NeutralFrame(0);
    neutral.next(frame(1500), 300);
    neutral.moved(false, 400);
    neutral.moved(true, 500);
    assert.deepEqual(neutral.next(frame(1900), 520)!.slice(0, 4), [1500, 1500, 1500, 1500]);
  });
});
