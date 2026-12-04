import { type TempoMap } from '@feelmyrythm/core';
import { describe, expect, it } from 'vitest';
import { parseMusicXmlAccompaniment } from './musicxml-accompaniment';
import { findOmrMeasureIssues } from './omr-notation';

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
        [{ scoreMeasure: 2, canonical: 4, written: 0, reason: 'empty', basis: 'map', expected: 4 }],
      ],
    ]);
    expect(findOmrMeasureIssues(parsed, -2, map).get('p')?.[0]).toEqual({
      scoreMeasure: 2,
      written: 0,
      reason: 'empty',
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
  it('skips explicitly notated multiple rests and detects a missing part in timewise scores', () => {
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
    expect([...findOmrMeasureIssues(parts(xml), 0)]).toEqual([
      ['a', [{ scoreMeasure: 3, canonical: 3, reason: 'empty', written: 0 }]],
    ]);
  });
});
