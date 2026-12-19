import { ChevronLeft, ChevronRight, Expand, Power as PowerIcon, Shrink } from 'lucide';
import type { RadioEvent } from '../types.ts';
import { LCD_HEIGHT, LCD_WIDTH } from './controls.ts';
import { h, icon } from './dom.ts';
import type { PowerState } from './power.ts';

type Emit = (event: RadioEvent) => void;


/** Scroll distance that counts as one detent of the wheel. */
const DETENT_PX = 60;

/**
 * The LCD beside the model. It is the same canvas the model shows, so a click
 * here is a finger on the radio's own touchscreen.
 */
export class Screen {
  readonly canvas: HTMLCanvasElement;
  #slot: HTMLElement;
  #unit: HTMLElement;
  #frame: HTMLElement;
  #message: HTMLElement;
  #dialog: HTMLDialogElement;
  #enlarge: HTMLButtonElement;
  #emit: Emit;

  constructor(slot: HTMLElement, emit: Emit, onPower: () => void) {
    this.#slot = slot;
    this.#emit = emit;
    this.canvas = h('canvas', {
      class: 'lcd',
      width: LCD_WIDTH,
      height: LCD_HEIGHT,
      role: 'img',
      'aria-label': 'EdgeTX touchscreen. The keys below it do the same things without a pointer.',
    });
    this.#message = h('div', { class: 'lcd-message', role: 'status' });
    this.#frame = h('div', { class: 'lcd-frame' }, this.canvas, this.#message);
    this.#enlarge = h('button', {
      type: 'button',
      class: 'key key-icon',
      onclick: () => this.toggleEnlarged(),
    });
    this.#unit = h('div', { class: 'screen-unit' }, this.#frame, this.#buildKeys(onPower));
    // Focus goes to the dialog itself, so the radio's keys keep working.
    this.#dialog = h('dialog', {
      class: 'screen-dialog',
      'aria-label': 'Enlarged radio screen',
      tabindex: -1,
      autofocus: true,
    });
    this.#dialog.addEventListener('close', () => this.#settle());
    this.#dialog.addEventListener('click', (event) => {
      if (event.target === this.#dialog) this.#dialog.close();
    });
    document.body.append(this.#dialog);
    slot.append(this.#unit);

    this.#listen();
    this.#settle();
    new ResizeObserver(() => this.#fit()).observe(slot);
    addEventListener('resize', () => this.#fit());
    visualViewport?.addEventListener('resize', () => this.#fit());
  }

  toggleEnlarged(): void {
    if (this.#dialog.open) {
      this.#dialog.close();
      return;
    }
    this.#dialog.append(this.#unit);
    this.#dialog.showModal();
    this.#settle();
  }

  show(state: PowerState, retry: () => void): void {
    this.#message.hidden = state.phase === 'on';
    this.#message.classList.toggle('failed', state.phase === 'failed');
    if (state.phase === 'starting') {
      this.#message.replaceChildren(h('p', {}, 'Starting EdgeTX'), h('i', { class: 'progress' }));
    } else if (state.phase === 'off') {
      this.#message.replaceChildren(
        h('p', {}, 'The radio is off'),
        h('button', { type: 'button', class: 'button light', onclick: retry }, 'Power on'),
      );
    } else if (state.phase === 'failed') {
      this.#message.replaceChildren(
        h('p', {}, 'EdgeTX did not start'),
        h('p', { class: 'detail' }, state.message),
        h('button', { type: 'button', class: 'button light', onclick: retry }, 'Try again'),
      );
    }
  }

  /** The firmware is gone, but its last frame is still on the canvas. */
  blank(): void {
    try {
      this.canvas.getContext('2d')?.clearRect(0, 0, LCD_WIDTH, LCD_HEIGHT);
    } catch {
      // The firmware kept the canvas. The message covers it.
    }
  }

  #buildKeys(onPower: () => void): HTMLElement {
    const held = (id: string, name: string, shortcut: string, ...content: (Node | string)[]) => {
      const button = h(
        'button',
        {
          type: 'button',
          class: 'key',
          'aria-label': `${name} (${id})`,
          'aria-keyshortcuts': shortcut,
          title: `${name} (${shortcut})`,
        },
        ...content,
      );
      const set = (down: boolean) => {
        button.classList.toggle('down', down);
        this.#emit({ type: 'key', id, down });
      };
      // Hold matters: EdgeTX has different actions for a long press.
      button.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        button.setPointerCapture(event.pointerId);
        set(true);
      });
      button.addEventListener('lostpointercapture', () => set(false));
      button.addEventListener('keydown', (event) => {
        if (event.code !== 'Enter' && event.code !== 'Space') return;
        event.preventDefault();
        if (!event.repeat) set(true);
      });
      button.addEventListener('keyup', (event) => {
        if (event.code === 'Enter' || event.code === 'Space') set(false);
      });
      button.addEventListener('blur', () => set(false));
      return button;
    };
    const turn = (delta: number, name: string, shortcut: string, content: Node) =>
      h(
        'button',
        {
          type: 'button',
          class: 'key key-icon',
          'aria-label': name,
          'aria-keyshortcuts': shortcut,
          title: `${name} (${shortcut})`,
          onclick: () => this.#emit({ type: 'wheel', delta }),
        },
        content,
      );
    return h(
      'div',
      { class: 'keys', role: 'group', 'aria-label': 'Radio keys' },
      h(
        'button',
        {
          type: 'button',
          class: 'key key-icon',
          'aria-label': 'Power',
          'aria-keyshortcuts': 'p',
          title: 'Power (P)',
          onclick: onPower,
        },
        icon(PowerIcon),
      ),
      held('SYS', 'System', 'z', 'SYS'),
      held('MDL', 'Model', 'x', 'MDL'),
      held('TELE', 'Telemetry', 'c', 'TELE'),
      held('PAGE-', 'Previous page', 'PageUp', h('span', { class: 'key-pair' }, icon(ChevronLeft), 'PAGE')),
      held('PAGE+', 'Next page', 'PageDown', h('span', { class: 'key-pair' }, 'PAGE', icon(ChevronRight))),
      held('RTN', 'Return', 'Backspace', 'RTN'),
      h(
        'span',
        { class: 'wheel-keys' },
        turn(-1, 'Wheel back', ',', icon(ChevronLeft)),
        held('ENTER', 'Enter, the wheel button', 'Enter', 'ENTER'),
        turn(1, 'Wheel forward', '.', icon(ChevronRight)),
      ),
      this.#enlarge,
    );
  }

  #listen(): void {
    const { canvas } = this;
    const touch = (phase: 'down' | 'move' | 'up', event: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      this.#emit({
        type: 'touch',
        phase,
        x: ((event.clientX - box.left) / box.width) * LCD_WIDTH,
        y: ((event.clientY - box.top) / box.height) * LCD_HEIGHT,
      });
    };
    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      canvas.setPointerCapture(event.pointerId);
      touch('down', event);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (canvas.hasPointerCapture(event.pointerId)) touch('move', event);
    });
    canvas.addEventListener('lostpointercapture', (event) => touch('up', event));

    let travel = 0;
    this.#frame.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        // Firefox reports lines, not pixels.
        travel += event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 33 : event.deltaY;
        const delta = Math.trunc(travel / DETENT_PX);
        if (delta === 0) return;
        travel -= delta * DETENT_PX;
        this.#emit({ type: 'wheel', delta: Math.max(-3, Math.min(3, delta)) });
      },
      { passive: false },
    );
  }

  /** Puts the screen where it belongs for the dialog's current state. */
  #settle(): void {
    const { open } = this.#dialog;
    this.#slot.classList.toggle('enlarged', open);
    if (!open) this.#slot.append(this.#unit);
    const name = open ? 'Shrink the screen' : 'Enlarge the screen';
    this.#enlarge.setAttribute('aria-label', name);
    this.#enlarge.setAttribute('aria-keyshortcuts', 'n');
    this.#enlarge.title = `${name} (N)`;
    this.#enlarge.replaceChildren(icon(open ? Shrink : Expand));
    this.#fit();
  }

  /** Keeps 480 by 272 exact, on whole device pixels when there is room. */
  #fit(): void {
    const ratio = devicePixelRatio || 1;
    let scale: number;
    if (this.#dialog.open) {
      const vw = document.documentElement.clientWidth || innerWidth;
      const vh = document.documentElement.clientHeight || innerHeight;
      const maxW = vw * 0.94;
      const maxH = vh * 0.9;
      const roughW = Math.min(maxW, ((maxH - 64) / LCD_HEIGHT) * LCD_WIDTH);
      // Narrow modals wrap .keys into multiple rows, so reserve extra vertical room.
      const keyReserve = roughW <= 440 ? 96 : 64;
      const room = Math.min(maxW / LCD_WIDTH, (maxH - keyReserve) / LCD_HEIGHT);
      const whole = Math.floor(room * ratio) / ratio;
      scale = whole >= 1 ? whole : room;
      this.#unit.style.width = `${LCD_WIDTH * scale}px`;
    } else {
      this.#unit.style.width = '';
      scale = this.#slot.clientWidth / LCD_WIDTH;
    }
    this.canvas.style.width = `${LCD_WIDTH * scale}px`;
    this.canvas.style.height = `${LCD_HEIGHT * scale}px`;
    const crisp = Math.abs(scale * ratio - Math.round(scale * ratio)) < 0.001;
    this.canvas.style.imageRendering = crisp ? 'pixelated' : 'auto';
  }
}
