import {
  parseAccompanimentDocument,
  scanMeasureRhythm,
  readTranspositions,
  collectTranspositions,
  type TransposeChange,
} from './musicxml-accompaniment';
import { childText, children, firstChild } from './musicxml-elements';
import {
  alignPartwiseMeasures,
  maxMusicXmlMeasureSlots,
  maxMusicXmlParts,
} from './musicxml-measure-alignment';

interface WrittenPitch {
  step: string;
  alter: number;
  octave: number;
}
interface ReviewNote extends WrittenPitch {
  id: number;
  voice: string;
  staff: string;
  onsetQuarters: number;
  editable: boolean;
  transpose?: { offset: number; doubling: number };
}
interface Bar {
  index: number;
  number: string;
}
interface IndexedBar extends Bar {
  sourceIndex: number;
  notes: ReviewNote[];
}
export interface OmrPitchEditor {
  parts: { id: string; name: string }[];
  measures(partId: string): Bar[];
  notes(partId: string, index: number): ReviewNote[];
  correct(partId: string, index: number, id: number, replacement: WrittenPitch): Blob;
}

const maxBytes = 8 * 1024 * 1024;
const semitones: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function midi(pitch: WrittenPitch) {
  return (pitch.octave + 1) * 12 + semitones[pitch.step]! + pitch.alter;
}
function supported(pitch: WrittenPitch) {
  return (
    /^[A-G]$/.test(pitch.step) &&
    Number.isInteger(pitch.alter) &&
    Math.abs(pitch.alter) <= 2 &&
    Number.isInteger(pitch.octave) &&
    pitch.octave >= 0 &&
    pitch.octave <= 9 &&
    midi(pitch) >= 0 &&
    midi(pitch) <= 127
  );
}

export function pitchIssue(pitch: WrittenPitch, note: ReviewNote) {
  if (!supported(pitch))
    return '기보음이 지원하는 음역을 벗어났습니다. MIDI 0~127에 맞게 음이름이나 옥타브를 바꿔 주세요.';
  const { offset, doubling } = note.transpose ?? { offset: 0, doubling: 0 };
  const sounding = midi(pitch) + offset;
  if (
    !Number.isInteger(sounding) ||
    Math.min(sounding, sounding + doubling) < 0 ||
    Math.max(sounding, sounding + doubling) > 127
  )
    return '악기의 조옮김을 적용하면 실음이 지원하는 MIDI 0~127을 벗어납니다.';
}

function indexScore(xml: string) {
  const root = parseAccompanimentDocument(xml);
  const timewise = root.localName === 'score-timewise';
  const names = new Map<string, string>();
  const list = firstChild(root, 'part-list');
  for (const part of list ? children(list, 'score-part') : []) {
    const id = part.getAttribute('id');
    if (!id || names.has(id)) throw new Error('악보의 파트 식별자를 확인해 주세요.');
    names.set(id, childText(part, 'part-name') || id);
  }
  const parts = new Map<
    string,
    {
      name: string;
      bars: Map<number, IndexedBar>;
      divisions: number | undefined;
      transpositions: Map<string, { offset: number; doubling: number }>;
    }
  >();
  let noteCount = 0;
  let barCount = 0;
  function readBar(
    part: Element,
    measure: Element,
    content: Element,
    index: number,
    sourceIndex: number,
  ) {
    const id = part.getAttribute('id');
    if (!id) throw new Error('악보의 파트 식별자를 확인해 주세요.');
    const partState = parts.get(id) ?? {
      name: names.get(id) ?? id,
      bars: new Map<number, IndexedBar>(),
      transpositions: new Map<string, { offset: number; doubling: number }>(),
      divisions: undefined,
    };
    if (partState.bars.has(index))
      throw new Error('같은 마디에 파트가 중복되어 음을 구분할 수 없습니다.');
    parts.set(id, partState);
    if (parts.size > maxMusicXmlParts || ++barCount > maxMusicXmlMeasureSlots)
      throw new Error('앱에서 교정할 수 있는 파트·마디 수를 초과했습니다.');
    const notes: ReviewNote[] = [];
    const changes: TransposeChange[] = [];
    let ordinal = 0;
    scanMeasureRhythm(content, partState, (event, onsetQuarters, duration) => {
      if (event.localName === 'attributes') collectTranspositions(event, onsetQuarters, changes);
      if (event.localName !== 'note') return;
      const id = ordinal++;
      if (++noteCount > 100_000) throw new Error('앱에서 교정할 수 있는 음표 수를 초과했습니다.');
      const pitch = firstChild(event, 'pitch');
      if (!pitch || firstChild(event, 'unpitched') || firstChild(event, 'rest')) return;
      const written = {
        step: childText(pitch, 'step') ?? '',
        alter: Number(childText(pitch, 'alter') ?? '0'),
        octave: Number(childText(pitch, 'octave') ?? NaN),
      };
      const tied =
        firstChild(event, 'tie') ||
        Array.from(children(event, 'notations')).some((n) => firstChild(n, 'tied'));
      notes.push({
        ...written,
        id,
        voice: childText(event, 'voice') ?? '1',
        staff: childText(event, 'staff') ?? '1',
        onsetQuarters,
        editable:
          supported(written) &&
          duration > 0 &&
          !tied &&
          !firstChild(event, 'cue') &&
          !firstChild(event, 'grace'),
      });
    });
    const transpose = readTranspositions(changes, partState.transpositions);
    for (const note of [...notes].sort((a, b) => a.onsetQuarters - b.onsetQuarters)) {
      const change = transpose(note.onsetQuarters, note.staff);
      if (change) note.transpose = { offset: change.offset, doubling: change.doubling };
    }
    transpose(Infinity, '');
    partState.bars.set(index, {
      index,
      number: measure.getAttribute('number') ?? '',
      sourceIndex,
      notes,
    });
  }
  if (timewise) {
    let index = 0;
    for (const measure of children(root, 'measure')) {
      index++;
      for (const part of children(measure, 'part')) readBar(part, measure, part, index, index - 1);
    }
  } else {
    const positions = new Map<Element, number>();
    for (const part of children(root, 'part')) {
      let index = 0;
      for (const bar of children(part, 'measure')) positions.set(bar, index++);
    }
    // Alignment can insert placeholders and omit empty parts. Keep their changes out of the copy.
    const gaps = alignPartwiseMeasures(root, () => {});
    const seen = new Set<string | null>();
    let width = 0;
    for (const part of children(root, 'part')) {
      const id = part.getAttribute('id');
      if (seen.has(id)) throw new Error('악보의 파트 식별자가 중복되었습니다.');
      seen.add(id);
      const bars = Array.from(children(part, 'measure'));
      if (!bars.length) continue;
      if (!width) width = bars.length;
      if (bars.length !== width) continue; // The accompaniment parser also omits unaligned parts.
      for (const [i, bar] of bars.entries()) {
        if (!gaps.has(bar)) readBar(part, bar, bar, i + 1, positions.get(bar)!);
      }
    }
  }
  return parts;
}

