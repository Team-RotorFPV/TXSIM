/** The first four channels carry the sticks in the bundled model. */
const STICK_CHANNELS = 4;

/** A stick move takes this long to come out of the mixer for certain. */
const SETTLE_MS = 250;

/**
 * Builds the frame that leaves SITL safe when the link ends. Every value in it
 * came out of the mixer: the stick channels from when the sticks were last
 * parked, the rest from right now. Nothing is made up here.
 */
export class NeutralFrame {
  #parkedSince: number | null;
  #sticks: number[] | null = null;

  constructor(now: number) {
    this.#parkedSince = now;
  }

  /** Call when a stick moves. */
  moved(parked: boolean, now: number): void {
    if (!parked) this.#parkedSince = null;
    else this.#parkedSince ??= now;
  }

  /** Call with each mixer frame. Null until the sticks have been parked. */
  next(us: readonly number[], now: number): number[] | null {
    if (this.#parkedSince !== null && now - this.#parkedSince >= SETTLE_MS) {
      this.#sticks = us.slice(0, STICK_CHANNELS);
    }
    return this.#sticks && [...this.#sticks, ...us.slice(STICK_CHANNELS)];
  }

  /** The firmware restarted, so forget what its last run sent. */
  restart(parked: boolean, now: number): void {
    this.#sticks = null;
    this.#parkedSince = parked ? now : null;
  }
}
