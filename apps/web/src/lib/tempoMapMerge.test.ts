import { describe, expect, it } from 'vitest';
import { expandTimeline, type TempoMap } from '@feelmyrythm/core';
import { splitTempoSection } from './tempoMapEditing';
import { combineTempoChanges, rebaseTempoMapDraft, resolveTempoMaps } from './tempoMapMerge';

function fixture(revision: number, bpm = 100): TempoMap {
  return {
    id: 'map-1',
    repertoireItemId: 'repertoire-1',
    revision,
    totalMeasures: 8,
    sections: [
      {
        id: 'section-1',
        startMeasure: 1,
        endMeasure: 8,
        timeSignature: { num: 4, denom: 4 },
        bpm,
        beatUnit: 'quarter',
        accentPattern: [2, 1, 1, 1],
        subdivision: 1,
      },
    ],
    jumps: [],
    countIn: { measures: 1, useSectionMeter: true },
  };
}

describe('TempoMap revision reconciliation', () => {
  it('keeps the higher revision regardless of cache order', () => {
    expect(resolveTempoMaps(fixture(4), fixture(5)).source).toBe('server');
    expect(resolveTempoMaps(fixture(6), fixture(5)).source).toBe('local');
  });

  it('surfaces divergent contents at an equal revision', () => {
    const result = resolveTempoMaps(fixture(5, 90), fixture(5, 120));
    expect(result.source).toBe('server');
    expect(result.conflict).toBe(true);
    expect(result.map.sections[0]?.bpm).toBe(120);
  });

  it('rebases a local draft without replacing its musical data', () => {
    const latest = { ...fixture(8, 110), id: 'server-map' };
    const rebased = rebaseTempoMapDraft(fixture(5, 132), latest);
    expect(rebased).toMatchObject({ id: 'server-map', revision: 8 });
    expect(rebased.sections[0]?.bpm).toBe(132);
  });

  it('rejects maps from different repertoire items', () => {
    const other = { ...fixture(2), repertoireItemId: 'other' };
    expect(() => resolveTempoMaps(fixture(2), other)).toThrow(/서로 다른/);
  });
});

it('merges disjoint edits and never guesses when both editors changed the same section', () => {
  const base = fixture(1),
    mine = fixture(1, 90),
    theirs = fixture(2);
  theirs.measureExpressions = [{ measure: 7, breath: { durationSec: 1, countIn: false } }];
  expect(combineTempoChanges(base, mine, theirs)).toMatchObject({
    ...mine,
    revision: 2,
    measureExpressions: theirs.measureExpressions,
  });
  expect(combineTempoChanges(base, mine, fixture(2, 130))).toBeUndefined();
});
it.each(['rit', 'accel'] as const)(
  'preserves every %s beat time and tempo through a split',
  (type) => {
    for (const beats of [1, 4]) {
      for (const expression of [undefined, 2, 5, 7]) {
        const map = fixture(1, 120);
        map.sections[0]!.tempoChange = { type, targetBpm: type === 'rit' ? 80 : 160 };
        if (beats === 1) map.anacrusis = { beats };
        if (expression)
          map.measureExpressions = [
            { measure: expression, tempoChange: { type: 'aTempo', targetBpm: 126 } },
          ];
        const before = expandTimeline(map),
          after = expandTimeline(splitTempoSection(map, map.sections[0]!.id, 5, 'new'));
        expect(after.totalDurationSec).toBeCloseTo(before.totalDurationSec, 9);
        before.entries.forEach((entry, index) =>
          entry.beats.forEach((beat, i) => {
            const actual = after.entries[index]!.beats[i]!;
            expect(actual.timeSec).toBeCloseTo(beat.timeSec, 9);
            expect(actual.bpm).toBeCloseTo(beat.bpm!, 9);
          }),
        );
      }
    }
  },
);
it.each([0, 1, 1.5, 9, Number.NaN])(
  'rejects invalid split point %s before a React updater runs',
  (point) => {
    expect(() => splitTempoSection(fixture(1), 'section-1', point, 'new')).toThrow(/정수/);
  },
);
