import {
  beatsPerMeasure,
  tempoAtMeasureStart,
  type TempoMap,
  type TempoSection,
} from '@feelmyrythm/core';
import { tempoMapRevisionRows } from './tempoMapRevision';

export function splitTempoSection(
  map: TempoMap,
  id: string,
  splitMeasure: number,
  newId: string,
): TempoMap {
  const selected = map.sections.find((section) => section.id === id);
  if (
    !selected ||
    !Number.isInteger(splitMeasure) ||
    splitMeasure <= selected.startMeasure ||
    splitMeasure > selected.endMeasure
  ) {
    throw new Error('선택한 구간 안의 나눌 마디를 정수로 입력하세요.');
  }
  const opening = { ...selected, endMeasure: splitMeasure - 1 };
  delete opening.fermata;
  delete opening.breath;
  const next: TempoSection = {
    ...selected,
    id: newId,
    startMeasure: splitMeasure,
    label: selected.label ? selected.label + ' 2' : 'New',
  };
  // A section ramp is linear in played beats, including a shortened pickup.
  if (selected.tempoChange && selected.tempoChange.type !== 'aTempo') {
    const full = beatsPerMeasure(selected);
    const missing = selected.startMeasure === 1 && map.anacrusis ? full - map.anacrusis.beats : 0;
    const elapsed = (splitMeasure - selected.startMeasure) * full - missing;
    const span = (selected.endMeasure - selected.startMeasure + 1) * full - missing;
    next.bpm = selected.bpm + ((selected.tempoChange.targetBpm - selected.bpm) * elapsed) / span;
    opening.tempoChange = { ...selected.tempoChange, targetBpm: next.bpm };
  }
  // A completed written tempo change holds until the original section ends.
  // Splitting must not accidentally reset that held tempo at the new boundary.
  const previous = map.measureExpressions
    ?.filter((e) => e.tempoChange && e.measure < splitMeasure)
    .sort((a, b) => b.measure - a.measure)[0];
  if (previous?.tempoChange) {
    const end = previous.tempoChange.endMeasure ?? previous.measure;
    if (end >= selected.startMeasure && end < splitMeasure) {
      next.bpm = tempoAtMeasureStart(map, splitMeasure);
      delete next.tempoChange;
    }
  }
  return {
    ...map,
    sections: map.sections.flatMap((section) =>
      section.id === selected.id ? [opening, next] : [section],
    ),
  };
}

export function sectionLayout(map: TempoMap) {
  return JSON.stringify(
    map.sections.map(({ id, startMeasure, endMeasure }) => [id, startMeasure, endMeasure]),
  );
}

export function restoreSectionLayout(before: TempoMap, current: TempoMap): TempoMap {
  const kept = new Map(current.sections.map((section) => [section.id, section]));
  return {
    ...current,
    totalMeasures: before.totalMeasures,
    sections: before.sections.map((original) => {
      const existing = kept.get(original.id);
      return existing
        ? { ...existing, startMeasure: original.startMeasure, endMeasure: original.endMeasure }
        : original;
    }),
  };
}

export function compareTempoContent(latest: TempoMap, draft: TempoMap) {
  const oldRows = tempoMapRevisionRows(latest);
  const nextRows = tempoMapRevisionRows(draft);
  return [...new Set([...oldRows.keys(), ...nextRows.keys()])]
    .filter((key) => oldRows.get(key) !== nextRows.get(key))
    .map((key) => ({ key, previous: oldRows.get(key), next: nextRows.get(key) }));
}

export function resizeWarnings(map: TempoMap, length: number): string[] {
  if (length >= map.totalMeasures) return [];
  const messages: string[] = [];
  for (const section of map.sections) {
    if (section.startMeasure > length)
      messages.push(
        (section.label || '구간') +
          ' ' +
          section.startMeasure +
          '–' +
          section.endMeasure +
          '마디 삭제',
      );
    else if (
      section.endMeasure > length &&
      (section.breath || section.fermata || section.tempoChange)
    )
      messages.push(section.endMeasure + '마디 구간 끝 표현이 ' + length + '마디로 이동');
  }
  for (const expression of map.measureExpressions ?? []) {
    if ((expression.tempoChange?.endMeasure ?? expression.measure) > length)
      messages.push(expression.measure + '마디 표현 범위 확인 필요');
  }
  map.jumps.forEach((jump, index) => {
    const last =
      jump.type === 'repeat'
        ? jump.endMeasure
        : jump.type === 'coda'
          ? Math.max(jump.codaMeasure, jump.toCodaMeasure)
          : Math.max(jump.atMeasure, jump.alFine ?? 0, jump.type === 'ds' ? jump.segnoMeasure : 0);
    if (last > length)
      messages.push('반복·이동 ' + (index + 1) + '번의 ' + last + '마디 확인 필요');
  });
  return messages;
}
