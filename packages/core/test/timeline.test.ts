import { describe, expect, it } from 'vitest';

import {
  TimelineExpansionError,
  assertPlayableTempoMap,
  validateEditableTempoMap,
  buildCountIn,
  expandTimeline,
  locate,
  seekPoint,
} from '../src/index.js';
import { section, tempoMap } from './fixtures.js';

describe('expandTimeline', () => {
  it('performs ritardando, a silent fermata and breath, then a-tempo reentry cues', () => {
    const map = tempoMap({
      totalMeasures: 2,
      sections: [
        section(1, 1, {
          id: 'rit',
          bpm: 120,
          subdivision: 2,
          tempoChange: { type: 'rit', targetBpm: 60 },
          fermata: { extraBeats: 1 },
          breath: { durationSec: 2, countIn: true },
        }),
        section(2, 2, {
          id: 'return',
          bpm: 60,
          tempoChange: { type: 'aTempo', targetBpm: 120 },
        }),
      ],
    });
    const timeline = expandTimeline(map);
    const held = timeline.entries[0]!;
    const resume = timeline.entries[1]!;
    const normalEnd = 4 * Math.log(2);
    const lastBeatLength = 4 * Math.log(75 / 60);
    const breathStart = normalEnd + lastBeatLength;
    expect(held.fermata?.startTimeSec).toBeCloseTo(normalEnd - lastBeatLength, 10);
    expect(held.fermata?.endTimeSec).toBeCloseTo(breathStart, 10);
    expect(held.beats.filter((beat) => beat.beatIndex === 3)).toHaveLength(1);
    expect(held.breath?.startTimeSec).toBeCloseTo(breathStart, 10);
    expect(held.breath?.endTimeSec).toBeCloseTo(breathStart + 2, 10);
    expect(held.resumeCountIn?.map((beat) => beat.countdown)).toEqual([4, 3, 2, 1]);
    held.resumeCountIn?.forEach((beat, index) => {
      expect(beat.timeSec).toBeCloseTo(breathStart + 2 + index * 0.5, 10);
    });
    expect(resume.startTimeSec).toBeCloseTo(breathStart + 4, 10);
    expect(resume.beats[1]!.timeSec - resume.beats[0]!.timeSec).toBeCloseTo(0.5, 10);
    expect(
      buildCountIn(map, seekPoint(timeline, 2))[1]!.timeSec -
        buildCountIn(map, seekPoint(timeline, 2))[0]!.timeSec,
    ).toBeCloseTo(0.5, 10);
    expect(timeline.totalDurationSec).toBeCloseTo(breathStart + 6, 10);
    expect(expandTimeline(map)).toEqual(timeline);
  });

  it('can omit reentry cues and keeps rests and fermatas through repeats and the final tail', () => {
    const timeline = expandTimeline(
      tempoMap({
        totalMeasures: 1,
        sections: [
          section(1, 1, {
            bpm: 120,
            fermata: { extraBeats: 2 },
            breath: { durationSec: 1.5, countIn: false },
          }),
        ],
        jumps: [{ type: 'repeat', startMeasure: 1, endMeasure: 1, times: 2 }],
      }),
    );
    expect(timeline.entries.map((entry) => entry.startTimeSec)).toEqual([0, 4.5]);
    expect(timeline.entries.every((entry) => entry.resumeCountIn === undefined)).toBe(true);
    expect(timeline.totalDurationSec).toBe(9);
    expect(locate(timeline, 4)).toEqual({ entryIndex: 0, beatIndex: 3 });
    expect(seekPoint(timeline, 1, 2)).toBe(4.5);
  });

  it('counts into the next performed meter and never adds cues after the last entry', () => {
    const timeline = expandTimeline(
      tempoMap({
        totalMeasures: 2,
        countIn: { measures: 2, useSectionMeter: true },
        sections: [
          section(1, 1, { id: 'a', bpm: 120, breath: { durationSec: 1, countIn: true } }),
          section(2, 2, {
            id: 'b',
            bpm: 60,
            timeSignature: { num: 6, denom: 8 },
            beatUnit: 'dottedQuarter',
            accentPattern: [2, 1],
            breath: { durationSec: 1, countIn: true },
          }),
        ],
      }),
    );
    expect(timeline.entries[0]!.resumeCountIn?.map((beat) => beat.timeSec)).toEqual([3, 4, 5, 6]);
    expect(timeline.entries[0]!.resumeCountIn?.map((beat) => beat.countdown)).toEqual([2, 1, 2, 1]);
    expect(timeline.entries[1]!.startTimeSec).toBe(7);
    expect(timeline.entries[1]!.resumeCountIn).toBeUndefined();
    expect(timeline.totalDurationSec).toBe(10);
  });

  it('expands the 1-25/26 tempo transition with first and second endings', () => {
    const map = tempoMap({
      revision: 7,
      totalMeasures: 30,
      sections: [
        section(1, 25, { id: 'slow', bpm: 100 }),
        section(26, 30, { id: 'fast', bpm: 130 }),
      ],
      jumps: [
        {
          type: 'repeat',
          startMeasure: 23,
          endMeasure: 30,
          times: 2,
          endings: [
            { measures: [29, 29], forPass: [1] },
            { measures: [30, 30], forPass: [2] },
          ],
        },
      ],
    });

    const timeline = expandTimeline(map);
    expect(expandTimeline(map)).toEqual(timeline);
    expect(timeline.tempoMapRevision).toBe(7);
    expect(timeline.entries.slice(-14).map((entry) => entry.measureNumber)).toEqual([
      23, 24, 25, 26, 27, 28, 29, 23, 24, 25, 26, 27, 28, 30,
    ]);

    const firstMeasure26 = timeline.entries.find(
      (entry) => entry.measureNumber === 26 && entry.pass === 1,
    );
    const secondMeasure26 = timeline.entries.find(
      (entry) => entry.measureNumber === 26 && entry.pass === 2,
    );
    expect(firstMeasure26?.sectionId).toBe('fast');
    expect(firstMeasure26?.startTimeSec).toBeCloseTo(60, 10);
    expect(secondMeasure26?.startTimeSec).toBeGreaterThan(firstMeasure26?.startTimeSec ?? 0);
  });

  it('uses two dotted-quarter beats and triplet subdivisions in 6/8', () => {
    const timeline = expandTimeline(
      tempoMap({
        totalMeasures: 1,
        sections: [
          section(1, 1, {
            bpm: 120,
            timeSignature: { num: 6, denom: 8 },
            beatUnit: 'dottedQuarter',
            accentPattern: [2, 0],
            subdivision: 3,
          }),
        ],
      }),
    );

    expect(timeline.totalDurationSec).toBeCloseTo(1, 12);
    expect(timeline.entries[0]?.beats).toHaveLength(6);
    const expectedTimes = [0, 1 / 6, 1 / 3, 1 / 2, 2 / 3, 5 / 6];
    timeline.entries[0]?.beats.forEach((beat, index) => {
      expect(beat.timeSec).toBeCloseTo(expectedTimes[index] ?? Number.NaN, 12);
    });
    expect(timeline.entries[0]?.beats.map((beat) => beat.isSubdivision)).toEqual([
      false,
      true,
      true,
      false,
      true,
      true,
    ]);
  });

  it('shortens the pickup and places it on the final nominal beat', () => {
    const timeline = expandTimeline(
      tempoMap({
        totalMeasures: 2,
        anacrusis: { beats: 1 },
        sections: [section(1, 2, { bpm: 60 })],
      }),
    );

    expect(timeline.entries[0]?.beats).toEqual([
      expect.objectContaining({ timeSec: 0, beatIndex: 3, accent: 1 }),
    ]);
    expect(timeline.entries[1]?.startTimeSec).toBeCloseTo(1, 12);
    expect(timeline.totalDurationSec).toBeCloseTo(5, 12);
  });

  it('integrates a continuous linear accelerando and produces shorter beats', () => {
    const timeline = expandTimeline(
      tempoMap({
        totalMeasures: 1,
        sections: [
          section(1, 1, {
            bpm: 60,
            tempoChange: { type: 'accel', targetBpm: 120 },
          }),
        ],
      }),
    );
    const beatTimes = timeline.entries[0]?.beats.map((beat) => beat.timeSec) ?? [];
    const intervals = [
      beatTimes[1]! - beatTimes[0]!,
      beatTimes[2]! - beatTimes[1]!,
      beatTimes[3]! - beatTimes[2]!,
      timeline.totalDurationSec - beatTimes[3]!,
    ];

    expect(timeline.totalDurationSec).toBeCloseTo(4 * Math.log(2), 12);
    expect(intervals[0]).toBeGreaterThan(intervals[1]!);
    expect(intervals[1]).toBeGreaterThan(intervals[2]!);
    expect(intervals[2]).toBeGreaterThan(intervals[3]!);
  });

  it('integrates a continuous linear ritardando and produces longer beats', () => {
    const timeline = expandTimeline(
      tempoMap({
        totalMeasures: 1,
        sections: [
          section(1, 1, {
            bpm: 120,
            tempoChange: { type: 'rit', targetBpm: 60 },
          }),
        ],
      }),
    );
    const beatTimes = timeline.entries[0]?.beats.map((beat) => beat.timeSec) ?? [];
    const intervals = [
      beatTimes[1]! - beatTimes[0]!,
      beatTimes[2]! - beatTimes[1]!,
      beatTimes[3]! - beatTimes[2]!,
      timeline.totalDurationSec - beatTimes[3]!,
    ];

    expect(intervals[0]).toBeLessThan(intervals[1]!);
    expect(intervals[1]).toBeLessThan(intervals[2]!);
    expect(intervals[2]).toBeLessThan(intervals[3]!);
  });

  it('expands nested repeats deterministically', () => {
    const timeline = expandTimeline(
      tempoMap({
        totalMeasures: 6,
        sections: [section(1, 6)],
        jumps: [
          { type: 'repeat', startMeasure: 1, endMeasure: 6, times: 2 },
          { type: 'repeat', startMeasure: 2, endMeasure: 3, times: 2 },
        ],
      }),
    );

    expect(timeline.entries.map((entry) => entry.measureNumber)).toEqual([
      1, 2, 3, 2, 3, 4, 5, 6, 1, 2, 3, 2, 3, 4, 5, 6,
    ]);
    expect(
      timeline.entries.filter((entry) => entry.measureNumber === 2).map((entry) => entry.pass),
    ).toEqual([1, 2, 3, 4]);
  });

  it('performs D.C. al Fine exactly once', () => {
    const timeline = expandTimeline(
      tempoMap({
        totalMeasures: 8,
        sections: [section(1, 8)],
        jumps: [{ type: 'dc', atMeasure: 8, alFine: 4 }],
      }),
    );

    expect(timeline.entries.map((entry) => entry.measureNumber)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 1, 2, 3, 4,
    ]);
  });

  it('performs D.S. al Coda and skips to the coda target', () => {
    const timeline = expandTimeline(
      tempoMap({
        totalMeasures: 8,
        sections: [section(1, 8)],
        jumps: [
          { type: 'ds', atMeasure: 8, segnoMeasure: 3, alCoda: true },
          { type: 'coda', toCodaMeasure: 5, codaMeasure: 7 },
        ],
      }),
    );

    expect(timeline.entries.map((entry) => entry.measureNumber)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 3, 4, 5, 7, 8,
    ]);
  });

  it('enforces the expansion guard before a repeat can exhaust memory', () => {
    const map = tempoMap({
      totalMeasures: 2,
      sections: [section(1, 2)],
      jumps: [{ type: 'repeat', startMeasure: 1, endMeasure: 2, times: 100 }],
    });

    expect(() => expandTimeline(map, { maxEntries: 10 })).toThrow(TimelineExpansionError);
  });
});

