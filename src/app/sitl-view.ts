import { Plug, RadioTower, X } from 'lucide';
import { h, icon } from './dom.ts';
import type { ElrsStatus, ElrsWorld } from './elrs-protocol.ts';
import { summarizeElrs } from './elrs-view.ts';
import {
  DEFAULT_SIMULATOR_SETTINGS,
  cloneSettings,
  resolveRadioProfile,
  type ElrsLinkProtocol,
  type LinkMode,
  type RadioProfile,
  type SimulatorSettings,
  type SimulatorState,
} from './simulator-config.ts';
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
        detail: `${sending} No program on this computer has that port open. Start SITL, or switch link mode above.`,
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

const PROFILE_LABELS: Record<'txsim' | 'addc' | 'elrs', string> = {
  txsim: 'TXSIM',
  addc: 'ADDC',
  elrs: 'ADDC + ELRS',
};

export interface SitlViewOptions {
  button: HTMLButtonElement;
  settingsButton: HTMLButtonElement;
  label: HTMLElement;
  popover: HTMLElement;
  keepOnBlur: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  onKeepOnBlur: (keep: boolean) => void;
  onApplySettings: (settings: SimulatorSettings) => Promise<string | null>;
  onRetryBackend: () => Promise<void>;
  onStopBackend: () => Promise<void>;
  onResetSd: () => Promise<void>;
  onWorld: (world: ElrsWorld) => void;
}

export class SitlView {
  #options: SitlViewOptions;
  #title = h('h2', {});
  #detail = h('p', { class: 'sitl-detail' });
  #facts = h('dl', { class: 'facts' });
  #action: HTMLButtonElement;
  #footer: HTMLElement;
  #keepRow: HTMLElement;
  #elrsControls: HTMLElement;
  #configSection: HTMLElement;
  #modeSelect: HTMLSelectElement;
  #profileSelect: HTMLSelectElement;
  #profileHint = h('span', { class: 'config-hint' });
  #fields = h('div', { class: 'config-fields' });
  #applyButton: HTMLButtonElement;
  #retryButton: HTMLButtonElement;
  #stopButton: HTMLButtonElement;
  #resetSdButton: HTMLButtonElement;
  #configError = h('p', { class: 'config-error', hidden: true });

  #udpPortInput: HTMLInputElement;
  #udpTelemetryInput: HTMLInputElement;
  #localPortInput: HTMLInputElement;
  #localTelemetryInput: HTMLInputElement;
  #wslDistroInput: HTMLInputElement;
  #wslPortInput: HTMLInputElement;
  #wslTelemetryInput: HTMLInputElement;
  #elrsDistroInput: HTMLInputElement;
  #elrsProtocolSelect: HTMLSelectElement;
  #elrsReceiverInput: HTMLInputElement;
  #elrsTelemetryInput: HTMLInputElement;

