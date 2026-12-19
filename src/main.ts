import '@fontsource-variable/archivo/wdth.css';
import './styles/app.css';
import { ChevronDown, Keyboard as KeyboardIcon, Plug, Rotate3d, Volume2, VolumeX, X } from 'lucide';
import { ChannelView } from './app/channels.ts';
import { ControlStrip } from './app/control-strip.ts';
import { Controls } from './app/controls.ts';
import { byId, dropFocusAfterPointer, icon, readSetting, writeSetting } from './app/dom.ts';
import { buildHelp } from './app/help.ts';
import { Keyboard, type AppAction, type KeyPress } from './app/keyboard.ts';
import { NeutralFrame } from './app/neutral.ts';
import { Power, type PowerState } from './app/power.ts';
import { Screen } from './app/screen.ts';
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
    return startFirmware(screen.canvas, onChannels);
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

// SITL link.

let linkWasUp = false;

const sitlView = new SitlView({
  button: byId<HTMLButtonElement>('sitl'),
  label: byId('sitl-text'),
  popover: sitlPopover,
  keepOnBlur,
  onConnect: connectSitl,
  onDisconnect: () => link.disconnect(),
  onKeepOnBlur: (keep) => {
    keepOnBlur = keep;
    writeSetting('keep-on-blur', keep ? 'yes' : 'no');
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
  if (power.state.phase !== 'on') link.refuse('Switch the radio on first.');
  else if (!channels.isFresh(performance.now())) link.refuse('The radio is not producing channel data yet.');
  else if (!controls.parked) link.refuse('Center the sticks and lower the throttle first.');
  else link.connect();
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
setPower(true);
