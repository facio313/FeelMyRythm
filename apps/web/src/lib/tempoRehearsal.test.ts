import { expandTimeline, type TempoMap } from '@feelmyrythm/core';
import { expect, it } from 'vitest';
import { createDefaultTempoMap } from './defaultTempoMap';
import { nextRehearsalChange } from './tempoRehearsal';

function preview(map: TempoMap) {
  const timeline = expandTimeline(map);
  const sections = new Map(map.sections.map((section) => [section.id, section]));
  return (measure: number, pass = 1) =>
    nextRehearsalChange(
      timeline,
      sections,
      timeline.entries.findIndex((entry) => entry.measureNumber === measure && entry.pass === pass),
    );
}

it('previews the repeated bar before a compound-meter change and honors a first-beat marking', () => {
  const map = createDefaultTempoMap();
  const first = map.sections[0]!;
  first.endMeasure = 4;
  map.sections.push({
    ...first,
    id: 'B',
    startMeasure: 5,
    endMeasure: 64,
    timeSignature: { num: 6, denom: 8 },
    beatUnit: 'dottedQuarter',
    accentPattern: [2, 1],
    bpm: 120,
  });
  map.jumps = [{ type: 'repeat', startMeasure: 1, endMeasure: 4, times: 2 }];
  map.measureExpressions = [{ measure: 5, tempoChange: { type: 'aTempo', targetBpm: 80 } }];
  const change = preview(map);
  expect(change(4, 1)).toBe('1마디 뒤 반복·이동 1마디 · 4분음표 100 BPM');
  expect(change(2, 2)).toBe('3마디 뒤 5마디 · 점4분음표 80 BPM');
  expect(change(4, 2)).toBe('1마디 뒤 5마디 · 점4분음표 80 BPM');
  expect(change(5)).toBeUndefined();
});

it('distinguishes skipped endings and D.S. al Coda in performance order', () => {
  const map = createDefaultTempoMap();
  map.jumps = [
    {
      type: 'repeat',
      startMeasure: 1,
      endMeasure: 4,
      times: 2,
      endings: [
        { measures: [3, 3], forPass: [1] },
        { measures: [4, 4], forPass: [2] },
      ],
    },
  ];
  const endings = preview(map);
  expect(endings(2, 1)).toBe('2마디 뒤 반복·이동 1마디 · 4분음표 100 BPM');
  expect(endings(2, 2)).toBe('1마디 뒤 이동 4마디 · 4분음표 100 BPM');
  map.jumps = [
    { type: 'ds', atMeasure: 8, segnoMeasure: 3, alCoda: true },
    { type: 'coda', toCodaMeasure: 5, codaMeasure: 7 },
  ];
  const ds = preview(map);
  expect(ds(8)).toBe('1마디 뒤 반복·이동 3마디 · 4분음표 100 BPM');
  expect(ds(5, 2)).toBe('1마디 뒤 이동 7마디 · 4분음표 100 BPM');
});
