import { sendRequest, withReadDeadline } from './requestTransport';
import { assertValidTempoMap, type TempoMap } from '@feelmyrythm/core';
import type { components } from '@feelmyrythm/protocol';
import type { ApiClient } from './api';
import { ApiError } from './api';
import { legacyPen, type LegacyPen } from './legacyScorePen';
import type { LocalAnnotation, LocalMeasureMap, LocalScoreSummary } from './localDb';

export interface ScoreRecord {
  id: string;
  repertoireId: string;
  kind: 'full' | 'part';
  instrument: string;
  filename: string;
  contentType: string;
  sizeBytes: number | null;
  uploadStatus: 'pending' | 'ready';
  createdAt: string;
  updatedAt: string;
}

export interface ScoreListItem {
  id: string;
  repertoireItemId: string;
  name: string;
  kind: 'full' | 'part';
  instrument?: string;
  mimeType: string;
  updatedAt: string;
  uploadStatus: 'pending' | 'ready';
}

interface UploadTarget {
  scoreId: string;
  storageKey: string;
  uploadUrl: string;
  method: 'PUT' | 'POST';
  headers: Record<string, string>;
  fields: Record<string, string>;
  expiresAt: string;
}

interface DownloadTarget {
  url: string;
  expiresAt: string;
}

interface MeasureMapRecord {
  id: string;
  unmappedNumbers?: number[];
  scoreId: string;
  revision: number;
  regions: Array<Omit<LocalMeasureMap['regions'][number], 'id'>>;
  measureNumberOffset: number;
  updatedAt: string;
}

interface ScoreSettingsRecord {
  score: ScoreRecord;
  measureMap: MeasureMapRecord;
}

