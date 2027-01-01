import { describe, expect, it } from 'vitest';
import basicDrumKeys from '../../../server/tests/fixtures/musicxml/basic-gm-drum-keys.json';
import { parseMusicXmlAccompaniment } from './musicxml-accompaniment';

const partList =
  '<part-list><score-part id="P1"><part-name>피아노</part-name></score-part></part-list>';
function partwise(measures: string) {
  return '<score-partwise>' + partList + '<part id="P1">' + measures + '</part></score-partwise>';
}
function tone(step: string, duration: number, extra = '', chord = false) {
  return (
    '<note>' +
    (chord ? '<chord/>' : '') +
    '<pitch><step>' +
    step +
    '</step><octave>4</octave></pitch>' +
    '<duration>' +
    duration +
    '</duration>' +
    extra +
    '</note>'
  );
}
const divisions = '<attributes><divisions>4</divisions></attributes>';

describe('MusicXML accompaniment', () => {
  it('keeps onset, independent duration and voice for pickup chords, rests and parallel staves', () => {
    const xml = partwise(
      '<measure number="0" implicit="yes">' +
        divisions +
        tone('C', 4, '<tie type="start"/><voice>RH</voice>') +
        tone('E', 2, '<voice>RH</voice>', true) +
        '<backup><duration>4</duration></backup><forward><duration>1</duration></forward>' +
        tone('G', 2, '<voice>LH</voice><staff>2</staff>') +
        '<note><rest/><duration>1</duration></note></measure>' +
        '<measure number="1">' +
        tone('C', 8, '<tie type="stop"/><voice>RH</voice>') +
        '</measure>',
    );
    const result = parseMusicXmlAccompaniment(xml);
    expect(result.warnings).toEqual([]);
    const [part] = result.parts;
    expect(part).toMatchObject({ id: 'P1', name: '피아노' });
    expect(part!.measures).toEqual([
      {
        durationQuarters: 1,
        notes: [
          {
            onsetQuarters: 0,
            durationQuarters: 1,
            midi: 60,
            voice: 'RH',
            staff: '1',
            tieStart: true,
            tieStop: false,
          },
          {
            onsetQuarters: 0,
            durationQuarters: 0.5,
            midi: 64,
            voice: 'RH',
            staff: '1',
            tieStart: false,
            tieStop: false,
          },
          {
            onsetQuarters: 0.25,
            durationQuarters: 0.5,
            midi: 67,
            voice: 'LH',
            staff: '2',
            tieStart: false,
            tieStop: false,
          },
        ],
      },
      {
        durationQuarters: 2,
        notes: [
          {
            onsetQuarters: 0,
            durationQuarters: 2,
            midi: 60,
            voice: 'RH',
            staff: '1',
            tieStart: false,
            tieStop: true,
          },
        ],
      },
    ]);
  });

  it('keeps transposition by staff until overridden, with chromatic plus octave changes', () => {
    const staffChange =
      '<transpose number="2"><chromatic>-2</chromatic><octave-change>-1</octave-change></transpose>';
    const xml = partwise(
      '<measure>' +
        divisions +
        '<attributes>' +
        staffChange +
        '</attributes>' +
        tone('C', 4) +
        tone('C', 4, '<staff>2</staff>') +
        '</measure>' +
        '<measure>' +
        tone('D', 4, '<staff>2</staff>') +
        '<attributes><transpose><chromatic>0</chromatic></transpose></attributes>' +
        tone('D', 4, '<staff>2</staff>') +
        '</measure>',
    );
    expect(
      parseMusicXmlAccompaniment(xml).parts[0]?.measures.map((m) => m.notes.map((n) => n.midi)),
    ).toEqual([
      [60, 46],
      [48, 62],
    ]);
  });

  it('applies mid-bar instrument changes by score time across backups, including later bars', () => {
    const xml = partwise(
      '<measure>' +
        divisions +
        '<attributes><transpose><chromatic>-2</chromatic></transpose></attributes>' +
        tone('C', 4) +
        '<attributes><transpose><chromatic>-7</chromatic></transpose></attributes>' +
        tone('D', 4) +
        '<backup><duration>8</duration></backup>' +
        tone('G', 4, '<voice>2</voice>') +
        tone('A', 4, '<voice>2</voice>') +
        '</measure><measure>' +
        tone('C', 4) +
        '</measure>',
    );
    const { parts, warnings } = parseMusicXmlAccompaniment(xml);
    expect(warnings).toEqual([]);
    expect(parts[0]!.measures.map((m) => m.notes.map((n) => n.midi))).toEqual([
      [58, 65, 55, 62],
      [53],
    ]);
  });

  it('keeps octave doubling scoped to its staff and independent from clef and concert part display', () => {
    const xml = partwise(
      '<measure>' +
        divisions +
        '<attributes><clef><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef>' +
        '<transpose number="2"><chromatic>0</chromatic><double/></transpose></attributes>' +
        tone('C', 4) +
        tone('G', 4, '<staff>2</staff>') +
        '<attributes><transpose><chromatic>0</chromatic><double above="yes"/></transpose></attributes>' +
        tone('D', 4, '<staff>2</staff>') +
        '<attributes><transpose><chromatic>0</chromatic></transpose></attributes>' +
        '<attributes><for-part><part-transpose><chromatic>-2</chromatic></part-transpose></for-part></attributes>' +
        tone('E', 4) +
        '</measure>',
    ).replace('<part-list>', '<defaults><concert-score/></defaults><part-list>');
    const { parts, warnings } = parseMusicXmlAccompaniment(xml);
    expect(warnings).toEqual([]);
    expect(parts[0]!.measures[0]!.notes.map((n) => [n.onsetQuarters, n.midi])).toEqual([
      [0, 60],
      [1, 67],
      [1, 55],
      [2, 62],
      [2, 74],
      [3, 64],
    ]);
  });

  it('preserves timewise part alignment, including a missing part in the middle', () => {
    const xml =
      '<score-timewise xmlns="http://www.musicxml.org/ns/musicxml">' +
      '<part-list><score-part id="P1"><part-name>Flute</part-name></score-part><score-part id="P2"><part-name>Piano</part-name></score-part></part-list>' +
      '<measure><part id="P1">' +
      divisions +
      tone('C', 4) +
      '</part><part id="P2">' +
      divisions +
      tone('G', 4) +
      '</part></measure>' +
      '<measure><part id="P1">' +
      tone('D', 4) +
      '</part></measure>' +
      '<measure><part id="P2">' +
      tone('G', 4) +
      '</part></measure></score-timewise>';
    const { parts, warnings } = parseMusicXmlAccompaniment(xml);
    expect(parts.map((p) => p.measures.map((m) => m.notes.map((n) => n.midi)))).toEqual([
      [[60], [62], []],
      [[67], [], [67]],
    ]);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('omits grace, cue and unpitched material while preserving following rhythm and deduplicating warnings', () => {
    const xml = partwise(
      '<measure>' +
        divisions +
        '<note><grace/><pitch><step>A</step><octave>4</octave></pitch></note>' +
        '<note><cue/><pitch><step>A</step><octave>4</octave></pitch><duration>2</duration></note>' +
        '<note><unpitched/><duration>2</duration></note>'.repeat(2) +
        tone('F', 1) +
        '</measure>',
    );
    const { parts, warnings } = parseMusicXmlAccompaniment(xml);
    expect(parts[0]?.measures[0]).toMatchObject({
      durationQuarters: 1.75,
      notes: [{ onsetQuarters: 1.5, midi: 65 }],
    });
    expect(warnings.length).toBe(3);
  });

  it('rejects ambiguous timings, unsupported document roots and excessive input', () => {
    for (const measure of [
      '<measure>' + tone('C', 4) + '</measure>',
      '<measure>' + divisions + '<backup><duration>4</duration></backup></measure>',
      '<measure>' + divisions + tone('C', 4, '', true) + '</measure>',
      '<measure>' + divisions + tone('C', -4) + '</measure>',
    ])
      expect(() => parseMusicXmlAccompaniment(partwise(measure))).toThrow();
    expect(() => parseMusicXmlAccompaniment('<opus/>')).toThrow();
    expect(() => parseMusicXmlAccompaniment(partwise('<measure/>'.repeat(40_000)))).toThrow();
    expect(() =>
      parseMusicXmlAccompaniment('<!DOCTYPE score-partwise [ ]>' + partwise('<measure/>')),
    ).toThrow();
  });

  it('accepts the external DOCTYPE used by MusicXML exporters and namespaced parts', () => {
    const xml =
      '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">' +
      partwise('<measure>' + divisions + tone('B', 1) + '</measure>').replace(
        '<score-partwise>',
        '<score-partwise xmlns="https://example.com/musicxml">',
      );
    expect(parseMusicXmlAccompaniment(xml).parts[0]?.measures[0]?.notes[0]?.midi).toBe(71);
  });
});

it('applies dynamics in musical time across voices and bars, preserving a note override of zero', () => {
  const xml = partwise(
    '<measure number="1"><attributes><divisions>2</divisions></attributes>' +
      '<direction><offset sound="yes">2</offset><sound dynamics="50"/></direction>' +
      '<sound dynamics="100"/>' +
      tone('A', 2) +
      tone('B', 2) +
      '<backup><duration>4</duration></backup>' +
      tone('C', 2) +
      tone('D', 2).replace('<note>', '<note dynamics="0">') +
      '</measure>' +
      '<measure number="2">' +
      tone('G', 2) +
      '</measure>',
  );
  const { parts, warnings } = parseMusicXmlAccompaniment(xml);
  expect(warnings).toEqual([]);
  expect(parts[0]!.measures.flatMap((m) => m.notes.map((n) => [n.midi, n.velocity]))).toEqual([
    [69, 90],
    [60, 90],
    [71, 45],
    [62, 0],
    [67, 45],
  ]);
});

it('honors audio offsets over graphical placement and reports invalid or pass-specific marks', () => {
  const xml = partwise(
    '<measure number="1"><attributes><divisions>2</divisions></attributes>' +
      '<direction><offset>4</offset><sound dynamics="61.11"/></direction>' +
      '<direction><offset sound="yes">4</offset><sound dynamics="88.89"><offset>2</offset></sound></direction>' +
      tone('C', 2) +
      tone('D', 2) +
      '<sound dynamics="999"/>' +
      tone('E', 2) +
      '<sound dynamics="-1"/><sound time-only="2" dynamics="10"/>' +
      tone('F', 2).replace('<note>', '<note dynamics="80">') +
      '</measure><measure number="2">' +
      tone('G', 2) +
      '</measure>',
  );
  const { parts, warnings } = parseMusicXmlAccompaniment(xml);
  expect(parts[0]!.measures.flatMap((m) => m.notes.map((n) => n.velocity))).toEqual([
    55, 80, 127, 72, 127,
  ]);
  expect(warnings).toHaveLength(2);
});

describe('General MIDI percussion', () => {
  const declaration = (id: string) =>
    `<score-instrument id="${id}"><instrument-name>Kit</instrument-name></score-instrument>`;
  const mapping = (id: string, key: number, options = '') =>
    `<midi-instrument id="${id}">${options}<midi-unpitched>${key + 1}</midi-unpitched></midi-instrument>`;
  const hit = (id?: string, extra = '', dynamics = '') =>
    `<note ${dynamics}>${extra}<unpitched><display-step>C</display-step><display-octave>5</display-octave></unpitched><duration>1</duration>${id === undefined ? '' : `<instrument id="${id}"/>`}</note>`;
  const part = (header: string, measures: string) =>
    `<score-partwise><part-list><score-part id="P1"><part-name>Kit</part-name>${header}</score-part></part-list><part id="P1">${measures}</part></score-partwise>`;
  const bar = (notes: string) =>
    `<measure><attributes><divisions>1</divisions></attributes>${notes}</measure>`;

  it('accepts the same zero-based kit keys as the server for every MusicXML value 1 to 128', () => {
    const accepted: number[] = [];
    for (let key = 0; key < 128; key++) {
      const xml = part(declaration('kit') + mapping('kit', key), bar(hit()));
      const note = parseMusicXmlAccompaniment(xml).parts[0]?.measures[0]?.notes[0];
      if (note) {
        expect(note.percussion).toBe(true);
        accepted.push(note.midi);
      }
    }
    expect(accepted).toEqual(basicDrumKeys);
  });

  it('resolves same-line hits by instrument, preserves chord, velocity and onset, and leaves pitched notes transposed', () => {
    const setup =
      declaration('kick') + declaration('hat') + mapping('kick', 36) + mapping('hat', 42);
    const notes =
      '<attributes><transpose><chromatic>2</chromatic></transpose></attributes><sound dynamics="50"/>' +
      hit('kick') +
      hit('hat', '<chord/>', 'dynamics="100"') +
      hit() +
      tone('C', 1);
    const parsed = parseMusicXmlAccompaniment(part(setup, bar(notes)));
    expect(parsed.parts[0]?.hasUnmappedPercussion).toBe(true);
    expect(
      parsed.parts[0]?.measures[0]?.notes.map((n) => [
        n.midi,
        n.percussion,
        n.velocity,
        n.onsetQuarters,
      ]),
    ).toEqual([
      [36, true, 45, 0],
      [42, true, 90, 0],
      [62, undefined, 45, 2],
    ]);
    expect(parsed.warnings).toHaveLength(1);
  });

  it('keeps unmapped and empty parts distinct and rejects ambiguous or nonstandard mapping', () => {
    const basic = declaration('a') + mapping('a', 38);
    for (const [setup, sound] of [
      [basic + mapping('a', 42), hit('a')],
      [declaration('a') + basic, hit('a')],
      [basic, hit('missing')],
      [basic, hit('a', '<instrument id="a"/>')],
      [basic + declaration('b'), hit()],
      [declaration('a') + mapping('a', 38, '<midi-channel>1</midi-channel>'), hit()],
      [declaration('a') + mapping('a', 38, '<midi-program>2</midi-program>'), hit()],
      [declaration('a') + mapping('a', 38, '<midi-bank>128</midi-bank>'), hit()],
      [
        declaration('a') +
          '<midi-instrument id="a"><midi-unpitched>39.0</midi-unpitched></midi-instrument>',
        hit(),
      ],
    ] as const) {
      const result = parseMusicXmlAccompaniment(part(setup, bar(sound)));
      expect(result.parts[0]?.measures[0]?.notes).toEqual([]);
      expect(result.parts[0]?.hasUnmappedPercussion).toBe(true);
    }
    expect(
      parseMusicXmlAccompaniment(part(basic, bar('<note><rest/><duration>1</duration></note>')))
        .parts[0]?.hasUnmappedPercussion,
    ).toBeUndefined();
  });

  it('preserves hits preceding an unsupported timewise kit change and other instruments', () => {
    const setup = declaration('a') + declaration('b') + mapping('a', 38) + mapping('b', 42);
    const xml =
      '<score-timewise xmlns="urn:score"><part-list><score-part id="P1"><part-name>kit</part-name>' +
      setup +
      '</score-part></part-list>' +
      '<measure><part id="P1"><attributes><divisions>1</divisions></attributes>' +
      hit('a') +
      '</part></measure>' +
      '<measure><part id="P1">' +
      hit('a') +
      '<direction><sound><midi-instrument id="a"><midi-bank>9</midi-bank></midi-instrument></sound></direction>' +
      hit('b') +
      '</part></measure>' +
      '<measure><part id="P1">' +
      hit('a') +
      '</part></measure></score-timewise>';
    expect(
      parseMusicXmlAccompaniment(xml).parts[0]?.measures.map((m) => m.notes.map((n) => n.midi)),
    ).toEqual([[38], [38, 42], []]);
    const warning = parseMusicXmlAccompaniment(xml).warnings.join(' ');
    expect(warning).toContain('Kit (a) · 2마디');
    expect(warning).toContain('4분음표 1개 뒤');
  });

  it('preserves a repeated declaration, changes supported keys and resumes after a later matching bank', () => {
    const xml = part(
      declaration('a') + mapping('a', 38),
      bar(
        hit('a') +
          '<sound>' +
          mapping('a', 38) +
          '</sound>' +
          hit('a') +
          '<sound>' +
          mapping('a', 42) +
          '</sound>' +
          hit('a'),
      ) +
        bar('<sound>' + mapping('a', 42, '<midi-bank>9</midi-bank>') + '</sound>' + hit('a')) +
        bar('<sound>' + mapping('a', 38, '<midi-bank>1</midi-bank>') + '</sound>' + hit('a')),
    );
    const result = parseMusicXmlAccompaniment(xml);
    expect(result.parts[0]?.measures.map((m) => m.notes.map((n) => n.midi))).toEqual([
      [38, 38, 42],
      [],
      [38],
    ]);
    expect(result.warnings.join(' ')).toContain('연주를 재개');
    expect(result.warnings.join(' ')).toContain('Kit (a) · 2마디 시작부터 음색');
    expect(result.warnings.join(' ')).toContain('Kit (a) · 3마디 시작부터 지원 음색');
  });
});
