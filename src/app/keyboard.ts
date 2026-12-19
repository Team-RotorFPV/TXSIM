import type { AxisId, RadioEvent, SwitchId } from '../types.ts';
import { SPRUNG, type Controls } from './controls.ts';

export type AppAction = 'help' | 'reset-view' | 'enlarge' | 'sound';

type Binding =
  | { do: 'axis'; id: AxisId; dir: 1 | -1 }
  | { do: 'key'; id: string }
  | { do: 'wheel'; delta: number }
  | { do: 'switch'; id: SwitchId; dir: 1 | -1 }
  | { do: 'six'; dir: 1 | -1 }
  | { do: 'app'; action: AppAction };

/** Physical key codes, so the layout holds on any keyboard language. */
const PLAIN: Record<string, Binding> = {
  KeyW: { do: 'axis', id: 'thr', dir: 1 },
  KeyS: { do: 'axis', id: 'thr', dir: -1 },
  KeyA: { do: 'axis', id: 'rud', dir: -1 },
  KeyD: { do: 'axis', id: 'rud', dir: 1 },
  ArrowUp: { do: 'axis', id: 'ele', dir: 1 },
  ArrowDown: { do: 'axis', id: 'ele', dir: -1 },
  ArrowLeft: { do: 'axis', id: 'ail', dir: -1 },
  ArrowRight: { do: 'axis', id: 'ail', dir: 1 },

  KeyR: { do: 'axis', id: 'LS', dir: 1 },
  KeyF: { do: 'axis', id: 'LS', dir: -1 },
  KeyT: { do: 'axis', id: 'S1', dir: 1 },
  KeyG: { do: 'axis', id: 'S1', dir: -1 },
  KeyY: { do: 'axis', id: 'S2', dir: 1 },
  KeyH: { do: 'axis', id: 'S2', dir: -1 },
  KeyU: { do: 'axis', id: 'RS', dir: 1 },
  KeyJ: { do: 'axis', id: 'RS', dir: -1 },

  Digit1: { do: 'switch', id: 'SA', dir: 1 },
  Digit2: { do: 'switch', id: 'SB', dir: 1 },
  Digit3: { do: 'switch', id: 'SC', dir: 1 },
  Digit4: { do: 'switch', id: 'SD', dir: 1 },
  Digit5: { do: 'switch', id: 'SE', dir: 1 },
  Digit6: { do: 'switch', id: 'SF', dir: 1 },
  Digit7: { do: 'switch', id: 'SG', dir: 1 },
  Digit8: { do: 'switch', id: 'SH', dir: 1 },
  Digit9: { do: 'six', dir: -1 },
  Digit0: { do: 'six', dir: 1 },

  KeyZ: { do: 'key', id: 'SYS' },
  KeyX: { do: 'key', id: 'MDL' },
  KeyC: { do: 'key', id: 'TELE' },
  PageUp: { do: 'key', id: 'PAGE-' },
  PageDown: { do: 'key', id: 'PAGE+' },
  Enter: { do: 'key', id: 'ENTER' },
  NumpadEnter: { do: 'key', id: 'ENTER' },
  Backspace: { do: 'key', id: 'RTN' },
  Escape: { do: 'key', id: 'RTN' },
  Comma: { do: 'wheel', delta: -1 },
  Period: { do: 'wheel', delta: 1 },
  KeyP: { do: 'key', id: 'POWER' },

  KeyI: { do: 'key', id: 'T5+' },
  KeyK: { do: 'key', id: 'T5-' },
  KeyO: { do: 'key', id: 'T6+' },
  KeyL: { do: 'key', id: 'T6-' },

  KeyV: { do: 'app', action: 'reset-view' },
  KeyN: { do: 'app', action: 'enlarge' },
  KeyM: { do: 'app', action: 'sound' },
  F1: { do: 'app', action: 'help' },
};

/** With Shift, the stick keys press the physical trim rocker beside that stick. */
const SHIFTED: Record<string, Binding> = {
  KeyA: { do: 'key', id: 'T4-' },
  KeyD: { do: 'key', id: 'T4+' },
  KeyS: { do: 'key', id: 'T3-' },
  KeyW: { do: 'key', id: 'T3+' },
  ArrowDown: { do: 'key', id: 'T2-' },
  ArrowUp: { do: 'key', id: 'T2+' },
  ArrowLeft: { do: 'key', id: 'T1-' },
  ArrowRight: { do: 'key', id: 'T1+' },
  Digit1: { do: 'switch', id: 'SA', dir: -1 },
  Digit2: { do: 'switch', id: 'SB', dir: -1 },
  Digit3: { do: 'switch', id: 'SC', dir: -1 },
  Digit4: { do: 'switch', id: 'SD', dir: -1 },
  Digit5: { do: 'switch', id: 'SE', dir: -1 },
  Digit7: { do: 'switch', id: 'SG', dir: -1 },
  Slash: { do: 'app', action: 'help' },
};

