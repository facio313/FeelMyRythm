import { expandTimeline, type TempoMap } from '@feelmyrythm/core';
import { describe, expect, it } from 'vitest';
import { parseMusicXmlAccompaniment } from './musicxml-accompaniment';
import { buildAccompanimentTones } from './scoreAccompaniment';

const map: TempoMap = {
  id: 'study',
  revision: 1,
  repertoireItemId: 'local',
  totalMeasures: 2,
  sections: [
    {
      id: 'a',
      startMeasure: 1,
      endMeasure: 2,
      timeSignature: { num: 4, denom: 4 },
      bpm: 120,
      beatUnit: 'quarter',
    },
  ],
  jumps: [],
  countIn: { measures: 1, useSectionMeter: true },
};

function tiedPart() {
  return parseMusicXmlAccompaniment(`<score-partwise><part-list><score-part id="p"><part-name>Piano</part-name></score-part></part-list>
    <part id="p"><measure number="1"><attributes><divisions>1</divisions></attributes>
    <note><rest/><duration>3</duration></note><note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/></note>
    </measure><measure number="2"><note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><tie type="stop"/></note></measure></part></score-partwise>`)
    .parts;
}

describe('score accompaniment on the click timeline', () => {
  it('keeps pitched and percussion ties separate even at the same MIDI, staff, voice and time', () => {
    const part = tiedPart()[0]!;
    const measures = part.measures.map((measure) => ({
      ...measure,
      notes: measure.notes.flatMap((note) => [
        { ...note, midi: 36, velocity: 45, percussion: true as const },
        { ...note, midi: 36, velocity: 90 },
      ]),
    }));
    const tones = buildAccompanimentTones(map, expandTimeline(map), {
      parts: [{ ...part, measures }],
      measureNumberOffset: 0,
    });
    expect(tones).toEqual([
      { timeSec: 1.5, durationSec: 1.5, midi: 36, velocity: 45, percussion: true },
      { timeSec: 1.5, durationSec: 1.5, midi: 36, velocity: 90 },
    ]);
  });

  it('keeps ties of an octave-doubled chord independent where their sounding pitches meet', () => {
    const G2 = '<pitch><step>G</step><octave>2</octave></pitch>';
    const G3 = '<pitch><step>G</step><octave>3</octave></pitch>';
    const xml =
      '<score-partwise><part id="P"><measure><attributes><divisions>1</divisions>' +
      '<transpose><chromatic>0</chromatic><double/></transpose></attributes>' +
      '<note><rest/><duration>3</duration></note>' +
      '<note>' +
      G2 +
      '<duration>1</duration><tie type="start"/></note>' +
      '<note><chord/>' +
      G3 +
      '<duration>1</duration><tie type="start"/></note></measure><measure>' +
      '<note>' +
      G2 +
      '<duration>2</duration><tie type="stop"/></note>' +
      '<note><chord/>' +
      G3 +
      '<duration>1</duration><tie type="stop"/></note></measure></part></score-partwise>';
    const { parts } = parseMusicXmlAccompaniment(xml);
    const tones = buildAccompanimentTones(map, expandTimeline(map), {
      parts,
      measureNumberOffset: 0,
    });
    expect(tones.map((t) => [t.midi, t.durationSec])).toEqual([
      [43, 1.5],
      [31, 1.5],
      [55, 1],
      [43, 1],
    ]);
  });

  it('ties across adjacent written bars on each repeat and follows the beat through a fermata', () => {
    const practice: TempoMap = {
      ...map,
      jumps: [{ type: 'repeat', startMeasure: 1, endMeasure: 2, times: 2 }],
      measureExpressions: [{ measure: 1, fermata: { beat: 4, extraBeats: 1 } }],
    };
    const tones = buildAccompanimentTones(practice, expandTimeline(practice), {
      parts: tiedPart(),
      measureNumberOffset: 0,
    });
    expect(tones).toEqual([
      { timeSec: 1.5, durationSec: 2, midi: 60 },
      { timeSec: 6, durationSec: 2, midi: 60 },
    ]);
  });
  it('rearticulates after silence and reentry count-in', () => {
    const practice: TempoMap = {
      ...map,
      measureExpressions: [{ measure: 1, breath: { durationSec: 0.75, countIn: true } }],
    };
    const tones = buildAccompanimentTones(practice, expandTimeline(practice), {
      parts: tiedPart(),
      measureNumberOffset: 0,
    });
    expect(tones).toEqual([
      { timeSec: 1.5, durationSec: 0.5, midi: 60 },
      { timeSec: 4.75, durationSec: 1, midi: 60 },
    ]);
  });
  it('follows the written-to-canonical offset and the integral of the tempo ramp', () => {
    const practice: TempoMap = {
      ...map,
      sections: [
        { ...map.sections[0]!, tempoChange: { type: 'accel', targetBpm: 240 }, subdivision: 4 },
      ],
    };
    const timeline = expandTimeline(practice);
    const tones = buildAccompanimentTones(practice, timeline, {
      parts: tiedPart(),
      measureNumberOffset: 1,
    });
    expect(tones).toHaveLength(1);
    expect(tones[0]!.timeSec).toBeCloseTo(timeline.entries[1]!.beats[12]!.timeSec, 10);
    expect(tones[0]!.timeSec + tones[0]!.durationSec).toBeCloseTo(timeline.totalDurationSec, 10);
  });
  it('validates only visits still to be performed, including later repeats of the same bar', () => {
    const practice: TempoMap = {
      ...map,
      sections: [{ ...map.sections[0]!, timeSignature: { num: 3, denom: 4 } }],
      jumps: [{ type: 'repeat', startMeasure: 1, endMeasure: 2, times: 2 }],
    };
    const timeline = expandTimeline(practice);
    const notes = { parts: tiedPart(), measureNumberOffset: 0 };
    expect(() =>
      buildAccompanimentTones(practice, timeline, notes, timeline.entries[1]!.startTimeSec),
    ).toThrow('1마디');
    const anchor = timeline.entries[3]!.startTimeSec;
    expect(buildAccompanimentTones(practice, timeline, notes, anchor)).toEqual([
      { timeSec: anchor, durationSec: 1, midi: 60 },
    ]);
  });
  it('uses the approved note release for sounding time while preserving voice and chord positions', () => {
    const xml = `<score-partwise><part id="p"><measure number="1"><attributes><divisions>2</divisions></attributes>
      <note release="-1"><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration></note>
      <note><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration></note>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration></note></measure></part></score-partwise>`;
    const notes = (trim: boolean) =>
      parseMusicXmlAccompaniment(xml, { useOmrReleases: trim }).parts[0]!.measures[0]!.notes.map(
        (note) => [note.onsetQuarters, note.durationQuarters],
      );
    expect(notes(false)).toEqual([
      [0, 1],
      [0, 1],
      [1, 1],
    ]);
    expect(notes(true)).toEqual([
      [0, 0.5],
      [0, 1],
      [1, 1],
    ]);
  });
  it('reports a note that does not fit a changed meter before playback', () => {
    const practice: TempoMap = {
      ...map,
      sections: [{ ...map.sections[0]!, timeSignature: { num: 3, denom: 4 } }],
    };
    expect(() =>
      buildAccompanimentTones(practice, expandTimeline(practice), {
        parts: tiedPart(),
        measureNumberOffset: 0,
      }),
    ).toThrow('1마디');
  });
});
