import '@fontsource-variable/archivo/wdth.css';
import './styles/app.css';
import { ChevronDown, Keyboard as KeyboardIcon, Plug, Rotate3d, SlidersHorizontal, Volume2, VolumeX, X } from 'lucide';
import { ChannelView } from './app/channels.ts';
import { ControlStrip } from './app/control-strip.ts';
import { Controls } from './app/controls.ts';
import { byId, dropFocusAfterPointer, icon, readSetting, writeSetting } from './app/dom.ts';
import type { ElrsWorld } from './app/elrs-protocol.ts';
import { ElrsLink } from './app/elrs-view.ts';
import { buildHelp } from './app/help.ts';
import { Keyboard, type AppAction, type KeyPress } from './app/keyboard.ts';
import { NeutralFrame } from './app/neutral.ts';
import { Power, type PowerState } from './app/power.ts';
import { Screen } from './app/screen.ts';
import {
  DEFAULT_SIMULATOR_SETTINGS,
  SIMULATOR_CONFIG_PATH,
  SIMULATOR_RETRY_PATH,
  SIMULATOR_STATE_PATH,
  SIMULATOR_STOP_PATH,
  cloneSettings,
  resolveRadioProfile,
  type ResolvedProfile,
  type SimulatorSettings,
  type SimulatorState,
} from './app/simulator-config.ts';
import { SitlLink, openSitlSocket, type LinkState } from './app/sitl-link.ts';
import { isChannelFrame } from './app/sitl-protocol.ts';
import { SitlView } from './app/sitl-view.ts';
import type { RadioHandle, RadioView } from './radio/types.ts';
import type { RadioEvent } from './types.ts';

const IDLE_HINT = matchMedia('(pointer: coarse)').matches
  ? 'Drag the sticks or tap a switch. Drag outside to rotate.'
  : 'Drag outside the radio to rotate. Scroll to zoom.';

const controls = new Controls();
const neutral = new NeutralFrame(performance.now());
const helpDialog = byId<HTMLDialogElement>('help');
const sitlPopover = byId('sitl-popover');
const soundButton = byId<HTMLButtonElement>('sound');
let radio: RadioHandle | null = null;
let muted = true;
let keepOnBlur = readSetting('keep-on-blur') === 'yes';

