import type { RadioEvent } from '../types.ts';
import type { ResolvedProfile } from './simulator-config.ts';

export interface PowerFirmwareOptions {
  profile?: ResolvedProfile;
}

export interface Firmware {
  input(event: RadioEvent): void;
  destroy(): void;
  setMuted?(muted: boolean): void;
  /** Bytes from the RF module to the radio. */
  receiveModule?(bytes: Uint8Array<ArrayBuffer>): void;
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
  #restart = false;
  #firmware: Firmware | null = null;
  #settling = false;
  #settledWaiters: (() => void)[] = [];

  constructor(options: PowerOptions) {
    this.#options = options;
  }

  get wanted(): boolean {
    return this.#wanted;
  }

  set(on: boolean): void {
    if (!on) this.#restart = false;
    if (on === this.#wanted && !this.#restart) return;
    this.#wanted = on;
    if (!this.#firmware) this.#report(on ? { phase: 'starting' } : { phase: 'off' });
    void this.#settle();
  }

  /** Cleanly stops and reboots the running firmware (e.g. after switching radio profile). */
  restart(): void {
    if (!this.#wanted && !this.#firmware) return;
    this.#restart = true;
    this.#wanted = false;
    if (!this.#firmware) this.#report({ phase: 'starting' });
    void this.#settle();
  }

  input(event: RadioEvent): void {
    if (this.#wanted) this.#firmware?.input(event);
  }

  receiveModule(bytes: Uint8Array<ArrayBuffer>): void {
    if (this.#wanted) this.#firmware?.receiveModule?.(bytes);
  }

  setMuted(muted: boolean): void {
    this.#firmware?.setMuted?.(muted);
  }

  /** Waits until any pending power transition has completed. */
  async settled(): Promise<void> {
    if (!this.#settling) return;
    await new Promise<void>((resolve) => this.#settledWaiters.push(resolve));
  }

  #report(state: PowerState): void {
    this.state = state;
    this.#options.onState(state);
  }

  async #settle(): Promise<void> {
    if (this.#settling) return;
    this.#settling = true;
    try {
      while (this.#wanted !== (this.#firmware !== null) || this.#restart) {
        if (this.#firmware && (!this.#wanted || this.#restart)) {
          this.#stop();
          if (this.#restart) {
            this.#restart = false;
            this.#wanted = true;
            this.#report({ phase: 'starting' });
          }
        } else if (this.#wanted && !this.#firmware) {
          this.#restart = false;
          await this.#start();
        } else {
          this.#restart = false;
        }
      }
    } finally {
      this.#settling = false;
      for (const resolve of this.#settledWaiters.splice(0)) resolve();
    }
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
