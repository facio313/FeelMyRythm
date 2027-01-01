import { alignPartwiseMeasures, reportTimewiseGaps } from './musicxml-measure-alignment';
import {
  noteValueInQuarterNotes,
  type NoteValue,
  type TempoMap,
  type TempoSection,
} from '@feelmyrythm/core';
import { musicXmlJumps } from './musicxml-navigation';
import { scanMeasureRhythm } from './musicxml-accompaniment';
import { children, childText, firstChild, parseScoreDocument } from './musicxml-elements';

const simple: Partial<Record<number, NoteValue>> = {
  1: 'whole',
  2: 'half',
  4: 'quarter',
  8: 'eighth',
  16: 'sixteenth',
  32: 'thirtySecond',
};
const compound: Partial<Record<number, NoteValue>> = {
  2: 'dottedWhole',
  4: 'dottedHalf',
  8: 'dottedQuarter',
  16: 'dottedEighth',
  32: 'dottedSixteenth',
};
const xmlUnits = new Map<string, NoteValue>([
  ['whole', 'whole'],
  ['half', 'half'],
  ['quarter', 'quarter'],
  ['eighth', 'eighth'],
  ['16th', 'sixteenth'],
  ['sixteenth', 'sixteenth'],
  ['32nd', 'thirtySecond'],
  ['thirty-second', 'thirtySecond'],
]);
const dotted: Partial<Record<NoteValue, NoteValue>> = {
  whole: 'dottedWhole',
  half: 'dottedHalf',
  quarter: 'dottedQuarter',
  eighth: 'dottedEighth',
  sixteenth: 'dottedSixteenth',
};
interface Meter {
  num: number;
  denom: number;
  unit: NoteValue;
}
interface Mark {
  quarterBpm: number;
  unit?: NoteValue;
}
const descendant = (element: Element, name: string) =>
  element.getElementsByTagNameNS('*', name).item(0);
const positive = (value: number) => Number.isFinite(value) && value > 0;

function readMeter(measure: Element, previous: Meter, warn: (message: string) => void): Meter {
  const time = descendant(measure, 'time');
  if (!time) return previous;
  const beats = [...children(time, 'beats')];
  const types = [...children(time, 'beat-type')];
  const groups = beats[0]?.textContent?.split('+').map((x) => Number(x.trim())) ?? [];
  const num = groups.reduce((sum, n) => sum + n, 0);
  const denom = Number(types[0]?.textContent?.trim());
  const unit = num >= 6 && num % 3 === 0 ? compound[denom] : simple[denom];
  if (
    beats.length !== 1 ||
    types.length !== 1 ||
    groups.some((n) => !Number.isSafeInteger(n) || n <= 0) ||
    !unit
  ) {
    warn('지원하지 않는 박자표에는 직전 박자를 적용했습니다.');
    return previous;
  }
  if (num > 1024) throw new Error('한 마디의 박자 수가 가져오기 범위를 초과했습니다.');
  if (groups.length > 1) warn('덧셈 박자표를 합계로 표시합니다. 강세는 편집기에서 조정하세요.');
  return { num, denom, unit };
}

function readMetronome(metronome: Element): Mark | undefined {
  const unit = xmlUnits.get(childText(metronome, 'beat-unit')?.toLowerCase() ?? '');
  const perMinute = Number(childText(metronome, 'per-minute'));
  if (!unit || !positive(perMinute)) return;
  const dots = [...children(metronome, 'beat-unit-dot')].length;
  const quarterBpm = perMinute * noteValueInQuarterNotes(unit) * (2 - 2 ** -dots);
  if (!positive(quarterBpm)) return;
  const preferred = dots === 0 ? unit : dots === 1 ? dotted[unit] : undefined;
  return preferred ? { quarterBpm, unit: preferred } : { quarterBpm };
}