describe('timeline navigation helpers', () => {
  it('locates measure and click boundaries with binary search semantics', () => {
    const timeline = expandTimeline(
      tempoMap({
        totalMeasures: 2,
        sections: [section(1, 2, { bpm: 60, subdivision: 2 })],
      }),
    );

    expect(locate(timeline, -5)).toEqual({ entryIndex: 0, beatIndex: 0 });
    expect(locate(timeline, 0.5)).toEqual({ entryIndex: 0, beatIndex: 1 });
    expect(locate(timeline, 4)).toEqual({ entryIndex: 1, beatIndex: 0 });
    expect(locate(timeline, timeline.totalDurationSec)).toEqual({ entryIndex: 1, beatIndex: 7 });
  });

  it('matches a linear reference locator over dense boundary samples', () => {
    const timeline = expandTimeline(
      tempoMap({
        totalMeasures: 20,
        sections: [section(1, 20, { bpm: 137, subdivision: 4 })],
      }),
    );

    for (let elapsedSec = 0; elapsedSec <= timeline.totalDurationSec; elapsedSec += 0.03125) {
      const entryIndex = Math.max(
        0,
        timeline.entries.findLastIndex((entry) => entry.startTimeSec <= elapsedSec),
      );
      const entry = timeline.entries[entryIndex]!;
      const beatIndex = Math.max(
        0,
        entry.beats.findLastIndex((beat) => beat.timeSec <= elapsedSec),
      );
      expect(locate(timeline, elapsedSec)).toEqual({ entryIndex, beatIndex });
    }
  });

  it('seeks repeated measures by pass and defaults to the first visit', () => {
    const timeline = expandTimeline(
      tempoMap({ jumps: [{ type: 'repeat', startMeasure: 2, endMeasure: 3, times: 2 }] }),
    );

    expect(seekPoint(timeline, 2)).toBeCloseTo(2, 12);
    expect(seekPoint(timeline, 2, 2)).toBeCloseTo(6, 12);
    expect(() => seekPoint(timeline, 2, 3)).toThrow(RangeError);
  });

  it('builds two full count-in measures at the anchor section tempo', () => {
    const map = tempoMap({
      totalMeasures: 2,
      sections: [section(1, 1, { id: 'slow', bpm: 60 }), section(2, 2, { id: 'fast', bpm: 120 })],
      countIn: { measures: 2, useSectionMeter: true },
    });
    const timeline = expandTimeline(map);
    const anchor = seekPoint(timeline, 2);
    const countIn = buildCountIn(map, anchor);

    expect(anchor).toBeCloseTo(4, 12);
    expect(countIn).toHaveLength(8);
    expect(countIn[0]?.timeSec).toBeCloseTo(0, 12);
    expect(countIn[7]?.timeSec).toBeCloseTo(3.5, 12);
    expect(countIn.map((beat) => beat.accent)).toEqual([2, 1, 1, 1, 2, 1, 1, 1]);
    expect(() => buildCountIn(map, 1)).toThrow(RangeError);
  });

  it('counts compound meter in dotted-quarter beats, not denominator units', () => {
    const map = tempoMap({
      totalMeasures: 1,
      sections: [
        section(1, 1, {
          bpm: 120,
          timeSignature: { num: 6, denom: 8 },
          beatUnit: 'dottedQuarter',
          accentPattern: [2, 0],
        }),
      ],
      countIn: { measures: 2, useSectionMeter: true },
    });

    const countIn = buildCountIn(map, 0);
    expect(countIn).toHaveLength(4);
    expect(countIn.map(({ accent }) => accent)).toEqual([2, 1, 2, 1]);
    expect(countIn.map((beat) => beat.timeSec)).toEqual([-2, -1.5, -1, -0.5]);
  });
});

