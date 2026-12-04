import {
  alignPartwiseMeasures,
  maxMusicXmlParts,
  maxMusicXmlMeasureSlots,
} from './musicxml-measure-alignment';
import { children, childText, firstChild, parseScoreDocument } from './musicxml-elements';
import { readReviewMeter, type MeasureNotation } from './omr-notation';
import { drumKey, omitChangingDrums, readDrumKit, type DrumKit } from './musicxml-percussion';

export interface MusicXmlNote {
  /** Sounding MIDI pitch after transposition, or a zero-based GM drum key. */
  midi: number;
  percussion?: true;
  /** A separately tied second octave from a transpose/double marking. */
  octaveDouble?: true;
  /** MusicXML note-on dynamics, expressed as MIDI velocity. */
  velocity?: number;
  /** Quarter notes from the actual beginning of this visit to the written measure. */
  onsetQuarters: number;
  durationQuarters: number;
  voice: string;
  staff: string;
  tieStart: boolean;
  tieStop: boolean;
}
export interface MusicXmlMeasure {
  notation?: MeasureNotation;
  notes: MusicXmlNote[];
  /** Maximum extent of written notes, rests and forwards (no full-bar padding). */
  durationQuarters: number;
}
export interface MusicXmlPart {
  id: string;
  name: string;
  measures: MusicXmlMeasure[];
  hasUnmappedPercussion?: true;
}
export interface MusicXmlAccompaniment {
  parts: MusicXmlPart[];
  warnings: string[];
}

const maxXmlCharacters = 8 * 1024 * 1024;
const maxMarkupTokens = 400_000;
const maxNotes = 100_000;
const maxMeasureQuarters = 1024;
const epsilon = 1e-9;
const semitones = new Map(Object.entries({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }));

interface PartState {
  divisions: number | undefined;
  transpositions: Map<string, { offset: number; doubling: number }>;
  kit: DrumKit;
  reviewMeter?: number | undefined;
  multiRestRemaining?: number;
  hasUnmappedPercussion?: true;
  velocity?: number;
}

function numeric(text: string | undefined): number {
  return text && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) ? Number(text) : NaN;
}

interface TransposeChange {
  onset: number;
  staff: string;
  offset: number;
  doubling: number;
}

function collectTranspositions(attributes: Element, onset: number, changes: TransposeChange[]) {
  for (const transpose of children(attributes, 'transpose')) {
    const offset =
      numeric(childText(transpose, 'chromatic')) +
      12 * numeric(childText(transpose, 'octave-change') ?? '0');
    if (!Number.isFinite(offset)) throw new Error('MusicXML 조옮김 값을 확인해 주세요.');
    const double = firstChild(transpose, 'double');
    const doubling = double ? (double.getAttribute('above') === 'yes' ? 12 : -12) : 0;
    changes.push({ onset, staff: transpose.getAttribute('number') ?? '', offset, doubling });
  }
}

function writtenSoundOf(
  note: Element,
  state: PartState,
  warnings: Set<string>,
): Pick<MusicXmlNote, 'midi' | 'percussion'> | undefined {
  if (firstChild(note, 'rest')) return undefined;
  if (firstChild(note, 'cue')) {
    warnings.add('다른 파트의 진입을 알려 주는 큐 음표는 반주에서 생략합니다.');
    return undefined;
  }
  if (firstChild(note, 'unpitched')) {
    const key = drumKey(note, state.kit);
    if (key !== undefined) return { midi: key, percussion: true };
    state.hasUnmappedPercussion = true;
    warnings.add('악기와 지원 MIDI 음색을 연결할 수 없는 타악기 타격은 생략합니다.');
    return undefined;
  }
  const pitch = firstChild(note, 'pitch');
  if (!pitch) return undefined;
  const step = semitones.get(childText(pitch, 'step') ?? '');
  const octave = numeric(childText(pitch, 'octave'));
  const alter = numeric(childText(pitch, 'alter') ?? '0');
  const midi = (octave + 1) * 12 + (step ?? NaN) + alter;
  if (!Number.isInteger(octave) || !Number.isFinite(midi)) {
    warnings.add('반음보다 작은 음정이나 지원 음역 밖의 음은 반주에서 생략합니다.');
    return undefined;
  }
  return { midi };
}