function readTempo(measure: Element, warn: (message: string) => void): Mark | undefined {
  // Sound values are always in quarter notes. A visible marking can still choose the click unit.
  const marks: Mark[] = [];
  const seen = new Set<Element>();
  const soundTempo = (sound: Element) => {
    seen.add(sound);
    if (!sound.hasAttribute('tempo')) return [];
    const value = Number(sound.getAttribute('tempo'));
    if (positive(value)) return [value];
    warn('유효하지 않은 재생 속도를 생략했습니다.');
    return [];
  };
  let ramp = false;
  for (const direction of children(measure, 'direction')) {
    const soundMarks = Array.from(direction.getElementsByTagNameNS('*', 'sound')).flatMap(
      soundTempo,
    );
    const written = Array.from(direction.getElementsByTagNameNS('*', 'metronome')).flatMap(
      (item) => {
        const marking = readMetronome(item);
        if (!marking) warn('유효하지 않은 메트로놈 표시를 생략했습니다.');
        else if (!marking.unit) warn('겹점음표 표시는 4분음표 속도로 환산했습니다.');
        return marking ? [marking] : [];
      },
    );
    const offset = childText(direction, 'offset');
    if (offset !== undefined) {
      if (!Number.isFinite(Number(offset))) warn('확인할 수 없는 지시 위치를 생략했습니다.');
      else if (Math.abs(Number(offset)) > 1e-9)
        warn('마디 안의 템포·이동 지시를 마디 경계에서 적용했습니다.');
    }
    ramp ||= Array.from(direction.getElementsByTagNameNS('*', 'words')).some((item) =>
      /rit|rall|accel/i.test(item.textContent ?? ''),
    );
    if (soundMarks.length > 1 || written.length > 1)
      warn('여러 템포 표시 중 첫 표시만 적용했습니다.');
    const sound = soundMarks[0],
      marking = written[0];
    if (sound !== undefined) {
      if (
        marking &&
        Math.abs(marking.quarterBpm - sound) >
          Math.max(0.1, 0.005 * Math.max(sound, marking.quarterBpm))
      )
        warn('악보의 표시 속도와 재생 속도가 달라 재생 속도를 사용했습니다.');
      marks.push({ ...marking, quarterBpm: sound });
    } else if (marking) marks.push(marking);
  }
  for (const sound of Array.from(measure.getElementsByTagNameNS('*', 'sound'))) {
    if (seen.has(sound)) continue;
    for (const quarterBpm of soundTempo(sound)) marks.push({ quarterBpm });
  }
  if (
    marks.some(
      (item) =>
        item.quarterBpm.toFixed(9) !== marks[0]!.quarterBpm.toFixed(9) ||
        item.unit !== marks[0]!.unit,
    )
  )
    warn('여러 속도 변경 중 첫 번째만 적용했습니다.');
  if (!marks.length && ramp)
    warn('문자로 적힌 변속에는 목표 속도가 필요합니다. 편집기에서 지정하세요.');
  return marks[0];
}

// Compare only global performance instructions. Notes and part-specific dynamics can differ.
function directionKeys(measure: Element) {
  const result = new Set<string>();
  for (const node of Array.from(measure.getElementsByTagNameNS('*', '*'))) {
    const tag = node.localName;
    if (tag === 'sound') {
      for (const name of ['tempo', 'dacapo', 'dalsegno', 'segno', 'tocoda', 'coda', 'fine'])
        if (node.hasAttribute(name)) result.add(name + '=' + node.getAttribute(name)?.trim());
    } else if (tag === 'repeat' || tag === 'ending')
      result.add(
        JSON.stringify([
          tag,
          node.getAttribute('type'),
          node.getAttribute('direction'),
          node.getAttribute('number'),
          node.getAttribute('times') ?? '2',
        ]),
      );
    else if (tag === 'segno' || tag === 'coda')
      result.add(tag + '=' + (node.getAttribute('id') ?? ''));
    else if (tag === 'metronome') result.add('metronome=' + JSON.stringify(readMetronome(node)));
    else if (tag === 'words') {
      const text = (node.textContent ?? '').toLowerCase().replace(/[^a-z]/g, '');
      if (/^(rit|accel|rall|dc|ds|dacapo|dalsegno|fine|segno|coda|tocoda)/.test(text))
        result.add(text);
    }
  }
  return result;
}

function checkOtherParts(
  root: Element,
  measures: { contents: Element }[],
  warn: (message: string) => void,
) {
  const applied = new Map<number, Set<string>>();
  let examples = 0;
  const check = (index: number, element: Element, part: Element) => {
    const primary = measures[index]?.contents;
    if (!primary || primary === element || examples > 20) return;
    const other = directionKeys(element);
    if (!other.size) return;
    const keys = applied.get(index) ?? directionKeys(primary);
    applied.set(index, keys);
    if ([...other].every((key) => keys.has(key))) return;
    if (++examples > 20) {
      warn('그 밖에도 파트별 지시가 다릅니다. 첫 파트를 기준으로 적용했습니다.');
      return;
    }
    const name = (part.getAttribute('id') || '?').slice(0, 64);
    warn(
      String(index + 1) +
        '마디의 ' +
        name +
        ' 파트에 다른 템포·반복·이동 지시가 있습니다. 첫 파트 기준을 유지했습니다. 해당 마디를 편집기에서 확인하세요.',
    );
  };
  if (root.localName === 'score-partwise') {
    for (const part of children(root, 'part')) {
      const bars = Array.from(children(part, 'measure'));
      if (bars.length === measures.length)
        bars.forEach((element, index) => check(index, element, part));
    }
  } else {
    Array.from(children(root, 'measure')).forEach((bar, index) => {
      for (const part of children(bar, 'part')) check(index, part, part);
    });
  }
}

function measureViews(
  root: Element,
  warn: (message: string) => void,
): { container: Element; contents: Element }[] {
  if (root.localName === 'score-partwise') {
    const referenceForGap = alignPartwiseMeasures(root, warn);
    const first = firstChild(root, 'part');
    return first
      ? Array.from(children(first, 'measure'), (m) => {
          const source = referenceForGap.get(m) ?? m;
          return { container: source, contents: source };
        })
      : [];
  }
  reportTimewiseGaps(root, warn);
  const measures = [...children(root, 'measure')];
  const first = measures[0] && firstChild(measures[0], 'part');
  const id = first?.getAttribute('id');
  return measures.map((container) => {
    const parts = [...children(container, 'part')];
    const contents = parts.find((p) => p.getAttribute('id') === id) ?? parts[0];
    if (!contents) throw new Error('파트 정보가 없는 MusicXML 마디입니다.');
    return { container, contents };
  });
}

