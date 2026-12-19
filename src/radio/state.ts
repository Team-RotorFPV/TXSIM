import { WHEEL_STEP_ANGLE } from './constants.ts';
import type { AxisId, RadioEvent, RadioState, SixPosition, SwitchId } from './types.ts';

export function clampAxis(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-1, Math.min(1, value));
}

export function normalizeSwitchValue(id: SwitchId, value: number): -1 | 0 | 1 {
  if (!Number.isFinite(value)) return -1;
  if (id === 'SF' || id === 'SH') {
    return value > 0 ? 1 : -1;
  }
  const rounded = Math.round(Math.max(-1, Math.min(1, value)));
  if (rounded < 0) return -1;
  if (rounded > 0) return 1;
  return 0;
}

export function normalizeSixValue(value: number): SixPosition {
  if (!Number.isFinite(value)) return 1;
  const clamped = Math.max(1, Math.min(6, Math.round(value)));
  return clamped as SixPosition;
}

export function createBootRadioState(): RadioState {
  return {
    axes: {
      rud: 0,
      thr: -1,
      ail: 0,
      ele: 0,
      S1: 0,
      S2: 0,
      LS: 0,
      RS: 0,
    },
    switches: {
      SA: -1,
      SB: -1,
      SC: -1,
      SD: -1,
      SE: -1,
      SF: -1,
      SG: -1,
      SH: -1,
    },
    six: 1,
    keysDown: new Set<string>(),
    wheelAngle: 0,
    powerOn: false,
  };
}

/**
 * Purely applies an incoming RadioEvent to RadioState. Never emits any events.
 */
export function applyEventToState(state: RadioState, event: RadioEvent): void {
  switch (event.type) {
    case 'axis': {
      state.axes[event.id] = clampAxis(event.value);
      break;
    }
    case 'switch': {
      state.switches[event.id] = normalizeSwitchValue(event.id, event.value);
      break;
    }
    case 'six': {
      state.six = normalizeSixValue(event.value);
      break;
    }
    case 'key': {
      if (event.down) {
        state.keysDown.add(event.id);
      } else {
        state.keysDown.delete(event.id);
      }
      break;
    }
    case 'wheel': {
      if (Number.isFinite(event.delta)) {
        state.wheelAngle += event.delta * WHEEL_STEP_ANGLE;
      }
      break;
    }
    case 'touch': {
      // Touch updates firmware LCD; no mechanical control geometry changes needed.
      break;
    }
  }
}

export function nextSwitchClickValue(id: SwitchId, current: number, directionRef: { dir: 1 | -1 }): -1 | 0 | 1 {
  if (id === 'SF' || id === 'SH') {
    return current <= 0 ? 1 : -1;
  }
  const cur = normalizeSwitchValue(id, current);
  if (cur === -1) {
    directionRef.dir = 1;
    return 0;
  }
  if (cur === 1) {
    directionRef.dir = -1;
    return 0;
  }
  return directionRef.dir > 0 ? 1 : -1;
}

export interface AnimatedPose {
  axes: Record<AxisId, number>;
  switches: Record<SwitchId, number>;
  wheelAngle: number;
  keyPress: Record<string, number>;
  trimTilt: Record<number, number>;
  sixPress: Record<number, number>;
  powerGlow: number;
}

export function createAnimatedPose(state: RadioState): AnimatedPose {
  return {
    axes: { ...state.axes },
    switches: { ...state.switches },
    wheelAngle: state.wheelAngle,
    keyPress: {},
    trimTilt: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 },
    sixPress: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 },
    powerGlow: state.powerOn ? 1 : 0,
  };
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  if (Math.abs(current - target) < 1e-4) return target;
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

export function stepAnimatedPose(
  pose: AnimatedPose,
  state: RadioState,
  dt: number,
  sixTransientDown: number | null,
): boolean {
  let active = false;
  const clampedDt = Math.min(0.05, Math.max(0.001, dt));

  const axisIds: AxisId[] = ['rud', 'thr', 'ail', 'ele', 'S1', 'S2', 'LS', 'RS'];
  for (const id of axisIds) {
    const next = damp(pose.axes[id], state.axes[id], 34, clampedDt);
    if (next !== pose.axes[id]) active = true;
    pose.axes[id] = next;
  }

  const switchIds: SwitchId[] = ['SA', 'SB', 'SC', 'SD', 'SE', 'SF', 'SG', 'SH'];
  for (const id of switchIds) {
    const next = damp(pose.switches[id], state.switches[id], 38, clampedDt);
    if (next !== pose.switches[id]) active = true;
    pose.switches[id] = next;
  }

  const nextWheel = damp(pose.wheelAngle, state.wheelAngle, 30, clampedDt);
  if (nextWheel !== pose.wheelAngle) active = true;
  pose.wheelAngle = nextWheel;

  const navIds = ['SYS', 'MDL', 'RTN', 'PAGE+', 'PAGE-', 'TELE', 'ENTER', 'POWER'];
  for (const id of navIds) {
    const target = state.keysDown.has(id) ? 1 : 0;
    const prev = pose.keyPress[id] ?? 0;
    const next = damp(prev, target, 42, clampedDt);
    if (next !== prev) active = true;
    pose.keyPress[id] = next;
  }

  for (let t = 1; t <= 6; t++) {
    const plus = state.keysDown.has(`T${t}+`) ? 1 : 0;
    const minus = state.keysDown.has(`T${t}-`) ? 1 : 0;
    const target = plus - minus;
    const prev = pose.trimTilt[t] ?? 0;
    const next = damp(prev, target, 42, clampedDt);
    if (next !== prev) active = true;
    pose.trimTilt[t] = next;
  }

  for (let s = 1; s <= 6; s++) {
    const target = sixTransientDown === s ? 1 : 0;
    const prev = pose.sixPress[s] ?? 0;
    const next = damp(prev, target, 42, clampedDt);
    if (next !== prev) active = true;
    pose.sixPress[s] = next;
  }

  const glowTarget = state.powerOn ? 1 : 0;
  const nextGlow = damp(pose.powerGlow, glowTarget, 18, clampedDt);
  if (nextGlow !== pose.powerGlow) active = true;
  pose.powerGlow = nextGlow;

  return active;
}
