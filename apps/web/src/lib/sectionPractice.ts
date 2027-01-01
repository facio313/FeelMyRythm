import { assertPlayableTempoMap, type TempoMap } from '@feelmyrythm/core';

// A personal exercise has no song identity, score links or server revision.
const key = 'fmr.sectionPractice.v1';

export function readSectionPractice(): { map: TempoMap; enabled: boolean } | undefined {
  const stored = localStorage.getItem(key);
  if (!stored) return;
  const value: unknown = JSON.parse(stored);
  if (value && typeof value === 'object' && 'map' in value && 'enabled' in value) {
    assertPlayableTempoMap(value.map);
    if (value.map.repertoireItemId === 'local' && typeof value.enabled === 'boolean') {
      return { map: value.map, enabled: value.enabled };
    }
  }
  throw new Error('구간 연습 설정을 읽을 수 없습니다.');
}

export function saveSectionPractice(
  map: TempoMap,
  expectedRevision: number | null,
  enabled = true,
) {
  assertPlayableTempoMap(map);
  const previous = readSectionPractice()?.map;
  if (
    map.repertoireItemId !== 'local' ||
    (previous?.revision ?? null) !== expectedRevision ||
    (previous && previous.id !== map.id)
  ) {
    throw new Error('다른 창에서 구간 연습이 바뀌었습니다. 최신 설정을 다시 열어 주세요.');
  }
  const saved = { ...map, revision: (expectedRevision ?? 0) + 1 };
  localStorage.setItem(key, JSON.stringify({ enabled, map: saved }));
  return saved;
}