  #linkState: LinkState = { phase: 'off', reason: null };
  #elrsStatus: ElrsStatus | null = null;
  #elrsTaken = false;
  #simState: SimulatorState = {
    settings: cloneSettings(DEFAULT_SIMULATOR_SETTINGS),
    backend: {
      phase: 'ready',
      message: null,
      detail: null,
      processRunning: false,
      elrsLink: null,
      usbPort: null,
      wslAddress: null,
    },
    configurable: false,
  };
  #busy = false;
  #dirty = false;
  #renderedMode: LinkMode | null = null;
  #currentIcon: 'plug' | 'elrs' = 'plug';

  constructor(options: SitlViewOptions) {
    this.#options = options;

    this.#action = h('button', {
      type: 'button',
      class: 'button',
      onclick: () => (this.#linkState.phase === 'off' ? options.onConnect() : options.onDisconnect()),
    });

    const keep = h('input', {
      type: 'checkbox',
      onchange: () => options.onKeepOnBlur(keep.checked),
    });
    keep.checked = options.keepOnBlur;
    this.#keepRow = h('label', { class: 'check' }, keep, h('span', {}, 'Stay connected when this window loses focus'));

    const amount = h('output', {}, '0 dB');
    const loss = h('input', {
      type: 'range',
      min: 0,
      max: 100,
      step: 5,
      value: 0,
      'aria-label': 'Extra signal loss in dB',
    });
    const cut = h('input', { type: 'checkbox' });
    const worldChanged = () => {
      amount.textContent = `${loss.value} dB`;
      options.onWorld({ loss: Number(loss.value), cut: cut.checked });
    };
    loss.addEventListener('input', worldChanged);
    cut.addEventListener('change', worldChanged);
    this.#elrsControls = h(
      'div',
      { class: 'elrs-controls', hidden: true },
      h('label', { class: 'elrs-loss' }, h('span', {}, 'Extra signal loss'), amount, loss),
      h('label', { class: 'check' }, cut, h('span', {}, 'Block the signal completely')),
    );

    this.#modeSelect = h(
      'select',
      { id: 'link-mode', 'aria-label': 'Link mode' },
      h('option', { value: 'udp' }, 'Direct UDP SITL'),
      h('option', { value: 'local-sitl' }, 'Built-in ArduCopter SITL'),
      h('option', { value: 'wsl-gazebo' }, 'WSL Gazebo SITL'),
      h('option', { value: 'elrs' }, 'ExpressLRS (2.4 GHz)'),
    );

    this.#profileSelect = h(
      'select',
      { id: 'radio-profile', 'aria-label': 'Radio profile' },
      h('option', { value: 'auto' }, 'Auto (match link mode)'),
      h('option', { value: 'txsim' }, 'TXSIM (6-pos CH5)'),
      h('option', { value: 'addc' }, 'ADDC (SF / SA / SD)'),
      h('option', { value: 'elrs' }, 'ADDC + ExpressLRS (CRSF + Yaapu)'),
    );

    this.#resetSdButton = h(
      'button',
      {
        type: 'button',
        class: 'mini-link-btn',
        title: 'Reset saved EdgeTX settings for the active radio profile',
        onclick: () => void this.#runBusy(() => options.onResetSd()),
      },
      'Reset SD',
    );

    this.#udpPortInput = h('input', { type: 'number', min: 1, max: 65535, 'aria-label': 'Direct SITL RC UDP port' });
    this.#udpTelemetryInput = h('input', {
      type: 'text',
      placeholder: 'udp:14551',
      'aria-label': 'Direct SITL telemetry source',
    });

    this.#localPortInput = h('input', { type: 'number', min: 1, max: 65535, 'aria-label': 'Built-in SITL RC UDP port' });
    this.#localTelemetryInput = h('input', {
      type: 'number',
      min: 1,
      max: 65535,
      'aria-label': 'Built-in SITL telemetry UDP port',
    });

    this.#wslDistroInput = h('input', { type: 'text', placeholder: 'Ubuntu', 'aria-label': 'WSL distribution' });
    this.#wslPortInput = h('input', { type: 'number', min: 1, max: 65535, 'aria-label': 'WSL Gazebo RC UDP port' });
    this.#wslTelemetryInput = h('input', {
      type: 'number',
      min: 1,
      max: 65535,
      'aria-label': 'WSL Gazebo telemetry TCP port',
    });

    this.#elrsDistroInput = h('input', { type: 'text', placeholder: 'Ubuntu', 'aria-label': 'WSL distribution for ELRS' });
    this.#elrsProtocolSelect = h(
      'select',
      { 'aria-label': 'ExpressLRS link protocol' },
      h('option', { value: 'auto' }, 'Auto (from WSL)'),
      h('option', { value: 'mavlink' }, 'MAVLink'),
      h('option', { value: 'crsf' }, 'CRSF'),
    );
    this.#elrsReceiverInput = h('input', {
      type: 'number',
      min: 1,
      max: 65535,
      'aria-label': 'WSL ExpressLRS receiver TCP port',
    });
    this.#elrsTelemetryInput = h('input', {
      type: 'number',
      min: 1,
      max: 65535,
      'aria-label': 'WSL ExpressLRS telemetry TCP port',
    });

    this.#applyButton = h(
      'button',
      {
        type: 'button',
        class: 'mini-link-btn primary',
        onclick: () => void this.#submitSettings(),
      },
      'Apply',
    );
    this.#retryButton = h(
      'button',
      {
        type: 'button',
        class: 'mini-link-btn',
        onclick: () => void this.#runBusy(() => options.onRetryBackend()),
      },
      'Retry',
    );
    this.#stopButton = h(
      'button',
      {
        type: 'button',
        class: 'mini-link-btn',
        onclick: () => void this.#runBusy(() => options.onStopBackend()),
      },
      'Stop',
    );

    const markDirty = () => {
      this.#dirty = true;
      this.#configError.hidden = true;
      this.#syncButtons();
    };
    for (const input of [
      this.#udpPortInput,
      this.#udpTelemetryInput,
      this.#localPortInput,
      this.#localTelemetryInput,
      this.#wslDistroInput,
      this.#wslPortInput,
      this.#wslTelemetryInput,
      this.#elrsDistroInput,
      this.#elrsReceiverInput,
      this.#elrsTelemetryInput,
    ]) {
      input.addEventListener('input', markDirty);
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          void this.#submitSettings();
        }
      });
    }

    this.#modeSelect.addEventListener('change', () => {
      if (this.#busy) return;
      this.#renderFieldsForMode(this.#modeSelect.value as LinkMode);
      void this.#submitSettings();
    });
    this.#profileSelect.addEventListener('change', () => {
      if (this.#busy) return;
      void this.#submitSettings();
    });
    this.#elrsProtocolSelect.addEventListener('change', () => {
      if (this.#busy) return;
      void this.#submitSettings();
    });

    this.#configSection = h(
      'section',
      { class: 'link-config', hidden: true },
      h(
        'div',
        { class: 'config-row' },
        h('label', { for: 'link-mode' }, 'Link mode'),
        this.#modeSelect,
      ),
      h(
        'div',
        { class: 'config-row' },
        h('label', { for: 'radio-profile' }, 'Radio profile', this.#profileHint),
        h('div', { class: 'config-inline' }, this.#profileSelect, this.#resetSdButton),
      ),
      this.#fields,
      h('div', { class: 'config-actions' }, this.#applyButton, this.#retryButton, this.#stopButton),
      this.#configError,
    );

    const close = h(
      'button',
      {
        type: 'button',
        class: 'sitl-close',
        'aria-label': 'Close link status',
        onclick: () => options.popover.hidePopover?.(),
      },
      icon(X),
    );

    this.#footer = h(
      'footer',
      {},
      this.#action,
      h('p', {}, 'Disconnecting centers the sticks and lowers the throttle. SITL keeps the last values it gets.'),
    );

    options.popover.append(
      h('header', { class: 'sitl-head' }, h('div', { role: 'status', 'aria-live': 'polite' }, this.#title, this.#detail), close),
      this.#configSection,
      this.#facts,
      this.#elrsControls,
      this.#keepRow,
      this.#footer,
    );

    options.popover.addEventListener('toggle', (event) => {
      const open = (event as ToggleEvent).newState === 'open';
      options.button.setAttribute('aria-expanded', String(open));
      options.settingsButton.setAttribute('aria-expanded', String(open));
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

    // One click on the main link button connects and shows what happened. Later clicks toggle.
    options.button.addEventListener('click', (event) => {
      if (this.#simState.settings.mode === 'elrs') return;
      if (this.#simState.backend.phase === 'error') return;
      if (this.#linkState.phase !== 'off') return;
      if (options.popover.matches(':popover-open')) event.preventDefault();
      options.onConnect();
    });

    this.#syncFormFromSettings(this.#simState.settings);
    this.#render();
  }

  setSimulatorState(state: SimulatorState): void {
    const modeChanged = state.settings.mode !== this.#simState.settings.mode;
    this.#simState = state;
    this.#configSection.hidden = !state.configurable;
    this.#options.settingsButton.hidden = !state.configurable;
    const editing = this.#configSection.contains(document.activeElement);
    if ((!this.#dirty && !editing) || modeChanged) {
      this.#syncFormFromSettings(state.settings);
      this.#dirty = false;
    }
    this.#render();
  }

  show(state: LinkState): void {
    this.#linkState = state;
    this.#render();
  }

  showElrs(status: ElrsStatus | null, taken = false): void {
    this.#elrsStatus = status;
    this.#elrsTaken = taken;
    this.#render();
  }

  #syncFormFromSettings(s: SimulatorSettings): void {
    this.#modeSelect.value = s.mode;
    this.#profileSelect.value = s.profile;
    this.#udpPortInput.value = String(s.udp.sitlPort);
    this.#udpTelemetryInput.value = s.udp.telemetry;
    this.#localPortInput.value = String(s.localSitl.sitlPort);
    this.#localTelemetryInput.value = String(s.localSitl.telemetryPort);
    this.#wslDistroInput.value = s.wslGazebo.distro;
    this.#wslPortInput.value = String(s.wslGazebo.sitlPort);
    this.#wslTelemetryInput.value = String(s.wslGazebo.telemetryPort);
    this.#elrsDistroInput.value = s.elrs.distro;
    this.#elrsProtocolSelect.value = s.elrs.link;
    this.#elrsReceiverInput.value = String(s.elrs.receiverPort);
    this.#elrsTelemetryInput.value = String(s.elrs.telemetryPort);
    this.#renderFieldsForMode(s.mode);
  }

  #renderFieldsForMode(mode: LinkMode): void {
    if (this.#renderedMode === mode) return;
    this.#renderedMode = mode;
    const field = (labelText: string, control: HTMLElement) =>
      h('label', { class: 'config-field' }, h('span', {}, labelText), control);

    switch (mode) {
      case 'udp':
        this.#fields.replaceChildren(
          field('RC UDP port', this.#udpPortInput),
          field('Telemetry', this.#udpTelemetryInput),
        );
        break;
      case 'local-sitl':
        this.#fields.replaceChildren(
          field('RC UDP port', this.#localPortInput),
          field('Telemetry UDP', this.#localTelemetryInput),
        );
        break;
      case 'wsl-gazebo':
        this.#fields.replaceChildren(
          field('WSL distro', this.#wslDistroInput),
          field('RC UDP port', this.#wslPortInput),
          field('Telemetry TCP', this.#wslTelemetryInput),
        );
        break;
      case 'elrs':
        this.#fields.replaceChildren(
          field('WSL distro', this.#elrsDistroInput),
          field('ELRS protocol', this.#elrsProtocolSelect),
          field('Receiver TCP', this.#elrsReceiverInput),
          field('Telemetry TCP', this.#elrsTelemetryInput),
        );
        break;
    }
  }

  #collectSettings(): SimulatorSettings {
    const next = cloneSettings(this.#simState.settings);
    next.mode = this.#modeSelect.value as LinkMode;
    next.profile = this.#profileSelect.value as RadioProfile;
    next.udp.sitlPort = Number(this.#udpPortInput.value);
    next.udp.telemetry = this.#udpTelemetryInput.value.trim();
    next.localSitl.sitlPort = Number(this.#localPortInput.value);
    next.localSitl.telemetryPort = Number(this.#localTelemetryInput.value);
    next.wslGazebo.distro = this.#wslDistroInput.value.trim();
    next.wslGazebo.sitlPort = Number(this.#wslPortInput.value);
    next.wslGazebo.telemetryPort = Number(this.#wslTelemetryInput.value);
    next.elrs.distro = this.#elrsDistroInput.value.trim();
    next.elrs.link = this.#elrsProtocolSelect.value as ElrsLinkProtocol;
    next.elrs.receiverPort = Number(this.#elrsReceiverInput.value);
    next.elrs.telemetryPort = Number(this.#elrsTelemetryInput.value);
    return next;
  }

  async #submitSettings(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    this.#configError.hidden = true;
    this.#syncButtons();
    try {
      const error = await this.#options.onApplySettings(this.#collectSettings());
      if (error) {
        this.#configError.textContent = error;
        this.#configError.hidden = false;
      } else {
        this.#dirty = false;
        this.#syncFormFromSettings(this.#simState.settings);
      }
    } finally {
      this.#busy = false;
      this.#syncButtons();
      this.#positionPopover();
    }
  }

  async #runBusy(fn: () => Promise<void>): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    this.#configError.hidden = true;
    this.#syncButtons();
    try {
      await fn();
    } finally {
      this.#busy = false;
      this.#syncButtons();
      this.#positionPopover();
    }
  }

  #syncButtons(): void {
    const { settings, backend } = this.#simState;
    const isManaged = settings.mode !== 'udp';
    this.#configSection.classList.toggle('is-busy', this.#busy);
    this.#resetSdButton.disabled = this.#busy;
    this.#applyButton.hidden = !this.#dirty;
    this.#applyButton.disabled = this.#busy;
    this.#retryButton.hidden = !isManaged;
    this.#retryButton.disabled = this.#busy;
    this.#retryButton.textContent = backend.processRunning ? 'Restart' : 'Retry';
    this.#stopButton.hidden = !(isManaged && backend.processRunning);
    this.#stopButton.disabled = this.#busy;
  }

  #render(): void {
    const { settings, backend, configurable } = this.#simState;
    const isElrs = settings.mode === 'elrs';
    const { button, label } = this.#options;

    const wantedIcon: 'plug' | 'elrs' = isElrs ? 'elrs' : 'plug';
    if (wantedIcon !== this.#currentIcon) {
      button.querySelector('.icon')?.replaceWith(icon(wantedIcon === 'elrs' ? RadioTower : Plug));
      this.#currentIcon = wantedIcon;
    }

    const resolved = resolveRadioProfile(settings.profile, settings.mode);
    this.#profileHint.textContent = settings.profile === 'auto' ? ` (${PROFILE_LABELS[resolved]})` : '';

    this.#elrsControls.hidden = !isElrs;
    this.#keepRow.hidden = isElrs;
    this.#footer.hidden = isElrs;

    let summary: Summary;
    const facts: [string, string][] = [];

    if (isElrs) {
      if (backend.phase === 'error') {
        summary = {
          tone: 'bad',
          button: backend.message ?? 'ELRS not ready',
          title: backend.message ?? 'ExpressLRS is not ready',
          detail: backend.detail ?? 'Start the simulation in WSL and click Retry.',
        };
      } else {
        summary = summarizeElrs(this.#elrsStatus, this.#elrsTaken);
      }
      const stats = this.#elrsStatus?.stats;
      if (stats) {
        facts.push(
          ['At the drone', `${stats.quality}% of packets, ${stats.rssi} dBm`],
          ['Back at the radio', `${stats.backQuality}% of packets, ${stats.backRssi} dBm`],
          ['Sending', `${stats.rate} Hz, ${stats.power} mW`],
        );
      }
      if (this.#elrsStatus && this.#elrsStatus.distance !== null) {
        facts.push(['Distance', `${Math.round(this.#elrsStatus.distance)} m`]);
      }
      if (backend.elrsLink === 'mavlink' && backend.usbPort) {
        facts.push(['Mission Planner', `TCP 127.0.0.1:${backend.usbPort}`]);
      }
    } else {
      if (this.#linkState.phase === 'off' && backend.phase === 'error') {
        summary = {
          tone: 'bad',
          button: backend.message ?? 'SITL not ready',
          title: backend.message ?? 'SITL is not ready',
          detail: backend.detail ?? 'Check the mode settings above and click Retry.',
        };
      } else {
        summary = summarize(this.#linkState);
        if (this.#linkState.phase === 'off' && !this.#linkState.reason && configurable && backend.detail) {
          summary.detail = backend.detail;
        }
      }
      const status = this.#linkState.phase === 'on' ? this.#linkState.status : null;
      if (status) {
        facts.push(
          ['Sent', `${status.sent.toLocaleString('en-US')} frames, ${status.rate} Hz`],
          ['To', `UDP ${status.target}`],
          ['Telemetry', telemetryText(status)],
        );
      }
    }

    button.dataset.tone = summary.tone;
    button.dataset.phase = isElrs ? (backend.phase === 'ready' ? 'on' : 'off') : this.#linkState.phase;
    label.textContent = summary.button;
    if (this.#title.textContent !== summary.title) this.#title.textContent = summary.title;
    if (this.#detail.textContent !== summary.detail) this.#detail.textContent = summary.detail;

    this.#action.textContent = this.#linkState.phase === 'off' ? 'Connect' : 'Disconnect';
    this.#action.classList.toggle('primary', this.#linkState.phase === 'off');

    this.#facts.hidden = facts.length === 0;
    this.#facts.replaceChildren(...facts.flatMap(([name, value]) => [h('dt', {}, name), h('dd', {}, value)]));

    this.#syncButtons();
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
