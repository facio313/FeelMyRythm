import { expandTimeline, type TempoMap } from '@feelmyrythm/core';
import { expect, it } from 'vitest';
import { practiceSpeedRatio, scaleScoreTimeline, scaleScoreTones } from './scorePracticeSpeed';

it('stretches authored tempo ramps, meter, repeated holds, long breaths and reentry cues together', () => {
  const map: TempoMap = {
    id: 'practice',
    repertoireItemId: 'piece',
    revision: 7,
    totalMeasures: 3,
    countIn: { measures: 2, useSectionMeter: true },
    jumps: [{ type: 'repeat', startMeasure: 1, endMeasure: 2, times: 2 }],
    sections: [
      {
        id: 'a',
        startMeasure: 1,
        endMeasure: 1,
        timeSignature: { num: 2, denom: 4 },
        beatUnit: 'quarter',
        bpm: 120,
      },
      {
        id: 'b',
        startMeasure: 2,
        endMeasure: 3,
        timeSignature: { num: 3, denom: 4 },
        beatUnit: 'quarter',
        bpm: 90,
      },
    ],
    measureExpressions: [
      {
        measure: 1,
        tempoChange: { type: 'rit', targetBpm: 60 },
        fermata: { beat: 2, extraBeats: 1 },
        breath: { durationSec: 300, countIn: true },
      },
      { measure: 2, tempoChange: { type: 'accel', targetBpm: 135 } },
      { measure: 3, tempoChange: { type: 'aTempo', targetBpm: 120 } },
    ],
  };
  const original = JSON.stringify(map);
  const base = expandTimeline(map);
  const scaled = scaleScoreTimeline(base, 25);
  expect(scaled.tempoMapRevision).toBe(7);
  expect(scaled.totalDurationSec).toBe(base.totalDurationSec * 4);
  expect(scaled.entries.map((entry) => [entry.measureNumber, entry.pass])).toEqual([
    [1, 1],
    [2, 1],
    [1, 2],
    [2, 2],
    [3, 1],
  ]);
  for (const [i, entry] of scaled.entries.entries()) {
    const authored = base.entries[i]!;
    expect(entry.startTimeSec).toBe(authored.startTimeSec * 4);
    for (const [j, beat] of entry.beats.entries()) {
      expect(beat.timeSec).toBe(authored.beats[j]!.timeSec * 4);
      expect(beat.bpm).toBe(authored.beats[j]!.bpm! / 4);
    }
    if (entry.measureNumber === 1) {
      expect(entry.breath!.endTimeSec - entry.breath!.startTimeSec).toBeCloseTo(1200, 10);
      expect(entry.fermata!.endTimeSec).toBe(authored.fermata!.endTimeSec * 4);
      expect(entry.resumeCountIn!.map((x) => x.timeSec)).toEqual(
        authored.resumeCountIn!.map((x) => x.timeSec * 4),
      );
    }
  }
  expect(scaleScoreTimeline(base, 100)).toBe(base);
  expect(scaleScoreTones([{ midi: 69, timeSec: 1.25, durationSec: 0.5 }], 25)).toEqual([
    { midi: 69, timeSec: 5, durationSec: 2 },
  ]);
  expect(JSON.stringify(map)).toBe(original);
});

it.each([0, 24, 101, NaN, 50.5])('rejects unsupported speed %s', (percent) => {
  expect(() => practiceSpeedRatio(percent)).toThrow('25~100%');
});
