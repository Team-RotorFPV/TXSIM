import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DIAL_SPECS,
  GIMBAL_CENTER_X,
  GIMBAL_CENTER_Y,
  GIMBAL_OUTER_RADIUS,
  LCD_CENTER,
  LCD_HEIGHT,
  LCD_WIDTH,
  MM,
  NAV_KEY_SPECS,
  RADIO_HEIGHT,
  RADIO_WIDTH,
  SIX_POS_X,
  SIX_POS_Y,
  SWITCH_SPECS,
  TRIM_SPECS,
  WHEEL_POS,
  WHEEL_SLOT_HEIGHT,
} from '../src/radio/constants.ts';
import {
  applyEventToState,
  createAnimatedPose,
  createBootRadioState,
  nextSwitchClickValue,
  stepAnimatedPose,
} from '../src/radio/state.ts';

test('boot state matches Mode 2 defaults and switches up', () => {
  const state = createBootRadioState();
  assert.equal(state.axes.thr, -1);
  assert.equal(state.axes.rud, 0);
  assert.equal(state.axes.ail, 0);
  assert.equal(state.axes.ele, 0);
  assert.equal(state.axes.S1, 0);
  assert.equal(state.axes.S2, 0);
  assert.equal(state.axes.LS, 0);
  assert.equal(state.axes.RS, 0);
  assert.deepEqual(state.switches, {
    SA: -1,
    SB: -1,
    SC: -1,
    SD: -1,
    SE: -1,
    SF: -1,
    SG: -1,
    SH: -1,
  });
  assert.equal(state.six, 1);
  assert.equal(state.powerOn, false);
});

test('applyEventToState applies axis, switch, six, key, wheel without emitting', () => {
  const state = createBootRadioState();

  applyEventToState(state, { type: 'axis', id: 'thr', value: 1.8 });
  assert.equal(state.axes.thr, 1);
  applyEventToState(state, { type: 'axis', id: 'ail', value: -2.4 });
  assert.equal(state.axes.ail, -1);

  applyEventToState(state, { type: 'switch', id: 'SF', value: 0 });
  assert.equal(state.switches.SF, -1);
  applyEventToState(state, { type: 'switch', id: 'SF', value: 1 });
  assert.equal(state.switches.SF, 1);

  applyEventToState(state, { type: 'switch', id: 'SA', value: 0 });
  assert.equal(state.switches.SA, 0);

  applyEventToState(state, { type: 'six', value: 4 });
  assert.equal(state.six, 4);

  applyEventToState(state, { type: 'key', id: 'SYS', down: true });
  assert.equal(state.keysDown.has('SYS'), true);
  applyEventToState(state, { type: 'key', id: 'SYS', down: false });
  assert.equal(state.keysDown.has('SYS'), false);

  applyEventToState(state, { type: 'wheel', delta: 3 });
  assert.ok(state.wheelAngle > 0);
});

test('nextSwitchClickValue cycles 3-pos through -1 -> 0 -> 1 -> 0 -> -1 and 2-pos toggles', () => {
  const dirRef: { dir: 1 | -1 } = { dir: 1 };
  let cur: number = -1;
  cur = nextSwitchClickValue('SA', cur, dirRef);
  assert.equal(cur, 0);
  cur = nextSwitchClickValue('SA', cur, dirRef);
  assert.equal(cur, 1);
  cur = nextSwitchClickValue('SA', cur, dirRef);
  assert.equal(cur, 0);
  cur = nextSwitchClickValue('SA', cur, dirRef);
  assert.equal(cur, -1);

  assert.equal(nextSwitchClickValue('SF', -1, dirRef), 1);
  assert.equal(nextSwitchClickValue('SF', 1, dirRef), -1);
});

test('stepAnimatedPose converges toward target state', () => {
  const state = createBootRadioState();
  const pose = createAnimatedPose(state);
  applyEventToState(state, { type: 'axis', id: 'ail', value: 1 });
  state.powerOn = true;

  for (let i = 0; i < 60; i++) {
    stepAnimatedPose(pose, state, 1 / 60, null);
  }
  assert.equal(pose.axes.ail, 1);
  assert.equal(pose.powerGlow, 1);
});

test('TX16S Mark II physical coordinates match reference dimensions', () => {
  assert.ok(Math.abs(RADIO_WIDTH / MM - 174) < 1e-6);
  assert.ok(Math.abs(RADIO_HEIGHT / MM - 181) < 1e-6);
  assert.ok(Math.abs(LCD_WIDTH / MM - 94.5) < 1e-6);
  assert.ok(Math.abs(LCD_HEIGHT / MM - 53.55) < 1e-6);
  assert.ok(Math.abs(LCD_CENTER.y / MM - -43) < 1e-6);
  assert.ok(Math.abs(GIMBAL_CENTER_X / MM - 49) < 1e-6);
  assert.ok(Math.abs(GIMBAL_CENTER_Y / MM - 30) < 1e-6);
  assert.ok(Math.abs(GIMBAL_OUTER_RADIUS / MM - 25.5) < 1e-6);

  // Verify left nav keys vertically at -14, -25, -36, -47, -58 at x = -65
  const leftKeys = ['SYS', 'RTN', 'PAGE+', 'PAGE-', 'TELE'] as const;
  const expectedY = [-14, -25, -36, -47, -58];
  leftKeys.forEach((id, idx) => {
    const spec = NAV_KEY_SPECS.find((k) => k.id === id);
    assert.ok(spec);
    assert.ok(Math.abs(spec.pos[0] / MM - -65) < 1e-6);
    assert.ok(Math.abs(spec.pos[1] / MM - expectedY[idx]) < 1e-6);
  });

  // MDL & wheel at x = +65
  const mdl = NAV_KEY_SPECS.find((k) => k.id === 'MDL');
  assert.ok(mdl);
  assert.ok(Math.abs(mdl.pos[0] / MM - 65) < 1e-6);
  assert.ok(Math.abs(mdl.pos[1] / MM - -14) < 1e-6);
  assert.ok(Math.abs(WHEEL_POS[0] / MM - 65) < 1e-6);
  assert.ok(Math.abs(WHEEL_POS[1] / MM - -43) < 1e-6);
  assert.ok(Math.abs(WHEEL_SLOT_HEIGHT / MM - 29) < 1e-6);

  // Dials S1/S2 at +-19, 80; six-pos 10mm spacing at y=60
  assert.deepEqual(
    DIAL_SPECS.map((d) => [Math.round(d.pos[0] / MM), Math.round(d.pos[1] / MM)]),
    [[-19, 80], [19, 80]],
  );
  assert.ok(Math.abs(SIX_POS_Y / MM - 60) < 1e-6);
  for (let i = 1; i < SIX_POS_X.length; i++) {
    assert.ok(Math.abs((SIX_POS_X[i] - SIX_POS_X[i - 1]) / MM - 10) < 1e-6);
  }

  // Verify switches & trims count
  assert.equal(SWITCH_SPECS.length, 8);
  assert.equal(TRIM_SPECS.length, 6);
});