let simState: SimulatorState = {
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
let activeProfile: ResolvedProfile = 'txsim';
let elrs: ElrsLink | null = null;
let elrsWorld: ElrsWorld = { loss: 0, cut: false };

// Input. Everything that moves a control goes through dispatch.

function dispatch(raw: RadioEvent, fromKeyboard = false): void {
  const event = controls.accept(raw);
  if (!event) return;
  if (event.type === 'axis') {
    if (!fromKeyboard) keyboard.yieldAxis(event.id);
    neutral.moved(controls.parked, performance.now());
    channels.setParked(controls.parked);
  }
  radio?.apply(event);
  strip.show(event);
  if (event.type === 'key' && event.id === 'POWER') {
    if (event.down) setPower(!power.wanted);
  } else {
    power.input(event);
  }
}

function parkSticks(): void {
  keyboard.reset();
  for (const event of controls.park()) dispatch(event);
}

function releaseHeld(): void {
  keyboard.reset();
  for (const event of controls.release()) dispatch(event);
}

const keyboard = new Keyboard({
  controls,
  dispatch: (event) => dispatch(event, true),
  act,
  isTaken,
});

function act(action: AppAction): void {
  switch (action) {
    case 'help':
      toggleHelp();
      break;
    case 'reset-view':
      radio?.resetView();
      break;
    case 'enlarge':
      screen.toggleEnlarged();
      break;
    case 'sound':
      if (!soundButton.hidden) setMuted(!muted);
      break;
  }
}

function toggleHelp(): void {
  if (helpDialog.open) {
    helpDialog.close();
    return;
  }
  releaseHeld();
  helpDialog.showModal();
}

/** Leaves keys alone that the focused control or an open layer needs. */
function isTaken({ code, shiftKey, target }: KeyPress): boolean {
  if (helpDialog.open) return !(code === 'F1' || (code === 'Slash' && shiftKey));
  if (code === 'Escape') return document.querySelector('dialog[open], :popover-open') !== null;
  if (!(target instanceof Element)) return false;
  if (target.matches('input[type=text], input[type=number], select, textarea')) return true;
  if (target.matches('input[type=range], input[type=radio]')) {
    return /^(Arrow|Home|End|Page|Space)/.test(code);
  }
  if (target.matches('button, a, input')) return code === 'Enter' || code === 'Space';
  return false;
}

// Panel.

const pressPower = () => {
  dispatch({ type: 'key', id: 'POWER', down: true });
  dispatch({ type: 'key', id: 'POWER', down: false });
};
const channels = new ChannelView(byId('channels'), parkSticks);
const screen = new Screen(byId('screen'), dispatch, pressPower);
const strip = new ControlStrip(byId('controls'), controls, dispatch);

// Power and firmware.

let complained = false;

const power = new Power({
  start: async (onChannels) => {
    const { startFirmware } = await import('./firmware');
    return startFirmware(screen.canvas, onChannels, (bytes) => elrs?.send(bytes), { profile: activeProfile });
  },
  onStarted: (firmware) => {
    neutral.restart(controls.parked, performance.now());
    for (const event of controls.replay()) firmware.input(event);
    firmware.setMuted?.(muted);
  },
  onChannels: (us) => {
    if (!isChannelFrame(us)) {
      if (!complained) console.error('The firmware sent an invalid channel frame.', us);
      complained = true;
      return;
    }
    const now = performance.now();
    channels.push(us, now);
    const safe = neutral.next(us, now);
    if (safe) link.send(us, safe);
  },
  onState: showPower,
});

function setPower(on: boolean): void {
  if (!on) link.disconnect('Disconnected when the radio was switched off.');
  power.set(on);
}

function showPower(state: PowerState): void {
  const texts = {
    off: 'Off',
    starting: 'Starting EdgeTX',
    on: `EdgeTX ${state.phase === 'on' && state.version ? state.version : 'running'}`,
    failed: 'EdgeTX did not start',
  };
  byId('status').dataset.phase = state.phase;
  byId('status-text').textContent = texts[state.phase];
  radio?.setPower(state.phase === 'starting' || state.phase === 'on');
  screen.show(state, pressPower);
  soundButton.hidden = !(state.phase === 'on' && state.canMute);
  elrs?.setPower(state.phase === 'on');
  if (state.phase === 'off' || state.phase === 'failed') {
    channels.clear();
    screen.blank();
    link.disconnect('Disconnected because the radio stopped.');
  }
}

function setMuted(value: boolean): void {
  muted = value;
  power.setMuted(muted);
  soundButton.querySelector('.icon')!.replaceWith(icon(muted ? VolumeX : Volume2));
  soundButton.setAttribute('aria-pressed', String(!muted));
  byId('sound-text').textContent = muted ? 'Sound off' : 'Sound on';
}

// Unified link, mode, and radio profile management.

let linkWasUp = false;

const sitlView = new SitlView({
  button: byId<HTMLButtonElement>('sitl'),
  settingsButton: byId<HTMLButtonElement>('link-settings'),
  label: byId('sitl-text'),
  popover: sitlPopover,
  keepOnBlur,
  onConnect: connectSitl,
  onDisconnect: () => link.disconnect(),
  onKeepOnBlur: (keep) => {
    keepOnBlur = keep;
    writeSetting('keep-on-blur', keep ? 'yes' : 'no');
  },
  onApplySettings: applySettings,
  onRetryBackend: () => postBackendAction(SIMULATOR_RETRY_PATH),
  onStopBackend: () => postBackendAction(SIMULATOR_STOP_PATH),
  onResetSd: resetSd,
  onWorld: (world) => {
    elrsWorld = world;
    elrs?.setWorld(world);
  },
});

const link: SitlLink = new SitlLink(openSitlSocket, (state: LinkState) => {
  sitlView.show(state);
  const up = state.phase !== 'off';
  // The server has sent the neutral frame, so the sticks on screen follow.
  if (linkWasUp && !up) {
    keyboard.reset();
    for (const event of controls.park()) dispatch(event);
    if (state.phase === 'off' && state.reason) notify(state.reason);
  }
  linkWasUp = up;
});

function connectSitl(): void {
  if (simState.settings.mode === 'elrs') return;
  if (power.state.phase !== 'on') link.refuse('Switch the radio on first.');
  else if (!channels.isFresh(performance.now())) link.refuse('The radio is not producing channel data yet.');
  else if (!controls.parked) link.refuse('Center the sticks and lower the throttle first.');
  else link.connect();
}

function syncSimulatorState(nextState: SimulatorState, allowBootRestart = true): void {
  simState = nextState;
  sitlView.setSimulatorState(nextState);

  const wantElrs = nextState.settings.mode === 'elrs' && nextState.backend.phase !== 'error';
  if (wantElrs) {
    if (!elrs) {
      elrs = new ElrsLink(
        (bytes) => power.receiveModule(bytes),
        (status, taken) => sitlView.showElrs(status, taken),
      );
      elrs.setWorld(elrsWorld);
    }
    elrs.setPower(power.state.phase === 'on');
  } else if (elrs) {
    elrs.setPower(false);
    elrs = null;
    sitlView.showElrs(null, false);
  }

  const nextProfile = resolveRadioProfile(nextState.settings.profile, nextState.settings.mode);
  if (nextProfile !== activeProfile) {
    activeProfile = nextProfile;
    if (allowBootRestart) power.restart();
  }
}

async function applySettings(nextSettings: SimulatorSettings): Promise<string | null> {
  if (link.state.phase !== 'off') link.disconnect('Disconnected to switch link mode.');
  if (nextSettings.mode !== 'elrs' && elrs) {
    elrs.setPower(false);
    elrs = null;
    sitlView.showElrs(null, false);
  }
  try {
    const res = await fetch(SIMULATOR_CONFIG_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(nextSettings),
    });
    const data = (await res.json()) as SimulatorState & { error?: string };
    if (!res.ok) return data.error ?? `Could not update settings (${res.status}).`;
    syncSimulatorState(data);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'Could not reach the TXSIM server.';
  }
}