/** Walk MusicXML's single document cursor, including writes by parallel voices. */
export function scanMeasureRhythm(
  measure: Element,
  state: { divisions: number | undefined },
  onEvent?: (element: Element, onset: number, duration: number) => void,
): number {
  let cursor = 0;
  let furthest = 0;
  let chordBase: { onset: number; duration: number } | undefined;
  for (const event of children(measure)) {
    const kind = event.localName;
    if (kind === 'attributes') {
      const divisions = childText(event, 'divisions');
      if (divisions !== undefined) {
        const value = numeric(divisions);
        if (!Number.isFinite(value) || value <= 0)
          throw new Error('MusicXML divisions 값을 확인해 주세요.');
        state.divisions = value;
      }
      onEvent?.(event, cursor, 0);
      continue;
    }
    if (kind === 'sound' || kind === 'direction') {
      onEvent?.(event, cursor, 0);
      continue;
    }
    if (kind !== 'note' && kind !== 'forward' && kind !== 'backup') continue;
    if (kind === 'note' && firstChild(event, 'grace')) {
      chordBase = undefined;
      onEvent?.(event, cursor, 0);
      continue;
    }
    const duration = numeric(childText(event, 'duration')) / (state.divisions ?? NaN);
    if (!Number.isFinite(duration) || duration <= 0 || duration > maxMeasureQuarters) {
      throw new Error('악보의 divisions와 음표·쉼표 길이를 확인해 주세요.');
    }
    if (kind === 'backup' || kind === 'forward') {
      cursor += kind === 'backup' ? -duration : duration;
      if (cursor < -epsilon) throw new Error('성부의 시작이 마디 경계보다 앞섭니다.');
      cursor = Math.max(0, cursor);
      chordBase = undefined;
    } else if (firstChild(event, 'chord')) {
      if (!chordBase || duration > chordBase.duration + epsilon) {
        throw new Error('화음의 기준 음과 길이를 확인해 주세요.');
      }
      onEvent?.(event, chordBase.onset, duration);
    } else {
      chordBase = { onset: cursor, duration };
      onEvent?.(event, cursor, duration);
      cursor += duration;
    }
    furthest = Math.max(furthest, cursor);
    if (furthest > maxMeasureQuarters)
      throw new Error('한 마디의 길이가 반주 지원 범위를 초과했습니다.');
  }
  return furthest;
}

interface DynamicChange {
  onset: number;
  velocity: number;
}

function readVelocity(node: Element, warnings: Set<string>): number | undefined {
  const text = node.getAttribute('dynamics');
  if (text === null) return undefined;
  const percent = numeric(text.trim());
  if (!Number.isFinite(percent) || percent < 0) {
    warnings.add('수치로 읽을 수 없는 강약은 건너뜁니다.');
    return undefined;
  }
  // MusicXML defines 100 percent as MIDI forte (90), not maximum velocity.
  return Math.min(127, Math.round(percent * 0.9));
}

function collectDynamics(
  event: Element,
  cursor: number,
  state: PartState,
  changes: DynamicChange[],
  warnings: Set<string>,
) {
  const directionOffset = event.localName === 'direction' ? firstChild(event, 'offset') : undefined;
  const sounds = event.localName === 'sound' ? [event] : children(event, 'sound');
  for (const sound of sounds) {
    const velocity = readVelocity(sound, warnings);
    if (velocity === undefined) continue;
    if (sound.hasAttribute('time-only')) {
      warnings.add('특정 반복 회차에만 지정된 강약은 건너뜁니다.');
      continue;
    }
    const offset =
      firstChild(sound, 'offset') ??
      (directionOffset?.getAttribute('sound') === 'yes' ? directionOffset : undefined);
    const displacement = offset ? numeric(offset.textContent?.trim()) : 0;
    const onset = displacement === 0 ? cursor : cursor + displacement / (state.divisions ?? NaN);
    if (!Number.isFinite(onset) || onset < -epsilon || onset > maxMeasureQuarters) {
      warnings.add('위치를 확인할 수 없는 강약 지시는 건너뜁니다.');
      continue;
    }
    changes.push({ onset: Math.max(0, onset), velocity });
  }
}

