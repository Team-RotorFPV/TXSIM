import type { RadioEvent } from '../types.ts';

export interface Firmware {
  input(event: RadioEvent): void;
  destroy(): void;
  setMuted?(muted: boolean): void;
  version?: string;
}

export type PowerState =
  | { phase: 'off' }
  | { phase: 'starting' }
  | { phase: 'on'; version: string | null; canMute: boolean }
  | { phase: 'failed'; message: string };

export interface PowerOptions {
  start: (onChannels: (us: number[]) => void) => Promise<Firmware>;
  /** Runs once per start, before any other input reaches the firmware. */
  onStarted: (firmware: Firmware) => void;
  onChannels: (us: number[]) => void;
  onState: (state: PowerState) => void;
}

/**
 * Owns the one running firmware. Starting takes a while, so fast power cycling
 * must never leave two copies drawing on the same screen.
 */
export class Power {
  state: PowerState = { phase: 'off' };
  #options: PowerOptions;
  #wanted = false;
  #firmware: Firmware | null = null;
  #settling = false;

  constructor(options: PowerOptions) {
    this.#options = options;
  }

  get wanted(): boolean {
    return this.#wanted;
  }

  set(on: boolean): void {
    if (on === this.#wanted) return;
    this.#wanted = on;
    if (!this.#firmware) this.#report(on ? { phase: 'starting' } : { phase: 'off' });
    void this.#settle();
  }

  input(event: RadioEvent): void {
    if (this.#wanted) this.#firmware?.input(event);
  }

  setMuted(muted: boolean): void {
    this.#firmware?.setMuted?.(muted);
  }

  #report(state: PowerState): void {
    this.state = state;
    this.#options.onState(state);
  }

  async #settle(): Promise<void> {
    if (this.#settling) return;
    this.#settling = true;
    while (this.#wanted !== (this.#firmware !== null)) {
      if (this.#wanted) await this.#start();
      else this.#stop();
    }
    this.#settling = false;
  }

  async #start(): Promise<void> {
    let live = true;
    try {
      const firmware = await this.#options.start((us) => {
        if (live && this.#wanted) this.#options.onChannels(us);
      });
      const destroy = firmware.destroy.bind(firmware);
      firmware.destroy = () => {
        live = false;
        destroy();
      };
      this.#firmware = firmware;
      if (!this.#wanted) return;
      this.#options.onStarted(firmware);
      this.#report({
        phase: 'on',
        version: firmware.version ?? null,
        canMute: typeof firmware.setMuted === 'function',
      });
    } catch (error) {
      live = false;
      if (!this.#wanted) return;
      this.#wanted = false;
      this.#report({ phase: 'failed', message: error instanceof Error ? error.message : String(error) });
    }
  }

  #stop(): void {
    const firmware = this.#firmware;
    this.#firmware = null;
    try {
      firmware?.destroy();
    } catch (error) {
      console.error('The firmware did not shut down cleanly.', error);
    }
    this.#report({ phase: 'off' });
  }
}