export interface AnnotationRecord {
  id: string;
  authorName?: string | null;
  scoreId: string;
  authorId: string;
  scope: 'private' | 'project';
  revision: number;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface VersionedMeasureMap {
  map: LocalMeasureMap;
  revision: number;
}

export interface VersionedAnnotation extends LocalAnnotation {
  legacyPen?: LegacyPen;
  revision?: number;
  authorName?: string;
  authorId?: string;
}

export interface ScoreSettingsResult {
  score: ScoreRecord;
  measureMap: VersionedMeasureMap;
}

export interface MusicXmlDraft {
  title: string | null;
  totalMeasures: number;
  anacrusis?: { beats: number } | null;
  sections: Array<Record<string, unknown>>;
  jumps: Array<Record<string, unknown>>;
  countIn: Record<string, unknown>;
  warnings: string[];
}

export interface OmrDraft {
  id: string;
  scoreId: string;
  requestedById: string;
  expectedMeasureMapRevision: number;
  status: 'pending' | 'running' | 'succeeded' | 'failed';
  regions: Array<Omit<LocalMeasureMap['regions'][number], 'id'>>;
  retainedMovementJobId?: string | null;
  // Servers predating movement downloads omit the flag.
  hasAdditionalMovementFiles?: components['schemas']['OmrDraftOut']['hasAdditionalMovementFiles'];
  warnings: string[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export const canonicalMeasureNumber = (
  scoreMeasure: number,
  measureNumberOffset: number,
): number | undefined => {
  const canonical = Math.trunc(scoreMeasure + measureNumberOffset);
  return canonical >= 1 ? canonical : undefined;
};

export const scoreMeasureNumber = (
  canonicalMeasure: number,
  measureNumberOffset: number,
): number | undefined => {
  const scoreMeasure = Math.trunc(canonicalMeasure - measureNumberOffset);
  return scoreMeasure >= 1 ? scoreMeasure : undefined;
};

export function tempoMapFromMusicXmlDraft(
  draft: MusicXmlDraft,
  repertoireItemId: string,
  revision = 0,
  id: string = crypto.randomUUID(),
): TempoMap {
  const candidate: unknown = {
    id,
    repertoireItemId,
    revision,
    totalMeasures: draft.totalMeasures,
    ...(draft.anacrusis ? { anacrusis: draft.anacrusis } : {}),
    sections: draft.sections.map((section, index) => ({
      ...section,
      id:
        typeof section.id === 'string' && section.id.trim()
          ? section.id
          : `musicxml-section-${index + 1}`,
      ...(index === 0 && draft.title && typeof section.label !== 'string'
        ? { label: draft.title }
        : {}),
    })),
    jumps: draft.jumps,
    countIn: draft.countIn,
  };
  assertValidTempoMap(candidate);
  return candidate;
}

const segment = (value: string): string => encodeURIComponent(value);

const errorMessage = async (response: Response, fallback: string): Promise<string> => {
  const payload = await response
    .json()
    .then((value: unknown) => value)
    .catch(() => null);
  if (typeof payload === 'object' && payload !== null) {
    const detail = (payload as Record<string, unknown>).detail;
    if (typeof detail === 'string') return detail;
  }
  return response.statusText || fallback;
};

export function localScoreListItem(score: LocalScoreSummary): ScoreListItem {
  return {
    id: score.id,
    repertoireItemId: score.repertoireItemId,
    name: score.name,
    kind: score.kind,
    ...(score.instrument === undefined ? {} : { instrument: score.instrument }),
    mimeType: score.mimeType,
    updatedAt: score.updatedAt,
    uploadStatus: 'ready',
  };
}

export function scoreListItem(score: ScoreRecord): ScoreListItem {
  return {
    id: score.id,
    repertoireItemId: score.repertoireId,
    name: score.filename,
    kind: score.kind,
    ...(score.instrument ? { instrument: score.instrument } : {}),
    mimeType: score.contentType,
    updatedAt: score.updatedAt,
    uploadStatus: score.uploadStatus,
  };
}

export async function listScores(
  client: ApiClient,
  repertoireId: string,
  signal?: AbortSignal,
): Promise<ScoreRecord[]> {
  return client.get<ScoreRecord[]>(`/repertoire/${segment(repertoireId)}/scores`, signal);
}

export async function getScore(
  client: ApiClient,
  scoreId: string,
  signal?: AbortSignal,
): Promise<ScoreRecord> {
  return client.get<ScoreRecord>(`/scores/${segment(scoreId)}`, signal);
}

export async function updateScoreMetadata(
  client: ApiClient,
  scoreId: string,
  update: { kind: 'full' | 'part'; instrument: string },
): Promise<ScoreRecord> {
  return client.patch<ScoreRecord>(`/scores/${segment(scoreId)}`, update);
}

function serializeMeasureRegion({
  page,
  measureNumber,
  rect,
  noteColumns,
  layout,
}: LocalMeasureMap['regions'][number]) {
  return {
    page,
    measureNumber,
    rect,
    ...(layout ? { layout } : {}),
    ...(noteColumns?.length ? { noteColumns } : {}),
  };
}

export async function updateScoreSettings(
  client: ApiClient,
  scoreId: string,
  update: {
    kind: 'full' | 'part';
    instrument: string;
    measureMap: LocalMeasureMap;
    expectedMeasureMapRevision: number;
  },
): Promise<ScoreSettingsResult> {
  const record = await client.put<ScoreSettingsRecord>(`/scores/${segment(scoreId)}/settings`, {
    kind: update.kind,
    instrument: update.instrument,
    expectedMeasureMapRevision: update.expectedMeasureMapRevision,
    regions: update.measureMap.regions.map(serializeMeasureRegion),
    measureNumberOffset: update.measureMap.measureNumberOffset,
  });
  return { score: record.score, measureMap: measureMapFromRecord(record.measureMap) };
}

async function uploadToTarget(
  target: UploadTarget,
  blob: Blob,
  filename: string,
  signal?: AbortSignal,
): Promise<void> {
  let response: Response;
  if (target.method === 'PUT') {
    response = await fetch(target.uploadUrl, {
      method: 'PUT',
      headers: target.headers,
      ...(signal ? { signal } : {}),
      body: blob,
    });
  } else {
    const body = new FormData();
    Object.entries(target.fields).forEach(([key, value]) => body.append(key, value));
    body.append('file', blob, filename);
    response = await fetch(target.uploadUrl, {
      method: 'POST',
      headers: target.headers,
      ...(signal ? { signal } : {}),
      body,
    });
  }
  if (!response.ok) {
    if (response.status === 413) {
      const payload: unknown = await response.json().catch(() => null);
      const detail =
        payload && typeof payload === 'object' && 'detail' in payload ? payload.detail : undefined;
      throw new ApiError(413, { detail });
    }
    if (response.status === 507)
      throw new Error('서버 저장 공간이 부족합니다. 새 악보 전송을 멈추고 관리자에게 알려 주세요.');
    throw new Error(await errorMessage(response, `악보 원본 업로드 실패 (${response.status})`));
  }
}

export async function uploadScore(
  client: ApiClient,
  repertoireId: string,
  file: File,
  options: {
    contentType: string;
    kind: 'full' | 'part';
    instrument?: string;
    signal?: AbortSignal;
    onPhase?: (phase: 'uploading' | 'confirming') => void;
  },
): Promise<ScoreRecord> {
  const target = await client.post<UploadTarget>(
    `/repertoire/${segment(repertoireId)}/scores/presign`,
    {
      filename: file.name,
      contentType: options.contentType,
      sizeBytes: file.size,
      kind: options.kind,
      instrument: options.instrument ?? '',
    },
    options.signal,
  );
  const path = `/scores/${segment(target.scoreId)}`;
  try {
    options.onPhase?.('uploading');
    options.signal?.throwIfAborted();
    await uploadToTarget(target, file, file.name, options.signal);
    options.signal?.throwIfAborted();
  } catch (error) {
    // No completion was sent. Only an uncommitted upload may be discarded here.
    await client.delete(`${path}?pendingOnly=true`).catch(() => undefined);
    throw error;
  }

  options.onPhase?.('confirming');
  // A dropped response can follow a successful commit. Complete is idempotent for this ID.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await client.post<ScoreRecord>(`${path}/complete`, { sizeBytes: file.size });
      if (
        result?.id === target.scoreId &&
        result.repertoireId === repertoireId &&
        result.uploadStatus === 'ready'
      )
        return result;
    } catch (error) {
      if (error instanceof ApiError && error.status === 507) {
        await client.delete(`${path}?pendingOnly=true`).catch(() => undefined);
        throw new Error(
          '악보를 등록할 서버 저장 공간이 부족합니다. 관리자에게 알리고 공간 확보 후 다시 올려 주세요.',
          { cause: error },
        );
      }
      if (error instanceof ApiError && error.status < 500 && error.status !== 408) throw error;
    }
  }
  const saved = await getScore(client, target.scoreId).catch(() => undefined);
  if (
    saved?.id === target.scoreId &&
    saved.repertoireId === repertoireId &&
    saved.uploadStatus === 'ready'
  )
    return saved;
  throw new Error(
    '등록 결과를 확인하지 못했습니다. 다시 올리기 전에 악보 목록을 새로 확인해 주세요.',
  );
}

export async function getScoreSettings(client: ApiClient, scoreId: string, signal?: AbortSignal) {
  const snapshot = await client.request<{
    score: ScoreRecord;
    measureMap: MeasureMapRecord | null;
    omrEnabled?: boolean;
  }>(`/scores/${segment(scoreId)}/settings`, signal ? { signal } : {});
  if (
    snapshot.score.id !== scoreId ||
    snapshot.score.uploadStatus !== 'ready' ||
    (snapshot.measureMap !== null && snapshot.measureMap?.scoreId !== scoreId)
  ) {
    throw new Error('악보와 마디 맵이 일치하지 않습니다.');
  }
  return {
    score: snapshot.score,
    omrEnabled: snapshot.omrEnabled === true,
    measureMap: snapshot.measureMap ? measureMapFromRecord(snapshot.measureMap) : undefined,
  };
}

export async function downloadScore(
  client: ApiClient,
  score: ScoreRecord,
  signal?: AbortSignal,
): Promise<Blob> {
  const target = await client.request<DownloadTarget>(
    `/scores/${segment(score.id)}/download`,
    signal ? { signal } : {},
  );
  signal?.throwIfAborted();
  const downloaded = await withReadDeadline(
    signal,
    async (downloadSignal) => {
      const response = await sendRequest(target.url, { signal: downloadSignal });
      if (!response.ok) {
        // A signed URL can expire while the score is still available. Only the app API can confirm removal.
        if ([403, 404, 410].includes(response.status))
          await getScore(client, score.id, downloadSignal);
        throw new Error(`악보 다운로드 실패 (${response.status}). 다시 시도해 주세요.`);
      }
      return response.blob();
    },
    60_000,
  );
  signal?.throwIfAborted();
  if (!downloaded.size || (score.sizeBytes !== null && downloaded.size !== score.sizeBytes)) {
    throw new Error('악보가 잘리거나 크기가 달라졌습니다. 원본을 다시 내려받아 주세요.');
  }
  const mime = downloaded.type.split(';')[0]?.toLowerCase();
  if (mime === 'text/html' || mime === 'application/json') {
    throw new Error('악보 대신 다른 문서를 받았습니다. 원본을 다시 내려받아 주세요.');
  }
  if (score.contentType === 'application/pdf') {
    const header = await downloaded.slice(0, 1024).text();
    if (!header.includes('%PDF-'))
      throw new Error('올바른 PDF가 아닙니다. 원본을 다시 내려받아 주세요.');
  }
  return downloaded.slice(0, downloaded.size, score.contentType);
}

export async function getMeasureMap(
  client: ApiClient,
  scoreId: string,
): Promise<VersionedMeasureMap | undefined> {
  try {
    const record = await client.get<MeasureMapRecord>(`/scores/${segment(scoreId)}/measure-map`);
    return measureMapFromRecord(record);
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status === 404 &&
      error.payload.detail === 'measure map not found'
    )
      return undefined;
    throw error;
  }
}