/** Shown in the help dialog. Grouped the way a hand finds them. */
export const KEY_HELP: { title: string; rows: { keys: string[]; text: string }[] }[] = [
  {
    title: 'Sticks',
    rows: [
      { keys: ['W', 'S'], text: 'Throttle. Stays where you leave it' },
      { keys: ['A', 'D'], text: 'Yaw. Springs back' },
      { keys: ['↑', '↓'], text: 'Pitch. Springs back' },
      { keys: ['←', '→'], text: 'Roll. Springs back' },
      { keys: ['Shift + a stick key'], text: 'Trim that direction (T4 yaw, T3 throttle, T2 pitch, T1 roll)' },
    ],
  },
  {
    title: 'Switches',
    rows: [
      { keys: ['1', '…', '5', '7'], text: 'SA to SE and SG, one step down' },
      { keys: ['Shift + the same key'], text: 'One step up' },
      { keys: ['6'], text: 'SF, up or down' },
      { keys: ['8'], text: 'SH, down while held' },
      { keys: ['9', '0'], text: 'Six-position selector, previous or next' },
    ],
  },
  {
    title: 'Radio keys',
    rows: [
      { keys: ['Z'], text: 'SYS' },
      { keys: ['X'], text: 'MDL' },
      { keys: ['C'], text: 'TELE' },
      { keys: ['PgUp', 'PgDn'], text: 'Previous or next page' },
      { keys: [',', '.'], text: 'Turn the wheel' },
      { keys: ['Enter'], text: 'Press the wheel. Hold for a long press' },
      { keys: ['Backspace', 'Esc'], text: 'RTN' },
      { keys: ['P'], text: 'Power on or off' },
    ],
  },
  {
    title: 'Sliders and knobs',
    rows: [
      { keys: ['R', 'F'], text: 'LS, left slider' },
      { keys: ['T', 'G'], text: 'S1, left knob' },
      { keys: ['Y', 'H'], text: 'S2, right knob' },
      { keys: ['U', 'J'], text: 'RS, right slider' },
      { keys: ['I', 'K'], text: 'T5 trim' },
      { keys: ['O', 'L'], text: 'T6 trim' },
    ],
  },
  {
    title: 'App',
    rows: [
      { keys: ['V'], text: 'Reset the view' },
      { keys: ['N'], text: 'Enlarge the screen' },
      { keys: ['M'], text: 'Sound on or off' },
      { keys: ['?', 'F1'], text: 'This list' },
    ],
  },
];

/** Full travels per second. */
const SPEED = { deflect: 5, spring: 8, slow: 0.45 };

/** Moves a value toward a target without passing it. */
export function approach(value: number, target: number, step: number): number {
  return value < target ? Math.min(target, value + step) : Math.max(target, value - step);
}

export interface KeyPress {
  code: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  repeat: boolean;
  target: EventTarget | null;
  preventDefault(): void;
}

export interface KeyboardOptions {
  controls: Controls;
  dispatch: (event: RadioEvent) => void;
  act: (action: AppAction) => void;
  /** True for a key that belongs to a dialog, menu or focused form control. */
  isTaken: (press: KeyPress) => boolean;
}

/** Turns key presses into radio events. Call `tick` once per frame. */
export class Keyboard {
  #options: KeyboardOptions;
  /** What each held key started, so its release undoes exactly that. */
  #down = new Map<string, Binding>();
  /** Sprung axes this keyboard moved and has yet to bring home. */
  #springing = new Set<AxisId>();

  constructor(options: KeyboardOptions) {
    this.#options = options;
  }

  press(press: KeyPress): void {
    if (press.ctrlKey || press.altKey || press.metaKey || this.#options.isTaken(press)) return;
    const binding = (press.shiftKey ? SHIFTED[press.code] : undefined) ?? PLAIN[press.code];
    if (!binding) return;
    press.preventDefault();

    const { dispatch, controls, act } = this.#options;
    if (binding.do === 'wheel') {
      dispatch({ type: 'wheel', delta: binding.delta });
      return;
    }
    if (press.repeat || this.#down.has(press.code)) return;
    this.#down.set(press.code, binding);

    switch (binding.do) {
      case 'axis':
        if (SPRUNG.includes(binding.id)) this.#springing.add(binding.id);
        break;
      case 'key':
        dispatch({ type: 'key', id: binding.id, down: true });
        break;
      case 'switch': {
        const { id, dir } = binding;
        const now = controls.switches[id];
        const value = id === 'SF' ? -now : id === 'SH' ? 1 : now + dir;
        dispatch({ type: 'switch', id, value });
        break;
      }
      case 'six':
        dispatch({ type: 'six', value: controls.six + binding.dir });
        break;
      case 'app':
        act(binding.action);
        break;
    }
  }

  lift(code: string): void {
    const binding = this.#down.get(code);
    if (!binding) return;
    this.#down.delete(code);
    const { dispatch } = this.#options;
    if (binding.do === 'key') dispatch({ type: 'key', id: binding.id, down: false });
    if (binding.do === 'switch' && binding.id === 'SH') {
      dispatch({ type: 'switch', id: 'SH', value: -1 });
    }
  }

  /** Moves held axes and springs the rest home. `seconds` since last call. */
  tick(seconds: number): void {
    const { controls, dispatch } = this.#options;
    const pull = new Map<AxisId, number>();
    for (const binding of this.#down.values()) {
      if (binding.do === 'axis') pull.set(binding.id, (pull.get(binding.id) ?? 0) + binding.dir);
    }
    for (const [id, dir] of pull) {
      if (SPRUNG.includes(id)) continue;
      const value = approach(controls.axes[id], Math.sign(dir), 2 * SPEED.slow * seconds);
      if (dir !== 0) dispatch({ type: 'axis', id, value });
    }
    for (const id of this.#springing) {
      const target = Math.sign(pull.get(id) ?? 0);
      const speed = target === 0 ? SPEED.spring : SPEED.deflect;
      const value = approach(controls.axes[id], target, speed * seconds);
      dispatch({ type: 'axis', id, value });
      if (value === 0 && !pull.has(id)) this.#springing.delete(id);
    }
  }

  /** A hand on the model takes a stick over from the keyboard's spring. */
  yieldAxis(id: AxisId): void {
    for (const binding of this.#down.values()) {
      if (binding.do === 'axis' && binding.id === id) return;
    }
    this.#springing.delete(id);
  }

  /** Forget every held key. The caller releases the controls themselves. */
  reset(): void {
    this.#down.clear();
    this.#springing.clear();
  }
}