async function postBackendAction(endpoint: string): Promise<void> {
  if (link.state.phase !== 'off') link.disconnect();
  try {
    const res = await fetch(endpoint, { method: 'POST' });
    if (!res.ok) return;
    syncSimulatorState((await res.json()) as SimulatorState);
  } catch {
    // Ignore transient errors while refreshing backend state.
  }
}

async function resetSd(): Promise<void> {
  link.disconnect('Disconnected to reset radio SD.');
  elrs?.setPower(false);
  const wasWanted = power.wanted;
  power.set(false);
  await power.settled();
  const fw = (await import('./firmware')) as { resetProfileSd?: (profile: ResolvedProfile) => Promise<void> };
  await fw.resetProfileSd?.(activeProfile);
  if (wasWanted) power.set(true);
  notify('Radio SD card reset to defaults.');
}

async function refreshSimulatorState(): Promise<void> {
  try {
    const res = await fetch(SIMULATOR_STATE_PATH, { cache: 'no-store' });
    if (!res.ok) return;
    syncSimulatorState((await res.json()) as SimulatorState);
  } catch {
    // Minimal fixture/static servers do not expose /__txsim/state.
  }
}

// Stage.

const hint = byId('hint');
const notice = byId('notice');
let noticeTimer = 0;

function notify(text: string): void {
  notice.textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => (notice.textContent = ''), 6000);
}

function showHover(label: string | null): void {
  hint.textContent = label ?? IDLE_HINT;
  hint.classList.toggle('active', label !== null);
}

async function loadRadio(): Promise<void> {
  const message = byId('stage-message');
  try {
    const { createRadio } = await import('./radio');
    radio = createRadio(byId('radio'), screen.canvas, dispatch, showHover);
    for (const event of controls.replay()) radio.apply(event);
    radio.setPower(power.wanted);
    message.hidden = true;
  } catch (error) {
    console.error(error);
    message.querySelector('p')!.textContent =
      'The 3D model could not be drawn. The screen, keyboard and controls still work.';
    message.querySelector('.detail')!.textContent = error instanceof Error ? error.message : String(error);
    message.hidden = false;
  }
}

// Page.

byId('keyboard').prepend(icon(KeyboardIcon));
byId('reset-view').prepend(icon(Rotate3d));
const cameraView = byId<HTMLSelectElement>('camera-view');
cameraView.parentElement!.append(icon(ChevronDown));
cameraView.addEventListener('keydown', (event) => event.stopPropagation());
cameraView.addEventListener('change', () => {
  if (!cameraView.value) return;
  radio?.setView(cameraView.value as RadioView, matchMedia('(prefers-reduced-motion: reduce)').matches);
  cameraView.value = '';
  cameraView.blur();
  showHover(null);
});
byId('sitl').prepend(icon(Plug));
byId('link-settings').append(icon(SlidersHorizontal));
soundButton.prepend(icon(VolumeX));
byId('help-close').append(icon(X));
buildHelp(helpDialog);
showHover(null);

byId('keyboard').addEventListener('click', toggleHelp);
byId('help-close').addEventListener('click', () => helpDialog.close());
byId('reset-view').addEventListener('click', () => radio?.resetView());
soundButton.addEventListener('click', () => setMuted(!muted));
dropFocusAfterPointer(document.body);

addEventListener('keydown', (event) => keyboard.press(event));
addEventListener('keyup', (event) => keyboard.lift(event.code));

function leave(reason: string, force: boolean): void {
  releaseHeld();
  if (force || !keepOnBlur) link.disconnect(reason);
}
addEventListener('blur', () => leave('Disconnected because this window lost focus.', false));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) leave('Disconnected because this tab was hidden.', false);
});
addEventListener('pagehide', () => leave('Disconnected because the page closed.', true));

let last = performance.now();
function frame(now: number): void {
  // A long gap means the tab slept. Do not turn that into one big stick jump.
  keyboard.tick(Math.min(0.05, Math.max(0, (now - last) / 1000)));
  last = now;
  channels.render(now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

void loadRadio();

async function init(): Promise<void> {
  try {
    const appRes = await fetch('/__txsim', { cache: 'no-store' });
    if (appRes.ok && appRes.headers.get('x-txsim-configurable') === '1') {
      const res = await fetch(SIMULATOR_STATE_PATH, { cache: 'no-store' });
      if (res.ok) {
        syncSimulatorState((await res.json()) as SimulatorState, false);
        setInterval(() => {
          if (simState.configurable && (simState.settings.mode !== 'udp' || sitlPopover.matches(':popover-open'))) {
            void refreshSimulatorState();
          }
        }, 3000);
      }
    }
  } catch {
    // Minimal servers without /__txsim stay in default Direct UDP mode.
  }
  setPower(true);
}

void init();
