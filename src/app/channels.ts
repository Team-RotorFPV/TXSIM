import { h } from './dom.ts';
import { CHANNEL_COUNT } from './sitl-protocol.ts';

/** Full bar is 100% travel either way: 988 to 2012 µs. */
const CENTER = 1500;
const HALF_SPAN = 512;
/** Without a frame for this long, the values on screen are history. */
const STALE_MS = 500;

interface Row {
  fill: HTMLElement;
  needle: HTMLElement;
  value: HTMLElement;
  shown: number | null;
}

/** Live mixer outputs. Draws at most once per display frame. */
export class ChannelView {
  #rows: Row[] = [];
  #rate: HTMLElement;
  #park: HTMLButtonElement | null = null;
  #root: HTMLElement;
  #latest: number[] | null = null;
  #lastAt = -Infinity;
  #arrivals: number[] = [];
  #rateShownAt = 0;

  constructor(root: HTMLElement, onPark?: () => void) {
    this.#root = root;
    this.#rate = h('span', { class: 'rate' });
    const list = h('ol', { class: 'channel-list' });
    for (let i = 0; i < CHANNEL_COUNT; i++) {
      const fill = h('i', { class: 'bar-fill' });
      const needle = h('i', { class: 'bar-needle' });
      const value = h('output', {
        class: 'channel-value',
        'aria-live': 'off',
        'aria-label': `Channel ${i + 1} microseconds`,
      });
      list.append(
        h(
          'li',
          { class: 'channel' },
          h('span', { class: 'channel-name' }, `CH${i + 1}`),
          h('span', { class: 'channel-bar', 'aria-hidden': 'true' }, fill, h('b', { class: 'bar-travel' }, needle)),
          value,
        ),
      );
      this.#rows.push({ fill, needle, value, shown: 0 });
    }
    const actions = h('div', { class: 'section-actions' });
    if (onPark) {
      this.#park = h(
        'button',
        {
          type: 'button',
          id: 'park-sticks',
          class: 'mini-button',
          title: 'Center sticks and lower throttle',
          'aria-label': 'Center sticks and lower throttle',
          disabled: true,
          onclick: onPark,
        },
        'Center sticks',
      );
      actions.append(this.#park);
    }
    actions.append(this.#rate);
    root.append(h('header', { class: 'section-head' }, h('h2', {}, 'Channels, µs'), actions), list);
    this.clear();
  }

  setParked(parked: boolean): void {
    if (this.#park) this.#park.disabled = parked;
  }

  push(us: number[], now: number): void {
    this.#latest = us;
    this.#lastAt = now;
    this.#arrivals.push(now);
  }

  /** True while the mixer is producing frames. */
  isFresh(now: number): boolean {
    return now - this.#lastAt < STALE_MS;
  }

  clear(): void {
    this.#latest = null;
    this.#lastAt = -Infinity;
    this.#arrivals = [];
    this.#rows.forEach((row) => this.#draw(row, null));
    this.#rate.textContent = '';
    this.#root.classList.add('idle');
  }

  render(now: number): void {
    if (this.#latest) this.#latest.forEach((us, i) => this.#draw(this.#rows[i]!, us));
    if (now - this.#rateShownAt < 500) return;
    this.#rateShownAt = now;
    this.#arrivals = this.#arrivals.filter((at) => now - at < 1000);
    const fresh = this.isFresh(now);
    this.#root.classList.toggle('idle', !fresh);
    const text = fresh ? `${this.#arrivals.length} Hz` : this.#latest ? 'Stalled' : '';
    if (this.#rate.textContent !== text) this.#rate.textContent = text;
  }

  #draw(row: Row, us: number | null): void {
    if (row.shown === us) return;
    row.shown = us;
    const at = us === null ? 0 : Math.max(-1, Math.min(1, (us - CENTER) / HALF_SPAN));
    row.value.textContent = us === null ? '····' : String(us);
    row.fill.style.transform = `scaleX(${at})`;
    row.needle.parentElement!.style.transform = `translateX(${at * 50}%)`;
  }
}
