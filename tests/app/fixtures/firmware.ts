/**
 * Test double for src/firmware. It is not EdgeTX and says so on its screen. It
 * exists so the app shell can be tested without a wasm build: a plain AETR mix,
 * frames at 50 Hz, and a log of everything it was told.
 */
import type { RadioEvent } from '../../../src/types.ts';

interface Probe {
  inputs: RadioEvent[];
  live: number;
  starts: number;
  failNext: boolean;
  startDelay: number;
  stall: boolean;
}

declare global {
  interface Window {
    probe: Probe;
  }
}

const probe: Probe = (window.probe = {
  inputs: [],
  live: 0,
  starts: 0,
  failNext: false,
  startDelay: 0,
  stall: false,
});

export async function startFirmware(lcd: HTMLCanvasElement, onChannels: (us: number[]) => void) {
  probe.starts++;
  await new Promise((resolve) => setTimeout(resolve, probe.startDelay));
  if (probe.failNext) {
    probe.failNext = false;
    throw new Error('fixture was told to fail');
  }
  probe.live++;
  const us = new Array<number>(16).fill(1500);
  const place: Record<string, number> = { ail: 0, ele: 1, thr: 2, rud: 3, S1: 5, S2: 6, LS: 7, RS: 8 };
  const sixes = [1150, 1300, 1430, 1550, 1680, 1850];
  const g = lcd.getContext('2d')!;
  const timer = setInterval(() => {
    if (probe.stall) return;
    g.fillStyle = '#20242a';
    g.fillRect(0, 0, 480, 272);
    g.fillStyle = '#fff';
    g.font = '20px sans-serif';
    g.fillText('TEST FIXTURE, NOT EDGETX', 24, 40);
    g.strokeStyle = '#888';
    g.strokeRect(0.5, 0.5, 479, 271);
    us.slice(0, 5).forEach((v, i) => g.fillText(`CH${i + 1}  ${v}`, 24, 84 + i * 30));
    onChannels([...us]);
  }, 20);
  return {
    input(event: RadioEvent) {
      probe.inputs.push(event);
      if (event.type === 'axis') {
        const at = place[event.id]!;
        us[at] = Math.round(1500 + event.value * (at === 1 ? -512 : 512));
      }
      if (event.type === 'switch') us[9 + ['SA', 'SB', 'SC', 'SD', 'SF', 'SG', 'SH'].indexOf(event.id)] = 1500 + event.value * 512;
      if (event.type === 'six') us[4] = sixes[event.value - 1]!;
    },
    destroy() {
      probe.live--;
      clearInterval(timer);
    },
    setMuted() {},
    version: 'test fixture',
  };
}
