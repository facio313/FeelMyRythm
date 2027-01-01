import { expect, it, vi } from 'vitest';
import { canCancelScheduledAudio, followEnsembleOutput } from '../src/index.js';

function outputDevice() {
  const state = { now: 2, delay: 0.05, network: 10 };
  const engine = {
    start: async () => {},
    stop: vi.fn(),
    now: () => state.now,
    outputLatency: () => state.delay,
    outputTimestamp: () => ({
      audioTimeSec: state.now - state.delay,
      performanceTimeMs: 1000 * state.now,
    }),
    scheduleClick: vi.fn(),
    cancelScheduledFrom: vi.fn(),
  };
  return { state, engine };
}

it('holds the current playback correction while a replacement room socket measures its clock', () => {
  const { state, engine } = outputDevice();
  const clock = followEnsembleOutput(
    engine,
    engine.outputTimestamp(),
    state.network,
    () => state.network,
  );
  function advance(seconds: number) {
    for (let i = 0; i < seconds * 4; i++) {
      state.now += 0.25;
      clock.now();
    }
    return state.now - clock.now();
  }
  state.network += 30;
  const correction = advance(6);
  expect(correction).toBeCloseTo(-0.03, 5);
  state.network = Number.NaN;
  expect(advance(10)).toBeCloseTo(correction, 8);
  state.network = 0;
  expect(advance(8)).toBeCloseTo(0.01, 5);
});

it('keeps click and display time monotonic while following an output-buffer step and later server clock estimates', () => {
  const { state, engine } = outputDevice();
  const clock = followEnsembleOutput(
    engine,
    engine.outputTimestamp(),
    state.network,
    () => state.network,
  );
  const initialDelay = state.delay;
  state.delay += 0.043;
  state.network += 7;
  let previous = clock.now();
  for (let i = 0; i < 40; i++) {
    state.now += 0.25;
    const now = clock.now();
    expect(now - previous).toBeGreaterThanOrEqual(0.2479);
    expect(now - previous).toBeLessThanOrEqual(0.2521);
    previous = now;
  }
  const nominal = 20;
  clock.scheduleClick(nominal, 'beat');
  const deviceTime = Number(engine.scheduleClick.mock.calls[0]?.[0]);
  expect(deviceTime + state.delay + state.network / 1000).toBeCloseTo(
    nominal + initialDelay + 0.01,
    4,
  );
  expect(previous).toBeCloseTo(state.now + 0.05, 4);
  if (!canCancelScheduledAudio(clock)) throw new Error('Missing cancellation');
  clock.cancelScheduledFrom(previous);
  expect(engine.cancelScheduledFrom).toHaveBeenCalledWith(state.now);
});

it('ignores a single bad timestamp, and keeps native and calibrated playback on their own engine', () => {
  const { state, engine } = outputDevice();
  const initial = engine.outputTimestamp();
  const clock = followEnsembleOutput(engine, initial, 10);
  for (const delay of [0.05, 0.22, 0.05, 0.05]) {
    state.now += 0.3;
    state.delay = delay;
    expect(clock.now()).toBe(state.now);
  }
  expect(followEnsembleOutput(engine, undefined, 10)).toBe(engine);
  const native = { ...engine, schedulingStrategy: 'entireTimeline' as const };
  expect(followEnsembleOutput(native, initial, 10)).toBe(native);
});

it('reports the output and server contributions separately from the bounded correction', () => {
  const { state, engine } = outputDevice();
  const observe = vi.fn();
  const clock = followEnsembleOutput(
    engine,
    engine.outputTimestamp(),
    state.network,
    () => state.network,
    observe,
  );
  state.delay += 0.043;
  state.network += 7;
  for (let i = 0; i < 3; i++) {
    state.now += 0.25;
    clock.now();
  }
  expect(observe).toHaveBeenCalledOnce();
  expect(observe).toHaveBeenCalledWith({
    deviceTimeSec: 2.75,
    outputPhaseDeltaMs: expect.closeTo(-43, 6),
    serverDeltaMs: 7,
    targetMs: expect.closeTo(-50, 6),
    shiftMs: expect.closeTo(-2, 6),
    playbackShiftMs: expect.closeTo(-2, 6),
  });
  state.network = Number.NaN;
  state.now += 0.5;
  clock.now();
  expect(observe).toHaveBeenCalledOnce();
});