export function measureMapFromRecord(record: MeasureMapRecord): VersionedMeasureMap {
  return {
    revision: record.revision,
    map: {
      remoteId: record.id,
      ...(record.unmappedNumbers?.length ? { unmappedNumbers: record.unmappedNumbers } : {}),
      scoreId: record.scoreId,
      measureNumberOffset: record.measureNumberOffset,
      regions: record.regions.map((region, index) => ({
        id: `${record.id}:${index}`,
        ...region,
      })),
      updatedAt: record.updatedAt,
    },
  };
}

export async function putMeasureMap(
  client: ApiClient,
  map: LocalMeasureMap,
  expectedRevision: number,
  replaceUnmapped = false,
): Promise<VersionedMeasureMap> {
  const record = await client.put<MeasureMapRecord>(`/scores/${segment(map.scoreId)}/measure-map`, {
    expectedRevision,
    ...(replaceUnmapped ? { replaceUnmapped: true } : {}),
    regions: map.regions.map(serializeMeasureRegion),
    measureNumberOffset: map.measureNumberOffset,
  });
  return measureMapFromRecord(record);
}

export interface AccompanimentReview {
  tempoMapRevision: number;
  measureMapRevision: number;
  checkedParts: number[];
}
export interface RecognizedNotes {
  review?: AccompanimentReview;
  sourceKind?: 'omr' | 'file';
  fileName?: string | null;
  jobId: string;
  musicXml: string;
  trimMeasureOverruns?: boolean;
  reviewMessages?: string[];
}