interface ParseBudget {
  measureCount: number;
  noteCount: number;
}

function soundingNotes(
  written: MusicXmlNote[],
  changes: TransposeChange[],
  state: PartState,
  budget: ParseBudget,
  warnings: Set<string>,
): MusicXmlNote[] {
  changes.sort((a, b) => a.onset - b.onset);
  let next = 0;
  function advanceTo(onset: number) {
    while (next < changes.length && changes[next]!.onset <= onset + epsilon) {
      const change = changes[next++]!;
      // An unnumbered directive replaces the transposition of every staff.
      if (!change.staff) state.transpositions.clear();
      state.transpositions.set(change.staff, change);
    }
  }

  const result: MusicXmlNote[] = [];
  for (const note of written) {
    advanceTo(note.onsetQuarters);
    if (note.percussion) {
      result.push(note);
      continue;
    }
    const change = state.transpositions.get(note.staff) ?? state.transpositions.get('');
    const midi = note.midi + (change?.offset ?? 0);
    for (const octave of change?.doubling ? [0, change.doubling] : [0]) {
      const sounding = midi + octave;
      if (!Number.isInteger(sounding) || sounding < 0 || sounding > 127) {
        warnings.add('반음보다 작은 음정이나 지원 음역 밖의 음은 반주에서 생략합니다.');
        continue;
      }
      if (octave && ++budget.noteCount > maxNotes)
        throw new Error('반주로 읽을 수 있는 전체 음표 수를 초과했습니다.');
      if (octave) result.push({ ...note, midi: sounding, octaveDouble: true });
      else {
        note.midi = sounding;
        result.push(note);
      }
    }
  }
  // Changes during a final rest or at the barline also apply in the next measure.
  advanceTo(Infinity);
  return result;
}

