import { describe, expect, it } from 'vitest';
import { recordTempoTap } from './tapTempo';

describe('tap tempo', () => {
  it.each([
    [150, 400],
    [2000, 30],
    [2500, 24],
    [3000, 20],
    [3015, 20],
  ])('recognizes %i ms inter-onset intervals as %i BPM', (interval, bpm) => {
    expect(recordTempoTap([100], 100 + interval, 'full-range').bpm).toBe(bpm);
  });
  it('starts again after a pause in an established faster pulse, or beyond the supported range', () => {
    expect(recordTempoTap([100, 600], 3100, 'full-range')).toEqual({ taps: [3100], bpm: null });
    expect(recordTempoTap([100], 3500, 'full-range')).toEqual({ taps: [3500], bpm: null });
  });
  it('uses both middle intervals for a new estimate and keeps the old estimator in classic mode', () => {
    expect(recordTempoTap([0, 500], 1200, 'full-range').bpm).toBe(100);
    expect(recordTempoTap([0, 500], 1200, 'classic').bpm).toBeCloseTo(60000 / 700);
    expect(recordTempoTap([0], 2500, 'classic')).toEqual({ taps: [2500], bpm: null });
  });
});
