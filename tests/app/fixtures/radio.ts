/** Test double for src/radio. Records what the app tells it, draws nothing. */
import type { RadioEvent } from '../../../src/types.ts';

declare global {
  interface Window {
    model: {
      applied: RadioEvent[];
      power: boolean;
      resets: number;
      emit: (event: RadioEvent) => void;
      hover: (label: string | null) => void;
    };
  }
}

export function createRadio(
  host: HTMLElement,
  _lcd: HTMLCanvasElement,
  emit: (event: RadioEvent) => void,
  hover: (label: string | null) => void,
) {
  const model = (window.model = { applied: [] as RadioEvent[], power: false as boolean, resets: 0, emit, hover });
  const note = document.createElement('p');
  note.textContent = 'Test fixture. The 3D model goes here.';
  note.style.cssText = 'position:absolute;inset:0;display:grid;place-content:center;margin:0;color:#777';
  host.append(note);
  return {
    apply: (event: RadioEvent) => void model.applied.push(event),
    resetView: () => void model.resets++,
    setView: () => {},
    setPower: (on: boolean) => void (model.power = on),
    destroy: () => note.remove(),
  };
}
