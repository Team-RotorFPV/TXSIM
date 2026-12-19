import { X } from 'lucide';
import { h, icon } from './dom.ts';
import type { LinkState } from './sitl-link.ts';
import type { SitlStatus } from './sitl-protocol.ts';

type Tone = 'idle' | 'good' | 'unsure' | 'bad';

interface Summary {
  tone: Tone;
  button: string;
  title: string;
  detail: string;
}

/** Says only what the bridge can prove. Sent is not the same as received. */
export function summarize(state: LinkState): Summary {
  if (state.phase === 'off') {
    return {
      tone: state.reason ? 'bad' : 'idle',
      button: 'Connect SITL',
      title: 'Not connected',
      detail: state.reason ?? 'Nothing leaves this page until you connect.',
    };
  }
  if (state.phase === 'connecting' || !state.status) {
    return { tone: 'unsure', button: 'Connecting', title: 'Connecting', detail: 'Opening the local bridge.' };
  }
  const { status } = state;
  if (!status.flowing) {
    return {
      tone: 'bad',
      button: 'No channel data',
      title: 'No channel data',
      detail: 'The link is open, but the radio is not producing channel data.',
    };
  }
  const sending = `Sending to UDP ${status.target}.`;
  switch (status.peer) {
    case 'confirmed':
      return {
        tone: 'good',
        button: 'SITL confirmed',
        title: 'ArduPilot has your sticks',
        detail: 'The RC values in its telemetry match the ones this radio sent.',
      };
    case 'mismatch':
      return {
        tone: 'bad',
        button: 'SITL differs',
        title: 'ArduPilot reports other RC values',
        detail: 'Something else may be sending RC. Start sim_vehicle.py with --no-rcin, and unplug any joystick.',
      };
    case 'heartbeat':
      return {
        tone: 'unsure',
        button: 'Sending',
        title: 'Sending, not confirmed',
        detail: `${sending} ArduPilot is running, but its telemetry does not include RC values.`,
      };
    case 'absent':
      return {
        tone: 'bad',
        button: 'No SITL found',
        title: 'Nothing is listening',
        detail: `${sending} No program on this computer has that port open. Start SITL, and it will pick up the sticks. If SITL runs in WSL, see the README.`,
      };
    case 'listening':
      return {
        tone: 'unsure',
        button: 'Sending',
        title: 'Sending, not confirmed',
        detail: `${sending} A program has that port open, but nothing shows that it is ArduPilot.`,
      };
    case 'unknown':
      return { tone: 'unsure', button: 'Sending', title: 'Sending, not confirmed', detail: sending };
  }
}

function telemetryText(status: SitlStatus): string {
  if (!status.telemetry) return 'Off';
  if (status.telemetryError) return `${status.telemetry}, ${status.telemetryError}`;
  return status.telemetry;
}

export interface SitlViewOptions {
  button: HTMLButtonElement;
  label: HTMLElement;
  popover: HTMLElement;
  keepOnBlur: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  onKeepOnBlur: (keep: boolean) => void;
}

export class SitlView {
  #options: SitlViewOptions;
  #title = h('h2', {});
  #detail = h('p', { class: 'sitl-detail' });
  #facts = h('dl', { class: 'facts' });
  #action: HTMLButtonElement;
  #phase: LinkState['phase'] = 'off';

  constructor(options: SitlViewOptions) {
    this.#options = options;
    this.#action = h('button', {
      type: 'button',
      class: 'button',
      onclick: () => (this.#phase === 'off' ? options.onConnect() : options.onDisconnect()),
    });
    const keep = h('input', {
      type: 'checkbox',
      onchange: () => options.onKeepOnBlur(keep.checked),
    });
    keep.checked = options.keepOnBlur;
    const close = h(
      'button',
      {
        type: 'button',
        class: 'sitl-close',
        'aria-label': 'Close SITL status',
        onclick: () => options.popover.hidePopover?.(),
      },
      icon(X),
    );
    options.popover.append(
      h('header', { class: 'sitl-head' }, h('div', { role: 'status', 'aria-live': 'polite' }, this.#title, this.#detail), close),
      this.#facts,
      h('label', { class: 'check' }, keep, h('span', {}, 'Stay connected when this window loses focus')),
      h(
        'footer',
        {},
        this.#action,
        h('p', {}, 'Disconnecting centers the sticks and lowers the throttle. SITL keeps the last values it gets.'),
      ),
    );
    options.popover.addEventListener('toggle', (event) => {
      const open = (event as ToggleEvent).newState === 'open';
      options.button.setAttribute('aria-expanded', String(open));
      if (open) {
        this.#positionPopover();
      } else {
        options.popover.style.top = '';
        options.popover.style.maxHeight = '';
      }
    });
    const reposition = () => this.#positionPopover();
    addEventListener('resize', reposition);
    visualViewport?.addEventListener('resize', reposition);
    new ResizeObserver(reposition).observe(options.button.closest('header') ?? options.button);
    // One click connects and shows what happened. Later clicks only toggle.
    options.button.addEventListener('click', (event) => {
      if (this.#phase !== 'off') return;
      if (options.popover.matches(':popover-open')) event.preventDefault();
      options.onConnect();
    });
    this.show({ phase: 'off', reason: null });
  }

  show(state: LinkState): void {
    this.#phase = state.phase;
    const { button, label } = this.#options;
    const summary = summarize(state);
    button.dataset.tone = summary.tone;
    button.dataset.phase = state.phase;
    label.textContent = summary.button;
    if (this.#title.textContent !== summary.title) this.#title.textContent = summary.title;
    if (this.#detail.textContent !== summary.detail) this.#detail.textContent = summary.detail;
    this.#action.textContent = state.phase === 'off' ? 'Connect' : 'Disconnect';
    this.#action.classList.toggle('primary', state.phase === 'off');

    const status = state.phase === 'on' ? state.status : null;
    this.#facts.hidden = !status;
    if (!status) return;
    const facts = [
      ['Sent', `${status.sent.toLocaleString('en-US')} frames, ${status.rate} Hz`],
      ['To', `UDP ${status.target}`],
      ['Telemetry', telemetryText(status)],
    ];
    this.#facts.replaceChildren(...facts.flatMap(([name, value]) => [h('dt', {}, name!), h('dd', {}, value!)]));
  }

  #positionPopover(): void {
    const { button, popover } = this.#options;
    if (!popover.matches(':popover-open')) return;
    const bottom = button.getBoundingClientRect().bottom;
    const top = Math.max(8, Math.round(bottom + 8));
    popover.style.top = `${top}px`;
    popover.style.maxHeight = `calc(100dvh - ${top + 16}px)`;
  }
}
