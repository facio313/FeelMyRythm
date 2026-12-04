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
