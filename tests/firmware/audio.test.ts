import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import {
  AUDIO_LATENCY_S,
  AUDIO_SAMPLE_RATE,
  AudioPlayer,
  MAX_LEAD_S,
} from '../../src/firmware/audio.ts';

interface MockBuffer {
  length: number;
  sampleRate: number;
  data: Float32Array;
  getChannelData: (channel: number) => Float32Array;
}

class MockAudioBufferSourceNode {
  buffer: MockBuffer | null = null;
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  stopped = false;
  connected = false;
  disconnected = false;

  connect(): void {
    this.connected = true;
  }

  disconnect(): void {
    this.disconnected = true;
  }

  start(when = 0): void {
    this.startedAt = when;
  }

  stop(): void {
    this.stopped = true;
  }

  finish(): void {
    this.onended?.();
  }
}

class MockAudioContext {
  static instances: MockAudioContext[] = [];

  readonly sampleRate: number;
  readonly destination = {};
  state: 'suspended' | 'running' | 'closed' = 'running';
  currentTime = 0;
  sources: MockAudioBufferSourceNode[] = [];

  constructor(options?: { sampleRate?: number }) {
    this.sampleRate = options?.sampleRate ?? AUDIO_SAMPLE_RATE;
    MockAudioContext.instances.push(this);
  }

  createBuffer(_channels: number, length: number, sampleRate: number): MockBuffer {
    const data = new Float32Array(length);
    return {
      length,
      sampleRate,
      data,
      getChannelData: () => data,
    };
  }

  createBufferSource(): MockAudioBufferSourceNode {
    const source = new MockAudioBufferSourceNode();
    this.sources.push(source);
    return source;
  }

  async suspend(): Promise<void> {
    if (this.state !== 'closed') this.state = 'suspended';
  }

  async resume(): Promise<void> {
    if (this.state !== 'closed') this.state = 'running';
  }

  async close(): Promise<void> {
    this.state = 'closed';
  }
}

const originalAudioContext = globalThis.AudioContext;

function installMockAudioContext(): void {
  MockAudioContext.instances = [];
  (globalThis as unknown as { AudioContext: typeof MockAudioContext }).AudioContext = MockAudioContext;
}

afterEach(() => {
  if (originalAudioContext === undefined) {
    delete (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
  } else {
    globalThis.AudioContext = originalAudioContext;
  }
});

describe('AudioPlayer', () => {
  test('starts muted and does not allocate AudioContext until unmuted', () => {
    installMockAudioContext();
    const player = new AudioPlayer();

    player.push(new Int16Array(320));
    assert.equal(MockAudioContext.instances.length, 0);

    player.setMuted(false);
    assert.equal(MockAudioContext.instances.length, 1);
    assert.equal(MockAudioContext.instances[0]!.sampleRate, AUDIO_SAMPLE_RATE);

    player.destroy();
  });

  test('schedules rapid 133-buffer burst (132*320+106 samples in 13ms) monotonically without overlap', () => {
    installMockAudioContext();
    const player = new AudioPlayer();
    player.setMuted(false);
    const ctx = MockAudioContext.instances[0]!;

    const chunkLengths = [...Array.from({ length: 132 }, () => 320), 106];
    const totalSamples = chunkLengths.reduce((sum, n) => sum + n, 0);
    assert.equal(totalSamples, 132 * 320 + 106);

    // Deliver all 133 buffers within ~13 ms of AudioContext time
    for (let i = 0; i < chunkLengths.length; i++) {
      ctx.currentTime = (i / chunkLengths.length) * 0.013;
      const samples = new Int16Array(chunkLengths[i]!);
      samples[0] = 16384;
      player.push(samples);
    }

    assert.equal(ctx.sources.length, 133);
    const firstStart = ctx.sources[0]!.startedAt!;
    assert.ok(Math.abs(firstStart - AUDIO_LATENCY_S) < 1e-12);

    for (let i = 1; i < ctx.sources.length; i++) {
      const prev = ctx.sources[i - 1]!;
      const curr = ctx.sources[i]!;
      const expectedStart = prev.startedAt! + prev.buffer!.length / AUDIO_SAMPLE_RATE;
      assert.ok(
        Math.abs(curr.startedAt! - expectedStart) < 1e-12,
        `chunk ${i} started at ${curr.startedAt}, expected ${expectedStart}`,
      );
    }

    const last = ctx.sources[ctx.sources.length - 1]!;
    const totalScheduledDuration =
      last.startedAt! + last.buffer!.length / AUDIO_SAMPLE_RATE - firstStart;
    assert.ok(Math.abs(totalScheduledDuration - totalSamples / AUDIO_SAMPLE_RATE) < 1e-12);
    assert.ok(Math.abs(totalScheduledDuration - 1.3233125) < 1e-12);

    player.destroy();
  });

  test('cancels all queued audio on mute so old sounds do not play on re-enable', async () => {
    installMockAudioContext();
    const player = new AudioPlayer();
    player.setMuted(false);
    const ctx = MockAudioContext.instances[0]!;

    for (let i = 0; i < 20; i++) {
      player.push(new Int16Array(320));
    }
    assert.equal(ctx.sources.length, 20);

    // Simulate first 2 sources finishing before mute
    ctx.sources[0]!.finish();
    ctx.sources[1]!.finish();
    assert.equal(ctx.sources[0]!.disconnected, true);

    ctx.currentTime = 0.1;
    player.setMuted(true);
    await Promise.resolve();
    assert.equal(ctx.state, 'suspended');

    for (let i = 2; i < 20; i++) {
      assert.equal(ctx.sources[i]!.stopped, true);
      assert.equal(ctx.sources[i]!.disconnected, true);
    }

    // Re-enable later and push a fresh chunk; should schedule cleanly from now + AUDIO_LATENCY_S
    ctx.currentTime = 2.0;
    player.setMuted(false);
    await Promise.resolve();
    assert.equal(ctx.state, 'running');

    player.push(new Int16Array(320));
    assert.equal(ctx.sources.length, 21);
    const resumedSource = ctx.sources[20]!;
    assert.ok(Math.abs(resumedSource.startedAt! - (2.0 + AUDIO_LATENCY_S)) < 1e-12);

    player.destroy();
  });

  test('caps excessive lead time without resetting backward and cleans up on destroy', () => {
    installMockAudioContext();
    const player = new AudioPlayer();
    player.setMuted(false);
    const ctx = MockAudioContext.instances[0]!;

    // Push 12 seconds of 0.5 s chunks at t = 0: chunks beyond MAX_LEAD_S are dropped, never overlapped
    const chunkSamples = AUDIO_SAMPLE_RATE / 2;
    for (let i = 0; i < 24; i++) {
      player.push(new Int16Array(chunkSamples));
    }

    const scheduledStarts = ctx.sources.map((s) => s.startedAt!);
    assert.ok(scheduledStarts.length * 0.5 <= MAX_LEAD_S + 0.5);
    for (let i = 1; i < scheduledStarts.length; i++) {
      assert.ok(scheduledStarts[i]! > scheduledStarts[i - 1]!);
    }

    player.destroy();
    assert.equal(ctx.state, 'closed');
    for (const s of ctx.sources) {
      assert.equal(s.stopped, true);
      assert.equal(s.disconnected, true);
    }

    // Further calls after destroy are no-ops
    const countBefore = ctx.sources.length;
    player.setMuted(false);
    player.push(new Int16Array(320));
    assert.equal(ctx.sources.length, countBefore);
    assert.equal(MockAudioContext.instances.length, 1);
  });
});