describe('playability before storage', () => {
  it('counts subdivision clicks even without a practice loop', () => {
    const map = tempoMap({
      totalMeasures: 20000,
      sections: [section(1, 20000, { subdivision: 4 })],
    });
    expect(() => assertPlayableTempoMap(map)).toThrow('클릭이 250,000회를 넘습니다.');
    expect(() => expandTimeline(map)).toThrow('클릭이 250,000회를 넘습니다.');
  });
  it('accepts exactly 250,000 clicks including a pickup and rejects even one extra cue', () => {
    // 15,625 bars × 16 pulses − 4 skipped pickup pulses + 4 entry cues.
    const map = tempoMap({
      totalMeasures: 15_625,
      sections: [section(1, 15_625, { subdivision: 4 })],
      anacrusis: { beats: 3 },
    });
    expect(() => assertPlayableTempoMap(map)).not.toThrow();
    const withReentry = {
      ...map,
      measureExpressions: [{ measure: 1, breath: { durationSec: 1, countIn: true } }],
    };
    expect(() => assertPlayableTempoMap(withReentry)).toThrow('클릭이 250,000회를 넘습니다.');
    // A held beat removes three subdivisions. The four new reentry cues
    // leave exactly one pulse over the limit.
    const oneOver = {
      ...withReentry,
      measureExpressions: [
        ...withReentry.measureExpressions,
        { measure: 2, fermata: { extraBeats: 1 } },
      ],
    };
    expect(() => assertPlayableTempoMap(oneOver)).toThrow('클릭이 250,000회를 넘습니다.');
  });

  it('accepts a repeat reaching exactly 100,000 visits and blocks one more visit', () => {
    const map = tempoMap({
      totalMeasures: 50_000,
      sections: [section(1, 50_000, { timeSignature: { num: 1, denom: 4 } })],
      jumps: [{ type: 'repeat', startMeasure: 1, endMeasure: 50_000, times: 2 }],
    });
    expect(() => assertPlayableTempoMap(map)).not.toThrow();
    expect(() =>
      assertPlayableTempoMap({
        ...map,
        totalMeasures: 50_001,
        sections: [{ ...map.sections[0]!, endMeasure: 50_001 }],
      }),
    ).toThrow('연주할 마디가 100,000개를 넘습니다.');
  });

  it('bounds traversals that emit almost no measures because of endings', () => {
    const map = tempoMap({
      totalMeasures: 4,
      jumps: [1, 2, 3, 4].map((endMeasure) => ({
        type: 'repeat' as const,
        startMeasure: 1,
        endMeasure,
        times: 100,
        endings: [{ measures: [1, endMeasure] as [number, number], forPass: [100] }],
      })),
    });
    expect(() => assertPlayableTempoMap(map)).toThrow(/100만/);
  });
  it('refuses an unreachable Fine and To Coda after the return to Segno', () => {
    const ds = { type: 'ds' as const, atMeasure: 4, segnoMeasure: 3 };
    expect(() => expandTimeline(tempoMap({ jumps: [{ ...ds, alFine: 2 }] }))).toThrow(
      /2마디의 Fine/,
    );
    expect(() =>
      expandTimeline(
        tempoMap({
          jumps: [
            { ...ds, alCoda: true },
            { type: 'coda', toCodaMeasure: 2, codaMeasure: 4 },
          ],
        }),
      ),
    ).toThrow(/2마디의 To Coda/);
    expect(() => expandTimeline(tempoMap({ jumps: [ds, { type: 'dc', atMeasure: 4 }] }))).toThrow(
      /같은 마디/,
    );
    expect(() =>
      expandTimeline(
        tempoMap({
          jumps: [
            { ...ds, alFine: 3, alCoda: true },
            { type: 'coda', toCodaMeasure: 3, codaMeasure: 4 },
          ],
        }),
      ),
    ).toThrow(/하나만/);
  });
  it('retains playback of wider historical values but verifies the editing limits', () => {
    const map = tempoMap({
      sections: [section(1, 4, { bpm: 401, timeSignature: { num: 33, denom: 4 } })],
      jumps: [{ type: 'repeat', startMeasure: 1, endMeasure: 2, times: 9 }],
    });
    expect(() => assertPlayableTempoMap(map)).not.toThrow();
    expect(validateEditableTempoMap(map).issues.map((item) => item.path)).toEqual([
      'sections[0].bpm',
      'sections[0].timeSignature.num',
      'jumps[0].times',
    ]);
  });
});
