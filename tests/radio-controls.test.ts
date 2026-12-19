import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyEventToState,
  clampAxis,
  createAnimatedPose,
  createBootRadioState,
  normalizeSixValue,
  normalizeSwitchValue,
  stepAnimatedPose,
} from '../src/radio/state.ts';
import type { AxisId, SwitchId } from '../src/types.ts';

test('clampAxis handles finite, out-of-range, and non-finite values', () => {
  assert.equal(clampAxis(0.5), 0.5);
  assert.equal(clampAxis(2.5), 1);
  assert.equal(clampAxis(-4.2), -1);
  assert.equal(clampAxis(Number.NaN), 0);
  assert.equal(clampAxis(Number.POSITIVE_INFINITY), 0);
});

test('normalizeSwitchValue enforces binary SF/SH and ternary SA-SE/SG', () => {
  assert.equal(normalizeSwitchValue('SF', -1), -1);
  assert.equal(normalizeSwitchValue('SF', 0), -1);
  assert.equal(normalizeSwitchValue('SF', 1), 1);
  assert.equal(normalizeSwitchValue('SH', 0.4), 1);
  assert.equal(normalizeSwitchValue('SH', -0.2), -1);

  for (const id of ['SA', 'SB', 'SC', 'SD', 'SE', 'SG'] as SwitchId[]) {
    assert.equal(normalizeSwitchValue(id, -1.4), -1);
    assert.equal(normalizeSwitchValue(id, 0.2), 0);
    assert.equal(normalizeSwitchValue(id, 1.4), 1);
  }
});

test('normalizeSixValue clamps and rounds to 1..6', () => {
  assert.equal(normalizeSixValue(0), 1);
  assert.equal(normalizeSixValue(3.4), 3);
  assert.equal(normalizeSixValue(9), 6);
  assert.equal(normalizeSixValue(Number.NaN), 1);
});

test('applyEventToState handles all axes, keys, trims, wheel, and touch', () => {
  const state = createBootRadioState();

  const axes: AxisId[] = ['rud', 'thr', 'ail', 'ele', 'S1', 'S2', 'LS', 'RS'];
  for (const id of axes) {
    applyEventToState(state, { type: 'axis', id, value: 0.75 });
    assert.equal(state.axes[id], 0.75);
  }

  const keys = [
    'SYS', 'MDL', 'RTN', 'PAGE+', 'PAGE-', 'TELE', 'ENTER', 'POWER',
    'T1+', 'T1-', 'T2+', 'T2-', 'T3+', 'T3-', 'T4+', 'T4-', 'T5+', 'T5-', 'T6+', 'T6-',
  ];
  for (const id of keys) {
    applyEventToState(state, { type: 'key', id, down: true });
    assert.equal(state.keysDown.has(id), true);
    applyEventToState(state, { type: 'key', id, down: false });
    assert.equal(state.keysDown.has(id), false);
  }

  const beforeWheel = state.wheelAngle;
  applyEventToState(state, { type: 'wheel', delta: 4 });
  assert.ok(state.wheelAngle > beforeWheel);

  applyEventToState(state, { type: 'touch', phase: 'down', x: 120, y: 80 });
  applyEventToState(state, { type: 'touch', phase: 'move', x: 240, y: 140 });
  applyEventToState(state, { type: 'touch', phase: 'up', x: 240, y: 140 });
});

test('stepAnimatedPose settles to idle (returns false) once targets are reached', () => {
  const state = createBootRadioState();
  const pose = createAnimatedPose(state);
  assert.equal(stepAnimatedPose(pose, state, 1 / 60, null), false);

  applyEventToState(state, { type: 'key', id: 'SYS', down: true });
  applyEventToState(state, { type: 'key', id: 'T1+', down: true });
  assert.equal(stepAnimatedPose(pose, state, 1 / 60, 2), true);

  for (let i = 0; i < 60; i++) {
    stepAnimatedPose(pose, state, 1 / 60, 2);
  }
  assert.equal(pose.keyPress.SYS, 1);
  assert.equal(pose.trimTilt[1], 1);
  assert.equal(pose.sixPress[2], 1);
  assert.equal(stepAnimatedPose(pose, state, 1 / 60, 2), false);
});
