import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { Power, type Firmware, type PowerState } from '../../src/app/power.ts';

function setup() {
  const phases: PowerState['phase'][] = [];
  const frames: number[][] = [];
  const starts: { resolve: () => void; reject: (error: Error) => void; send: (us: number[]) => void }[] = [];
  let live = 0;
  const power = new Power({
    start: (onChannels) =>
      new Promise<Firmware>((resolve, reject) => {
        starts.push({
          resolve: () => {
            live++;
            resolve({ input() {}, destroy: () => void live--, version: '1' });
          },
          reject,
          send: onChannels,
        });
      }),
    onStarted() {},
    onChannels: (us) => frames.push(us),
    onState: (state) => phases.push(state.phase),
  });
  return { power, phases, frames, starts, live: () => live };
}

test('power cycles through starting, on and off', async () => {
  const { power, phases, starts, live } = setup();
  power.set(true);
  starts[0]!.resolve();
  await settle();
  power.set(false);
  await settle();
  assert.deepEqual(phases, ['starting', 'on', 'off']);
  assert.equal(live(), 0);
});

test('switching off during startup destroys the late firmware', async () => {
  const { power, starts, live } = setup();
  power.set(true);
  power.set(false);
  assert.equal(power.state.phase, 'off');
  starts[0]!.resolve();
  await settle();
  assert.equal(live(), 0);
  assert.equal(power.state.phase, 'off');
});

test('fast toggling never leaves two firmwares running', async () => {
  const { power, starts, live } = setup();
  for (const on of [true, false, true, false, true]) power.set(on);
  assert.equal(starts.length, 1, 'only one start at a time');
  starts[0]!.resolve();
  await settle();
  assert.equal(live(), 1);
  assert.equal(power.state.phase, 'on');
});

test('a failed start is reported and can be retried', async () => {
  const { power, starts } = setup();
  power.set(true);
  starts[0]!.reject(new Error('no wasm'));
  await settle();
  assert.deepEqual(power.state, { phase: 'failed', message: 'no wasm' });
  power.set(true);
  starts[1]!.resolve();
  await settle();
  assert.equal(power.state.phase, 'on');
});

test('frames from a firmware that was switched off are dropped', async () => {
  const { power, frames, starts } = setup();
  power.set(true);
  starts[0]!.resolve();
  await settle();
  starts[0]!.send([1]);
  power.set(false);
  await settle();
  starts[0]!.send([2]);
  power.set(true);
  starts[0]!.send([3]);
  assert.deepEqual(frames, [[1]]);
});

test('can power back on cleanly after synchronous power-off', async () => {
  const { power, phases, starts, live } = setup();
  power.set(true);
  starts[0]!.resolve();
  await settle();
  assert.equal(live(), 1);

  power.set(false);
  await settle();
  assert.equal(live(), 0);
  assert.equal(power.state.phase, 'off');

  power.set(true);
  assert.equal(starts.length, 2);
  starts[1]!.resolve();
  await settle();
  assert.equal(live(), 1);
  assert.equal(power.state.phase, 'on');
  assert.deepEqual(phases, ['starting', 'on', 'off', 'starting', 'on']);
});

test('restart stops the running firmware and boots a fresh one', async () => {
  const { power, phases, starts, live } = setup();
  power.set(true);
  starts[0]!.resolve();
  await settle();
  assert.equal(live(), 1);

  power.restart();
  await settle();
  assert.equal(live(), 0);
  assert.equal(starts.length, 2);
  starts[1]!.resolve();
  await settle();
  assert.equal(live(), 1);
  assert.equal(power.state.phase, 'on');
  assert.deepEqual(phases, ['starting', 'on', 'off', 'starting', 'on']);
});

test('switching off during a pending restart keeps the radio off', async () => {
  const { power, starts, live } = setup();
  power.set(true);
  power.restart();
  power.set(false);
  starts[0]!.resolve();
  await settle();
  assert.equal(live(), 0);
  assert.equal(starts.length, 1);
  assert.equal(power.state.phase, 'off');
});