export function musicXmlToTempoMap(
  xml: string,
  title = 'MusicXML',
  onWarning?: (message: string) => void,
): TempoMap {
  const warnings = new Set<string>();
  const warn = (message: string) => warnings.add(message);
  const root = parseScoreDocument(xml);
  const work = firstChild(root, 'work');
  const writtenTitle = (work && childText(work, 'work-title')) || childText(root, 'movement-title');
  const measures = measureViews(root, warn);
  checkOtherParts(root, measures, warn);
  if (!measures.length) throw new Error('MusicXML에서 마디를 찾지 못했습니다.');
  let meter: Meter = { num: 4, denom: 4, unit: 'quarter' };
  let quarterBpm = 100;
  let sawTempo = false;
  let pickup: number | undefined;
  const sections: TempoSection[] = [];

  for (const [index, { container, contents }] of measures.entries()) {
    const number = index + 1;
    const issues = new Set<string>();
    const report = (message: string) => {
      issues.add(message);
    };
    meter = readMeter(contents, meter, report);
    const marking = readTempo(contents, report);
    if (marking) {
      sawTempo = true;
      quarterBpm = marking.quarterBpm;
      if (marking.unit) {
        const beats = (meter.num * (4 / meter.denom)) / noteValueInQuarterNotes(marking.unit);
        if (Number.isInteger(beats)) meter = { ...meter, unit: marking.unit };
        else report('박자표를 고르게 나누지 않는 메트로놈 표시는 박자표의 박 단위로 환산했습니다.');
      }
    }
    const length = noteValueInQuarterNotes(meter.unit);
    const beats = (meter.num * (4 / meter.denom)) / length;
    const bpm = quarterBpm / length;
    if (!positive(bpm)) throw new Error('MusicXML 템포가 지원 범위를 초과했습니다.');
    const rounded = Number(bpm.toFixed(3)) || bpm;
    if (issues.size)
      warn(
        number +
          '마디 · ' +
          [...issues].join(' ') +
          ' 적용 속도는 4분음표 기준 ' +
          Number(quarterBpm.toFixed(3)) +
          ' BPM입니다.',
      );
    const previous = sections.at(-1);
    if (
      previous &&
      previous.bpm === rounded &&
      previous.beatUnit === meter.unit &&
      previous.timeSignature.num === meter.num &&
      previous.timeSignature.denom === meter.denom
    ) {
      previous.endMeasure = number;
    } else {
      sections.push({
        id: crypto.randomUUID(),
        label: index === 0 ? writtenTitle || title : 'Section ' + (sections.length + 1),
        startMeasure: number,
        endMeasure: number,
        timeSignature: { num: meter.num, denom: meter.denom },
        bpm: rounded,
        beatUnit: meter.unit,
        accentPattern: Array.from({ length: beats }, (_, b) => (b === 0 ? 2 : 1)),
        subdivision: 1,
      });
    }
    const implicit = container.getAttribute('implicit')?.toLowerCase() === 'yes';
    if (index > 0 && implicit)
      warn(number + '마디의 못갖춘마디 표시는 첫 마디에만 적용할 수 있어 생략했습니다.');
    if (index === 0) {
      try {
        const candidate = scanMeasureRhythm(contents, { divisions: undefined }) / length;
        if (!implicit) {
          if (candidate > 0 && candidate + 1e-9 < beats)
            warn('1마디가 짧지만 못갖춘마디 표시가 없어 일반 마디로 저장했습니다.');
          continue;
        }
        const roundedBeats = Math.round(candidate);
        if (
          roundedBeats >= 1 &&
          roundedBeats < beats &&
          Math.abs(roundedBeats - candidate) < 1e-9
        ) {
          pickup = roundedBeats;
        } else warn('첫 마디의 길이를 온전한 본박 수로 표현할 수 없어 일반 마디로 저장했습니다.');
      } catch (error) {
        warn(
          '1마디의 못갖춘마디를 확인해 주세요. ' +
            (error instanceof Error ? error.message : '길이를 읽지 못했습니다.'),
        );
      }
    }
  }
  const jumps = musicXmlJumps(measures, warn);
  if (!sawTempo) warn('템포 표시가 없어 4분음표 기준 100 BPM을 적용했습니다.');
  for (const warning of warnings) onWarning?.(warning);
  return {
    id: crypto.randomUUID(),
    repertoireItemId: 'local',
    revision: 1,
    totalMeasures: measures.length,
    ...(pickup !== undefined ? { anacrusis: { beats: pickup } } : {}),
    sections,
    jumps,
    countIn: { measures: 1, useSectionMeter: true },
  };
}
