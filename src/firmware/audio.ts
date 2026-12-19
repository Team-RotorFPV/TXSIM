export const AUDIO_SAMPLE_RATE = 32_000;
export const AUDIO_LATENCY_S = 0.05;
export const MAX_LEAD_S = 10;

/** Plays 32 kHz mono 16-bit PCM chunks from EdgeTX via Web Audio when unmuted. */
export class AudioPlayer {
  #muted = true;
  #destroyed = false;
  #ctx: AudioContext | null = null;
  #nextTime = 0;
  #sources = new Set<AudioBufferSourceNode>();

  setMuted(muted: boolean): void {
    if (this.#destroyed) return;
    this.#muted = muted;
    if (muted) {
      this.#stopAll();
      if (this.#ctx?.state === 'running') {
        void this.#ctx.suspend();
      }
      return;
    }
    if (!this.#ctx && typeof AudioContext !== 'undefined') {
      this.#ctx = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE });
    }
    if (this.#ctx?.state === 'suspended') {
      void this.#ctx.resume();
    }
  }

  push(samples: Int16Array): void {
    if (this.#destroyed || this.#muted || !this.#ctx || samples.length === 0) return;
    if (this.#ctx.state !== 'running') return;

    const now = this.#ctx.currentTime;
    if (this.#nextTime <= now) {
      this.#nextTime = now + AUDIO_LATENCY_S;
    } else if (this.#nextTime - now >= MAX_LEAD_S) {
      return;
    }

    const buffer = this.#ctx.createBuffer(1, samples.length, AUDIO_SAMPLE_RATE);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) {
      channel[i] = samples[i]! / 32768;
    }

    const source = this.#ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.#ctx.destination);
    this.#sources.add(source);
    source.onended = () => {
      this.#sources.delete(source);
      source.disconnect();
    };
    source.start(this.#nextTime);
    this.#nextTime += samples.length / AUDIO_SAMPLE_RATE;
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#muted = true;
    this.#stopAll();
    const ctx = this.#ctx;
    this.#ctx = null;
    void ctx?.close();
  }

  #stopAll(): void {
    for (const source of this.#sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Ignore nodes that have already stopped.
      }
      source.disconnect();
    }
    this.#sources.clear();
    this.#nextTime = 0;
  }
}
