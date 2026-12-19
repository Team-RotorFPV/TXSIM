import type { AxisId, RadioEvent, SwitchId } from '../types.ts';
import { SWITCHES, type Controls } from './controls.ts';
import { h } from './dom.ts';

type Emit = (event: RadioEvent) => void;

const ANALOG: { id: AxisId; name: string }[] = [
  { id: 'S1', name: 'S1, left knob' },
  { id: 'S2', name: 'S2, right knob' },
  { id: 'LS', name: 'LS, left slider' },
  { id: 'RS', name: 'RS, right slider' },
];

const POSITION = new Map([
  [-1, 'up'],
  [0, 'middle'],
  [1, 'down'],
]);

/**
 * Switches, selector, knobs and sliders as ordinary form controls. They show
 * positions that are hard to read on the model, and work without a pointer.
 */
export class ControlStrip {
  #switches = new Map<SwitchId, HTMLInputElement>();
  #six: HTMLInputElement[] = [];
  #analog = new Map<AxisId, HTMLInputElement>();
  #momentary: HTMLButtonElement | null = null;

  constructor(root: HTMLElement, controls: Controls, emit: Emit) {
    const bank = h('div', { class: 'switch-bank' });
    for (const id of SWITCHES) bank.append(id === 'SH' ? this.#buildMomentary(emit) : this.#buildSwitch(id, emit));

    const six = h('fieldset', { class: 'six' }, h('legend', { class: 'sr-only' }, 'Six-position selector'));
    for (let value = 1; value <= 6; value++) {
      const input = h('input', {
        type: 'radio',
        name: 'six',
        value,
        'aria-label': `Position ${value}`,
        onchange: () => emit({ type: 'six', value }),
      });
      this.#six.push(input);
      six.append(h('label', {}, input, h('span', { 'aria-hidden': 'true' }, String(value))));
    }

    const analog = h('div', { class: 'analog' });
    for (const { id, name } of ANALOG) {
      const input = h('input', {
        type: 'range',
        min: -1,
        max: 1,
        step: 0.01,
        'aria-label': name,
        oninput: () => emit({ type: 'axis', id, value: input.valueAsNumber }),
      });
      this.#analog.set(id, input);
      analog.append(h('label', {}, h('span', {}, id), input));
    }

    root.append(h('h2', { class: 'sr-only' }, 'Switches and knobs'), bank, h('div', { class: 'strip-side' }, six, analog));
    controls.replay().forEach((event) => this.show(event));
  }

  show(event: RadioEvent): void {
    if (event.type === 'switch') {
      const text = POSITION.get(event.value)!;
      if (event.id === 'SH') {
        this.#momentary!.setAttribute('aria-pressed', String(event.value === 1));
        return;
      }
      const input = this.#switches.get(event.id)!;
      input.value = String(event.value);
      input.setAttribute('aria-valuetext', text);
      input.parentElement!.title = `${event.id} ${text}`;
    } else if (event.type === 'six') {
      this.#six[event.value - 1]!.checked = true;
    } else if (event.type === 'axis') {
      const input = this.#analog.get(event.id);
      if (!input) return;
      input.value = String(event.value);
      input.setAttribute('aria-valuetext', `${Math.round(event.value * 100)}%`);
    }
  }

  #buildSwitch(id: SwitchId, emit: Emit): HTMLElement {
    const input = h('input', {
      type: 'range',
      class: 'throw',
      min: -1,
      max: 1,
      step: id === 'SF' ? 2 : 1,
      'aria-label': `Switch ${id}`,
      'aria-orientation': 'vertical',
      oninput: () => emit({ type: 'switch', id, value: input.valueAsNumber }),
    });
    this.#switches.set(id, input);
    return h('label', { class: id === 'SF' ? 'switch two-way' : 'switch' }, h('span', {}, id), input);
  }

  #buildMomentary(emit: Emit): HTMLElement {
    const set = (down: boolean) => emit({ type: 'switch', id: 'SH', value: down ? 1 : -1 });
    const button = h(
      'button',
      { type: 'button', class: 'momentary', 'aria-label': 'Switch SH, hold for down', 'aria-pressed': 'false' },
      h('i', {}),
    );
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      button.setPointerCapture(event.pointerId);
      set(true);
    });
    button.addEventListener('lostpointercapture', () => set(false));
    button.addEventListener('keydown', (event) => {
      if (event.code !== 'Enter' && event.code !== 'Space') return;
      event.preventDefault();
      set(true);
    });
    button.addEventListener('keyup', () => set(false));
    button.addEventListener('blur', () => set(false));
    this.#momentary = button;
    return h('div', { class: 'switch two-way', title: 'SH, down while held' }, h('span', { 'aria-hidden': 'true' }, 'SH'), button);
  }
}
