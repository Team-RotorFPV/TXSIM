import { X } from 'lucide';
import { h, icon } from './dom.ts';
import { ELRS_PATH, ELRS_PROTOCOL, type ElrsStatus, type ElrsWorld } from './elrs-protocol.ts';
import { CLOSE } from './sitl-protocol.ts';

const RETRY_MS = 1000;

/** The page's end of the radio's internal module port. Up whenever the radio is on. */
export class ElrsLink {
  #onBytes: (bytes: Uint8Array<ArrayBuffer>) => void;
  #onStatus: (status: ElrsStatus | null, taken: boolean) => void;
  #socket: WebSocket | null = null;
  #wanted = false;
  #world: ElrsWorld = { loss: 0, cut: false };

  constructor(
    onBytes: (bytes: Uint8Array<ArrayBuffer>) => void,
    onStatus: (status: ElrsStatus | null, taken: boolean) => void,
  ) {
    this.#onBytes = onBytes;
    this.#onStatus = onStatus;
  }

  setPower(on: boolean): void {
    if (on === this.#wanted) return;
    this.#wanted = on;
    if (on) this.#open();
    else this.#socket?.close(1000);
  }

  send(bytes: Uint8Array<ArrayBuffer>): void {
    const socket = this.#socket;
    if (socket?.readyState === WebSocket.OPEN && socket.bufferedAmount < 1024) socket.send(bytes);
  }

  setWorld(world: ElrsWorld): void {
    this.#world = world;
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(world));
  }

  #open(): void {
    const socket = new WebSocket(`ws://${location.host}${ELRS_PATH}`, ELRS_PROTOCOL);
    socket.binaryType = 'arraybuffer';
    this.#socket = socket;
    socket.onopen = () => this.setWorld(this.#world);
    socket.onmessage = ({ data }: MessageEvent<ArrayBuffer | string>) => {
      if (typeof data === 'string') this.#onStatus(JSON.parse(data) as ElrsStatus, false);
      else this.#onBytes(new Uint8Array(data));
    };
    socket.onclose = ({ code }) => {
      this.#socket = null;
      this.#onStatus(null, code === CLOSE.busy);
      if (this.#wanted) setTimeout(() => this.#wanted && !this.#socket && this.#open(), RETRY_MS);
    };
  }
}

interface Summary {
  tone: 'idle' | 'good' | 'unsure' | 'bad';
  button: string;
  title: string;
  detail: string;
}

export function summarizeElrs(status: ElrsStatus | null, taken = false): Summary {
  if (taken) {
    return { tone: 'bad', button: 'ELRS in use', title: 'Another window has the module', detail: 'Close the other TXSIM window. This one connects by itself.' };
  }
  if (!status?.module) {
    return { tone: 'bad', button: 'No ELRS module', title: 'The ELRS module is not running', detail: 'It starts with TXSIM. Look in the TXSIM window for the reason.' };
  }
  const quality = status.stats?.quality ?? 0;
  if (quality === 0) {
    return { tone: 'bad', button: 'ELRS: no receiver', title: 'No connection to the drone', detail: 'The module is sending, but the receiver does not answer.' };
  }
  if (status.sticks === false) {
    return { tone: 'bad', button: 'Sticks not received', title: 'ArduPilot gets no sticks', detail: 'The radio link is up, but ArduPilot does not accept what the receiver sends. Check that both use the same mode, MAVLink or CRSF.' };
  }
  return {
    tone: quality >= 70 ? 'good' : 'unsure',
    button: `ELRS ${quality}%`,
    title: quality >= 70 ? 'Connected to the drone' : 'Weak link to the drone',
    detail: status.sticks
      ? 'ArduPilot receives your sticks over this simulated 2.4 GHz link.'
      : 'The receiver answers. ArduPilot has not reported its stick values.',
  };
}

/** Shows the radio link, and lets you make it worse. */
export class ElrsView {
  #button: HTMLButtonElement;
  #label: HTMLElement;
  #title = h('h2', {});
  #detail = h('p', { class: 'sitl-detail' });
  #facts = h('dl', { class: 'facts' });

  constructor(button: HTMLButtonElement, label: HTMLElement, popover: HTMLElement, onWorld: (world: ElrsWorld) => void) {
    this.#button = button;
    this.#label = label;
    const amount = h('output', {}, '0 dB');
    const loss = h('input', { type: 'range', min: 0, max: 100, step: 5, value: 0, 'aria-label': 'Extra signal loss in dB' });
    const cut = h('input', { type: 'checkbox' });
    const changed = () => {
      amount.textContent = `${loss.value} dB`;
      onWorld({ loss: Number(loss.value), cut: cut.checked });
    };
    loss.addEventListener('input', changed);
    cut.addEventListener('change', changed);
    popover.append(
      h(
        'header',
        { class: 'sitl-head' },
        h('div', { role: 'status', 'aria-live': 'polite' }, this.#title, this.#detail),
        h('button', { type: 'button', class: 'sitl-close', 'aria-label': 'Close link status', onclick: () => popover.hidePopover() }, icon(X)),
      ),
      this.#facts,
      h('label', { class: 'elrs-loss' }, h('span', {}, 'Extra signal loss'), amount, loss),
      h('label', { class: 'check' }, cut, h('span', {}, 'Block the signal completely')),
    );
    popover.addEventListener('toggle', (event) => {
      button.setAttribute('aria-expanded', String((event as ToggleEvent).newState === 'open'));
    });
    this.show(null);
  }

  show(status: ElrsStatus | null, taken = false): void {
    const summary = summarizeElrs(status, taken);
    this.#button.dataset.tone = summary.tone;
    this.#label.textContent = summary.button;
    if (this.#title.textContent !== summary.title) this.#title.textContent = summary.title;
    if (this.#detail.textContent !== summary.detail) this.#detail.textContent = summary.detail;
    const stats = status?.stats;
    const facts: [string, string][] = [];
    if (stats) {
      facts.push(
        ['At the drone', `${stats.quality}% of packets, ${stats.rssi} dBm`],
        ['Back at the radio', `${stats.backQuality}% of packets, ${stats.backRssi} dBm`],
        ['Sending', `${stats.rate} Hz, ${stats.power} mW`],
      );
    }
    if (status && status.distance !== null) facts.push(['Distance', `${Math.round(status.distance)} m`]);
    this.#facts.hidden = facts.length === 0;
    this.#facts.replaceChildren(...facts.flatMap(([name, value]) => [h('dt', {}, name), h('dd', {}, value)]));
  }
}