it('bounds the correction per musical interval even when a delayed tick fills several beats', () => {
  const { state, engine } = outputDevice();
  const clock = followEnsembleOutput(engine, engine.outputTimestamp(), state.network);
  const track = (time: number) => {
    state.now = time;
    return clock.now();
  };
  clock.scheduleClick(3, 'beat');
  clock.scheduleClick(3.5, 'beat');
  clock.scheduleClick(4, 'beat');
  state.delay += 0.08;
  for (const now of [2.25, 2.5, 2.75, 3, 3.25]) track(now);
  for (const at of [4.5, 4.625, 4.75, 5]) clock.scheduleClick(at, 'beat');
  const clicks = engine.scheduleClick.mock.calls.map(([when]) => Number(when));
  expect(clicks).toHaveLength(7);
  expect(clicks.slice(0, 3)).toEqual([3, 3.5, 4]);
  for (const [i, nominal] of [0.5, 0.125, 0.125, 0.25].entries()) {
    const interval = clicks[i + 3]! - clicks[i + 2]!;
    expect(Math.abs(interval - nominal)).toBeLessThanOrEqual(nominal * 0.008 + 1e-10);
  }
  expect(clicks[6]).toBeLessThan(4.995);
});

it('follows the exact reserved click times on screen and cancels from the original boundary', () => {
  const { state, engine } = outputDevice();
  const clock = followEnsembleOutput(engine, engine.outputTimestamp(), state.network);
  if (!canCancelScheduledAudio(clock)) throw new Error('Missing cancellation');
  clock.scheduleClick(3, 'beat');
  clock.scheduleClick(3.5, 'beat');
  state.delay += 0.08;
  for (const time of [2.25, 2.5, 2.75, 3]) {
    state.now = time;
    expect(clock.now()).toBeCloseTo(time, 8);
  }
  clock.scheduleClick(4, 'beat');
  const original = Number(engine.scheduleClick.mock.calls[2]?.[0]);
  expect(original).toBeLessThan(4);
  state.now = 3.5;
  expect(clock.now()).toBeCloseTo(3.5, 8);
  clock.cancelScheduledFrom(4);
  expect(engine.cancelScheduledFrom).toHaveBeenCalledWith(original);
  clock.scheduleClick(4, 'beat');
  const revised = Number(engine.scheduleClick.mock.calls[3]?.[0]);
  state.now = (3.5 + revised) / 2;
  expect(clock.now()).toBeCloseTo(3.75, 8);
  state.now = revised;
  expect(clock.now()).toBeCloseTo(4, 8);
  clock.cancelScheduledFrom(clock.now());
  expect(engine.cancelScheduledFrom).toHaveBeenLastCalledWith(revised);
});

it('keeps uneven subdivisions ordered across irregular worker ticks and a cut after the last click', () => {
  const { state, engine } = outputDevice();
  const clock = followEnsembleOutput(engine, engine.outputTimestamp(), state.network);
  if (!canCancelScheduledAudio(clock)) throw new Error('Missing cancellation');
  const steps = [0.0625, 0.125, 0.25, 0.5, 0.1875, 0.875];
  let next = 2.25;
  let prior = next;
  let device = 0;
  let index = 0;
  let score = 2;
  for (let tick = 0; tick < 150; tick++) {
    state.delay = tick % 31 < 14 ? 0.005 : 0.12;
    state.now += [0.12, 0.01, 0.004, 0.04, 0.38, 0.76][tick % 6]!;
    const previous = score;
    score = clock.now();
    expect(score).toBeGreaterThan(previous);
    while (next <= score + 2) {
      clock.scheduleClick(next, 'beat');
      const at = Number(engine.scheduleClick.mock.calls[index]?.[0]);
      expect(at).toBeGreaterThan(state.now);
      if (index > 0) {
        const interval = next - prior;
        expect(Math.abs(at - device - interval)).toBeLessThanOrEqual(interval * 0.008 + 1e-10);
      }
      prior = next;
      device = at;
      next += steps[index++ % steps.length]!;
    }
    clock.cancelScheduledFrom(prior + 0.00001);
    expect(Number(engine.cancelScheduledFrom.mock.lastCall?.[0])).toBeGreaterThan(device);
  }
  expect(index).toBeGreaterThan(100);
});
