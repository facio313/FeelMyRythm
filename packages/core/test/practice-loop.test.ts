import { describe, expect, it } from 'vitest';
import {
  buildCountIn,
  createScoreMeasureClock,
  expandTimeline,
  locate,
  seekPoint,
  TimelineExpansionError,
  type PracticeLoop,
} from '../src/index.js';
import { section, tempoMap } from './fixtures.js';

const range = (startMeasure: number, endMeasure: number, times: number): PracticeLoop => ({
  startMeasure,
  endMeasure,
  times,
});

describe('finite score practice ranges', () => {
  it('replays the first written passage, retains internal repeat visits, and skips out-of-range bars', () => {
    const map = tempoMap({
      jumps: [{ type: 'repeat', startMeasure: 1, endMeasure: 3, times: 2 }],
    });
    const original = expandTimeline(map);
    expect(original.entries.map((e) => e.measureNumber)).toEqual([1, 2, 3, 1, 2, 3, 4]);
    const practiceLoop = range(2, 4, 2);
    const loop = expandTimeline(map, { practiceLoop });
    expect(loop.entries.map((e) => e.measureNumber)).toEqual([2, 3, 2, 3, 4, 2, 3, 2, 3, 4]);
    expect(loop.entries.map((e) => e.pass)).toEqual([1, 1, 2, 2, 1, 3, 3, 4, 4, 2]);
    expect(loop.entries.map((e) => e.practiceIteration)).toEqual([1, 1, 1, 1, 1, 2, 2, 2, 2, 2]);
    expect(seekPoint(loop, 2, 3)).toBe(10);
    expect(loop).toEqual(expandTimeline(map, { practiceLoop }));
    expect(original.entries.every((entry) => !('practiceIteration' in entry))).toBe(true);
    expect(loop.tempoMapRevision).toBe(map.revision);
  });

  it('includes a single end visit, replays one selected bar, and honours unreachable boundaries', () => {
    const map = tempoMap({
      jumps: [{ type: 'dc', atMeasure: 3, alFine: 2 }],
    });
    expect(
      expandTimeline(map, { practiceLoop: range(2, 3, 1) }).entries.map((e) => e.measureNumber),
    ).toEqual([2, 3]);
    const solo = expandTimeline(map, { practiceLoop: range(2, 2, 8) });
    expect(solo.entries).toHaveLength(8);
    expect(
      solo.entries.every(
        (e, i) => e.measureNumber === 2 && e.pass === i + 1 && e.practiceIteration === i + 1,
      ),
    ).toBe(true);
    expect(() => expandTimeline(map, { practiceLoop: range(2, 4, 1) })).toThrow(
      TimelineExpansionError,
    );
    expect(() => expandTimeline(map, { practiceLoop: range(4, 4, 1) })).toThrow(
      TimelineExpansionError,
    );
  });

  it('exposes distinct causes for range order, visit limits and click limits', () => {
    const returnToFine = tempoMap({ jumps: [{ type: 'dc', atMeasure: 3, alFine: 2 }] });
    const repeats = tempoMap({
      jumps: [{ type: 'repeat', startMeasure: 1, endMeasure: 2, times: 2 }],
    });
    const densePassage = tempoMap({
      sections: [section(1, 250, { timeSignature: { num: 32, denom: 4 }, subdivision: 4 })],
      totalMeasures: 250,
    });
    expect(() => expandTimeline(returnToFine, { practiceLoop: range(2, 4, 1) })).toThrow(
      expect.objectContaining({ code: 'range-order' }),
    );
    expect(() => expandTimeline(repeats, { maxEntries: 4 })).toThrow(
      expect.objectContaining({ code: 'visit-limit' }),
    );
    expect(() => expandTimeline(returnToFine, { maxEntries: 4 })).toThrow(
      expect.objectContaining({ code: 'visit-limit' }),
    );
    expect(() =>
      expandTimeline(tempoMap(), { maxEntries: 5, practiceLoop: range(1, 3, 2) }),
    ).toThrow(expect.objectContaining({ code: 'visit-limit' }));
    expect(() => expandTimeline(densePassage, { practiceLoop: range(1, 250, 8) })).toThrow(
      expect.objectContaining({ code: 'click-limit' }),
    );
  });

  it('uses the actual next practice bar after a breath, keeps the terminal silence, and counts in at the start meter', () => {
    const map = tempoMap({
      sections: [
        section(1, 1, { bpm: 60 }),
        section(2, 2, { bpm: 120, timeSignature: { num: 3, denom: 4 }, subdivision: 2 }),
        section(3, 4, { bpm: 60, subdivision: 4 }),
      ],
      measureExpressions: [
        {
          measure: 3,
          fermata: { beat: 2, extraBeats: 1 },
          breath: { durationSec: 2, countIn: true },
        },
      ],
    });
    const timeline = expandTimeline(map, { practiceLoop: range(2, 3, 2) });
    const [start, firstEnd, restart, final] = timeline.entries;
    expect(start!.startTimeSec).toBe(0);
    expect(start!.beats).toHaveLength(6);
    expect(firstEnd!.beats).toHaveLength(13);
    expect(firstEnd!.fermata).toEqual({ startTimeSec: 2.5, endTimeSec: 4.5 });
    expect(firstEnd!.breath).toEqual({ startTimeSec: 6.5, endTimeSec: 8.5 });
    expect(firstEnd!.resumeCountIn?.map((b) => [b.timeSec, b.bpm])).toEqual([
      [8.5, 120],
      [9, 120],
      [9.5, 120],
    ]);
    expect(restart!.startTimeSec).toBe(10);
    expect(final!.breath).toEqual({ startTimeSec: 16.5, endTimeSec: 18.5 });
    expect(final!.resumeCountIn).toBeUndefined();
    expect(timeline.totalDurationSec).toBe(18.5);
    expect(locate(timeline, 10)).toEqual({ entryIndex: 2, beatIndex: 0 });
    expect(buildCountIn(map, 0, timeline).map((b) => b.timeSec)).toEqual([-1.5, -1, -0.5]);
    expect(buildCountIn(map, 0)).toHaveLength(4);
    expect(() => buildCountIn(map, 1, timeline)).toThrow(RangeError);
    expect(() => buildCountIn({ ...map, revision: 2 }, 0, timeline)).toThrow(RangeError);
  });

  it('preserves pickup beat numbers and the score-position tempo ramp on every iteration', () => {
    const map = tempoMap({
      anacrusis: { beats: 1 },
      sections: [
        section(1, 4, { subdivision: 2, bpm: 80, tempoChange: { type: 'accel', targetBpm: 160 } }),
      ],
    });
    const baseline = expandTimeline(map);
    const loop = expandTimeline(map, { practiceLoop: range(1, 2, 3) });
    const clock = createScoreMeasureClock(map);
    for (const entry of loop.entries) {
      const original = baseline.entries[entry.measureNumber - 1]!;
      const written = clock(entry.measureNumber);
      expect(entry.beats.map((b) => [b.beatIndex, b.subdivisionIndex, b.bpm])).toEqual(
        original.beats.map((b) => [b.beatIndex, b.subdivisionIndex, b.bpm]),
      );
      const nextTime =
        loop.entries[loop.entries.indexOf(entry) + 1]?.startTimeSec ?? loop.totalDurationSec;
      expect(nextTime - entry.startTimeSec).toBeCloseTo(
        written.secondsAt(written.lengthQuarters),
        12,
      );
      expect(entry.beats.at(-1)!.timeSec).toBeLessThan(nextTime);
    }
  });

  it('enforces bounds, expansion limits and total click budget before constructing dense beats', () => {
    for (const bad of [
      range(0, 1, 1),
      range(2, 1, 1),
      range(1, 5, 1),
      range(1.5, 2, 1),
      range(1, 2, NaN),
      range(1, 2, 9),
      range(1, 2, 0),
    ]) {
      expect(() => expandTimeline(tempoMap(), { practiceLoop: bad })).toThrow(RangeError);
    }
    expect(() =>
      expandTimeline(tempoMap(), { maxEntries: 5, practiceLoop: range(1, 3, 2) }),
    ).toThrow(TimelineExpansionError);
    const dense = tempoMap({
      sections: [section(1, 4, { timeSignature: { num: 12000, denom: 4 }, subdivision: 4 })],
    });
    expect(() => expandTimeline(dense, { practiceLoop: range(1, 1, 8) })).toThrow(
      '클릭이 250,000회를 넘습니다.',
    );
    const cues = tempoMap({
      sections: [section(1, 4, { timeSignature: { num: 15000, denom: 4 } })],
      measureExpressions: [{ measure: 2, breath: { durationSec: 1, countIn: true } }],
      countIn: { measures: 2, useSectionMeter: true },
    });
    expect(() => expandTimeline(cues, { practiceLoop: range(2, 2, 8) })).toThrow(
      '클릭이 250,000회를 넘습니다.',
    );
  });
});
