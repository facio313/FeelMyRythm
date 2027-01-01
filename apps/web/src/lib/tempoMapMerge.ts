import { assertValidTempoMap, validateTempoMap, type TempoMap } from '@feelmyrythm/core';

export class LocalTempoMapConflict extends Error {
  constructor(readonly latest: TempoMap | undefined) {
    super(
      latest
        ? '다른 창에서 이 템포맵을 먼저 저장했습니다.'
        : '다른 창에서 이 템포맵을 삭제했습니다. 내보내기로 현재 초안을 보관하세요.',
    );
  }
}

/** Only offer an automatic merge when a three-way comparison is unambiguous. */
export function combineTempoChanges(
  base: TempoMap | undefined,
  draft: TempoMap,
  latest: TempoMap,
): TempoMap | undefined {
  if (
    !base ||
    base.repertoireItemId !== draft.repertoireItemId ||
    draft.repertoireItemId !== latest.repertoireItemId
  )
    return;
  let overlaps = false;
  function combine<T>(original: T, mine: T, theirs: T): T {
    const earlier = JSON.stringify(original),
      left = JSON.stringify(mine),
      right = JSON.stringify(theirs);
    if (left === earlier || left === right) return theirs;
    if (right !== earlier) overlaps = true;
    return mine;
  }
  const layout = (map: TempoMap) => map.sections.map((s) => [s.id, s.startMeasure, s.endMeasure]);
  const unchangedLayout = [draft, latest].every(
    (source) => JSON.stringify(layout(source)) === JSON.stringify(layout(base)),
  );
  const sections = unchangedLayout
    ? base.sections.map((section, i) => combine(section, draft.sections[i]!, latest.sections[i]!))
    : combine(base.sections, draft.sections, latest.sections);
  const expressions = [base, draft, latest].map(
    (map) => new Map((map.measureExpressions ?? []).map((row) => [row.measure, row])),
  );
  const measures = [...new Set(expressions.flatMap((items) => [...items.keys()]))].sort(
    (a, b) => a - b,
  );
  const measureExpressions = measures.flatMap(
    (measure) =>
      combine(
        expressions[0]!.get(measure),
        expressions[1]!.get(measure),
        expressions[2]!.get(measure),
      ) ?? [],
  );
  const anacrusis = combine(base.anacrusis, draft.anacrusis, latest.anacrusis);
  const merged: TempoMap = {
    id: latest.id,
    repertoireItemId: latest.repertoireItemId,
    revision: latest.revision,
    totalMeasures: combine(base.totalMeasures, draft.totalMeasures, latest.totalMeasures),
    sections,
    jumps: combine(base.jumps, draft.jumps, latest.jumps),
    countIn: combine(base.countIn, draft.countIn, latest.countIn),
    ...(anacrusis ? { anacrusis } : {}),
    ...(measureExpressions.length ? { measureExpressions } : {}),
  };
  return !overlaps && validateTempoMap(merged).valid ? merged : undefined;
}

export interface TempoMapResolution {
  map: TempoMap;
  source: 'local' | 'server';
  /** Same revision but different musical contents requires an explicit user choice. */
  conflict: boolean;
}

function musicalSnapshot(map: TempoMap): string {
  return JSON.stringify({ ...map, revision: 0 });
}

/**
 * Resolve a cached and server TempoMap without silently discarding a newer edit.
 * A higher revision wins. Divergent contents at the same revision remain a
 * conflict and default to the server until the user explicitly chooses.
 */
export function resolveTempoMaps(
  local: TempoMap | undefined,
  server: TempoMap | undefined,
): TempoMapResolution {
  if (!local && !server) throw new Error('비교할 템포맵이 없습니다.');
  if (local) assertValidTempoMap(local);
  if (server) assertValidTempoMap(server);
  if (!server) return { map: local!, source: 'local', conflict: false };
  if (!local) return { map: server, source: 'server', conflict: false };

  if (local.repertoireItemId !== server.repertoireItemId) {
    throw new Error('서로 다른 레퍼토리의 템포맵은 병합할 수 없습니다.');
  }
  if (local.revision > server.revision) {
    return { map: local, source: 'local', conflict: false };
  }
  if (server.revision > local.revision) {
    return { map: server, source: 'server', conflict: false };
  }
  const conflict = musicalSnapshot(local) !== musicalSnapshot(server);
  return { map: server, source: 'server', conflict };
}

/** Preserve a user's musical draft while rebasing it onto the current server identity/revision. */
export function rebaseTempoMapDraft(draft: TempoMap, latestServer: TempoMap): TempoMap {
  assertValidTempoMap(draft);
  assertValidTempoMap(latestServer);
  if (draft.repertoireItemId !== latestServer.repertoireItemId) {
    throw new Error('서로 다른 레퍼토리의 템포맵은 덮어쓸 수 없습니다.');
  }
  return {
    ...draft,
    id: latestServer.id,
    repertoireItemId: latestServer.repertoireItemId,
    revision: latestServer.revision,
  };
}
