import {
  assertPlayableTempoMap,
  validateEditableTempoMap,
  type JumpDirective,
  type MeasureExpression,
  type TempoMap,
  type TempoSection,
} from '@feelmyrythm/core';
import type { components } from '@feelmyrythm/protocol';

type ServerTempoMap = components['schemas']['TempoMapOut'];

export const NOTE_VALUE_LABELS: Record<TempoSection['beatUnit'], string> = {
  whole: '온음표',
  dottedWhole: '점온음표',
  half: '2분음표',
  dottedHalf: '점2분음표',
  quarter: '4분음표',
  dottedQuarter: '점4분음표',
  eighth: '8분음표',
  dottedEighth: '점8분음표',
  sixteenth: '16분음표',
  dottedSixteenth: '점16분음표',
  thirtySecond: '32분음표',
};

export function tempoMapFromServer(response: ServerTempoMap, repertoireItemId: string): TempoMap {
  if (!response?.data || typeof response.data !== 'object') {
    throw new Error('서버 응답에 템포맵이 없습니다. 다시 시도하세요.');
  }
  const candidate: unknown = {
    ...response.data,
    id: response.data.id || response.id,
    repertoireItemId,
    revision: response.revision,
  };
  assertPlayableTempoMap(candidate);
  return candidate;
}

function expressionText({
  tempoChange,
  fermata,
  breath,
}: Pick<MeasureExpression, 'tempoChange' | 'fermata' | 'breath'>): string {
  const parts: string[] = [];
  if (tempoChange) {
    const end = tempoChange.endMeasure === undefined ? '' : ` (${tempoChange.endMeasure}마디까지)`;
    parts.push(
      `${{ rit: 'rit.', accel: 'accel.', aTempo: '아 템포' }[tempoChange.type]} ${tempoChange.targetBpm} BPM${end}`,
    );
  }
  if (fermata)
    parts.push(
      `페르마타 ${fermata.beat === undefined ? '마지막 박' : `${fermata.beat}박`} +${fermata.extraBeats}박`,
    );
  if (breath) parts.push(`쉼 ${breath.durationSec}초 (예비박 ${breath.countIn ? '켬' : '끔'})`);
  return parts.join(' · ');
}

function jumpText(jump: JumpDirective): string {
  if (jump.type === 'repeat') {
    const endings =
      jump.endings?.map((v) => `${v.forPass.join('·')}회차 ${v.measures.join('–')}마디`) ?? [];
    return [`도돌이 ${jump.startMeasure}–${jump.endMeasure}마디 × ${jump.times}`, ...endings].join(
      ' · ',
    );
  }
  if (jump.type === 'coda') return `To Coda ${jump.toCodaMeasure} → ${jump.codaMeasure}마디`;
  const destination = jump.type === 'dc' ? 'D.C.' : `D.S. → ${jump.segnoMeasure}마디`;
  return [
    `${jump.atMeasure}마디 ${destination}`,
    jump.alFine && `Fine ${jump.alFine}마디`,
    jump.alCoda && 'al Coda',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Keys are score positions as a musician sees them, independent of generated IDs. */
export function tempoMapRevisionRows(map: TempoMap): Map<string, string> {
  const rows = new Map([
    ['총 길이', `${map.totalMeasures}마디`],
    ['예비박', `${map.countIn.measures}마디`],
    ['못갖춘마디', map.anacrusis ? `${map.anacrusis.beats}박` : '없음'],
  ]);
  for (const section of map.sections) {
    const accents = section.accentPattern?.map((a) => ['쉼', '보통', '강'][a]).join('·');
    rows.set(
      `${section.startMeasure}마디 시작 구간`,
      [
        section.label,
        `${section.startMeasure}–${section.endMeasure}마디`,
        `${section.timeSignature.num}/${section.timeSignature.denom}박자`,
        `${NOTE_VALUE_LABELS[section.beatUnit]} ${section.bpm} BPM`,
        accents && `강세 ${accents}`,
        `${section.subdivision ?? 1}분할`,
        expressionText(section),
      ]
        .filter(Boolean)
        .join(' · '),
    );
  }
  for (const expr of [...(map.measureExpressions ?? [])].sort((a, b) => a.measure - b.measure)) {
    rows.set(`${expr.measure}마디 표현`, expressionText(expr) || '구간 끝의 페르마타·쉼 해제');
  }
  map.jumps.forEach((jump, index) => rows.set(`반복·이동 ${index + 1}`, jumpText(jump)));
  return rows;
}

export function assertWritableTempoMap(input: unknown): asserts input is TempoMap {
  assertPlayableTempoMap(input);
  const result = validateEditableTempoMap(input);
  if (!result.valid)
    throw new Error(
      '편집 지원 범위를 확인하세요. ' +
        result.issues.map((i) => i.path + ' ' + i.message).join(' '),
    );
}
