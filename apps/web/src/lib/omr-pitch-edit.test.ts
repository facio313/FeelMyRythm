import { describe, expect, it } from 'vitest';
import { parseMusicXmlAccompaniment } from './musicxml-accompaniment';
import { loadOmrPitchEditor, pitchIssue } from './omr-pitch-edit';

const divisions = '<attributes><divisions>2</divisions></attributes>';
function note(step: string, extra = '', chord = '', alter = '') {
  return (
    '<note>' +
    chord +
    '<pitch><step>' +
    step +
    '</step>' +
    alter +
    '<octave>5</octave></pitch>' +
    '<duration>2</duration>' +
    extra +
    '</note>'
  );
}
const natural = (step: string) => ({ step, alter: 0, octave: 5 });

describe('single-note pitch correction in an OMR preview', () => {
  it('targets the written chord member in the right voice and preserves timing, lyrics, and transposition', async () => {
    const score =
      '<score-partwise xmlns="urn:musicxml"><part-list><score-part id="C"><part-name>B♭ Clarinet</part-name></score-part></part-list>' +
      '<part id="C"><measure number="0" implicit="yes">' +
      divisions +
      '<attributes><transpose><chromatic>-2</chromatic></transpose></attributes>' +
      note('C') +
      note('E', '<voice>1</voice>', '<chord/>') +
      '<backup><duration>2</duration></backup><forward><duration>1</duration></forward>' +
      note('D', '<voice>2</voice><staff>2</staff><lyric><text>la</text></lyric>') +
      '</measure></part></score-partwise>';
    const blob = new Blob([score]);
    const e = await loadOmrPitchEditor(blob);
    expect(e.parts).toEqual([{ id: 'C', name: 'B♭ Clarinet' }]);
    expect(e.measures('C')).toEqual([{ index: 1, number: '0' }]);
    expect(e.notes('C', 1).map((n) => [n.id, n.step, n.voice, n.staff, n.onsetQuarters])).toEqual([
      [0, 'C', '1', '1', 0],
      [1, 'E', '1', '1', 0],
      [2, 'D', '2', '2', 0.5],
    ]);
    const fixed = await e.correct('C', 1, 2, { step: 'D', alter: -1, octave: 5 }).text();
    expect(fixed).toContain('<step>D</step><alter>-1</alter><octave>5</octave>');
    expect(fixed).toContain('<lyric><text>la</text></lyric>');
    const before = parseMusicXmlAccompaniment(score).parts[0]!.measures[0]!.notes;
    const after = parseMusicXmlAccompaniment(fixed).parts[0]!.measures[0]!.notes;
    expect(after).toEqual([...before.slice(0, 2), { ...before[2], midi: before[2]!.midi - 1 }]);
    expect(await blob.text()).toEqual(score);
    const other = await e.correct('C', 1, 0, natural('F')).text();
    expect(other).not.toContain('<alter>-1</alter>');
  });

  it('can correct the spelling of one note while preserving its sounding pitch', async () => {
    const xml =
      '<score-partwise><part id="P"><measure number="1">' +
      divisions +
      note('C', '<accidental>sharp</accidental>', '', '<alter>1</alter>') +
      '</measure></part></score-partwise>';
    const editor = await loadOmrPitchEditor(new Blob([xml]));
    const copy = await editor.correct('P', 1, 0, { step: 'D', alter: -1, octave: 5 }).text();
    expect(copy).toContain('<step>D</step><alter>-1</alter><octave>5</octave>');
    expect(copy).not.toContain('sharp');
    const audio = (source: string) =>
      parseMusicXmlAccompaniment(source).parts[0]!.measures[0]!.notes;
    expect(audio(copy)).toEqual(audio(xml));
  });

  it('uses the aligned rehearsal ordinal but leaves absent measures and empty parts as written', async () => {
    const first =
      '<part id="P"><measure number="0">' +
      divisions +
      note('D') +
      '</measure><measure number="2">' +
      note('A', '<accidental>sharp</accidental>', '', '<alter>1</alter>') +
      '</measure></part>';
    const reference =
      '<part id="R"><measure number="0">' +
      divisions +
      note('C') +
      '</measure><measure number="1">' +
      note('F') +
      '</measure><measure number="2">' +
      note('G') +
      '</measure></part>';
    const blob = new Blob([
      '<score-partwise>' + first + reference + '<part id="empty"/></score-partwise>',
    ]);
    const e = await loadOmrPitchEditor(blob);
    expect(e.measures('P')).toEqual([
      { index: 1, number: '0' },
      { index: 3, number: '2' },
    ]);
    expect(e.notes('P', 2)).toEqual([]);
    expect(() => e.correct('P', 2, 0, natural('C'))).toThrow();
    const corrected = await e.correct('P', 3, 0, natural('C')).text();
    const root = new DOMParser().parseFromString(corrected, 'application/xml');
    expect(root.querySelectorAll('part[id="P"] measure')).toHaveLength(2);
    expect(root.querySelector('part[id="empty"]')).not.toBeNull();
    expect(root.querySelector('part[id="P"] measure[number="2"] pitch')?.textContent).toBe('C5');
    expect(root.querySelector('part[id="P"] accidental')).toBeNull();
    expect(e.notes('R', 3)[0]?.step).toBe('G');
  });

  it.each([
    {
      transpose: '<chromatic>0</chromatic><octave-change>-1</octave-change>',
      octave: 0,
      invalid: -1,
      expected: [0],
    },
    { transpose: '<chromatic>0</chromatic><double/>', octave: 0, invalid: -1, expected: [12, 0] },
    {
      transpose: '<chromatic>7</chromatic><double above="yes"/>',
      octave: 8,
      invalid: 1,
      expected: [115, 127],
    },
  ])(
    'checks the sounding range after transposition and doubling for $transpose',
    async ({ transpose, octave, invalid, expected }) => {
      const xml =
        '<score-partwise><part id="P"><measure number="1">' +
        divisions +
        '<attributes><transpose>' +
        transpose +
        '</transpose></attributes>' +
        note('F') +
        '</measure></part></score-partwise>';
      const editor = await loadOmrPitchEditor(new Blob([xml]));
      const target = editor.notes('P', 1)[0]!;
      const changed = { step: 'C', octave, alter: 0 };
      expect(pitchIssue({ ...changed, alter: invalid }, target)).toContain('실음');
      expect(() => editor.correct('P', 1, 0, { ...changed, alter: invalid })).toThrow();
      expect(pitchIssue(changed, target)).toBeUndefined();
      const corrected = await editor.correct('P', 1, 0, changed).text();
      expect(
        parseMusicXmlAccompaniment(corrected).parts[0]?.measures[0]?.notes.map((n) => n.midi),
      ).toEqual(expected);
    },
  );

  it('omits rests and unpitched events without shifting indices and protects notated ties, sound ties, and grace notes', async () => {
    const xml =
      '<score-timewise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list>' +
      '<measure number="1"><part id="P">' +
      divisions +
      '<note><rest/><duration>2</duration></note>' +
      '<note><unpitched/><duration>2</duration></note>' +
      note('D', '<notations><tied type="start"/></notations>') +
      note('D', '<tie type="stop"/>') +
      note('C', '', '<grace/>') +
      note('E', '<voice>2</voice>') +
      '</part></measure></score-timewise>';
    const e = await loadOmrPitchEditor(new Blob([xml]));
    expect(e.notes('P', 1).map((x) => [x.id, x.editable])).toEqual([
      [2, false],
      [3, false],
      [4, false],
      [5, true],
    ]);
    for (const id of [0, 1, 2, 3, 4]) expect(() => e.correct('P', 1, id, natural('F'))).toThrow();
    expect(() => e.correct('P', 1, 5, natural('E'))).toThrow();
    expect(() => e.correct('P', 1, 5, { step: 'B', alter: 1, octave: 9 })).toThrow();
    expect(await e.correct('P', 1, 5, natural('F')).text()).toContain(
      '<step>F</step><octave>5</octave></pitch><duration>2</duration><voice>2</voice>',
    );
  });

  it('rejects oversized inputs and unsupported internal entity declarations before editing', async () => {
    await expect(
      loadOmrPitchEditor(new Blob([new Uint8Array(8 * 1024 * 1024 + 1)])),
    ).rejects.toThrow('8 MiB');
    await expect(
      loadOmrPitchEditor(new Blob(['<!DOCTYPE score [<!ENTITY x "test">]><score-partwise/>'])),
    ).rejects.toThrow('DTD');
  });
});
