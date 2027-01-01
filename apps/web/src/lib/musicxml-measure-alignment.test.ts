import { describe, expect, it } from 'vitest';
import { parseMusicXmlAccompaniment } from './musicxml-accompaniment';
import { children, parseScoreDocument } from './musicxml-elements';
import { alignPartwiseMeasures } from './musicxml-measure-alignment';
import { musicXmlToTempoMap } from './musicxml-tempo';

const divisions = '<attributes><divisions>1</divisions></attributes>';
const note = (pitch: string) =>
  `<note><pitch><step>${pitch}</step><octave>4</octave></pitch><duration>1</duration></note>`;
const bar = (number: string, body = '') => `<measure number="${number}">${body}</measure>`;

function score(...rows: string[]) {
  const definitions = rows.map(
    (_, i) => `<score-part id="P${i}"><part-name>Part ${i + 1}</part-name></score-part>`,
  );
  const parts = rows.map((row, i) => `<part id="P${i}">${row}</part>`);
  return `<score-partwise><part-list>${definitions.join('')}</part-list>${parts.join('')}</score-partwise>`;
}

describe('MusicXML written measure alignment', () => {
  it.each([0, 1, 2])('does not erase a timewise measure with no parts at index %i', (index) => {
    const normal = '<measure><part id="A"><sound tempo="90"/></part></measure>';
    const bars = [normal, normal, normal];
    bars[index] = '<measure/>';
    const xml = '<score-timewise>' + bars.join('') + '</score-timewise>';
    expect(() => musicXmlToTempoMap(xml)).toThrow(`${index + 1}마디에 파트 정보`);
    expect(() => parseMusicXmlAccompaniment(xml)).toThrow(`${index + 1}마디에 파트 정보`);
  });

  it.each([1, 2, 3])('identifies just the missing timewise part at position %i', (index) => {
    const list = '<part-list><score-part id="A"/><score-part id="B"/></part-list>';
    const bars = [1, 2, 3].map((n) =>
      bar(
        String(n),
        '<part id="A"/>' + (n === index ? '' : '<part id="B">' + divisions + note('C') + '</part>'),
      ),
    );
    const xml = '<score-timewise>' + list + bars.join('') + '</score-timewise>';
    const warnings: string[] = [];
    expect(musicXmlToTempoMap(xml, 'Study', (m) => warnings.push(m)).totalMeasures).toBe(3);
    const { parts, warnings: playbackWarnings } = parseMusicXmlAccompaniment(xml);
    const expected = 'B 파트의 누락 마디 1개(순서 ' + index + '마디)';
    expect(warnings.join(' ')).toContain(expected);
    expect(playbackWarnings.join(' ')).toContain(expected);
    expect(parts[1]?.measures.map((m) => m.notes.length)).toEqual(
      [1, 2, 3].map((n) => Number(index !== n)),
    );
  });

  it('reports inconsistent equal-length labels without shifting the later entrance', () => {
    const xml = score(
      bar('1', divisions + note('C')) + bar('3'),
      bar('1', divisions) + bar('2', note('D')),
    );
    const { parts, warnings } = parseMusicXmlAccompaniment(xml);
    expect(warnings.join(' ')).toContain('순서 2마디');
    expect(parts[1]?.measures.map((m) => m.notes.map((n) => n.midi))).toEqual([[], [62]]);
  });

  it('keeps the first part’s directions and uses the complete part only in its missing bar', () => {
    const a = bar('A', divisions + '<sound tempo="100"/>' + note('C'));
    const b = bar(
      'B',
      '<attributes><time><beats>3</beats><beat-type>4</beat-type></time></attributes><sound tempo="130"/>' +
        note('F'),
    );
    const c = bar('C', note('D'));
    const xml = score(a + c, bar('A', divisions + '<sound tempo="60"/>' + note('E')) + b + c);
    const warnings: string[] = [];
    const tempo = musicXmlToTempoMap(xml, 'Study', (message) => warnings.push(message));
    expect(tempo.totalMeasures).toBe(3);
    expect(tempo.sections.map((s) => [s.startMeasure, s.bpm, s.timeSignature.num])).toEqual([
      [1, 100, 4],
      [2, 130, 3],
    ]);
    const { parts } = parseMusicXmlAccompaniment(xml);
    expect(parts.map((p) => p.measures.map((m) => m.notes.map((n) => n.midi)))).toEqual([
      [[60], [], [62]],
      [[64], [65], [62]],
    ]);
    expect(warnings.join(' ')).toContain('Part 1 파트의 누락 마디 1개(B)');
  });

  it('ignores a completely empty part and preserves leading and trailing silence with textual labels', () => {
    const xml = score(
      '',
      bar('II-a', divisions + note('E')),
      bar('I') + bar('II-a', divisions + note('D')) + bar('III'),
    );
    const { parts, warnings } = parseMusicXmlAccompaniment(xml);
    expect(parts.map((p) => [p.id, p.measures.map((m) => m.notes.length)])).toEqual([
      ['P1', [0, 1, 0]],
      ['P2', [0, 1, 0]],
    ]);
    expect(musicXmlToTempoMap(xml).totalMeasures).toBe(3);
    expect(warnings.join(' ')).toContain('마디가 없는 파트');
  });

  it.each([
    [bar('2') + bar('1'), bar('1') + bar('2') + bar('3')],
    [bar('1') + bar('3'), bar('1') + bar('1') + bar('3')],
    [bar('1') + bar('4'), bar('1') + bar('2') + bar('3')],
    [bar('1'), bar('1') + bar('2') + bar('3'), bar('1') + bar('3') + bar('2')],
    [bar(''), bar('1') + bar('2')],
  ])('keeps ambiguous labels untouched', (...rows) => {
    const root = parseScoreDocument(score(...rows));
    const before = root.outerHTML;
    const warnings: string[] = [];
    expect(alignPartwiseMeasures(root, (m) => warnings.push(m)).size).toBe(0);
    expect(root.outerHTML).toBe(before);
    expect(warnings.join(' ')).toContain('누락 위치를 확인할 수 없습니다');
  });

  it('checks projected part-measure slots before creating any missing elements', () => {
    const full = Array.from({ length: 501 }, (_, i) => bar(String(i))).join('');
    const root = parseScoreDocument(score(full, ...Array<string>(63).fill(bar('1'))));
    const warnings: string[] = [];
    expect(alignPartwiseMeasures(root, (m) => warnings.push(m)).size).toBe(0);
    expect([...children(root, 'part')].at(-1)?.childElementCount).toBe(1);
    expect(warnings.join(' ')).toContain('마디 수 제한');
  });
});
