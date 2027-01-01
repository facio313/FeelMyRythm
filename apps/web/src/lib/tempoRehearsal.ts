import type { PerformanceTimeline, TempoMap, TempoSection } from '@feelmyrythm/core';
import { localDb, type LocalTempoMap } from './localDb';
import { NOTE_VALUE_LABELS } from './tempoMapRevision';

// Keep committed writes in order even when the rehearsal screen unmounts.
let pending = Promise.resolve();
export async function rehearsalMaps() {
  await pending;
  return localDb.listTempoMaps();
}
export function storeRehearsal(map: LocalTempoMap, expectedRevision: number | null) {
  const operation = pending.then(async () => {
    await localDb.putTempoMap(map, undefined, expectedRevision);
    try {
      localStorage.setItem('fmr.activeTempoMap', map.id);
      return true;
    } catch {
      // The database revision is committed even when history is unavailable.
      return false;
    }
  });
  pending = operation.then(
    () => undefined,
    () => undefined,
  );
  return operation;
}

export function localPracticeCopy(map: TempoMap, sourceId?: string): LocalTempoMap {
  const label = (map as LocalTempoMap).name || map.sections[0]?.label || '템포맵';
  return {
    id: crypto.randomUUID(),
    repertoireItemId: 'local',
    revision: 1,
    name: label + ' · 연습 사본',
    ...(sourceId ? { sourceId } : {}),
    totalMeasures: map.totalMeasures,
    sections: map.sections,
    jumps: map.jumps,
    countIn: map.countIn,
    ...(map.anacrusis ? { anacrusis: map.anacrusis } : {}),
    ...(map.measureExpressions ? { measureExpressions: map.measureExpressions } : {}),
  };
}

export function sectionHeading(section: TempoSection) {
  return (
    (section.label?.trim() || '구간') +
    ' · ' +
    section.startMeasure +
    '–' +
    section.endMeasure +
    '마디'
  );
}

export function nextRehearsalChange(
  timeline: PerformanceTimeline,
  sections: Map<string, TempoSection>,
  index: number,
): string | undefined {
  const current = timeline.entries[index];
  if (!current) return;
  for (let nextIndex = index + 1; nextIndex < timeline.entries.length; nextIndex += 1) {
    const next = timeline.entries[nextIndex]!;
    const previous = timeline.entries[nextIndex - 1]!;
    const jump = next.measureNumber !== previous.measureNumber + 1;
    if (
      !jump &&
      current.sectionId === next.sectionId &&
      current.beats[0]?.bpm === next.beats[0]?.bpm
    )
      continue;
    const section = sections.get(next.sectionId);
    if (!section) return;
    const label = next.measureNumber <= previous.measureNumber ? '반복·이동 ' : jump ? '이동 ' : '';
    const bpm = next.beats[0]?.bpm ?? section.bpm;
    return (
      String(nextIndex - index) +
      '마디 뒤 ' +
      label +
      next.measureNumber +
      '마디 · ' +
      NOTE_VALUE_LABELS[section.beatUnit] +
      ' ' +
      Math.round(bpm * 10) / 10 +
      ' BPM'
    );
  }
}