function correctedCopy(
  xml: string,
  partId: string,
  bar: IndexedBar,
  note: ReviewNote,
  pitch: WrittenPitch,
): Blob {
  const sameSpelling =
    note.step === pitch.step && note.octave === pitch.octave && note.alter === pitch.alter;
  if (!note.editable || pitchIssue(pitch, note) || sameSpelling)
    throw new Error('교정할 음과 다른 유효한 기보 음높이를 선택하세요.');
  // Parse the original again to leave the source and every other preview immutable.
  const root = parseAccompanimentDocument(xml);
  const partOf = (node?: Element) =>
    node && Array.from(children(node, 'part')).find((p) => p.getAttribute('id') === partId);
  const barOf = (node?: Element) => node && Array.from(children(node, 'measure'))[bar.sourceIndex];
  const content = root.localName === 'score-partwise' ? barOf(partOf(root)) : partOf(barOf(root));
  const target = content && Array.from(children(content, 'note'))[note.id];
  const written = target && firstChild(target, 'pitch');
  const step = written && firstChild(written, 'step');
  const octave = written && firstChild(written, 'octave');
  if (!target || !written || !step || !octave)
    throw new Error('원본에서 해당 음을 찾을 수 없습니다.');
  step.textContent = pitch.step;
  octave.textContent = String(pitch.octave);
  const alter = firstChild(written, 'alter');
  if (pitch.alter === 0) alter?.remove();
  else {
    const value =
      alter ??
      written.ownerDocument.createElementNS(
        written.namespaceURI,
        written.prefix ? written.prefix + ':alter' : 'alter',
      );
    value.textContent = String(pitch.alter);
    if (!alter) written.insertBefore(value, octave);
  }
  // The old printed accidental may now contradict the corrected pitch. Let the engraver respell it.
  if (pitch.alter !== note.alter) firstChild(target, 'accidental')?.remove();
  const copy = new Blob([new XMLSerializer().serializeToString(root)], {
    type: 'application/vnd.recordare.musicxml+xml',
  });
  if (copy.size > maxBytes) throw new Error('교정본이 8 MiB를 초과합니다.');
  return copy;
}

export async function loadOmrPitchEditor(blob: Blob): Promise<OmrPitchEditor> {
  if (blob.size > maxBytes) throw new Error('앱에서 교정할 MusicXML은 8 MiB 이하여야 합니다.');
  const xml = await blob.text();
  const indexed = indexScore(xml);
  return {
    parts: Array.from(indexed, ([id, part]) => ({ id, name: part.name })),
    measures: (id) =>
      Array.from(indexed.get(id)?.bars.values() ?? [], ({ index, number }) => ({ index, number })),
    notes: (id, index) => indexed.get(id)?.bars.get(index)?.notes ?? [],
    correct(partId, index, id, pitch) {
      const bar = indexed.get(partId)?.bars.get(index);
      const note = bar?.notes.find((n) => n.id === id);
      if (!bar || !note) throw new Error('선택한 파트와 마디에서 음을 찾을 수 없습니다.');
      return correctedCopy(xml, partId, bar, note, pitch);
    },
  };
}
