import { type TempoMap } from '@feelmyrythm/core';
import { describe, expect, it } from 'vitest';
import { parseMusicXmlAccompaniment } from './musicxml-accompaniment';
import { findOmrMeasureIssues, omrPartCoverage } from './omr-notation';

const divisions = '<attributes><divisions>1</divisions></attributes>';
const rest = (length: number, full = false) =>
  '<note><rest' + (full ? ' measure="yes"' : '') + '/><duration>' + length + '</duration></note>';
const note = (length: number) =>
  '<note><pitch><step>C</step><octave>4</octave></pitch><duration>' + length + '</duration></note>';
const bar = (id: string, body: string) => '<measure number="' + id + '">' + body + '</measure>';
const row = (id: string, body: string) => '<part id="' + id + '">' + body + '</part>';
const parts = (xml: string) => parseMusicXmlAccompaniment(xml, { reviewNotation: true }).parts;
const map: TempoMap = {
  id: 'OMR-review',
  revision: 1,
  repertoireItemId: 'r',
  totalMeasures: 5,
  sections: [
    {
      id: 'one',
      startMeasure: 1,
      endMeasure: 5,
      timeSignature: { num: 4, denom: 4 },
      beatUnit: 'quarter',
      bpm: 100,
    },
  ],
  jumps: [],
  countIn: { measures: 1, useSectionMeter: true },
  anacrusis: { beats: 1 },
};

describe('OMR notation review', () => {
  it('keeps an ordinary rest without a known meter as evidence, checks the mapped pickup and separates empty from normal full rests or complete parallel parts', () => {
    const bars = [
      bar('A', divisions + note(1)),
      bar('B', rest(2)),
      bar('C', rest(1, true)),
      bar('D', ''),
      bar('E', note(5)),
    ];
    const healthy = [1, 4, 4, 4, 4]
      .map((length, i) => bar('ABCDE'[i]!, (i === 0 ? divisions : '') + note(length)))
      .join('');
    const xml =
      '<score-partwise>' + row('p', bars.join('')) + row('q', healthy) + '</score-partwise>';
    const parsed = parts(xml);
    expect(parsed.map((p) => p.measures.map((m) => m.notes))).toEqual(
      parseMusicXmlAccompaniment(xml).parts.map((p) => p.measures.map((m) => m.notes)),
    );
    expect([...findOmrMeasureIssues(parsed, 0)]).toEqual([
      [
        'p',
        [
          { scoreMeasure: 2, canonical: 2, written: 2, reason: 'restsOnly' },
          { scoreMeasure: 4, canonical: 4, written: 0, reason: 'empty' },
        ],
      ],
    ]);
    expect([...findOmrMeasureIssues(parsed, 0, map)]).toEqual([
      [
        'p',
        [
          { scoreMeasure: 2, canonical: 2, written: 2, expected: 4, basis: 'map', reason: 'short' },
          { scoreMeasure: 4, canonical: 4, written: 0, expected: 4, basis: 'map', reason: 'empty' },
          { scoreMeasure: 5, canonical: 5, written: 5, expected: 4, basis: 'map', reason: 'long' },
        ],
      ],
    ]);
  });
  it('aligns sparse labels before applying the saved score offset, without highlighting the other part or an out-of-range timeline bar', () => {
    const complete = ['X', 'Y', 'Z']
      .map((s, i) => bar(s, (i === 0 ? divisions : '') + note(4)))
      .join('');
    const xml =
      '<score-partwise>' +
      row('p', bar('X', divisions + note(4)) + bar('Z', note(4))) +
      row('q', complete) +
      '</score-partwise>';
    const parsed = parts(xml);
    expect([...findOmrMeasureIssues(parsed, 2, map)]).toEqual([
      [
        'p',
        [
          {
            scoreMeasure: 2,
            canonical: 4,
            written: 0,
            reason: 'alignmentGap',
            basis: 'map',
            expected: 4,
          },
        ],
      ],
    ]);
    expect(findOmrMeasureIssues(parsed, -2, map).get('p')?.[0]).toEqual({
      scoreMeasure: 2,
      written: 0,
      reason: 'alignmentGap',
    });
  });
  it('uses explicit inherited additive meter, not the displayed measure number, document cursor sum, implicit pickup, cues, grace or unmapped percussion silence', () => {
    const meter =
      '<attributes><time><beats>3+3</beats><beat-type>8</beat-type></time></attributes>';
    const cue =
      '<note><cue/><pitch><step>C</step><octave>4</octave></pitch><duration>3</duration></note>';
    const unmapped = '<note><unpitched/><duration>3</duration></note>';
    const grace = '<note><grace/><pitch><step>C</step><octave>4</octave></pitch></note>';
    const xml =
      '<score-partwise>' +
      row(
        'p',
        '<measure number="0" implicit="yes">' +
          divisions +
          meter +
          note(1) +
          '</measure>' +
          bar('9', note(3) + '<backup><duration>3</duration></backup>' + cue) +
          bar('10', unmapped) +
          bar('11', grace) +
          bar('12', rest(2)) +
          bar('13', rest(3)),
      ) +
      '</score-partwise>';
    expect(findOmrMeasureIssues(parts(xml), 0).get('p')).toEqual([
      { scoreMeasure: 5, canonical: 5, written: 2, reason: 'short', basis: 'xml', expected: 3 },
    ]);
  });
  it('counts an explicit multiple rest through its entire span in a timewise part, then ends its coverage', () => {
    const xml =
      '<score-timewise><part-list><score-part id="a"/><score-part id="b"/></part-list>' +
      bar(
        'a',
        row(
          'a',
          divisions +
            '<attributes><measure-style><multiple-rest>2</multiple-rest></measure-style></attributes>' +
            rest(4, true),
        ) + row('b', divisions + note(4)),
      ) +
      bar('b', row('b', note(4))) +
      bar('c', row('b', note(4))) +
      '</score-timewise>';
    const result = parts(xml);
    expect([...findOmrMeasureIssues(result, 0)]).toEqual([]);
    expect(omrPartCoverage(result[0]!, 0, 3)).toEqual({
      source: { first: 1, last: 2 },
      practice: {
        total: 3,
        overlap: { first: 1, last: 2 },
        uncovered: [{ first: 3, last: 3 }],
        outsideMap: [],
      },
    });
    expect(omrPartCoverage(result[1]!, 0, 3).practice?.uncovered).toEqual([]);
  });
});