function parseMeasure(
  measure: Element | undefined,
  state: PartState,
  budget: ParseBudget,
  warnings: Set<string>,
  useOmrReleases: boolean,
  reviewNotation: boolean,
  implicit: boolean,
  alignmentGap = false,
): MusicXmlMeasure {
  if (++budget.measureCount > maxMusicXmlMeasureSlots)
    throw new Error('반주로 읽을 수 있는 전체 마디 수를 초과했습니다.');
  const notes: MusicXmlNote[] = [];
  let multipleRest = (state.multiRestRemaining ?? 0) > 0;
  if (multipleRest) state.multiRestRemaining = (state.multiRestRemaining ?? 1) - 1;
  if (!measure) {
    const result: MusicXmlMeasure = { notes, durationQuarters: 0 };
    if (reviewNotation)
      result.notation = multipleRest ? { kind: 'fullRest' } : { kind: 'empty', alignmentGap: true };
    return result;
  }
  let hasNote = false;
  let hasRest = false;
  let hasFullRest = false;
  let meterUncertain = implicit;
  omitChangingDrums(measure, state.kit);
  const changes: DynamicChange[] = [];
  const transpositions: TransposeChange[] = [];
  const furthest = scanMeasureRhythm(measure, state, (event, onset, duration) => {
    if (event.localName === 'sound' || event.localName === 'direction') {
      collectDynamics(event, onset, state, changes, warnings);
      return;
    }
    if (event.localName === 'attributes') {
      collectTranspositions(event, onset, transpositions);
      if (reviewNotation) {
        if (firstChild(event, 'time')) {
          state.reviewMeter = readReviewMeter(event);
          if (onset > epsilon) meterUncertain = true;
        }
        for (const style of children(event, 'measure-style')) {
          const span = numeric(childText(style, 'multiple-rest'));
          if (Number.isInteger(span) && span > 0 && !style.hasAttribute('number')) {
            multipleRest = true;
            state.multiRestRemaining = span - 1;
          }
        }
      }
      return;
    }
    if (++budget.noteCount > maxNotes)
      throw new Error('반주로 읽을 수 있는 전체 음표 수를 초과했습니다.');
    if (reviewNotation) {
      const rest = firstChild(event, 'rest');
      if (!rest) hasNote = true;
      else if (rest.getAttribute('measure') === 'yes') hasFullRest = true;
      else hasRest = true;
    }
    if (duration === 0) {
      warnings.add('길이가 지정되지 않은 꾸밈음은 반주에서 생략합니다.');
      return;
    }
    const voice = childText(event, 'voice') ?? '1';
    const staff = childText(event, 'staff') ?? '1';
    const sound = writtenSoundOf(event, state, warnings);
    if (!sound) return;
    let tieStart = false;
    let tieStop = false;
    for (const tie of children(event, 'tie')) {
      if (tie.hasAttribute('time-only')) {
        warnings.add('특정 반복 회차에만 적용되는 붙임줄은 음을 나누어 재생합니다.');
        continue;
      }
      if (tie.getAttribute('type') === 'start') tieStart = true;
      if (tie.getAttribute('type') === 'stop') tieStop = true;
    }
    let soundingDuration = duration;
    if (useOmrReleases && event.hasAttribute('release')) {
      const release = numeric(event.getAttribute('release') ?? undefined);
      soundingDuration += release / (state.divisions ?? NaN);
      if (tieStart || !Number.isFinite(soundingDuration) || soundingDuration <= 0)
        throw new Error('인식 반주의 음 종료 시점과 붙임줄을 확인해 주세요.');
    }
    const velocity = readVelocity(event, warnings);
    notes.push({
      ...sound,
      ...(velocity === undefined ? {} : { velocity }),
      onsetQuarters: onset,
      durationQuarters: soundingDuration,
      voice,
      staff,
      tieStart,
      tieStop,
    });
  });
  // Voice 2 may appear last in the XML even when its first note starts at time zero.
  notes.sort((a, b) => a.onsetQuarters - b.onsetQuarters);
  changes.sort((a, b) => a.onset - b.onset);
  let changeIndex = 0;
  // Apply in musical time. A second voice can be written after a later direction in the XML.
  for (const note of notes) {
    while (
      changeIndex < changes.length &&
      changes[changeIndex]!.onset <= note.onsetQuarters + epsilon
    ) {
      state.velocity = changes[changeIndex++]!.velocity;
    }
    if (note.velocity === undefined && state.velocity !== undefined) note.velocity = state.velocity;
  }
  // A mark during a final rest or at the bar line persists into the next measure.
  for (; changeIndex < changes.length; changeIndex++) {
    const change = changes[changeIndex]!;
    if (change.onset <= furthest + epsilon) state.velocity = change.velocity;
    else warnings.add('마디 밖에 놓인 강약 지시는 건너뜁니다.');
  }
  const result: MusicXmlMeasure = {
    notes: soundingNotes(notes, transpositions, state, budget, warnings),
    durationQuarters: furthest,
  };
  if (reviewNotation) {
    result.notation = {
      ...(alignmentGap && !multipleRest ? { alignmentGap: true } : {}),
      kind: hasNote
        ? 'notes'
        : hasFullRest || multipleRest
          ? 'fullRest'
          : hasRest
            ? 'rests'
            : 'empty',
      ...(!meterUncertain && state.reviewMeter !== undefined
        ? { meterQuarters: state.reviewMeter }
        : {}),
    };
  }
  return result;
}

function partId(element: Element): string {
  const id = element.getAttribute('id')?.trim();
  if (!id) throw new Error('파트 식별자가 없는 MusicXML 악보입니다.');
  return id;
}

export function parseAccompanimentDocument(xml: string): Element {
  if (xml.length > maxXmlCharacters)
    throw new Error('MusicXML 반주 분석 크기 제한을 초과했습니다.');
  let tokens = 0;
  for (let at = xml.indexOf('<'); at !== -1; at = xml.indexOf('<', at + 1)) {
    if (++tokens > maxMarkupTokens)
      throw new Error('MusicXML 반주 분석 복잡도 제한을 초과했습니다.');
  }
  return parseScoreDocument(xml);
}