export function getRecognizedNotesStatus(
  client: ApiClient,
  scoreId: string,
): Promise<{ draftJobId: string | null; approvedJobId: string | null; linkedVersions?: string[] }> {
  return client.get(`/scores/${segment(scoreId)}/accompaniment/status`);
}

export function getRecognizedNotes(
  client: ApiClient,
  scoreId: string,
  draftId?: string,
  trimMeasureOverruns = false,
): Promise<RecognizedNotes | null> {
  const query = new URLSearchParams();
  if (draftId) {
    query.set('draftJobId', draftId);
    if (trimMeasureOverruns) query.set('trimMeasureOverruns', 'true');
  }
  return client.get(
    `/scores/${segment(scoreId)}/accompaniment${query.size ? '?' + query.toString() : ''}`,
  );
}

export function publishAccompanimentFile(
  client: ApiClient,
  scoreId: string,
  source: { fileName: string; blob: Blob; expectedApprovedId: string | null },
  expectedDraftJobId?: string,
  review?: AccompanimentReview,
): Promise<{ draftJobId: string | null; approvedJobId: string | null }> {
  const query = new URLSearchParams({ filename: source.fileName });
  if (review) query.set('review', JSON.stringify(review));
  if (source.expectedApprovedId !== null)
    query.set('expectedApprovedJobId', source.expectedApprovedId);
  if (expectedDraftJobId) query.set('expectedDraftJobId', expectedDraftJobId);
  return client.request(`/scores/${segment(scoreId)}/accompaniment/file?${query}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/vnd.recordare.musicxml+xml' },
    body: source.blob,
  });
}

export function approveRecognizedNotes(
  client: ApiClient,
  scoreId: string,
  draftJobId: string | null,
  expectedApprovedJobId: string | null,
  trimMeasureOverruns = false,
  review?: AccompanimentReview,
): Promise<void> {
  return client.put(`/scores/${segment(scoreId)}/accompaniment`, {
    draftJobId,
    expectedApprovedJobId,
    ...(trimMeasureOverruns ? { trimMeasureOverruns } : {}),
    ...(review ? { review, preserveVersions: true } : {}),
  });
}

export async function createOmrDraft(
  client: ApiClient,
  scoreId: string,
  expectedMeasureMapRevision: number,
): Promise<OmrDraft> {
  return client.post<OmrDraft>(`/scores/${segment(scoreId)}/omr-drafts`, {
    expectedMeasureMapRevision,
  });
}

export async function getLatestOmrDraft(
  client: ApiClient,
  scoreId: string,
): Promise<OmrDraft | null> {
  return client.get<OmrDraft | null>(`/scores/${segment(scoreId)}/omr-drafts/latest`);
}

export async function getOmrDraft(client: ApiClient, jobId: string): Promise<OmrDraft> {
  return client.get<OmrDraft>(`/omr-drafts/${segment(jobId)}`);
}

export function measureMapFromOmrDraft(draft: OmrDraft): LocalMeasureMap {
  if (draft.status !== 'succeeded') {
    throw new Error('완료되지 않은 OMR 작업은 마디 맵으로 바꿀 수 없습니다.');
  }
  return {
    scoreId: draft.scoreId,
    measureNumberOffset: 0,
    regions: draft.regions.map((region, index) => ({
      id: `${draft.id}:${index}`,
      ...region,
    })),
    updatedAt: draft.updatedAt,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const numberOr = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

export function annotationFromRecord(record: AnnotationRecord): VersionedAnnotation {
  const legacy = legacyPen(record.data);
  const kind = legacy
    ? 'pen'
    : record.data.kind === 'pen' || record.data.kind === 'stamp' || record.data.kind === 'text'
      ? record.data.kind
      : 'text';
  const measureNumber = numberOr(record.data.measureNumber, Number.NaN);
  return {
    id: record.id,
    scoreId: record.scoreId,
    scope: record.scope,
    kind,
    ...(legacy ? { legacyPen: legacy } : {}),
    page: legacy?.pages[0] ?? Math.max(1, Math.trunc(numberOr(record.data.page, 1))),
    ...(Number.isFinite(measureNumber) && measureNumber >= 1
      ? { measureNumber: Math.trunc(measureNumber) }
      : {}),
    payload: legacy ? {} : isRecord(record.data.payload) ? record.data.payload : {},
    updatedAt: record.updatedAt,
    revision: record.revision,
    authorId: record.authorId,
    ...(record.authorName ? { authorName: record.authorName } : {}),
  };
}

function annotationData(annotation: LocalAnnotation): Record<string, unknown> {
  return {
    kind: annotation.kind,
    page: annotation.page,
    ...(annotation.measureNumber === undefined ? {} : { measureNumber: annotation.measureNumber }),
    payload: annotation.payload,
  };
}

export async function listAnnotations(
  client: ApiClient,
  scoreId: string,
): Promise<VersionedAnnotation[]> {
  const records = await client.get<AnnotationRecord[]>(`/scores/${segment(scoreId)}/annotations`);
  return records.map(annotationFromRecord);
}

export async function listRepertoireAnnotations(
  client: ApiClient,
  repertoireId: string,
): Promise<VersionedAnnotation[]> {
  const records = await client.get<AnnotationRecord[]>(
    `/repertoire/${segment(repertoireId)}/annotations`,
  );
  return records.map(annotationFromRecord);
}

export async function createAnnotation(
  client: ApiClient,
  annotation: LocalAnnotation,
): Promise<VersionedAnnotation> {
  const record = await client.post<AnnotationRecord>(
    `/scores/${segment(annotation.scoreId)}/annotations`,
    { scope: annotation.scope, data: annotationData(annotation) },
  );
  return annotationFromRecord(record);
}

export async function updateAnnotation(
  client: ApiClient,
  annotation: VersionedAnnotation,
  scope?: LocalAnnotation['scope'],
): Promise<VersionedAnnotation> {
  if (annotation.revision === undefined) {
    throw new Error('서버 필기 revision이 없어 수정할 수 없습니다. 목록을 새로고침해 주세요.');
  }
  const record = await client.put<AnnotationRecord>(`/annotations/${segment(annotation.id)}`, {
    expectedRevision: annotation.revision,
    ...(scope !== undefined ? { scope } : {}),
    data: annotationData(annotation),
  });
  return annotationFromRecord(record);
}

export async function deleteAnnotation(
  client: ApiClient,
  annotationId: string,
  expectedRevision?: number,
): Promise<void> {
  const query = expectedRevision === undefined ? '' : `?expectedRevision=${expectedRevision}`;
  await client.delete(`/annotations/${segment(annotationId)}${query}`);
}

export async function createMusicXmlDraft(
  client: ApiClient,
  repertoireId: string,
  file: File,
  signal?: AbortSignal,
): Promise<MusicXmlDraft> {
  const body = new FormData();
  body.append('file', file, file.name);
  return client.request<MusicXmlDraft>(`/repertoire/${segment(repertoireId)}/musicxml/draft`, {
    method: 'POST',
    body,
    ...(signal ? { signal } : {}),
  });
}