it('keeps real empty measures and full rests inside a sparse part even at the edges and applies the score offset once', () => {
  const short = row('p', bar('B', divisions) + bar('D', rest(4, true)));
  const complete = row(
    'q',
    ['A', 'B', 'C', 'D', 'E']
      .map((id, i) => bar(id, (i === 0 ? divisions : '') + note(4)))
      .join(''),
  );
  const xml = '<score-partwise>' + short + complete + '</score-partwise>';
  const [p, q] = parts(xml);
  expect(p!.measures.map((m) => !!m.notation?.alignmentGap)).toEqual([
    true,
    false,
    true,
    false,
    true,
  ]);
  expect(
    parseMusicXmlAccompaniment(xml).parts[0]!.measures.every((m) => m.notation === undefined),
  ).toBe(true);
  expect(p!.measures.map((m) => m.notes)).toEqual(
    parseMusicXmlAccompaniment(xml).parts[0]!.measures.map((m) => m.notes),
  );
  expect(
    findOmrMeasureIssues([p!], 1)
      .get('p')
      ?.map((i) => i.scoreMeasure),
  ).toEqual([2, 3]);
  expect(omrPartCoverage(p!, 1, 7)).toEqual({
    source: { first: 2, last: 4 },
    practice: {
      total: 7,
      overlap: { first: 3, last: 5 },
      uncovered: [
        { first: 1, last: 2 },
        { first: 6, last: 7 },
      ],
      outsideMap: [],
    },
  });
  expect(omrPartCoverage(q!, 0, 5).practice?.uncovered).toEqual([]);
  expect(omrPartCoverage(p!, 1)).toEqual({ source: { first: 2, last: 4 } });
  expect(omrPartCoverage(q!, -2, 2).practice).toEqual({
    total: 2,
    overlap: { first: 1, last: 2 },
    uncovered: [],
    outsideMap: [
      { first: 1, last: 2 },
      { first: 5, last: 5 },
    ],
  });
  for (const offset of [-20, 20]) {
    expect(omrPartCoverage(p!, offset, 10000).practice?.uncovered).toEqual(
      offset === -20
        ? [{ first: 1, last: 10000 }]
        : [
            { first: 1, last: 21 },
            { first: 25, last: 10000 },
          ],
    );
    expect(omrPartCoverage(p!, offset, 2).practice).toEqual({
      total: 2,
      overlap: undefined,
      uncovered: [{ first: 1, last: 2 }],
      outsideMap: [{ first: 2, last: 4 }],
    });
  }
});
it('includes the physical pickup once and makes a declared timewise part with no source bars explicit', () => {
  const xml =
    '<score-timewise><part-list><score-part id="a"/><score-part id="b"/></part-list>' +
    '<measure number="0" implicit="yes">' +
    row('a', divisions + note(1)) +
    '</measure>' +
    bar('1', row('a', rest(4, true))) +
    '</score-timewise>';
  const [a, b] = parts(xml);
  expect(omrPartCoverage(a!, 0, map.totalMeasures).practice?.uncovered).toEqual([
    { first: 3, last: 5 },
  ]);
  expect(findOmrMeasureIssues([a!], 0, map).size).toBe(0);
  expect(omrPartCoverage(b!, 0, 5)).toEqual({
    source: undefined,
    practice: { total: 5, overlap: undefined, uncovered: [{ first: 1, last: 5 }], outsideMap: [] },
  });
});