/** readMusicXml normalizes MXL to the same score string used for uncompressed input. */
export function parseMusicXmlAccompaniment(
  xml: string,
  {
    useOmrReleases = false,
    reviewNotation = false,
  }: { useOmrReleases?: boolean; reviewNotation?: boolean } = {},
): MusicXmlAccompaniment {
  const root = parseAccompanimentDocument(xml);
  const warnings = new Set<string>();
  const alignedGaps = alignPartwiseMeasures(root, (message) => warnings.add(message));
  const parts = new Map<string, MusicXmlPart>();
  const states = new Map<string, PartState>();
  const budget = { measureCount: 0, noteCount: 0 };
  const list = firstChild(root, 'part-list');
  function addPart(id: string, name: string, declaration?: Element) {
    if (parts.has(id)) throw new Error('MusicXML 파트 식별자가 중복되었습니다.');
    if (parts.size >= maxMusicXmlParts)
      throw new Error('반주로 읽을 수 있는 파트 수를 초과했습니다.');
    parts.set(id, { id, name, measures: [] });
    states.set(id, {
      divisions: undefined,
      transpositions: new Map(),
      kit: readDrumKit(declaration),
    });
  }
  if (list) {
    for (const entry of children(list, 'score-part')) {
      const id = partId(entry);
      addPart(id, childText(entry, 'part-name') || id, entry);
    }
  }
  if (root.localName === 'score-timewise') {
    if (!parts.size) throw new Error('마디별 MusicXML에 파트 목록이 필요합니다.');
    for (const measure of children(root, 'measure')) {
      const atMeasure = new Map<string, Element>();
      for (const content of children(measure, 'part')) {
        const id = partId(content);
        if (!parts.has(id) || atMeasure.has(id))
          throw new Error('마디 안의 파트 식별자를 확인해 주세요.');
        atMeasure.set(id, content);
      }
      for (const part of parts.values()) {
        const content = atMeasure.get(part.id);
        if (!content) warnings.add('일부 마디에 없는 파트는 해당 마디에서 쉽니다.');
        part.measures.push(
          parseMeasure(
            content,
            states.get(part.id)!,
            budget,
            warnings,
            useOmrReleases,
            reviewNotation,
            measure.getAttribute('implicit') === 'yes',
          ),
        );
      }
    }
  } else {
    const seen = new Set<string>();
    let expectedMeasures: number | undefined;
    for (const content of children(root, 'part')) {
      const id = partId(content);
      if (seen.has(id)) throw new Error('MusicXML 파트 식별자가 중복되었습니다.');
      seen.add(id);
      if (!parts.has(id)) addPart(id, id);
      const part = parts.get(id)!;
      for (const measure of children(content, 'measure')) {
        part.measures.push(
          parseMeasure(
            measure,
            states.get(id)!,
            budget,
            warnings,
            useOmrReleases,
            reviewNotation,
            measure.getAttribute('implicit') === 'yes',
            reviewNotation && alignedGaps.has(measure),
          ),
        );
      }
      expectedMeasures ??= part.measures.length;
      if (part.measures.length !== expectedMeasures) {
        warnings.add('첫 파트와 마디 수가 다른 파트는 위치를 맞출 수 없어 반주에서 제외했습니다.');
        parts.delete(id);
      }
    }
    for (const id of parts.keys()) {
      if (!seen.has(id)) {
        warnings.add('악보 내용이 없는 파트는 반주에서 제외했습니다.');
        parts.delete(id);
      }
    }
  }
  if (!budget.measureCount) throw new Error('MusicXML 반주에서 마디를 찾지 못했습니다.');
  for (const part of parts.values()) {
    if (states.get(part.id)?.hasUnmappedPercussion) part.hasUnmappedPercussion = true;
  }
  return { parts: [...parts.values()], warnings: [...warnings] };
}
