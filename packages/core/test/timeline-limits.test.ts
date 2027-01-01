import { beforeEach, expect, it, vi } from 'vitest';

import { assertPlayableTempoMap, expandTimeline } from '../src/index.js';
import { section, tempoMap } from './fixtures.js';

vi.mock(import('../src/timeline-limits.js'), () => ({
  DEFAULT_MAX_ENTRIES: 100_000,
  MAX_PRACTICE_CLICKS: 20,
}));

// Observe creation of the timing for each visit, before its beat objects are populated.
// Keep normal validation, tempo compilation and calculation intact.
const visits = vi.hoisted(() => vi.fn());
vi.mock(import('../src/measure-tempo.js'), async (load) => {
  const { compileMeasureTempos } = await load();
  return {
    compileMeasureTempos(...args) {
      const timings = compileMeasureTempos(...args);
      return {
        ...timings,
        timingAt(measure: number) {
          visits(measure);
          return timings.timingAt(measure);
        },
      };
    },
  };
});

beforeEach(() => {
  visits.mockClear();
});

it('accepts four cues and sixteen beats and only builds beats on expansion', () => {
  const exact = tempoMap();
  assertPlayableTempoMap(exact);
  expect(visits).not.toHaveBeenCalled();
  expect(expandTimeline(exact).entries).toHaveLength(4);
  expect(visits).toHaveBeenCalledTimes(4);
});

it('rejects excess reentry cues before allocating a beat in either import checks or preview', () => {
  const map = tempoMap({
    measureExpressions: [{ measure: 2, breath: { durationSec: 1, countIn: true } }],
  });
  const fromFile: unknown = JSON.parse(JSON.stringify(map));
  expect(() => assertPlayableTempoMap(fromFile)).toThrow('클릭이 20회를 넘습니다.');
  expect(() => expandTimeline(map)).toThrow('클릭이 20회를 넘습니다.');
  expect(visits).not.toHaveBeenCalled();
});

it('checks the repeated passage against the same budget before its first visit', () => {
  const map = tempoMap({ totalMeasures: 1, sections: [section(1, 1, { subdivision: 4 })] });
  assertPlayableTempoMap(map);
  expect(() =>
    expandTimeline(map, { practiceLoop: { startMeasure: 1, endMeasure: 1, times: 2 } }),
  ).toThrow('클릭이 20회를 넘습니다.');
  expect(visits).not.toHaveBeenCalled();
});
