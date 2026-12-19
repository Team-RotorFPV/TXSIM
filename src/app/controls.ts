import type { AxisId, RadioEvent, SwitchId } from '../types.ts';

export const LCD_WIDTH = 480;
export const LCD_HEIGHT = 272;

export const AXES: readonly AxisId[] = ['rud', 'thr', 'ail', 'ele', 'S1', 'S2', 'LS', 'RS'];
export const SWITCHES: readonly SwitchId[] = ['SA', 'SB', 'SC', 'SD', 'SE', 'SF', 'SG', 'SH'];

/** Stick directions with a centering spring. Throttle has none. */
export const SPRUNG: readonly AxisId[] = ['rud', 'ail', 'ele'];

const TWO_WAY: readonly SwitchId[] = ['SF', 'SH'];

export function isTwoWay(id: SwitchId): boolean {
  return TWO_WAY.includes(id);
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Where every physical control sits right now. The model, the keyboard and the
 * on-screen controls all move the same radio, so they share this.
 */
export class Controls {
  readonly axes: Record<AxisId, number> = {
    rud: 0,
    thr: -1,
    ail: 0,
    ele: 0,
    S1: 0,
    S2: 0,
    LS: 0,
    RS: 0,
  };
  readonly switches: Record<SwitchId, number> = {
    SA: -1,
    SB: -1,
    SC: -1,
    SD: -1,
    SE: -1,
    SF: -1,
    SG: -1,
    SH: -1,
  };
  six = 1;
  #held = new Set<string>();
  #touch: { x: number; y: number } | null = null;

  /** Tidies and records an event. Returns null if it changes nothing. */
  accept(event: RadioEvent): RadioEvent | null {
    switch (event.type) {
      case 'axis': {
        if (!Number.isFinite(event.value)) return null;
        const value = clamp(event.value, -1, 1);
        if (value === this.axes[event.id]) return null;
        this.axes[event.id] = value;
        return { ...event, value };
      }
      case 'switch': {
        const step = clamp(Math.round(event.value), -1, 1);
        const value = isTwoWay(event.id) && step === 0 ? -1 : step;
        if (value === this.switches[event.id]) return null;
        this.switches[event.id] = value;
        return { ...event, value };
      }
      case 'six': {
        const value = clamp(Math.round(event.value), 1, 6);
        if (value === this.six) return null;
        this.six = value;
        return { ...event, value };
      }
      case 'key': {
        if (event.down === this.#held.has(event.id)) return null;
        if (event.down) this.#held.add(event.id);
        else this.#held.delete(event.id);
        return event;
      }
      case 'wheel': {
        const delta = Math.trunc(event.delta);
        return delta === 0 ? null : { ...event, delta };
      }
      case 'touch': {
        if (event.phase !== 'down' && !this.#touch) return null;
        const x = clamp(Math.floor(event.x), 0, LCD_WIDTH - 1);
        const y = clamp(Math.floor(event.y), 0, LCD_HEIGHT - 1);
        this.#touch = event.phase === 'up' ? null : { x, y };
        return { ...event, x, y };
      }
    }
  }

  isHeld(key: string): boolean {
    return this.#held.has(key);
  }

  /** Everything a freshly started firmware needs to match the model. */
  replay(): RadioEvent[] {
    return [
      ...AXES.map((id): RadioEvent => ({ type: 'axis', id, value: this.axes[id] })),
      ...SWITCHES.map((id): RadioEvent => ({ type: 'switch', id, value: this.switches[id] })),
      { type: 'six', value: this.six },
    ];
  }

  /** Let go of everything a hand would have to keep holding. */
  release(): RadioEvent[] {
    const events: RadioEvent[] = [...this.#held].map((id) => ({ type: 'key', id, down: false }));
    if (this.#touch) events.push({ type: 'touch', phase: 'up', ...this.#touch });
    for (const id of SPRUNG) {
      if (this.axes[id] !== 0) events.push({ type: 'axis', id, value: 0 });
    }
    if (this.switches.SH !== -1) events.push({ type: 'switch', id: 'SH', value: -1 });
    return events;
  }

  /** Let go, and lower the throttle too. */
  park(): RadioEvent[] {
    const events = this.release();
    if (this.axes.thr !== -1) events.push({ type: 'axis', id: 'thr', value: -1 });
    return events;
  }

  get parked(): boolean {
    return this.axes.thr === -1 && SPRUNG.every((id) => this.axes[id] === 0);
  }
}
