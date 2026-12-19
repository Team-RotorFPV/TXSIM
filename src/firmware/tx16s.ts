import type { AxisId, RadioEvent, SwitchId } from '../types.ts';
import type { HardwareEvent } from './protocol.ts';

/**
 * RadioMaster TX16S hardware index tables & press-hold debouncing for EdgeTX.
 *
 * Analog indices follow `radio/src/boards/hw_defs/tx16s.json`:
 *   0: LH (rud), 1: LV (thr), 2: RV (ele), 3: RH (ail),
 *   4: P1 (S1), 5: P2 (6POS), 6: P3 (S2), 7: SL1 (LS), 8: SL2 (RS).
 */

export const ANALOG_CENTER = 2048;
export const ANALOG_MAX = 4096;
export const ANALOG_SLOTS = 32;

export const LCD_WIDTH = 480;
export const LCD_HEIGHT = 272;

/** Minimum time a pressed key/trim stays asserted so EdgeTX's 10 ms scanner sees it. */
export const MIN_PRESS_MS = 60;
/** Minimum release gap before the same key/trim can assert again (clears 8-bit filter in keys.cpp). */
export const MIN_RELEASE_MS = 90;

export const AXIS_INDEX: Record<AxisId, number> = {
  rud: 0,
  thr: 1,
  ail: 3,
  ele: 2,
  S1: 4,
  S2: 6,
  LS: 7,
  RS: 8,
};

export const SIX_POS_ANALOG_INDEX = 5;

export const SWITCH_INDEX: Record<SwitchId, number> = {
  SA: 0,
  SB: 1,
  SC: 2,
  SD: 3,
  SE: 4,
  SF: 5,
  SG: 6,
  SH: 7,
};

/** `EnumKeys` indices from `radio/src/hal/key_driver.h`. */
export const KEY_INDEX: Record<string, number> = {
  RTN: 1,
  ENTER: 2,
  'PAGE-': 3,
  'PAGE+': 4,
  MDL: 11,
  TELE: 12,
  SYS: 13,
};

/**
 * Physical trim rockers in `Board::TrimSwitches` order:
 * pair 0 = T4 (left horizontal), 1 = T3 (left vertical),
 * 2 = T2 (right vertical), 3 = T1 (right horizontal), 4 = T5, 5 = T6.
 */
export const TRIM_INDEX: Record<string, number> = {
  'T4-': 0,
  'T4+': 1,
  'T3-': 2,
  'T3+': 3,
  'T2-': 4,
  'T2+': 5,
  'T1-': 6,
  'T1+': 7,
  'T5-': 8,
  'T5+': 9,
  'T6-': 10,
  'T6+': 11,
};

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function axisToAdc(value: number): number {
  return Math.round((clamp(value, -1, 1) + 1) * ANALOG_CENTER);
}

export function sixToAdc(pos: number): number {
  const clamped = clamp(Math.round(pos), 1, 6);
  return Math.round(((clamped - 1) * ANALOG_MAX) / 5);
}

export function initAnalogs(buffer: SharedArrayBuffer): Int32Array {
  const view = new Int32Array(buffer);
  view.fill(ANALOG_CENTER);
  Atomics.store(view, AXIS_INDEX.thr, axisToAdc(-1));
  Atomics.store(view, SIX_POS_ANALOG_INDEX, sixToAdc(1));
  return view;
}

interface ButtonState {
  down: boolean;
  changedAt: number;
  queue: boolean[];
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Ensures momentary clicks on keys and trims stay asserted long enough for
 * EdgeTX's 10 ms key scanner and release cleanly between consecutive clicks,
 * while forwarding real long holds immediately on release.
 */
export class PressScheduler {
  #emit: (id: string, down: boolean) => void;
  #now: () => number;
  #buttons = new Map<string, ButtonState>();

  constructor(emit: (id: string, down: boolean) => void, now: () => number = () => performance.now()) {
    this.#emit = emit;
    this.#now = now;
  }

  send(id: string, down: boolean): void {
    let state = this.#buttons.get(id);
    if (!state) {
      state = { down: false, changedAt: -Infinity, queue: [], timer: null };
      this.#buttons.set(id, state);
    }
    const lastWanted = state.queue.length > 0 ? state.queue[state.queue.length - 1]! : state.down;
    if (down === lastWanted) return;
    state.queue.push(down);
    this.#pump(id, state);
  }

  clear(): void {
    for (const state of this.#buttons.values()) {
      if (state.timer !== null) clearTimeout(state.timer);
      state.timer = null;
      state.queue.length = 0;
    }
    this.#buttons.clear();
  }

  #pump(id: string, state: ButtonState): void {
    if (state.timer !== null) return;
    while (state.queue.length > 0) {
      const next = state.queue[0]!;
      const minWait = next ? MIN_RELEASE_MS : MIN_PRESS_MS;
      const remaining = state.changedAt + minWait - this.#now();
      if (remaining > 0) {
        state.timer = setTimeout(() => {
          state.timer = null;
          this.#pump(id, state);
        }, remaining);
        return;
      }
      state.queue.shift();
      state.down = next;
      state.changedAt = this.#now();
      this.#emit(id, next);
    }
  }
}

export function mapKeyOrTrim(id: string, down: boolean): HardwareEvent | null {
  const key = KEY_INDEX[id];
  if (key !== undefined) return { type: 'key', index: key, down };
  const trim = TRIM_INDEX[id];
  if (trim !== undefined) return { type: 'trim', index: trim, down };
  return null;
}

export function mapEventToHardware(event: RadioEvent): HardwareEvent | null {
  switch (event.type) {
    case 'switch': {
      const index = SWITCH_INDEX[event.id];
      const state = clamp(Math.round(event.value), -1, 1);
      return { type: 'switch', index, state };
    }
    case 'wheel': {
      const steps = Math.trunc(event.delta);
      return steps === 0 ? null : { type: 'wheel', steps };
    }
    case 'touch': {
      const x = clamp(Math.round(event.x), 0, LCD_WIDTH - 1);
      const y = clamp(Math.round(event.y), 0, LCD_HEIGHT - 1);
      return { type: 'touch', down: event.phase !== 'up', x, y };
    }
    case 'axis':
    case 'six':
    case 'key':
      return null;
  }
}
