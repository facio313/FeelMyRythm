import { requireConcertAHz } from '@feelmyrythm/audio';
import { assertValidTempoMap } from '@feelmyrythm/core';
import type { components } from '@feelmyrythm/protocol';
import type { ApiClient } from './api';
import { measureMapFromRecord } from './scoreApi';

export type SharedPracticeSummary = components['schemas']['SharedPracticeVersionSummary'];
export function sharedPracticeDescription(
  version: Pick<
    SharedPracticeSummary,
    'startMeasure' | 'practiceLoop' | 'practiceSpeedPercent' | 'createdAt'
  >,
) {
  const range = version.practiceLoop
    ? `${version.startMeasure}–${version.practiceLoop.endMeasure}마디 · ${version.practiceLoop.times}회`
    : `${version.startMeasure}마디부터`;
  // SQLite may omit the UTC offset attached to server-generated timestamps.
  const timestamp = version.createdAt;
  const date = new Date(
    /T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(timestamp) ? timestamp + 'Z' : timestamp,
  );
  const saved = Number.isFinite(date.getTime()) ? date.toLocaleString('ko-KR') : '저장 시각 미기록';
  return `${range} · ${version.practiceSpeedPercent}% · ${saved}`;
}
type GeneratedPracticeCreate = components['schemas']['SharedPracticeVersionCreate'];
export type SharedPracticeCreate = Omit<GeneratedPracticeCreate, 'concertAHz'> & {
  concertAHz?: GeneratedPracticeCreate['concertAHz'];
};

export function sharedPracticePath(scoreId: string, versionId?: string) {
  const base = '/scores/' + encodeURIComponent(scoreId) + '/practice-versions';
  return versionId ? base + '/' + encodeURIComponent(versionId) : base;
}

export async function loadSharedPractice(
  client: ApiClient,
  repertoireId: string,
  scoreId: string,
  versionId: string,
) {
  const detail = await client.get<components['schemas']['SharedPracticeVersionOut']>(
    sharedPracticePath(scoreId, versionId),
  );
  const revision = await client.get<components['schemas']['TempoMapOut']>(
    '/repertoire/' +
      encodeURIComponent(repertoireId) +
      '/tempomap/revisions/' +
      detail.tempoMapRevision,
  );
  const map: unknown = revision.data;
  assertValidTempoMap(map);
  if (
    detail.id !== versionId ||
    detail.scoreId !== scoreId ||
    revision.repertoireId !== repertoireId ||
    revision.revision !== detail.tempoMapRevision
  )
    throw new Error('저장한 악보와 템포맵 버전을 확인할 수 없습니다.');
  const notes = detail.accompaniment;
  return {
    id: detail.id,
    name: detail.name,
    ...(detail.kind != null ? { kind: detail.kind } : {}),
    ...(detail.instrument != null ? { instrument: detail.instrument } : {}),
    scoreId,
    selectedPartIds: detail.selectedPartIds,
    startMeasure: detail.startMeasure,
    withCountIn: detail.withCountIn,
    withBeatClicks: detail.withBeatClicks ?? true,
    practiceSpeedPercent: detail.practiceSpeedPercent,
    concertAHz: requireConcertAHz(detail.concertAHz),
    ...(detail.practiceLoop ? { practiceLoop: detail.practiceLoop } : {}),
    tempoMap: { ...map, repertoireItemId: repertoireId, revision: revision.revision },
    accompanimentWithdrawn: Boolean(detail.approvedJobId && !notes),
    savedMapRevision: detail.measureMap?.revision ?? null,
    ...(detail.measureMap ? { measureMap: measureMapFromRecord(detail.measureMap).map } : {}),
    ...(notes
      ? {
          sharedFileName: notes.sourceKind === 'file' ? notes.fileName : undefined,
          recognizedReview: {
            trimmed: notes.trimMeasureOverruns ?? false,
            messages: notes.reviewMessages ?? [],
          },
          accompaniment: {
            name: notes.fileName ?? '저장된 승인 반주',
            xml: new Blob([notes.musicXml], { type: 'application/vnd.recordare.musicxml+xml' }),
          },
        }
      : {}),
  };
}
