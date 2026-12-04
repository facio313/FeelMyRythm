import { AnnotatedPdfExport } from '../components/AnnotatedPdfExport';
import { OmrMovementDownload } from '../components/OmrMovementDownload';
import { penPoints, projectMeasureAnnotations } from '../lib/scoreAnnotations';
import { ScorePracticeSpeed } from '../components/ScorePracticeSpeed';
import { ScoreConcertPitch } from '../components/ScoreConcertPitch';
import { requireConcertAHz, type ConcertAPreset } from '@feelmyrythm/audio';
import { readTunerA4 } from '../lib/tunerPreference';
import { ScorePracticeLoop } from '../components/ScorePracticeLoop';
import { ORIGINAL_SPEED, practiceSpeedRatio } from '../lib/scorePracticeSpeed';
import { PracticeLibrary } from '../components/PracticeLibrary';
import { SharedPracticeLibrary } from '../components/SharedPracticeLibrary';
import { loadSharedPractice } from '../lib/sharedPractice';
import { ScoreMeasureIndex } from '../components/ScoreMeasureIndex';
import { ScoreBeatGuide } from '../components/ScoreBeatGuide';
import { followScoreRegion } from '../lib/scoreViewport';
import { LocalAccompanimentFile } from '../components/LocalAccompanimentFile';
import {
  RecognizedAccompaniment,
  RecognizedNoteReview,
} from '../components/RecognizedAccompaniment';
import type { ReviewRegion } from '../components/OmrMeasureReview';
import type { ScoreRegion } from '../lib/musicxml-layout';
import { ScoreAccompanimentControls } from '../components/ScoreAccompanimentControls';
import { parseMusicXmlAccompaniment, type MusicXmlPart } from '../lib/musicxml-accompaniment';
import {
  assertValidTempoMap,
  expandTimeline,
  type PracticeLoop,
  beatsPerMeasure,
  tempoAtMeasureStart,
  type TempoMap,
} from '@feelmyrythm/core';
import type { components } from '@feelmyrythm/protocol';
import {
  BeatVisualizer,
  Button,
  Card,
  EmptyState,
  Field,
  StatusBadge,
  useToast,
} from '@feelmyrythm/ui';
import {
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileMusic,
  FileText,
  Highlighter,
  Map as MapIcon,
  MousePointer2,
  PenLine,
  Play,
  Save,
  Square,
  Stamp,
  Trash2,
  Type,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { PdfPage } from '../components/PdfPage';
import { ScoreImage } from '../components/ScoreImage';
import { MarkdownContent } from '../components/MarkdownContent';
import { type ApiClient, ApiError } from '../lib/api';
import { AnnotationSyncClient, type AnnotationConnectionState } from '../lib/annotationClient';
import { useAuth } from '../lib/auth';
import { localDb, type LocalMeasureMap, type LocalScore } from '../lib/localDb';
import {
  isCompressedMusicXml,
  isMusicXmlName,
  MUSIC_XML_FILES,
  musicXmlToTempoMap,
  readMusicXml,
  renderMusicXml,
} from '../lib/musicxml';
import { managedLocalSsoModeEnabled } from '../lib/runtimeMode';
import {
  listPracticeLogs,
  practiceAnchorMarkers,
  type PracticeAnchorMarker,
} from '../lib/practiceApi';
import {
  canonicalMeasureNumber,
  createAnnotation,
  createMusicXmlDraft,
  createOmrDraft,
  deleteAnnotation as deleteRemoteAnnotation,
  downloadScore,
  getMeasureMap as getRemoteMeasureMap,
  getOmrDraft,
  getLatestOmrDraft,
  getScore as getRemoteScore,
  listRepertoireAnnotations,
  listScores as listRemoteScores,
  localScoreListItem,
  measureMapFromOmrDraft,
  putMeasureMap as putRemoteMeasureMap,
  scoreMeasureNumber,
  scoreListItem,
  tempoMapFromMusicXmlDraft,
  updateAnnotation,
  updateScoreSettings,
  uploadScore,
  type MusicXmlDraft,
  type OmrDraft,
  type ScoreListItem,
  type ScoreRecord,
  type VersionedAnnotation,
} from '../lib/scoreApi';
import { useAsync } from '../lib/useAsync';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';
import {
  useMetronome,
  type MetronomeController,
  type MetronomePosition,
} from '../lib/useMetronome';

interface NormalizedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type ServerTempoMap = components['schemas']['TempoMapOut'];
type AnnotationMode = 'view' | 'system' | 'boundaries' | 'pen' | 'text' | 'stamp';
type AnnotationScope = 'private' | 'project';

interface PenPoint {
  x: number;
  y: number;
}

interface PendingTempoDraft {
  draft: MusicXmlDraft;
  filename: string;
  repertoireItemId: string;
  expectedRevision: number;
  mapId: string;
}

function annotationRevision(annotation: unknown, fallback = 0): number {
  if (typeof annotation !== 'object' || annotation === null || !('revision' in annotation)) {
    return fallback;
  }
  const revision = annotation.revision;
  return typeof revision === 'number' && Number.isInteger(revision) ? revision : fallback;
}

function localPracticeMarkers(repertoireItemId: string, scoreId: string): PracticeAnchorMarker[] {
  try {
    const raw = localStorage.getItem(`fmr.practice.${repertoireItemId}`);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry): PracticeAnchorMarker[] => {
      if (typeof entry !== 'object' || entry === null) return [];
      const value = entry as Record<string, unknown>;
      const measureNumber = Number(value.measureNumber);
      if (!Number.isInteger(measureNumber) || measureNumber < 1) return [];
      return [
        {
          logId: typeof value.id === 'string' ? value.id : crypto.randomUUID(),
          authorName: typeof value.authorDisplayName === 'string' ? value.authorDisplayName : '나',
          content: typeof value.bodyMarkdown === 'string' ? value.bodyMarkdown : '',
          measureNumber,
          scoreId,
        },
      ];
    });
  } catch {
    return [];
  }
}

const noAccompanimentParts: MusicXmlPart[] = [];
const MUSIC_XML_MIME = 'application/vnd.recordare.musicxml+xml';

async function scoreContentType(file: File): Promise<string> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.musicmxl'))
    return (await isCompressedMusicXml(file)) ? 'application/zip' : MUSIC_XML_MIME;
  if (file.type && file.type !== 'application/octet-stream') return file.type;
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.mxl')) return 'application/zip';
  if (isMusicXmlName(lower)) return MUSIC_XML_MIME;
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return file.type;
}

function supportsScore(file: File, contentType: string): boolean {
  return (
    contentType === 'application/pdf' ||
    contentType.startsWith('image/') ||
    contentType.includes('musicxml') ||
    isMusicXmlName(file.name)
  );
}

function isNetworkFailure(error: unknown): boolean {
  return error instanceof TypeError && /fetch|network|load/i.test(error.message);
}

async function readScoreTempoMap(client: ApiClient, repertoireId: string) {
  const path = `/repertoire/${encodeURIComponent(repertoireId)}/tempomap`;
  try {
    return await client.get<ServerTempoMap>(path);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
    // A missing or inaccessible repertoire may also return 404.
    const history = await client
      .get<components['schemas']['TempoMapRevisionSummary'][]>(`${path}/history`)
      .catch((reason: unknown) => {
        if (!isNetworkFailure(reason)) throw reason;
        throw new Error('이 곡의 템포맵 버전 기록을 확인하지 못했습니다. 다시 시도해 주세요.', {
          cause: reason,
        });
      });
    if (Array.isArray(history) && history.length === 0) return undefined;
    throw error;
  }
}

function nextMeasureNumber(map?: LocalMeasureMap): number {
  return Math.max(0, ...(map?.regions.map((region) => region.measureNumber) ?? [])) + 1;
}

function draftSectionSummary(section: Record<string, unknown>, index: number): string {
  const start = Number(section.startMeasure);
  const end = Number(section.endMeasure);
  const bpm = Number(section.bpm);
  const signature = section.timeSignature;
  const signatureRecord =
    typeof signature === 'object' && signature !== null
      ? (signature as Record<string, unknown>)
      : undefined;
  const num = signatureRecord?.num;
  const denom = signatureRecord?.denom;
  const meter = `${typeof num === 'number' || typeof num === 'string' ? num : '?'}/${
    typeof denom === 'number' || typeof denom === 'string' ? denom : '?'
  }`;
  return `구간 ${index + 1}: ${Number.isFinite(start) ? start : '?'}–${Number.isFinite(end) ? end : '?'}마디 · ${meter} · ${Number.isFinite(bpm) ? bpm : '?'} BPM`;
}

function draftJumpSummary(jump: Record<string, unknown>, index: number): string {
  const type = typeof jump.type === 'string' ? jump.type : `이동 ${index + 1}`;
  const details = ['startMeasure', 'endMeasure', 'fromMeasure', 'targetMeasure', 'times', 'pass']
    .flatMap((key) =>
      typeof jump[key] === 'number' || typeof jump[key] === 'string'
        ? [`${key} ${String(jump[key])}`]
        : [],
    )
    .join(' · ');
  return details ? `${type} · ${details}` : type;
}

export async function localScoreFromRemote(
  record: ScoreRecord,
  downloaded: Blob,
): Promise<LocalScore> {
  let blob = downloaded;
  let mimeType = record.contentType;
  if (isMusicXmlName(record.filename)) {
    const source = new File([downloaded], record.filename, { type: record.contentType });
    const xml = await readMusicXml(source);
    blob = new Blob([xml], { type: MUSIC_XML_MIME });
    mimeType = MUSIC_XML_MIME;
  }
  return localScoreWithMetadata(record, blob, mimeType);
}

function localScoreWithMetadata(record: ScoreRecord, blob: Blob, mimeType: string): LocalScore {
  return {
    id: record.id,
    repertoireItemId: record.repertoireId,
    name: record.filename,
    kind: record.kind,
    ...(record.instrument ? { instrument: record.instrument } : {}),
    mimeType,
    blob,
    updatedAt: record.updatedAt,
  };
}

export function mergeRemoteScoreMetadata(record: ScoreRecord, score: LocalScore): LocalScore {
  return localScoreWithMetadata(record, score.blob, score.mimeType);
}

export function omrDraftCreationAvailableInCurrentBuild(): boolean {
  return !managedLocalSsoModeEnabled();
}

function omrFailureMessage(error: string | null): string {
  if (error === 'Audiveris recognition timed out')
    return '제한 시간 안에 악보 인식을 마치지 못했습니다.';
  if (error === 'Audiveris executable is not installed on the server')
    return '서버에 악보 인식기가 설치되어 있지 않습니다.';
  if (error === 'Audiveris did not recognize any measures')
    return '악보에서 마디를 찾지 못했습니다. 사진이라면 페이지 정면에서 다시 촬영해 보세요.';
  return error && /[가-힣]/u.test(error) ? error : '악보 인식을 마치지 못했습니다.';
}

function MusicXmlPage({
  blob,
  onLayout,
}: {
  blob: Blob;
  onLayout: (blob: Blob, regions: ScoreRegion[], warnings: string[]) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [renderError, setRenderError] = useState<string>();
  const [renderAttempt, setRenderAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const reportError = (error: unknown) => {
      if (!controller.signal.aborted) {
        setRenderError(
          error instanceof Error ? error.message : 'MusicXML을 렌더링하지 못했습니다.',
        );
      }
    };
    void blob
      .text()
      .then(async (xml) => {
        if (controller.signal.aborted || !containerRef.current) return;
        await renderMusicXml(
          containerRef.current,
          xml,
          controller.signal,
          reportError,
          (regions, warnings) => onLayout(blob, regions, warnings),
        );
        if (!controller.signal.aborted) setRenderError(undefined);
      })
      .catch(reportError);
    return () => {
      controller.abort();
    };
  }, [blob, renderAttempt, onLayout]);
  return (
    <>
      {renderError ? (
        <div className="score-render-error" role="alert">
          <strong>MusicXML 악보를 표시하지 못했습니다.</strong>
          <span>{renderError}</span>
          <Button
            onClick={() => {
              setRenderError(undefined);
              setRenderAttempt((current) => current + 1);
            }}
          >
            다시 시도
          </Button>
        </div>
      ) : null}
      <div ref={containerRef} className="musicxml-sheet" hidden={Boolean(renderError)} />
    </>
  );
}

function ScoreSurface({
  preparePage,
  prepareAdjacent,
  score,
  page,
  onPageCount,
  onMusicXmlLayout,
}: {
  onMusicXmlLayout: (blob: Blob, regions: ScoreRegion[], warnings: string[]) => void;
  prepareAdjacent: boolean;
  preparePage: number | undefined;
  score: LocalScore;
  page: number;
  onPageCount: (count: number) => void;
}) {
  if (score.mimeType === 'application/pdf') {
    return (
      <PdfPage
        blob={score.blob}
        pageNumber={page}
        prepareAdjacent={prepareAdjacent}
        preparePage={preparePage}
        onPageCount={onPageCount}
      />
    );
  }
  if (score.mimeType.includes('musicxml') || score.name.endsWith('.musicxml')) {
    return <MusicXmlPage blob={score.blob} onLayout={onMusicXmlLayout} />;
  }
  if (score.mimeType.startsWith('image/')) {
    return <ScoreImage blob={score.blob} name={score.name} />;
  }
  return <div className="unsupported-score">이 악보 형식은 미리보기를 지원하지 않습니다.</div>;
}

export interface SynchronizedScorePlayback {
  tempoMap: TempoMap;
  playing: boolean;
  position: MetronomePosition;
  frameSource: MetronomeController['frameSource'];
}

export interface ScoresPageProps {
  repertoireItemId?: string;
  synchronizedPlayback?: SynchronizedScorePlayback;
  sessionActions?: HTMLElement | null;
}

export function ScoresPage({ synchronizedPlayback, ...props }: ScoresPageProps = {}) {
  if (synchronizedPlayback) {
    return (
      <ScoresPageContent
        key={props.repertoireItemId}
        {...props}
        playbackMap={synchronizedPlayback.tempoMap}
        metronome={synchronizedPlayback}
      />
    );
  }
  return <StandaloneScoresPage {...props} />;
}

function StandaloneScoresPage(props: Omit<ScoresPageProps, 'synchronizedPlayback'>) {
  const [playbackMap, setPlaybackMap] = useState<TempoMap>(() => createDefaultTempoMap());
  const metronome = useMetronome(playbackMap, 'score');
  return (
    <ScoresPageContent
      {...props}
      playbackMap={playbackMap}
      setPlaybackMap={setPlaybackMap}
      metronome={metronome}
      localController={metronome}
    />
  );
}

function ScoresPageContent({
  repertoireItemId: explicitRepertoireId,
  playbackMap,
  setPlaybackMap,
  metronome,
  localController,
  sessionActions,
}: {
  repertoireItemId?: string;
  playbackMap: TempoMap;
  setPlaybackMap?: (map: TempoMap) => void;
  metronome: Pick<MetronomeController, 'playing' | 'position' | 'frameSource'>;
  localController?: MetronomeController;
  sessionActions?: HTMLElement | null;
}) {
  const embedded = !localController;
  const [embeddedScoreId, setEmbeddedScoreId] = useState<string>();
  const { scoreId: routeScoreId, repertoireItemId: routeRepertoireId } = useParams<{
    scoreId?: string;
    repertoireItemId?: string;
  }>();
  const scoreId = embedded ? embeddedScoreId : routeScoreId;
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { notify } = useToast();
  const { client, tokens, user } = useAuth();
  const queryString = searchParams.toString();
  const queryRepertoireId = searchParams.get('repertoire')?.trim() || undefined;
  const requestedMeasure = Number(searchParams.get('measure'));
  const initialMeasure =
    Number.isInteger(requestedMeasure) && requestedMeasure > 0 ? requestedMeasure : 1;
  const repertoireItemId = explicitRepertoireId ?? routeRepertoireId ?? queryRepertoireId;
  const activeRepertoireIdRef = useRef(repertoireItemId);
  const remoteMode = Boolean(user && repertoireItemId);
  const omrDraftCreationEnabled = omrDraftCreationAvailableInCurrentBuild();
  const remoteCacheScope = useMemo(() => ({ userId: user?.id ?? '' }), [user?.id]);
  const inputRef = useRef<HTMLInputElement>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const keyboardPartFocusIdRef = useRef<string | null>(null);
  const [selected, setSelected] = useState<LocalScore>();
  const requestedVersionId = !embedded
    ? searchParams.get(repertoireItemId ? 'sharedPractice' : 'practiceVersion')
    : null;
  const versionSource = selected?.id === scoreId ? selected : undefined;
  const practice = useAsync(async () => {
    if (!requestedVersionId || !versionSource) return null;
    const version = repertoireItemId
      ? remoteMode
        ? await loadSharedPractice(client, repertoireItemId, versionSource.id, requestedVersionId)
        : undefined
      : await localDb.getPracticeVersion(requestedVersionId);
    if (!version || version.scoreId !== versionSource.id)
      throw new Error('이 악보의 연습 버전을 찾지 못했습니다.');
    assertValidTempoMap(version.tempoMap);
    practiceSpeedRatio(version.practiceSpeedPercent ?? ORIGINAL_SPEED);
    const concertAHz = requireConcertAHz(version.concertAHz);
    if (version.practiceLoop)
      expandTimeline(version.tempoMap, { practiceLoop: version.practiceLoop });
    const blob = versionSource.mimeType.includes('musicxml')
      ? versionSource.blob
      : version.accompaniment?.xml;
    const parts =
      blob && version.selectedPartIds.length
        ? parseMusicXmlAccompaniment(await blob.text(), {
            useOmrReleases: Boolean(
              'recognizedReview' in version && version.recognizedReview?.trimmed,
            ),
          }).parts.filter((part) => version.selectedPartIds.includes(part.id))
        : [];
    const withdrawn = 'accompanimentWithdrawn' in version && version.accompanimentWithdrawn;
    if (repertoireItemId && !withdrawn && parts.length !== version.selectedPartIds.length) {
      throw new Error('저장한 반주 파트를 원본에서 찾지 못했습니다.');
    }
    return { version, parts, withdrawn, concertAHz };
  }, [requestedVersionId, versionSource, client, repertoireItemId, remoteMode, user?.id]);
  const practiceVersion = practice.data?.version;
  const versionKind =
    practiceVersion && 'kind' in practiceVersion ? practiceVersion.kind : undefined;
  const versionInstrument =
    practiceVersion && 'instrument' in practiceVersion ? practiceVersion.instrument : undefined;
  const versionOffset = practiceVersion
    ? (practiceVersion.measureMap?.measureNumberOffset ?? 0)
    : '';
  const missingMetadata = practiceVersion
    ? '버전에 기록되지 않음'
    : practice.error
      ? '버전 정보 확인 불가'
      : '버전 불러오는 중…';
  const recognizedReview =
    practiceVersion && 'recognizedReview' in practiceVersion
      ? practiceVersion.recognizedReview
      : undefined;
  const locationKey = useLocation().key;
  const deviceA4 = useMemo(
    () => (!embedded && versionSource && !requestedVersionId ? readTunerA4() : 440),
    [embedded, versionSource, requestedVersionId],
  );
  const [startingScoreAudio, setStartingScoreAudio] = useState<{
    locationKey: string;
    score: Blob;
  }>();
  const accompanimentBusy =
    metronome.playing ||
    Boolean(
      startingScoreAudio &&
      startingScoreAudio.locationKey === locationKey &&
      startingScoreAudio.score === versionSource?.blob,
    );
  const [tuningChoice, setTuningChoice] = useState<{
    locationKey: string;
    score: Blob;
    hz: ConcertAPreset;
  }>();
  const concertAHz = requestedVersionId
    ? (practice.data?.concertAHz ?? 440)
    : tuningChoice &&
        tuningChoice.locationKey === locationKey &&
        tuningChoice.score === versionSource?.blob
      ? tuningChoice.hz
      : deviceA4;
  const [speedChoice, setSpeedChoice] = useState<{
    locationKey: string;
    scoreId: string;
    percent: number;
  }>();
  const practiceSpeedPercent =
    speedChoice && speedChoice.locationKey === locationKey && speedChoice.scoreId === scoreId
      ? speedChoice.percent
      : (practiceVersion?.practiceSpeedPercent ?? ORIGINAL_SPEED);
  const [loopChoice, setLoopChoice] = useState<{
    locationKey: string;
    scoreId: string;
    map: TempoMap;
    loop: PracticeLoop | undefined;
  }>();
  const practiceLoop =
    loopChoice &&
    loopChoice.locationKey === locationKey &&
    loopChoice.scoreId === scoreId &&
    loopChoice.map === playbackMap
      ? loopChoice.loop
      : practiceVersion?.practiceLoop;
  const browseDuringPlayback = embedded || Boolean(practiceLoop && metronome.playing);
  const [countInChoice, setCountInChoice] = useState<{
    scoreId: string;
    versionId: string | null;
    enabled: boolean;
  }>();
  const withCountIn =
    countInChoice &&
    countInChoice.scoreId === scoreId &&
    countInChoice.versionId === requestedVersionId
      ? countInChoice.enabled
      : (practiceVersion?.withCountIn ?? true);
  const [accompanimentSelection, setAccompanimentSelection] = useState<{
    sourceScore: Blob;
    versionId?: string | null;
    jobId?: string;
    approved?: boolean;
    blob: Blob;
    parts: MusicXmlPart[];
  }>();
  const accompanimentBlob = embedded
    ? undefined
    : selected?.mimeType.includes('musicxml')
      ? selected.blob
      : practiceVersion
        ? practiceVersion.accompaniment?.xml
        : remoteMode
          ? undefined
          : selected?.accompaniment?.xml;
  const accompanimentParts =
    !embedded &&
    selected &&
    accompanimentSelection?.sourceScore === selected.blob &&
    (accompanimentSelection.versionId ?? null) === requestedVersionId &&
    (remoteMode || accompanimentSelection.blob === accompanimentBlob)
      ? accompanimentSelection.parts
      : (practice.data?.parts ?? noAccompanimentParts);
  const hasPitchedNotes = useMemo(
    () =>
      accompanimentParts.some((part) =>
        part.measures.some((measure) =>
          measure.notes.some((note) => !note.percussion && note.velocity !== 0),
        ),
      ),
    [accompanimentParts],
  );
  const [beatClickChoice, setBeatClickChoice] = useState<{
    locationKey: string;
    scoreId: string;
    enabled: boolean;
  }>();
  const withBeatClicks =
    !accompanimentParts.length ||
    (beatClickChoice?.locationKey === locationKey && beatClickChoice.scoreId === scoreId
      ? beatClickChoice.enabled
      : (practiceVersion?.withBeatClicks ?? true));
  const releaseAccompaniment = useCallback((blob: Blob) => {
    setAccompanimentSelection((current) => (current?.blob === blob ? undefined : current));
  }, []);
  const stopScorePlayback = localController?.stop;
  useEffect(
    () => () => stopScorePlayback?.(),
    [stopScorePlayback, scoreId, repertoireItemId, requestedVersionId, user?.id],
  );
  const activeScoreIdRef = useRef(scoreId);
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [storedMeasureMap, setMeasureMap] = useState<LocalMeasureMap>();
  const measureMap = practiceVersion ? practiceVersion.measureMap : storedMeasureMap;
  const [engravingLayout, setEngravingLayout] = useState<{
    blob: Blob;
    regions: ScoreRegion[];
    warnings: string[];
  }>();
  const onMusicXmlLayout = useCallback(
    (blob: Blob, regions: ScoreRegion[], warnings: string[]) =>
      setEngravingLayout({ blob, regions, warnings }),
    [],
  );
  const navigationRegions = useMemo<ScoreRegion[]>(() => {
    const saved = selected && measureMap?.scoreId === selected.id ? measureMap.regions : [];
    if (!selected || engravingLayout?.blob !== selected.blob) return saved;
    // Explicitly mapped bars take precedence over renderer-generated geometry.
    const mapped = new Set(saved.map((region) => region.measureNumber));
    return [
      ...saved,
      ...engravingLayout.regions.filter((region) => !mapped.has(region.measureNumber)),
    ];
  }, [selected, engravingLayout, measureMap]);
  const indexedMeasures = useMemo(() => {
    const offset = measureMap?.measureNumberOffset ?? 0;
    const byMeasure = new Map<number, ScoreRegion>();
    for (const region of navigationRegions) {
      const canonical = canonicalMeasureNumber(region.measureNumber, offset);
      if (canonical !== undefined && !byMeasure.has(canonical)) byMeasure.set(canonical, region);
    }
    return [...byMeasure].sort(([a], [b]) => a - b);
  }, [measureMap?.measureNumberOffset, navigationRegions]);
  const [measureMapRevision, setMeasureMapRevision] = useState(0);
  const [annotations, setAnnotations] = useState<VersionedAnnotation[]>([]);
  const annotationVersionsRef = useRef(new Map<string, { revision: number; deleted: boolean }>());
  const [annotationConnectionState, setAnnotationConnectionState] =
    useState<AnnotationConnectionState>('idle');
  const [currentMeasure, setCurrentMeasure] = useState(initialMeasure);
  const currentMeasureRef = useRef(initialMeasure);
  const [mode, setMode] = useState<AnnotationMode>('view');
  const [toolsOpen, setToolsOpen] = useState(false);
  const [changingScopeId, setChangingScopeId] = useState<string>();
  const [annotationScope, setAnnotationScope] = useState<AnnotationScope>('private');
  const [systemRect, setSystemRect] = useState<NormalizedRect>();
  const [dragStart, setDragStart] = useState<{ x: number; y: number }>();
  const [activePenPoints, setActivePenPoints] = useState<PenPoint[]>([]);
  const activeSurfacePointerIdRef = useRef<number | null>(null);
  const [boundaries, setBoundaries] = useState<number[]>([]);
  const [firstMeasure, setFirstMeasure] = useState(1);
  const [keyboardRegion, setKeyboardRegion] = useState({ x: 10, y: 10, w: 80, h: 15 });
  const [annotationText, setAnnotationText] = useState('crescendo');
  const [practiceMarkers, setPracticeMarkers] = useState<PracticeAnchorMarker[]>([]);
  const [scoreKind, setScoreKind] = useState<'full' | 'part'>('full');
  const [instrument, setInstrument] = useState('');
  const [measureNumberOffset, setMeasureNumberOffset] = useState(0);
  const [pendingTempoDraft, setPendingTempoDraft] = useState<PendingTempoDraft>();
  const mappingButtonRef = useRef<HTMLButtonElement>(null);
  const accompanimentPanelRef = useRef<HTMLDetailsElement>(null);
  const [pollAttempt, setPollAttempt] = useState(0);
  const [omrRequesting, setOmrRequesting] = useState(false);
  const [omrPollingError, setOmrPollingError] = useState<string>();
  const [omrInspection, setOmrInspection] = useState<{
    blob: Blob;
    region: ReviewRegion;
    current: number;
  }>();
  const [showOmrPreview, setShowOmrPreview] = useState(false);
  const [savingMetadata, setSavingMetadata] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [usingOfflineCache, setUsingOfflineCache] = useState(false);
  const [localPlaybackReady, setPlaybackReady] = useState(false);
  const playbackReady =
    embedded ||
    (localPlaybackReady &&
      (!requestedVersionId || (practiceVersion && playbackMap === practiceVersion.tempoMap)));
  const [linkingTempoMap, setLinkingTempoMap] = useState(false);
  const playbackLoad = useRef<AbortController | undefined>(undefined);
  const [playbackNotice, setPlaybackNotice] = useState<
    { tone: 'empty' } | { message: string; tone: 'warning' | 'danger' }
  >();
  const [uploading, setUploading] = useState(false);
  const [scoreLoadError, setScoreLoadError] = useState<string>();
  const [scoreDataWarnings, setScoreDataWarnings] = useState<string[]>([]);
  const [scoreReloadToken, setScoreReloadToken] = useState(0);
  const [autoPageFollowing, setAutoPageFollowing] = useState(true);
  const [inspectedMeasure, setInspectedMeasure] = useState<number>();
  const [scoreZoom, setScoreZoom] = useState(1);

  useLayoutEffect(() => {
    activeScoreIdRef.current = scoreId;
  }, [scoreId]);

  useEffect(() => {
    const pendingScoreId = keyboardPartFocusIdRef.current;
    if (!pendingScoreId || pendingScoreId !== scoreId) return;
    const frame = window.requestAnimationFrame(() => {
      const tab = document.getElementById(`score-part-tab-${pendingScoreId}`);
      tab?.focus({ preventScroll: true });
      if (document.activeElement === tab) keyboardPartFocusIdRef.current = null;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [scoreId]);

  useLayoutEffect(() => {
    activeRepertoireIdRef.current = repertoireItemId;
  }, [repertoireItemId]);

  const scorePath = useCallback(
    (nextScoreId?: string): string => {
      if (routeRepertoireId) {
        const root = `/repertoire/${encodeURIComponent(routeRepertoireId)}/scores`;
        return nextScoreId ? `${root}/${encodeURIComponent(nextScoreId)}` : root;
      }
      const root = nextScoreId ? `/scores/${encodeURIComponent(nextScoreId)}` : '/scores';
      if (!queryRepertoireId) return root;
      const params = new URLSearchParams(queryString);
      params.delete('sharedPractice');
      params.set('repertoire', queryRepertoireId);
      if (nextScoreId) params.set('measure', String(currentMeasureRef.current));
      return `${root}?${params.toString()}`;
    },
    [queryRepertoireId, queryString, routeRepertoireId],
  );

  const openScore = useCallback(
    (nextScoreId: string, replace = false) => {
      if (embedded) {
        setEmbeddedScoreId(nextScoreId);
      } else {
        void navigate(scorePath(nextScoreId), { replace });
      }
    },
    [embedded, navigate, scorePath],
  );

  const scores = useAsync<ScoreListItem[]>(async () => {
    if (remoteMode && repertoireItemId) {
      try {
        const records = await listRemoteScores(client, repertoireItemId);
        try {
          const remoteIds = new Set(records.map((record) => record.id));
          const cachedIds = await localDb.listCachedScoreIds(repertoireItemId, remoteCacheScope);
          await Promise.all(
            cachedIds
              .filter((id) => !remoteIds.has(id))
              .map((id) => localDb.deleteScore(id, remoteCacheScope)),
          );
        } catch (cacheError) {
          notify({
            title: '오프라인 악보 목록을 정리하지 못했습니다.',
            description: cacheError instanceof Error ? cacheError.message : String(cacheError),
            tone: 'info',
          });
        }
        return records.filter((score) => score.uploadStatus === 'ready').map(scoreListItem);
      } catch (error) {
        if (!isNetworkFailure(error)) throw error;
        const cached = await localDb.listScoreSummaries(repertoireItemId, remoteCacheScope);
        if (cached.length) return cached.map(localScoreListItem);
        throw error;
      }
    }
    return (await localDb.listScoreSummaries()).map(localScoreListItem);
  }, [client, notify, remoteCacheScope, remoteMode, repertoireItemId]);

  const repertoireAccess = useAsync<{ role: 'owner' | 'leader' | 'member' }>(
    async () =>
      remoteMode && repertoireItemId
        ? client.get(`/repertoire/${encodeURIComponent(repertoireItemId)}/access`)
        : { role: 'owner' },
    [client, remoteMode, repertoireItemId],
  );
  const canManageScores =
    !requestedVersionId &&
    (!remoteMode ||
      repertoireAccess.data?.role === 'owner' ||
      repertoireAccess.data?.role === 'leader');

  const recoverableScoreId =
    omrDraftCreationEnabled &&
    remoteMode &&
    canManageScores &&
    !usingOfflineCache &&
    selected?.id === scoreId &&
    (selected?.mimeType === 'application/pdf' || selected?.mimeType.startsWith('image/'))
      ? scoreId
      : undefined;
  const omrUserId = user?.id;
  const omrScope = useMemo(
    () =>
      recoverableScoreId && omrUserId
        ? { scoreId: recoverableScoreId, client, userId: omrUserId }
        : undefined,
    [client, recoverableScoreId, omrUserId],
  );
  const activeOmrScope = useRef(omrScope);
  useLayoutEffect(() => {
    activeOmrScope.current = omrScope;
  }, [omrScope]);
  const latestOmr = useAsync(
    async () => (omrScope ? getLatestOmrDraft(omrScope.client, omrScope.scoreId) : null),
    [omrScope],
  );
  const [omrUpdate, setOmrUpdate] = useState<{
    scope: NonNullable<typeof omrScope>;
    job: OmrDraft;
  }>();
  const omrDraft =
    omrUpdate && omrUpdate.scope === omrScope ? omrUpdate.job : (latestOmr.data ?? undefined);

  const localTempoMaps = useAsync<TempoMap[]>(
    async () => (remoteMode || embedded ? [] : localDb.listTempoMaps()),
    [embedded, remoteMode, selected?.tempoMapId],
  );

  useEffect(() => {
    if (!setPlaybackMap) return;
    const load = new AbortController();
    playbackLoad.current = load;
    void (async () => {
      await Promise.resolve();
      if (load.signal.aborted) return;
      setPlaybackReady(false);
      setPlaybackNotice(undefined);
      try {
        if (requestedVersionId) {
          if (practiceVersion) {
            setPlaybackMap(practiceVersion.tempoMap);
            setPlaybackReady(true);
          }
          return;
        }
        if (remoteMode && repertoireItemId) {
          const response = await readScoreTempoMap(client, repertoireItemId);
          if (load.signal.aborted) return;
          if (!response) {
            setPlaybackNotice({ tone: 'empty' });
            return;
          }
          const data: unknown = response.data;
          assertValidTempoMap(data);
          const map = { ...data, repertoireItemId, revision: response.revision };
          setPlaybackMap(map);
          setPlaybackReady(true);
          try {
            await localDb.putTempoMap(map, remoteCacheScope);
          } catch (cacheError) {
            if (!load.signal.aborted) {
              notify({
                title: '재생은 준비됐지만 템포맵 사본을 저장하지 못했습니다.',
                description: cacheError instanceof Error ? cacheError.message : String(cacheError),
                tone: 'info',
              });
            }
          }
          return;
        }
        if (!selected) return;
        const localMap = selected.tempoMapId
          ? await localDb.getTempoMap(selected.tempoMapId)
          : createDefaultTempoMap(selected.repertoireItemId);
        if (load.signal.aborted) return;
        if (!localMap) {
          setPlaybackNotice({
            message: '이 악보에 연결된 로컬 템포맵을 찾지 못했습니다.',
            tone: 'danger',
          });
          return;
        }
        setPlaybackMap(localMap);
        setPlaybackReady(true);
      } catch (error) {
        if (load.signal.aborted) return;
        if (!remoteMode || !repertoireItemId || !isNetworkFailure(error)) {
          setPlaybackNotice({
            message: error instanceof Error ? error.message : String(error),
            tone: 'danger',
          });
          return;
        }
        const cached = await localDb.getTempoMapForRepertoire(repertoireItemId, remoteCacheScope);
        if (load.signal.aborted) return;
        if (!cached) {
          setPlaybackNotice({
            message: '네트워크에 연결할 수 없고 저장된 템포맵도 없습니다.',
            tone: 'danger',
          });
          return;
        }
        setPlaybackMap(cached);
        setPlaybackReady(true);
        setPlaybackNotice({
          message: '네트워크에 연결할 수 없어 저장된 템포맵으로 재생합니다.',
          tone: 'warning',
        });
      }
    })();
    return () => load.abort();
  }, [
    client,
    notify,
    remoteCacheScope,
    remoteMode,
    repertoireItemId,
    scoreReloadToken,
    selected,
    setPlaybackMap,
    practiceVersion,
    requestedVersionId,
  ]);

  useEffect(() => {
    const start = practiceVersion?.startMeasure ?? requestedMeasure;
    if (embedded || !Number.isInteger(start) || start < 1) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      currentMeasureRef.current = start;
      setCurrentMeasure(start);
      const scoreMeasure = scoreMeasureNumber(start, measureMap?.measureNumberOffset ?? 0);
      const target = measureMap?.regions.find((region) => region.measureNumber === scoreMeasure);
      if (target) setPage(target.page);
    });
    return () => {
      active = false;
    };
  }, [embedded, measureMap, requestedMeasure, practiceVersion]);

  useEffect(() => {
    if (!metronome.playing && !embedded) return;
    const next = metronome.position.measureNumber;
    if (next === currentMeasureRef.current) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      currentMeasureRef.current = next;
      setCurrentMeasure(next);
      const scoreMeasure = scoreMeasureNumber(next, measureMap?.measureNumberOffset ?? 0);
      const target = measureMap?.regions.find((region) => region.measureNumber === scoreMeasure);
      if (target && autoPageFollowing) setPage(target.page);
    });
    return () => {
      active = false;
    };
  }, [
    autoPageFollowing,
    embedded,
    measureMap,
    metronome.playing,
    metronome.position.measureNumber,
  ]);

  useEffect(() => {
    let active = true;
    const requestedScoreId = scoreId;

    void (async () => {
      await Promise.resolve();
      if (!active) return;
      setSelected(undefined);
      setMeasureMap(undefined);
      setMeasureMapRevision(0);
      setOmrUpdate(undefined);
      setOmrRequesting(false);
      setOmrPollingError(undefined);
      setShowOmrPreview(false);
      setOmrInspection(undefined);
      setAnnotations([]);
      annotationVersionsRef.current.clear();
      setPracticeMarkers([]);
      setUsingOfflineCache(false);
      setSavingMetadata(false);
      setScoreLoadError(undefined);
      setScoreDataWarnings([]);
      setPage(1);
      setPageCount(1);
      setAutoPageFollowing(true);
      setScoreZoom(1);
      setSystemRect(undefined);
      setBoundaries([]);
      setFirstMeasure(1);
      if (!requestedScoreId) return;
      try {
        if (remoteMode && repertoireItemId) {
          const record = await getRemoteScore(client, requestedScoreId);
          if (record.repertoireId !== repertoireItemId) {
            throw new Error('이 악보는 현재 레퍼토리에 속하지 않습니다.');
          }
          const downloaded = await downloadScore(client, record);
          const score = await localScoreFromRemote(record, downloaded);
          const [mapResult, annotationResult] = await Promise.allSettled([
            getRemoteMeasureMap(client, requestedScoreId),
            listRepertoireAnnotations(client, repertoireItemId),
          ]);
          if (!active) return;
          const warnings: string[] = [];
          const useCachedMap =
            mapResult.status === 'rejected' && isNetworkFailure(mapResult.reason);
          const remoteMap =
            mapResult.status === 'fulfilled'
              ? mapResult.value
              : useCachedMap
                ? await localDb
                    .getMeasureMap(requestedScoreId, remoteCacheScope)
                    .then((map) => (map ? { map, revision: 0 } : undefined))
                : undefined;
          if (mapResult.status === 'rejected') {
            warnings.push(
              useCachedMap
                ? '마디 맵을 갱신하지 못해 저장된 사본을 표시합니다.'
                : '마디 맵을 불러오지 못해 이번 화면에서는 표시하지 않습니다.',
            );
          }
          const useCachedAnnotations =
            annotationResult.status === 'rejected' && isNetworkFailure(annotationResult.reason);
          const notes =
            annotationResult.status === 'fulfilled'
              ? annotationResult.value
              : useCachedAnnotations
                ? (
                    await Promise.all(
                      (scores.data ?? [{ id: requestedScoreId }]).map((item) =>
                        localDb.listAnnotations(item.id, remoteCacheScope),
                      ),
                    )
                  ).flat()
                : [];
          if (annotationResult.status === 'rejected') {
            warnings.push(
              useCachedAnnotations
                ? '필기를 갱신하지 못해 저장된 사본을 표시합니다.'
                : '필기를 불러오지 못해 이번 화면에서는 표시하지 않습니다.',
            );
          }
          try {
            const cacheOperations: Promise<void>[] = [localDb.putScore(score, remoteCacheScope)];
            if (mapResult.status === 'fulfilled') {
              cacheOperations.push(
                remoteMap
                  ? localDb.putMeasureMap(remoteMap.map, remoteCacheScope)
                  : localDb.deleteMeasureMap(score.id, remoteCacheScope),
              );
            }
            if (annotationResult.status === 'fulfilled') {
              const scoreIds = new Set([
                requestedScoreId,
                ...(scores.data ?? []).map((item) => item.id),
                ...notes.map((note) => note.scoreId),
              ]);
              cacheOperations.push(
                ...[...scoreIds].map((id) =>
                  localDb.replaceAnnotations(
                    id,
                    notes.filter((note) => note.scoreId === id),
                    remoteCacheScope,
                  ),
                ),
              );
            }
            await Promise.all(cacheOperations);
          } catch (cacheError) {
            notify({
              title: '오프라인 사본을 갱신하지 못했습니다.',
              description: cacheError instanceof Error ? cacheError.message : String(cacheError),
              tone: 'info',
            });
          }
          if (!active) return;
          setUsingOfflineCache(useCachedMap || useCachedAnnotations);
          setSelected(score);
          setScoreKind(record.kind);
          setInstrument(record.instrument);
          setMeasureMap(remoteMap?.map);
          setFirstMeasure(nextMeasureNumber(remoteMap?.map));
          setMeasureMapRevision(remoteMap?.revision ?? 0);
          setMeasureNumberOffset(remoteMap?.map.measureNumberOffset ?? 0);
          annotationVersionsRef.current = new Map(
            notes.map((annotation) => [
              annotation.id,
              { revision: annotationRevision(annotation), deleted: false },
            ]),
          );
          setAnnotations(notes);
          setScoreDataWarnings(warnings);
          setPage(
            remoteMap?.map.regions.find(
              (region) =>
                canonicalMeasureNumber(region.measureNumber, remoteMap.map.measureNumberOffset) ===
                currentMeasureRef.current,
            )?.page ?? 1,
          );
          return;
        }
        const score = await localDb.getScore(requestedScoreId);
        if (!score) throw new Error('로컬 악보를 찾지 못했습니다.');
        const [map, annotationGroups] = await Promise.all([
          localDb.getMeasureMap(score.id),
          Promise.all(
            (scores.data ?? [{ id: score.id }]).map((item) => localDb.listAnnotations(item.id)),
          ),
        ]);
        const notes = annotationGroups.flat();
        if (!active) return;
        setSelected(score);
        setScoreKind(score.kind);
        setInstrument(score.instrument ?? '');
        setMeasureMap(map);
        setFirstMeasure(nextMeasureNumber(map));
        setMeasureNumberOffset(map?.measureNumberOffset ?? 0);
        setAnnotations(notes);
        setPage(
          map?.regions.find(
            (region) =>
              canonicalMeasureNumber(region.measureNumber, map.measureNumberOffset) ===
              currentMeasureRef.current,
          )?.page ?? 1,
        );
      } catch (error) {
        if (!active) return;
        if (
          remoteMode &&
          requestedScoreId &&
          error instanceof ApiError &&
          (error.status === 403 || error.status === 404)
        ) {
          await localDb.deleteScore(requestedScoreId, remoteCacheScope);
        }
        if (remoteMode && requestedScoreId && isNetworkFailure(error)) {
          const cached = await localDb.getScore(requestedScoreId, remoteCacheScope);
          if (cached) {
            const [map, annotationGroups] = await Promise.all([
              localDb.getMeasureMap(cached.id, remoteCacheScope),
              Promise.all(
                (scores.data ?? [{ id: cached.id }]).map((item) =>
                  localDb.listAnnotations(item.id, remoteCacheScope),
                ),
              ),
            ]);
            const notes = annotationGroups.flat();
            if (!active) return;
            setSelected(cached);
            setScoreKind(cached.kind);
            setInstrument(cached.instrument ?? '');
            setMeasureMap(map);
            setFirstMeasure(nextMeasureNumber(map));
            setMeasureNumberOffset(map?.measureNumberOffset ?? 0);
            annotationVersionsRef.current = new Map(
              notes.map((annotation) => [
                annotation.id,
                { revision: annotationRevision(annotation), deleted: false },
              ]),
            );
            setAnnotations(notes);
            setUsingOfflineCache(true);
            setMode('view');
            setPage(
              map?.regions.find(
                (region) =>
                  canonicalMeasureNumber(region.measureNumber, map.measureNumberOffset) ===
                  currentMeasureRef.current,
              )?.page ?? 1,
            );
            notify({
              title: '저장된 오프라인 악보를 열었습니다.',
              description: '네트워크가 복구될 때까지 서버 필기와 마디 맵 수정은 잠깁니다.',
              tone: 'info',
            });
            return;
          }
        }
        setScoreLoadError(error instanceof Error ? error.message : String(error));
        notify({
          title: '악보를 불러오지 못했습니다.',
          description: error instanceof Error ? error.message : String(error),
          tone: 'danger',
        });
      }
    })();
    return () => {
      active = false;
    };
  }, [
    client,
    notify,
    remoteCacheScope,
    remoteMode,
    repertoireItemId,
    scoreId,
    scoreReloadToken,
    scores.data,
  ]);

  useEffect(() => {
    if (
      !remoteMode ||
      !repertoireItemId ||
      !tokens?.accessToken ||
      !selected ||
      selected.id !== scoreId ||
      usingOfflineCache
    ) {
      return;
    }
    const targetRepertoireId = repertoireItemId;
    let active = true;
    const sync = new AnnotationSyncClient(targetRepertoireId, tokens.accessToken, {
      onSnapshot: (snapshot) => {
        if (!active || activeRepertoireIdRef.current !== targetRepertoireId) return;
        annotationVersionsRef.current = new Map(
          snapshot.map((annotation) => [
            annotation.id,
            { revision: annotationRevision(annotation), deleted: false },
          ]),
        );
        setAnnotations(snapshot);
        const scoreIds = new Set([
          ...snapshot.map((annotation) => annotation.scoreId),
          ...(scores.data ?? []).map((item) => item.id),
        ]);
        void Promise.all(
          [...scoreIds].map((id) =>
            localDb.replaceAnnotations(
              id,
              snapshot.filter((annotation) => annotation.scoreId === id),
              remoteCacheScope,
            ),
          ),
        ).catch((error: unknown) => {
          if (!active) return;
          notify({
            title: '실시간 필기의 오프라인 사본을 갱신하지 못했습니다.',
            description: error instanceof Error ? error.message : String(error),
            tone: 'info',
          });
        });
      },
      onEvent: (event) => {
        if (!active || activeRepertoireIdRef.current !== targetRepertoireId) return;
        const known = annotationVersionsRef.current.get(event.annotationId);
        if (
          known &&
          (known.revision > event.revision ||
            (known.revision === event.revision && known.deleted && event.operation === 'upsert'))
        ) {
          return;
        }
        if (event.operation === 'delete') {
          annotationVersionsRef.current.set(event.annotationId, {
            revision: event.revision,
            deleted: true,
          });
          setAnnotations((current) =>
            current.filter((annotation) => annotation.id !== event.annotationId),
          );
          void localDb
            .deleteAnnotation(event.annotationId, remoteCacheScope)
            .catch(() => undefined);
          return;
        }
        const annotation = event.annotation;
        if (!annotation) return;
        annotationVersionsRef.current.set(annotation.id, {
          revision: annotationRevision(annotation, event.revision),
          deleted: false,
        });
        setAnnotations((current) => {
          const index = current.findIndex((item) => item.id === annotation.id);
          if (index < 0) return [...current, annotation];
          return current.map((item) => (item.id === annotation.id ? annotation : item));
        });
        void localDb.putAnnotation(annotation, remoteCacheScope).catch(() => undefined);
      },
      onStatus: ({ state }) => {
        if (active) setAnnotationConnectionState(state);
      },
      onUnauthorized: async (rejectedAccessToken) => {
        try {
          const refreshed = await client.refreshAccessToken(rejectedAccessToken);
          return refreshed.accessToken;
        } catch {
          return null;
        }
      },
    });
    sync.connect();
    return () => {
      active = false;
      sync.disconnect();
    };
  }, [
    client,
    notify,
    remoteCacheScope,
    remoteMode,
    repertoireItemId,
    scoreId,
    scores.data,
    selected,
    tokens?.accessToken,
    usingOfflineCache,
  ]);

  useEffect(() => {
    const jobId = omrDraft?.id;
    const scoreAtStart = omrDraft?.scoreId;
    if (!omrScope || !jobId || !scoreAtStart || !['pending', 'running'].includes(omrDraft.status))
      return;
    let active = true;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const next = await getOmrDraft(client, jobId);
        if (!active || activeOmrScope.current !== omrScope) return;
        setOmrUpdate({ scope: omrScope, job: next });
        setOmrPollingError(undefined);
        if (next.status === 'pending' || next.status === 'running') {
          timer = window.setTimeout(() => void poll(), 1_000);
        }
      } catch (error) {
        if (!active || activeOmrScope.current !== omrScope) return;
        setOmrPollingError(error instanceof Error ? error.message : String(error));
      }
    };
    timer = window.setTimeout(() => void poll(), 500);
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [client, omrDraft?.id, omrDraft?.scoreId, omrDraft?.status, omrScope, pollAttempt]);

  useEffect(() => {
    let active = true;
    if (!selected) return;
    void (async () => {
      try {
        let markers: PracticeAnchorMarker[];
        if (remoteMode && repertoireItemId) {
          let logs;
          if (usingOfflineCache) {
            logs = await localDb.getPracticeLogs(repertoireItemId, remoteCacheScope);
          } else {
            try {
              logs = await listPracticeLogs(client, repertoireItemId);
              await localDb.putPracticeLogs(repertoireItemId, logs, remoteCacheScope);
            } catch (error) {
              if (!isNetworkFailure(error)) throw error;
              logs = await localDb.getPracticeLogs(repertoireItemId, remoteCacheScope);
            }
          }
          markers = practiceAnchorMarkers(logs, selected.id);
        } else {
          markers = localPracticeMarkers(
            repertoireItemId ?? selected.repertoireItemId,
            selected.id,
          );
        }
        if (active) setPracticeMarkers(markers);
      } catch (error) {
        if (!active) return;
        setPracticeMarkers([]);
        notify({
          title: '연습일지 앵커를 불러오지 못했습니다.',
          description: error instanceof Error ? error.message : String(error),
          tone: 'danger',
        });
      }
    })();
    return () => {
      active = false;
    };
  }, [client, notify, remoteCacheScope, remoteMode, repertoireItemId, selected, usingOfflineCache]);

  useEffect(() => {
    const first = scores.data?.[0];
    if (scoreId || scores.loading || !first) return;
    if (repertoireItemId && first.repertoireItemId !== repertoireItemId) return;
    let active = true;
    queueMicrotask(() => {
      if (active) openScore(first.id, true);
    });
    return () => {
      active = false;
    };
  }, [openScore, repertoireItemId, scoreId, scores.data, scores.loading]);

  useEffect(() => {
    if (!scores.error) return;
    notify({
      title: remoteMode
        ? '서버 악보 목록을 불러오지 못했습니다.'
        : '로컬 악보 목록을 불러오지 못했습니다.',
      description: scores.error.message,
      tone: 'danger',
    });
  }, [notify, remoteMode, scores.error]);

  async function prepareTempoDraft(
    file: File,
    filename: string,
    targetId: string,
  ): Promise<PendingTempoDraft> {
    const [draft, current] = await Promise.all([
      createMusicXmlDraft(client, targetId, file),
      readScoreTempoMap(client, targetId),
    ]);
    return {
      draft,
      filename,
      repertoireItemId: targetId,
      expectedRevision: current?.revision ?? 0,
      mapId: current?.data.id ?? crypto.randomUUID(),
    };
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      if (remoteMode && !canManageScores) {
        throw new Error('리더 이상만 프로젝트 악보를 업로드할 수 있습니다.');
      }
      if (file.size <= 0) throw new Error('빈 파일은 올릴 수 없습니다.');
      let mimeType = await scoreContentType(file);
      let storedBlob: Blob = file;
      let localTempoDraft: TempoMap | undefined;
      const localWarnings: string[] = [];
      let remoteTempoDraft: PendingTempoDraft | undefined;
      if (!supportsScore(file, mimeType)) {
        throw new Error(
          'PDF, 이미지 또는 MusicXML(.musicxml, .xml, .mxl, .musicmxl) 파일을 선택해 주세요.',
        );
      }
      if (
        remoteMode &&
        isMusicXmlName(file.name) &&
        pendingTempoDraft &&
        !window.confirm('검토 중인 MusicXML 초안을 새 파일로 바꿀까요?')
      ) {
        return;
      }
      if (isMusicXmlName(file.name)) {
        if (remoteMode && repertoireItemId) {
          if (!embedded) {
            const targetRepertoireId = repertoireItemId;
            remoteTempoDraft = await prepareTempoDraft(file, file.name, targetRepertoireId);
            if (activeRepertoireIdRef.current !== targetRepertoireId) return;
          }
        } else {
          const xml = await readMusicXml(file);
          localTempoDraft = musicXmlToTempoMap(
            xml,
            file.name.replace(/\.[^.]+$/, ''),
            (message) => {
              localWarnings.push(message);
            },
          );
          storedBlob = new Blob([xml], { type: MUSIC_XML_MIME });
          mimeType = MUSIC_XML_MIME;
        }
      }
      const kind = scores.data?.length ? 'part' : 'full';
      if (remoteMode && repertoireItemId) {
        const score = await uploadScore(client, repertoireItemId, file, {
          contentType: mimeType,
          kind,
        });
        if (activeRepertoireIdRef.current !== repertoireItemId) return;
        if (
          remoteTempoDraft &&
          activeRepertoireIdRef.current === remoteTempoDraft.repertoireItemId
        ) {
          setPendingTempoDraft(remoteTempoDraft);
          notify({
            title: '서버에서 MusicXML 템포맵 초안을 만들었습니다.',
            description: `${remoteTempoDraft.draft.totalMeasures}마디와 ${remoteTempoDraft.draft.sections.length}개 구간을 인식했습니다. 검토 후 템포맵으로 저장하세요.${remoteTempoDraft.draft.warnings.length ? ` 경고 ${remoteTempoDraft.draft.warnings.length}건` : ''}`,
            tone: 'success',
          });
        }
        scores.reload();
        openScore(score.id);
        notify({ title: '악보를 서버에 저장했습니다.', tone: 'success' });
        return;
      }
      const score: LocalScore = {
        id: crypto.randomUUID(),
        repertoireItemId: 'local',
        name: file.name,
        kind,
        mimeType,
        blob: storedBlob,
        ...(localTempoDraft ? { tempoMapId: localTempoDraft.id } : {}),
        updatedAt: new Date().toISOString(),
      };
      await localDb.importLocalScore(score, localTempoDraft);
      if (localTempoDraft) {
        notify({
          title: 'MusicXML에서 템포맵 초안을 만들었습니다.',
          description: [
            `${localTempoDraft.totalMeasures}마디와 ${localTempoDraft.sections.length}개 구간을 인식했습니다.`,
            ...localWarnings,
          ].join(' '),
          tone: 'success',
        });
      }
      scores.reload();
      openScore(score.id);
    } catch (error) {
      notify({
        title: '악보를 가져오지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    } finally {
      setUploading(false);
      event.target.value = '';
    }
  }

  const pointerPosition = (event: ReactPointerEvent): { x: number; y: number } => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)),
      y: Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height)),
    };
  };

  const scoreSurfaceKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && mode !== 'view') {
      event.preventDefault();
      setMode('view');
      return;
    }
    if ((mode === 'text' || mode === 'stamp') && event.key === 'Enter') {
      event.preventDefault();
      void saveAnnotation({ x: 0.5, y: 0.5 }, 'measure');
      return;
    }
    if (mode !== 'view' || !navigationRegions.length) return;
    const cursor =
      browseDuringPlayback && !autoPageFollowing
        ? (inspectedMeasure ?? currentMeasure)
        : currentMeasure;
    const firstAtOrAfter = indexedMeasures.findIndex(([measure]) => measure >= cursor);
    const exact = indexedMeasures[firstAtOrAfter]?.[0] === cursor;
    const nearest = firstAtOrAfter < 0 ? indexedMeasures.length : firstAtOrAfter;
    const targetIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? indexedMeasures.length - 1
          : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
            ? Math.max(0, nearest - 1)
            : event.key === 'ArrowRight' || event.key === 'ArrowDown'
              ? Math.min(indexedMeasures.length - 1, nearest + Number(exact))
              : -1;
    const target = indexedMeasures[targetIndex];
    if (!target) return;
    event.preventDefault();
    void selectCanonicalMeasure(target[0], target[1].page);
  };

  const pointerDown = (event: ReactPointerEvent) => {
    if (activeSurfacePointerIdRef.current !== null) return;
    if (mode === 'system') {
      event.preventDefault();
      activeSurfacePointerIdRef.current = event.pointerId;
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragStart(pointerPosition(event));
      return;
    }
    if (mode === 'pen') {
      event.preventDefault();
      activeSurfacePointerIdRef.current = event.pointerId;
      event.currentTarget.setPointerCapture(event.pointerId);
      setActivePenPoints([pointerPosition(event)]);
    }
  };

  const pointerMove = (event: ReactPointerEvent) => {
    if (
      mode !== 'pen' ||
      activeSurfacePointerIdRef.current !== event.pointerId ||
      !event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      return;
    }
    const point = pointerPosition(event);
    setActivePenPoints((current) => {
      const previous = current.at(-1);
      if (previous && Math.hypot(previous.x - point.x, previous.y - point.y) < 0.002) {
        return current;
      }
      return [...current, point];
    });
  };

  async function updateOfflineCopy(operation: Promise<void>, description: string): Promise<void> {
    try {
      await operation;
    } catch (error) {
      notify({
        title: '서버 저장은 완료됐지만 오프라인 사본을 갱신하지 못했습니다.',
        description: `${description}: ${error instanceof Error ? error.message : String(error)}`,
        tone: 'info',
      });
    }
  }

  async function refreshScoreSettingsAfterConflict(targetScore: LocalScore): Promise<boolean> {
    const [latestRecord, latestMap] = await Promise.all([
      getRemoteScore(client, targetScore.id),
      getRemoteMeasureMap(client, targetScore.id),
    ]);
    const latestScore = mergeRemoteScoreMetadata(latestRecord, targetScore);
    await updateOfflineCopy(
      Promise.all([
        localDb.putScore(latestScore, remoteCacheScope),
        latestMap
          ? localDb.putMeasureMap(latestMap.map, remoteCacheScope)
          : localDb.deleteMeasureMap(targetScore.id, remoteCacheScope),
      ]).then(() => undefined),
      '최신 악보 정보',
    );
    if (activeScoreIdRef.current !== targetScore.id) return false;
    setSelected(latestScore);
    setScoreKind(latestRecord.kind);
    setInstrument(latestRecord.instrument);
    setMeasureMap(latestMap?.map);
    setMeasureMapRevision(latestMap?.revision ?? 0);
    setMeasureNumberOffset(latestMap?.map.measureNumberOffset ?? 0);
    setFirstMeasure(nextMeasureNumber(latestMap?.map));
    scores.reload();
    return true;
  }

  async function showSavedRemoteAnnotation(saved: VersionedAnnotation, score: LocalScore) {
    if (activeScoreIdRef.current !== score.id) return;
    const revision = annotationRevision(saved);
    const known = annotationVersionsRef.current.get(saved.id);
    if (known && known.revision >= revision) return;
    annotationVersionsRef.current.set(saved.id, { revision, deleted: false });
    setAnnotations((current) =>
      current.some((item) => item.id === saved.id)
        ? current.map((item) => (item.id === saved.id ? saved : item))
        : [...current, saved],
    );
    await updateOfflineCopy(localDb.putAnnotation(saved, remoteCacheScope), '필기');
  }

  async function refreshConflictingAnnotations(targetScore: LocalScore, error: ApiError) {
    try {
      const latest = await listRepertoireAnnotations(client, targetScore.repertoireItemId);
      const scoreIds = new Set([
        ...(scores.data ?? []).map((score) => score.id),
        ...latest.map((annotation) => annotation.scoreId),
      ]);
      scoreIds.add(targetScore.id);
      await updateOfflineCopy(
        Promise.all(
          [...scoreIds].map((id) =>
            localDb.replaceAnnotations(
              id,
              latest.filter((annotation) => annotation.scoreId === id),
              remoteCacheScope,
            ),
          ),
        ).then(() => undefined),
        '필기 목록',
      );
      if (activeScoreIdRef.current !== targetScore.id) return;
      annotationVersionsRef.current = new Map(
        latest.map((item) => [item.id, { revision: annotationRevision(item), deleted: false }]),
      );
      setAnnotations(latest);
      notify({
        title: '필기가 다른 곳에서 수정되었습니다.',
        description: `최신 목록을 불러왔습니다. 서버 revision ${error.payload.actualRevision ?? '확인 필요'}`,
        tone: 'danger',
      });
    } catch (reloadError) {
      notify({
        title: '필기 충돌 후 최신 목록을 불러오지 못했습니다.',
        description: reloadError instanceof Error ? reloadError.message : String(reloadError),
        tone: 'danger',
      });
    }
  }

  async function changeAnnotationScope(annotation: VersionedAnnotation, scope: AnnotationScope) {
    const score = selected;
    if (
      !score ||
      annotation.scoreId !== score.id ||
      changingScopeId ||
      usingOfflineCache ||
      (remoteMode && annotation.authorId !== user?.id)
    )
      return;
    setChangingScopeId(annotation.id);
    try {
      if (remoteMode) {
        const saved = await updateAnnotation(client, annotation, scope);
        await showSavedRemoteAnnotation(saved, score);
      } else {
        const saved = await localDb.setLocalAnnotationScope(annotation.id, scope);
        if (activeScoreIdRef.current === score.id) {
          setAnnotations((current) => current.map((item) => (item.id === saved.id ? saved : item)));
        }
      }
    } catch (error) {
      if (activeScoreIdRef.current !== score.id) return;
      if (remoteMode && error instanceof ApiError && error.status === 409) {
        await refreshConflictingAnnotations(score, error);
      } else {
        notify({
          title: '필기의 공유 범위를 바꾸지 못했습니다.',
          description: error instanceof Error ? error.message : String(error),
          tone: 'danger',
        });
      }
    } finally {
      setChangingScopeId(undefined);
    }
  }

  async function saveAnnotation(
    point: { x: number; y: number },
    anchorType: 'page' | 'measure' = 'page',
  ): Promise<void> {
    if ((mode !== 'text' && mode !== 'stamp') || !selected || usingOfflineCache) return;
    const targetScore = selected;
    const editableNearby = annotations.find((annotation) => {
      if (
        annotation.scoreId !== targetScore.id ||
        annotation.kind !== mode ||
        annotation.page !== page ||
        annotation.scope !== annotationScope
      )
        return false;
      if ((annotation.payload.anchorType ?? 'page') !== anchorType) return false;
      if (anchorType === 'measure' && annotation.measureNumber !== currentMeasure) return false;
      if (remoteMode && annotation.authorId !== user?.id) return false;
      const x = Number(annotation.payload.x);
      const y = Number(annotation.payload.y);
      return (
        Number.isFinite(x) && Number.isFinite(y) && Math.hypot(x - point.x, y - point.y) < 0.035
      );
    });
    const annotation: VersionedAnnotation = editableNearby
      ? {
          ...editableNearby,
          measureNumber: currentMeasure,
          payload: { x: point.x, y: point.y, text: annotationText, anchorType },
          updatedAt: new Date().toISOString(),
        }
      : {
          id: crypto.randomUUID(),
          scoreId: targetScore.id,
          scope: annotationScope,
          kind: mode,
          page,
          measureNumber: currentMeasure,
          payload: { x: point.x, y: point.y, text: annotationText, anchorType },
          updatedAt: new Date().toISOString(),
        };
    try {
      if (remoteMode) {
        const saved = editableNearby
          ? await updateAnnotation(client, annotation)
          : await createAnnotation(client, annotation);
        await showSavedRemoteAnnotation(saved, targetScore);
        return;
      }
      await localDb.putAnnotation(annotation);
      if (activeScoreIdRef.current !== targetScore.id) return;
      setAnnotations((current) =>
        editableNearby
          ? current.map((item) => (item.id === annotation.id ? annotation : item))
          : [...current, annotation],
      );
    } catch (error) {
      if (activeScoreIdRef.current !== targetScore.id) return;
      if (remoteMode && error instanceof ApiError && error.status === 409) {
        await refreshConflictingAnnotations(targetScore, error);
        return;
      }
      notify({
        title: '필기를 저장하지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    }
  }

  async function savePenAnnotation(points: PenPoint[]): Promise<void> {
    if (!selected || points.length < 2 || usingOfflineCache) return;
    const targetScore = selected;
    const annotation: VersionedAnnotation = {
      id: crypto.randomUUID(),
      scoreId: targetScore.id,
      scope: annotationScope,
      kind: 'pen',
      page,
      measureNumber: currentMeasure,
      payload: { points },
      updatedAt: new Date().toISOString(),
    };
    try {
      if (remoteMode) {
        const saved = await createAnnotation(client, annotation);
        await showSavedRemoteAnnotation(saved, targetScore);
      } else {
        await localDb.putAnnotation(annotation);
        if (activeScoreIdRef.current === targetScore.id) {
          setAnnotations((current) => [...current, annotation]);
        }
      }
    } catch (error) {
      if (activeScoreIdRef.current !== targetScore.id) return;
      if (remoteMode && error instanceof ApiError && error.status === 409) {
        try {
          if (!(await refreshScoreSettingsAfterConflict(targetScore))) return;
        } catch (reloadError) {
          notify({
            title: '마디 맵 충돌 후 최신 정보를 불러오지 못했습니다.',
            description: reloadError instanceof Error ? reloadError.message : String(reloadError),
            tone: 'danger',
          });
          return;
        }
      }
      notify({
        title: '펜 필기를 저장하지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    }
  }

  async function removeAnnotation(annotation: VersionedAnnotation): Promise<void> {
    if (!selected || annotation.scoreId !== selected.id || usingOfflineCache) return;
    if (remoteMode && annotation.authorId !== user?.id && !canManageScores) return;
    const label =
      typeof annotation.payload.text === 'string'
        ? annotation.payload.text
        : annotation.kind === 'pen'
          ? '펜 스트로크'
          : '필기';
    if (!window.confirm(`“${label}”을(를) 삭제할까요?`)) return;
    const targetScore = selected;
    try {
      if (remoteMode) {
        await deleteRemoteAnnotation(client, annotation.id, annotation.revision);
        await updateOfflineCopy(
          localDb.deleteAnnotation(annotation.id, remoteCacheScope),
          '삭제한 필기',
        );
      } else {
        await localDb.deleteAnnotation(annotation.id);
      }
      if (activeScoreIdRef.current !== targetScore.id) return;
      if (remoteMode) {
        annotationVersionsRef.current.set(annotation.id, {
          revision: annotationRevision(annotation),
          deleted: true,
        });
      }
      setAnnotations((current) => current.filter((item) => item.id !== annotation.id));
      notify({ title: '필기를 삭제했습니다.', tone: 'success' });
    } catch (error) {
      if (activeScoreIdRef.current !== targetScore.id) return;
      if (remoteMode && error instanceof ApiError && error.status === 409) {
        await refreshConflictingAnnotations(targetScore, error);
        return;
      }
      notify({
        title: '필기를 삭제하지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    }
  }

  const pointerUp = (event: ReactPointerEvent) => {
    if (
      (mode === 'pen' || mode === 'system') &&
      activeSurfacePointerIdRef.current !== event.pointerId
    ) {
      return;
    }
    const point = pointerPosition(event);
    if (
      activeSurfacePointerIdRef.current === event.pointerId &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (activeSurfacePointerIdRef.current === event.pointerId) {
      activeSurfacePointerIdRef.current = null;
    }
    if (mode === 'pen') {
      const points = [...activePenPoints, point];
      setActivePenPoints([]);
      void savePenAnnotation(points);
      return;
    }
    if (mode === 'view') {
      const target = navigationRegions.find(
        (region) =>
          region.page === page &&
          point.x >= region.rect.x &&
          point.x <= region.rect.x + region.rect.w &&
          point.y >= region.rect.y &&
          point.y <= region.rect.y + region.rect.h,
      );
      if (target) {
        const canonical = canonicalMeasureNumber(
          target.measureNumber,
          measureMap?.measureNumberOffset ?? 0,
        );
        if (canonical !== undefined) void selectCanonicalMeasure(canonical, target.page);
      }
      return;
    }
    if (mode === 'system' && dragStart) {
      const rect = {
        x: Math.min(point.x, dragStart.x),
        y: Math.min(point.y, dragStart.y),
        w: Math.abs(point.x - dragStart.x),
        h: Math.abs(point.y - dragStart.y),
      };
      if (rect.w > 0.03 && rect.h > 0.02) {
        setSystemRect(rect);
        setBoundaries([]);
        setMode('boundaries');
      }
      setDragStart(undefined);
      return;
    }
    if (mode === 'boundaries' && systemRect) {
      const relative = (point.x - systemRect.x) / systemRect.w;
      if (relative > 0.02 && relative < 0.98) {
        setBoundaries((current) => {
          const nearby = current.findIndex((boundary) => Math.abs(boundary - relative) < 0.015);
          if (nearby >= 0) return current.filter((_, index) => index !== nearby);
          return [...current, relative].sort((a, b) => a - b);
        });
      }
      return;
    }
    if ((mode === 'text' || mode === 'stamp') && selected) {
      void saveAnnotation(point);
    }
  };

  const pointerCancel = (event: ReactPointerEvent) => {
    if (activeSurfacePointerIdRef.current !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    activeSurfacePointerIdRef.current = null;
    setDragStart(undefined);
    setActivePenPoints([]);
  };

  const requestOmrDraft = async () => {
    if (!selected || !omrScope || omrRequesting) return;
    const targetScore = selected;
    setOmrRequesting(true);
    setOmrPollingError(undefined);
    setShowOmrPreview(false);
    try {
      const created = await createOmrDraft(client, targetScore.id, measureMapRevision);
      if (activeOmrScope.current !== omrScope) return;
      setOmrUpdate({ scope: omrScope, job: created });
      notify({
        title: '악보 인식 요청을 확인했습니다.',
        description: '이 악보를 다시 열어 진행 상황을 확인할 수 있습니다.',
        tone: 'info',
      });
    } catch (error) {
      if (activeOmrScope.current !== omrScope) return;
      if (error instanceof ApiError && error.status === 409) {
        try {
          await refreshScoreSettingsAfterConflict(targetScore);
        } catch {
          // The original conflict remains the actionable error shown below.
        }
      }
      notify({
        title: 'OMR 초안 생성을 시작하지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    } finally {
      if (activeOmrScope.current === omrScope) setOmrRequesting(false);
    }
  };

  const applyOmrDraft = async () => {
    if (!selected || !omrDraft || omrDraft.status !== 'succeeded') return;
    const targetScore = selected;
    if (omrDraft.scoreId !== targetScore.id) return;
    if (omrDraft.expectedMeasureMapRevision !== measureMapRevision) {
      notify({
        title: 'OMR 초안의 기준 revision이 오래되었습니다.',
        description: '현재 마디 맵에 맞춰 OMR 초안을 다시 생성해 주세요.',
        tone: 'danger',
      });
      return;
    }
    const replacement = measureMapFromOmrDraft(omrDraft);
    replacement.measureNumberOffset = measureMap?.measureNumberOffset ?? measureNumberOffset;
    if (
      measureMap?.regions.length &&
      !window.confirm(
        `현재 ${measureMap.regions.length}개 마디 영역을 OMR 초안 ${replacement.regions.length}개로 교체할까요?`,
      )
    ) {
      return;
    }
    try {
      const saved = await putRemoteMeasureMap(client, replacement, measureMapRevision);
      await updateOfflineCopy(localDb.putMeasureMap(saved.map, remoteCacheScope), 'OMR 마디 맵');
      if (activeScoreIdRef.current !== targetScore.id) return;
      setMeasureMap(saved.map);
      setMeasureMapRevision(saved.revision);
      setMeasureNumberOffset(saved.map.measureNumberOffset);
      setFirstMeasure(nextMeasureNumber(saved.map));
      setShowOmrPreview(false);
      notify({
        title: 'OMR 초안을 마디 맵으로 저장했습니다.',
        description: '자동 인식 결과를 실제 악보와 대조해 각 영역을 확인해 주세요.',
        tone: 'success',
      });
    } catch (error) {
      if (activeScoreIdRef.current !== targetScore.id) return;
      if (error instanceof ApiError && error.status === 409) {
        try {
          await refreshScoreSettingsAfterConflict(targetScore);
        } catch {
          // Keep the conflict message below even when refreshing also fails.
        }
      }
      notify({
        title: 'OMR 초안을 저장하지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    }
  };

  const finishSystem = async () => {
    if (!selected || !systemRect || usingOfflineCache || !canManageScores) return;
    const targetScore = selected;
    const normalizedFirstMeasure = Math.max(1, Math.trunc(firstMeasure));
    const cuts = [0, ...boundaries, 1];
    const regions = cuts.slice(0, -1).map((start, index) => {
      const end = cuts[index + 1] ?? 1;
      return {
        id: crypto.randomUUID(),
        page,
        measureNumber: normalizedFirstMeasure + index,
        rect: {
          x: systemRect.x + systemRect.w * start,
          y: systemRect.y,
          w: systemRect.w * (end - start),
          h: systemRect.h,
        },
      };
    });
    const next: LocalMeasureMap = {
      scoreId: targetScore.id,
      measureNumberOffset: measureMap?.measureNumberOffset ?? 0,
      regions: [...(measureMap?.regions ?? []), ...regions],
      updatedAt: new Date().toISOString(),
    };
    try {
      if (remoteMode) {
        const saved = await putRemoteMeasureMap(client, next, measureMapRevision);
        await updateOfflineCopy(localDb.putMeasureMap(saved.map, remoteCacheScope), '마디 맵');
        if (activeScoreIdRef.current !== targetScore.id) return;
        setMeasureMap(saved.map);
        setMeasureMapRevision(saved.revision);
      } else {
        await localDb.putMeasureMap(next);
        if (activeScoreIdRef.current !== targetScore.id) return;
        setMeasureMap(next);
      }
      setFirstMeasure(nextMeasureNumber(next));
      setSystemRect(undefined);
      setBoundaries([]);
      setMode('system');
      notify({ title: `${regions.length}개 마디를 매핑했습니다.`, tone: 'success' });
    } catch (error) {
      if (activeScoreIdRef.current !== targetScore.id) return;
      if (remoteMode && error instanceof ApiError && error.status === 409) {
        try {
          if (!(await refreshScoreSettingsAfterConflict(targetScore))) return;
          notify({
            title: '마디 맵이 다른 곳에서 수정되었습니다.',
            description: `최신 맵을 불러왔습니다. 서버 revision ${error.payload.actualRevision ?? '확인 필요'}`,
            tone: 'danger',
          });
        } catch (reloadError) {
          notify({
            title: '마디 맵 충돌 후 최신 맵을 불러오지 못했습니다.',
            description: reloadError instanceof Error ? reloadError.message : String(reloadError),
            tone: 'danger',
          });
        }
        return;
      }
      notify({
        title: '마디 맵을 저장하지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    }
  };

  const addKeyboardRegion = async () => {
    if (!selected || usingOfflineCache || !canManageScores) return;
    const targetScore = selected;
    const rect = {
      x: keyboardRegion.x / 100,
      y: keyboardRegion.y / 100,
      w: keyboardRegion.w / 100,
      h: keyboardRegion.h / 100,
    };
    if (
      Object.values(rect).some((value) => !Number.isFinite(value)) ||
      rect.x < 0 ||
      rect.y < 0 ||
      rect.w <= 0 ||
      rect.h <= 0 ||
      rect.x + rect.w > 1 ||
      rect.y + rect.h > 1
    ) {
      notify({
        title: '마디 영역 값을 확인해 주세요.',
        description: '위치와 크기는 0~100% 안에서 페이지를 벗어나지 않아야 합니다.',
        tone: 'danger',
      });
      return;
    }
    const measureNumber = Math.max(1, Math.trunc(firstMeasure));
    const next: LocalMeasureMap = {
      scoreId: targetScore.id,
      measureNumberOffset: measureMap?.measureNumberOffset ?? 0,
      regions: [
        ...(measureMap?.regions ?? []),
        { id: crypto.randomUUID(), page, measureNumber, rect },
      ],
      updatedAt: new Date().toISOString(),
    };
    try {
      if (remoteMode) {
        const saved = await putRemoteMeasureMap(client, next, measureMapRevision);
        await updateOfflineCopy(localDb.putMeasureMap(saved.map, remoteCacheScope), '마디 맵');
        if (activeScoreIdRef.current !== targetScore.id) return;
        setMeasureMap(saved.map);
        setMeasureMapRevision(saved.revision);
      } else {
        await localDb.putMeasureMap(next);
        if (activeScoreIdRef.current !== targetScore.id) return;
        setMeasureMap(next);
      }
      setFirstMeasure(nextMeasureNumber(next));
      notify({ title: `${measureNumber}마디 영역을 추가했습니다.`, tone: 'success' });
    } catch (error) {
      if (activeScoreIdRef.current !== targetScore.id) return;
      if (remoteMode && error instanceof ApiError && error.status === 409) {
        try {
          if (!(await refreshScoreSettingsAfterConflict(targetScore))) return;
        } catch (reloadError) {
          notify({
            title: '마디 맵 충돌 후 최신 정보를 불러오지 못했습니다.',
            description: reloadError instanceof Error ? reloadError.message : String(reloadError),
            tone: 'danger',
          });
          return;
        }
      }
      notify({
        title: '마디 영역을 저장하지 못했습니다.',
        description:
          error instanceof ApiError && error.status === 409
            ? '다른 사용자가 마디 맵을 수정했습니다. 다시 동기화해 주세요.'
            : error instanceof Error
              ? error.message
              : String(error),
        tone: 'danger',
      });
    }
  };

  const saveMetadata = async () => {
    if (!selected || usingOfflineCache || !canManageScores) return;
    const targetScore = selected;
    const offset = Math.trunc(measureNumberOffset);
    const nextScore: LocalScore = {
      ...targetScore,
      kind: scoreKind,
      updatedAt: new Date().toISOString(),
    };
    if (instrument.trim()) nextScore.instrument = instrument.trim();
    else delete nextScore.instrument;
    const nextMap: LocalMeasureMap = {
      scoreId: targetScore.id,
      measureNumberOffset: offset,
      regions: measureMap?.regions ?? [],
      updatedAt: new Date().toISOString(),
    };
    setSavingMetadata(true);
    try {
      if (remoteMode) {
        const saved = await updateScoreSettings(client, targetScore.id, {
          kind: scoreKind,
          instrument: instrument.trim(),
          measureMap: nextMap,
          expectedMeasureMapRevision: measureMapRevision,
        });
        const savedScore = mergeRemoteScoreMetadata(saved.score, targetScore);
        await updateOfflineCopy(
          Promise.all([
            localDb.putScore(savedScore, remoteCacheScope),
            localDb.putMeasureMap(saved.measureMap.map, remoteCacheScope),
          ]).then(() => undefined),
          '악보 정보',
        );
        if (activeScoreIdRef.current !== targetScore.id) return;
        setSelected(savedScore);
        setMeasureMap(saved.measureMap.map);
        setFirstMeasure(nextMeasureNumber(saved.measureMap.map));
        setMeasureMapRevision(saved.measureMap.revision);
      } else {
        await Promise.all([localDb.putScore(nextScore), localDb.putMeasureMap(nextMap)]);
        if (activeScoreIdRef.current !== targetScore.id) return;
        setSelected(nextScore);
        setMeasureMap(nextMap);
        setFirstMeasure(nextMeasureNumber(nextMap));
      }
      setMeasureNumberOffset(offset);
      scores.reload();
      notify({ title: '악보 정보와 마디 번호 보정을 저장했습니다.', tone: 'success' });
    } catch (error) {
      if (activeScoreIdRef.current !== targetScore.id) return;
      if (remoteMode && error instanceof ApiError && error.status === 409) {
        try {
          await refreshScoreSettingsAfterConflict(targetScore);
        } catch (reloadError) {
          notify({
            title: '충돌 후 최신 악보 정보를 불러오지 못했습니다.',
            description: reloadError instanceof Error ? reloadError.message : String(reloadError),
            tone: 'danger',
          });
          return;
        }
      }
      notify({
        title: '악보 정보를 저장하지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    } finally {
      if (activeScoreIdRef.current === targetScore.id) setSavingMetadata(false);
    }
  };

  const savePendingTempoDraft = async () => {
    if (
      !setPlaybackMap ||
      !pendingTempoDraft ||
      pendingTempoDraft.repertoireItemId !== repertoireItemId
    )
      return;
    const targetDraft = pendingTempoDraft;
    const targetRepertoireId = targetDraft.repertoireItemId;
    setSavingDraft(true);
    try {
      const map = tempoMapFromMusicXmlDraft(
        targetDraft.draft,
        targetRepertoireId,
        targetDraft.expectedRevision,
        targetDraft.mapId,
      );
      const response = await client.put<ServerTempoMap>(
        `/repertoire/${encodeURIComponent(targetRepertoireId)}/tempomap`,
        { expectedRevision: targetDraft.expectedRevision, data: map },
      );
      const data: unknown = response.data;
      assertValidTempoMap(data);
      const saved = { ...data, repertoireItemId: targetRepertoireId, revision: response.revision };
      if (activeRepertoireIdRef.current === targetRepertoireId) {
        // An earlier read may still be confirming the old 404 when this save succeeds.
        playbackLoad.current?.abort();
        setPlaybackMap(saved);
        setPlaybackReady(true);
        setPlaybackNotice(undefined);
        setPendingTempoDraft((current) => (current === targetDraft ? undefined : current));
        notify({ title: 'MusicXML 초안을 템포맵으로 저장했습니다.', tone: 'success' });
      }
      await updateOfflineCopy(localDb.putTempoMap(saved, remoteCacheScope), '템포맵');
    } catch (error) {
      notify({
        title: 'MusicXML 템포맵 초안을 저장하지 못했습니다.',
        description:
          error instanceof ApiError && error.status === 409
            ? '검토 중에 다른 사용자가 템포맵을 저장했습니다. 최신 설정을 확인하고 초안을 다시 불러오세요.'
            : error instanceof Error
              ? error.message
              : String(error),
        tone: 'danger',
      });
    } finally {
      setSavingDraft(false);
    }
  };

  const linkLocalTempoMap = async (mapId: string) => {
    if (!selected || remoteMode || embedded || !mapId) return;
    const targetScore = selected;
    setLinkingTempoMap(true);
    try {
      const map = await localDb.getTempoMap(mapId);
      if (!map) throw new Error('연결할 템포맵을 찾지 못했습니다.');
      assertValidTempoMap(map);
      const linked = { ...targetScore, tempoMapId: map.id, updatedAt: new Date().toISOString() };
      await localDb.putScore(linked);
      if (activeScoreIdRef.current !== targetScore.id) return;
      localController?.stop();
      setSelected(linked);
      notify({ title: '악보에 템포맵을 연결했습니다.', tone: 'success' });
    } catch (error) {
      notify({
        title: '템포맵을 연결하지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    } finally {
      setLinkingTempoMap(false);
    }
  };

  const openTempoEditor = async () => {
    if (!selected || embedded || !canManageScores || usingOfflineCache) return;
    const targetScore = selected;
    if (remoteMode && repertoireItemId) {
      void navigate(
        `/editor/${encodeURIComponent(repertoireItemId)}?score=${encodeURIComponent(targetScore.id)}`,
      );
      return;
    }
    setLinkingTempoMap(true);
    try {
      let map: TempoMap | undefined;
      if (targetScore.tempoMapId) {
        map = await localDb.getTempoMap(targetScore.tempoMapId);
        if (!map) throw new Error('연결된 템포맵을 찾지 못했습니다. 다른 템포맵을 연결해 주세요.');
      } else {
        map = createDefaultTempoMap(targetScore.repertoireItemId);
        await localDb.putTempoMap(map);
        await localDb.putScore({
          ...targetScore,
          tempoMapId: map.id,
          updatedAt: new Date().toISOString(),
        });
      }
      if (activeScoreIdRef.current !== targetScore.id) return;
      void navigate(
        `/editor/${encodeURIComponent(map.id)}?source=local&score=${encodeURIComponent(targetScore.id)}`,
      );
    } catch (error) {
      notify({
        title: '템포맵 편집기를 열지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    } finally {
      setLinkingTempoMap(false);
    }
  };

  const startScorePlayback = async (measure: number, countIn: boolean) => {
    if (!localController || !selected) return;
    const accompaniment = accompanimentParts.length
      ? {
          parts: accompanimentParts,
          ...(hasPitchedNotes && concertAHz !== 440 ? { concertAHz } : {}),
          measureNumberOffset: measureMap?.measureNumberOffset ?? 0,
          ...(withBeatClicks ? {} : { withBeatClicks: false }),
        }
      : undefined;
    const request = { locationKey, score: selected.blob };
    setStartingScoreAudio(request);
    try {
      await localController.start(
        measure,
        1,
        countIn,
        accompaniment,
        practiceSpeedPercent,
        practiceLoop,
      );
    } finally {
      setStartingScoreAudio((current) => (current === request ? undefined : current));
    }
  };

  function resumeFollowing(measure: number) {
    setAutoPageFollowing(true);
    setInspectedMeasure(undefined);
    const target = indexedMeasures.find(([number]) => number === measure);
    if (target) setPage(target[1].page);
  }

  const resumeButton =
    (metronome.playing || embedded) && !autoPageFollowing ? (
      <Button
        onClick={() => {
          resumeFollowing(metronome.position.measureNumber);
          viewerRef.current
            ?.querySelector<HTMLElement>('.score-page-surface')
            ?.focus({ preventScroll: true });
        }}
      >
        재생 위치로 돌아가기
      </Button>
    ) : null;

  const togglePlayback = async () => {
    if (!localController) return;
    if (metronome.playing) {
      localController.stop();
      return;
    }
    try {
      const start = practiceLoop?.startMeasure ?? currentMeasure;
      resumeFollowing(start);
      await startScorePlayback(start, withCountIn);
    } catch (error) {
      notify({
        title: '악보 재생을 시작하지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    }
  };

  async function selectCanonicalMeasure(canonical: number, targetPage?: number): Promise<void> {
    if (browseDuringPlayback) {
      setAutoPageFollowing(false);
      setInspectedMeasure(canonical);
      if (targetPage !== undefined) setPage(targetPage);
      return;
    }
    currentMeasureRef.current = canonical;
    setCurrentMeasure(canonical);
    if (targetPage !== undefined) setPage(targetPage);
    if (!metronome.playing || !localController) return;
    try {
      resumeFollowing(canonical);
      await startScorePlayback(canonical, false);
    } catch (error) {
      notify({
        title: '선택한 마디로 이동하지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    }
  }

  const inspectedOmrRegion =
    omrInspection &&
    omrInspection.blob === selected?.blob &&
    omrInspection.region.page === page &&
    currentMeasure === omrInspection.current &&
    mode === 'view' &&
    !metronome.playing
      ? omrInspection
      : undefined;
  useEffect(() => {
    const stage = viewerRef.current;
    if (!stage || !inspectedOmrRegion) return;
    stage.querySelector<HTMLElement>('.score-page-surface')?.focus({ preventScroll: true });
    return followScoreRegion(stage, '[data-omr-inspection]');
  }, [inspectedOmrRegion]);
  const visibleRegions = navigationRegions.filter((region) => region.page === page);
  const pageMeasures = useMemo(
    () => indexedMeasures.filter(([, region]) => region.page === page),
    [indexedMeasures, page],
  );
  useEffect(() => {
    const stage = viewerRef.current;
    if (!stage || !browseDuringPlayback || autoPageFollowing || !inspectedMeasure) return;
    return followScoreRegion(stage, `[data-score-measure="${inspectedMeasure}"]`);
  }, [browseDuringPlayback, autoPageFollowing, inspectedMeasure, page]);
  const browsedMeasure = browseDuringPlayback && !autoPageFollowing ? inspectedMeasure : undefined;
  const currentRegion = visibleRegions.find(
    (region) =>
      canonicalMeasureNumber(region.measureNumber, measureMap?.measureNumberOffset ?? 0) ===
      currentMeasure,
  );
  useEffect(() => {
    const stage = viewerRef.current;
    if (!stage || !currentRegion || !metronome.playing || !autoPageFollowing || mode !== 'view')
      return;
    return followScoreRegion(stage);
  }, [currentRegion, metronome.playing, autoPageFollowing, mode]);

  useEffect(() => {
    if (!metronome.playing || !autoPageFollowing || mode !== 'view') return;
    const viewport = viewerRef.current?.closest('.app-content');
    const pause = () => setAutoPageFollowing(false);
    viewport?.addEventListener('wheel', pause, { passive: true });
    viewport?.addEventListener('touchmove', pause, { passive: true });
    return () => {
      viewport?.removeEventListener('wheel', pause);
      viewport?.removeEventListener('touchmove', pause);
    };
  }, [metronome.playing, autoPageFollowing, mode]);
  const visibleOmrRegions =
    showOmrPreview && omrDraft?.status === 'succeeded' && omrDraft.scoreId === selected?.id
      ? omrDraft.regions.filter((region) => region.page === page)
      : [];
  const visibleAnnotations = annotations.filter(
    (annotation) =>
      annotation.scoreId === selected?.id &&
      annotation.page === page &&
      annotation.payload.anchorType !== 'measure',
  );
  const visibleMeasureAnnotations = projectMeasureAnnotations(
    annotations,
    visibleRegions,
    measureMap?.measureNumberOffset ?? 0,
  );
  const visibleEditableAnnotations = [
    ...visibleAnnotations,
    ...visibleMeasureAnnotations
      .filter(({ annotation }) => annotation.scoreId === selected?.id)
      .map(({ annotation }) => annotation),
  ];
  const currentPracticeMarkers = practiceMarkers.filter(
    (marker) => marker.measureNumber === currentMeasure,
  );
  const visiblePracticeMarkers = practiceMarkers.flatMap((marker) => {
    if (
      marker.scoreId === selected?.id &&
      marker.page === page &&
      marker.x !== undefined &&
      marker.y !== undefined
    ) {
      return [{ marker, x: marker.x, y: marker.y }];
    }
    if (marker.measureNumber === undefined) return [];
    const scoreMeasure = scoreMeasureNumber(
      marker.measureNumber,
      measureMap?.measureNumberOffset ?? 0,
    );
    const region = visibleRegions.find((candidate) => candidate.measureNumber === scoreMeasure);
    return region
      ? [
          {
            marker,
            x: region.rect.x + region.rect.w - 0.012,
            y: region.rect.y + 0.014,
          },
        ]
      : [];
  });
  const parts = scores.data ?? [];
  const playbackMeasure =
    metronome.playing || embedded
      ? metronome.position.measureNumber
      : (practiceLoop?.startMeasure ?? currentMeasure);
  const nextMeasure = metronome.position.nextMeasureNumber;
  const nextPdfPage = useMemo(() => {
    if (
      !metronome.playing ||
      !autoPageFollowing ||
      selected?.mimeType !== 'application/pdf' ||
      selected.id !== measureMap?.scoreId
    )
      return undefined;
    const pageFor = (measure: number) => {
      const number = scoreMeasureNumber(measure, measureMap.measureNumberOffset);
      return measureMap.regions.find((region) => region.measureNumber === number)?.page;
    };
    // The follow effect moves the page after the beat update. Keep the incoming bitmap until then.
    const incoming = pageFor(playbackMeasure);
    if (incoming !== undefined && incoming !== page) return incoming;
    return nextMeasure === undefined ? undefined : pageFor(nextMeasure);
  }, [
    autoPageFollowing,
    measureMap,
    metronome.playing,
    nextMeasure,
    page,
    playbackMeasure,
    selected,
  ]);
  const playbackSection = playbackMap.sections.find(
    (section) => section.startMeasure <= playbackMeasure && section.endMeasure >= playbackMeasure,
  );
  const playbackBeatCount = playbackSection ? beatsPerMeasure(playbackSection) : 4;
  const idleOriginalBpm = useMemo(
    () =>
      playbackSection && !metronome.playing && !embedded
        ? tempoAtMeasureStart(playbackMap, playbackMeasure)
        : playbackSection?.bpm,
    [embedded, metronome.playing, playbackMap, playbackMeasure, playbackSection],
  );
  const practiceRatio = practiceSpeedPercent / ORIGINAL_SPEED;
  const playbackBpm =
    (metronome.playing ? metronome.position.bpm : undefined) ??
    (idleOriginalBpm === undefined ? undefined : idleOriginalBpm * practiceRatio);
  const originalBpm = playbackBpm === undefined ? undefined : playbackBpm / practiceRatio;
  const formatBpm = (bpm?: number) => (bpm === undefined ? '—' : Math.round(bpm * 10) / 10);
  const scoreFrameSource = useCallback(
    () =>
      metronome.playing || embedded
        ? metronome.frameSource()
        : {
            beatIndex: 0,
            beatCount: playbackBeatCount,
            progress: 0,
            accent: 2 as const,
            measureNumber: currentMeasure,
          },
    [currentMeasure, embedded, metronome, playbackBeatCount],
  );
  const openPracticeVersion = (targetId: string, versionId?: string) => {
    const params = new URLSearchParams(
      versionId ? { practiceVersion: versionId } : { measure: '1' },
    );
    setMode('view');
    setAutoPageFollowing(true);
    void navigate(`/scores/${encodeURIComponent(targetId)}?${params}`);
  };
  const selectPartFromKeyboard = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    currentIndex: number,
  ) => {
    const lastIndex = parts.length - 1;
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? lastIndex
          : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
            ? (currentIndex - 1 + parts.length) % parts.length
            : event.key === 'ArrowRight' || event.key === 'ArrowDown'
              ? (currentIndex + 1) % parts.length
              : -1;
    const next = parts[nextIndex];
    if (!next) return;
    event.preventDefault();
    keyboardPartFocusIdRef.current = next.id;
    document.getElementById(`score-part-tab-${next.id}`)?.focus({ preventScroll: true });
    if (next.id === scoreId) {
      keyboardPartFocusIdRef.current = null;
      return;
    }
    openScore(next.id);
  };

  return (
    <div className={`page score-page${embedded ? ' score-page--embedded' : ''}`}>
      {embedded ? (
        <div className="score-embedded-header">
          <h2>함께 보는 악보</h2>
          <p className="subtle">
            세션 r{playbackMap.revision} · {currentMeasure}마디를 따라갑니다.
          </p>
          <Button
            disabled={uploading || scores.loading || (remoteMode && !canManageScores)}
            onClick={() => inputRef.current?.click()}
          >
            <Upload size={18} aria-hidden /> {uploading ? '업로드 중…' : '악보 가져오기'}
          </Button>
        </div>
      ) : (
        <PageHeader
          eyebrow="Score library"
          title="악보"
          description={
            remoteMode
              ? '레퍼토리 악보를 서버와 동기화합니다. MusicXML은 서버에서 초안을 분석합니다.'
              : 'MusicXML은 자동 인식하고, PDF와 이미지는 로컬에서 마디를 직접 매핑합니다.'
          }
          actions={
            <>
              <Button
                variant="primary"
                disabled={uploading || scores.loading || (remoteMode && !canManageScores)}
                onClick={() => inputRef.current?.click()}
              >
                <Upload size={18} aria-hidden /> {uploading ? '업로드 중…' : '악보 가져오기'}
              </Button>
            </>
          }
        />
      )}
      <input
        ref={inputRef}
        type="file"
        aria-label="가져올 악보 파일"
        accept={`.pdf,image/*,${MUSIC_XML_FILES}`}
        hidden
        onChange={(event) => void upload(event)}
      />

      {!embedded && pendingTempoDraft && pendingTempoDraft.repertoireItemId === repertoireItemId ? (
        <Card className="score-draft-review" role="status">
          <div>
            <strong>{pendingTempoDraft.filename} 템포맵 초안</strong>
            <span className="subtle">
              {pendingTempoDraft.draft.totalMeasures}마디 ·{' '}
              {pendingTempoDraft.draft.sections.length}구간 · 반복/이동{' '}
              {pendingTempoDraft.draft.jumps.length}개
            </span>
            <p className="subtle">
              {pendingTempoDraft.expectedRevision > 0
                ? `검토를 시작한 버전 ${pendingTempoDraft.expectedRevision} 다음에 새 버전으로 저장합니다.`
                : '현재 템포맵이 없으면 이 초안이 첫 revision이 됩니다.'}
              {pendingTempoDraft.draft.anacrusis
                ? ` · 못갖춘마디 ${pendingTempoDraft.draft.anacrusis.beats}박`
                : ''}
            </p>
            <details className="score-draft-details">
              <summary>인식한 구간과 이동 지시 검토</summary>
              <ul>
                {pendingTempoDraft.draft.sections.map((section, index) => (
                  <li key={`section:${index}`}>{draftSectionSummary(section, index)}</li>
                ))}
              </ul>
              {pendingTempoDraft.draft.jumps.length ? (
                <ul>
                  {pendingTempoDraft.draft.jumps.map((jump, index) => (
                    <li key={`jump:${index}`}>{draftJumpSummary(jump, index)}</li>
                  ))}
                </ul>
              ) : (
                <p className="subtle">반복 또는 이동 지시는 인식되지 않았습니다.</p>
              )}
            </details>
            {pendingTempoDraft.draft.warnings.length ? (
              <ul>
                {pendingTempoDraft.draft.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            ) : null}
          </div>
          <div className="cluster">
            <Button onClick={() => setPendingTempoDraft(undefined)}>초안 버리기</Button>
            <Button
              variant="primary"
              disabled={savingDraft || !canManageScores}
              onClick={() => void savePendingTempoDraft()}
            >
              <Save size={17} aria-hidden /> {savingDraft ? '저장 중…' : '템포맵으로 저장'}
            </Button>
          </div>
        </Card>
      ) : null}

      {scores.loading && !scores.data ? (
        <Card className="loading-panel" role="status" aria-live="polite" aria-busy="true">
          악보 목록을 불러오는 중…
        </Card>
      ) : null}

      {scores.error ? (
        <Card className="error-panel score-data-message" role="alert">
          <strong>악보 목록을 불러오지 못했습니다.</strong>
          <span>{scores.error.message}</span>
          <Button onClick={scores.reload}>다시 시도</Button>
        </Card>
      ) : null}

      {scoreLoadError ? (
        <Card className="error-panel score-data-message" role="alert">
          <strong>선택한 악보를 열지 못했습니다.</strong>
          <span>{scoreLoadError}</span>
          <Button onClick={() => setScoreReloadToken((current) => current + 1)}>다시 시도</Button>
        </Card>
      ) : null}

      {scoreDataWarnings.length ? (
        <Card className="score-data-message" role="status">
          <strong>악보 본문은 열렸지만 일부 공동 데이터를 갱신하지 못했습니다.</strong>
          <ul>
            {scoreDataWarnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
          <Button onClick={() => setScoreReloadToken((current) => current + 1)}>다시 동기화</Button>
        </Card>
      ) : null}

      {playbackNotice ? (
        <Card
          className="score-data-message"
          role={playbackNotice.tone === 'danger' ? 'alert' : 'status'}
        >
          <strong>
            {
              {
                empty: '아직 저장된 템포맵이 없습니다.',
                danger: '재생 템포맵을 준비하지 못했습니다.',
                warning: '저장된 템포맵을 사용합니다.',
              }[playbackNotice.tone]
            }
          </strong>
          {playbackNotice.tone !== 'empty' ? (
            <span>{playbackNotice.message}</span>
          ) : canManageScores ? (
            <span>
              {selected
                ? '구간 편집에서 첫 템포맵을 만들거나, 악보에서 인식한 박자와 마디를 검토해 저장하세요.'
                : '이 곡에서 사용할 악보를 먼저 가져오세요.'}
            </span>
          ) : repertoireAccess.data?.role === 'member' ? (
            <span>프로젝트 리더에게 첫 템포맵 작성을 요청하세요.</span>
          ) : null}
          <Button onClick={() => setScoreReloadToken((current) => current + 1)}>
            템포맵 다시 불러오기
          </Button>
        </Card>
      ) : null}

      {remoteMode && repertoireAccess.data?.role === 'member' ? (
        <Card className="score-data-message" role="status">
          프로젝트 멤버는 악보를 읽고 필기할 수 있습니다. 업로드·마디 매핑·번호 보정은 리더에게
          요청하세요.
        </Card>
      ) : null}

      {remoteMode && repertoireAccess.error ? (
        <Card className="error-panel score-data-message" role="alert">
          <strong>악보 관리 권한을 확인하지 못했습니다.</strong>
          <span>읽기와 본인 필기 외의 관리 기능은 잠겨 있습니다.</span>
          <Button onClick={repertoireAccess.reload}>권한 다시 확인</Button>
        </Card>
      ) : null}

      {!embedded && selected ? (
        <Card
          className="score-playback"
          aria-label="악보 재생"
          data-playing={metronome.playing || undefined}
          data-mode={mode}
        >
          <div className="score-playback__status fmr-tabular">
            <strong>
              {playbackMeasure} / {playbackMap.totalMeasures}마디
              {practiceLoop &&
                metronome.playing &&
                ` · ${metronome.position.practiceIteration ?? 1}/${practiceLoop.times}회`}
            </strong>
            <span>
              {playbackSection
                ? `원곡 ${formatBpm(originalBpm)} BPM · ${practiceSpeedPercent}% · 재생 ${formatBpm(playbackBpm)} BPM · ${playbackSection.timeSignature.num}/${playbackSection.timeSignature.denom}`
                : '재생 범위 밖'}
            </span>
            <span>
              {metronome.position.isWaiting && metronome.playing
                ? '시작 대기'
                : metronome.position.isResting && metronome.playing
                  ? '숨 고르기'
                  : metronome.position.isFermata && metronome.playing
                    ? '페르마타'
                    : metronome.position.isCountIn && metronome.playing
                      ? `예비박 ${metronome.position.countdown === undefined ? '' : metronome.position.countdown - 1}`
                      : `${metronome.playing ? metronome.position.beatIndex + 1 : 1} / ${playbackBeatCount}박`}
            </span>
          </div>
          <BeatVisualizer
            className="score-playback__visualizer"
            countInDisplay="overlay"
            frameSource={scoreFrameSource}
            running={metronome.playing}
            label="악보 박자 시각화"
          />
          <div className="score-playback__actions">
            <Button
              aria-label={
                metronome.playing
                  ? '악보 재생 정지'
                  : practiceLoop
                    ? '선택 구간 재생'
                    : '이 마디부터 재생'
              }
              disabled={!metronome.playing && (!playbackReady || !playbackSection)}
              variant="primary"
              onClick={() => void togglePlayback()}
            >
              {metronome.playing ? (
                <Square size={17} aria-hidden />
              ) : (
                <Play size={17} aria-hidden />
              )}
              {metronome.playing ? '정지' : '재생'}
            </Button>
            <Button
              aria-label={linkingTempoMap ? '템포맵 준비 중…' : '마디 구간 편집'}
              disabled={linkingTempoMap || usingOfflineCache || !canManageScores}
              onClick={() => void openTempoEditor()}
            >
              <PenLine size={17} aria-hidden />
              {linkingTempoMap ? '준비 중…' : '구간 편집'}
            </Button>
            {resumeButton}
          </div>
          {!remoteMode && !requestedVersionId ? (
            <details className="score-tempo-link">
              <summary>저장한 템포맵 연결</summary>
              <p className="subtle">
                구간마다 BPM·박자표를 편집해 저장한 템포맵을 이 악보에 연결합니다.
              </p>
              {localTempoMaps.error ? (
                <div role="alert">
                  <p>저장한 템포맵 목록을 불러오지 못했습니다.</p>
                  <Button onClick={localTempoMaps.reload}>다시 시도</Button>
                </div>
              ) : (
                <label className="fmr-field">
                  <span className="fmr-field__label">연결할 템포맵</span>
                  <select
                    className="fmr-input"
                    value={selected.tempoMapId ?? ''}
                    disabled={linkingTempoMap || localTempoMaps.loading || metronome.playing}
                    onChange={(event) => void linkLocalTempoMap(event.target.value)}
                  >
                    <option value="" disabled>
                      템포맵을 선택하세요
                    </option>
                    {(localTempoMaps.data ?? []).map((map, index) => (
                      <option key={map.id} value={map.id}>
                        {index + 1}. {map.sections[0]?.label || '템포맵'} · {map.totalMeasures}마디
                        · {map.sections.length}구간 ·{' '}
                        {map.sections
                          .map(
                            (section) =>
                              `${section.bpm} BPM ${section.timeSignature.num}/${section.timeSignature.denom}`,
                          )
                          .join(' → ')}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!localTempoMaps.loading &&
              !localTempoMaps.error &&
              localTempoMaps.data?.length === 0 ? (
                <p className="subtle">
                  아직 저장한 템포맵이 없습니다. ‘마디 구간 편집’에서 만들 수 있습니다.
                </p>
              ) : null}
            </details>
          ) : null}
        </Card>
      ) : null}

      {!embedded && selected && playbackReady && (
        <>
          <ScorePracticeLoop
            key={JSON.stringify([locationKey, selected.id, playbackMap.id, playbackMap.revision])}
            map={playbackMap}
            currentMeasure={currentMeasure}
            loop={practiceLoop}
            playing={metronome.playing}
            onChange={(loop) => {
              setLoopChoice({ locationKey, scoreId: selected.id, map: playbackMap, loop });
              if (loop) {
                setCurrentMeasure(loop.startMeasure);
                currentMeasureRef.current = loop.startMeasure;
                resumeFollowing(loop.startMeasure);
              }
            }}
          />
          <ScorePracticeSpeed
            percent={practiceSpeedPercent}
            playing={metronome.playing}
            onChange={(percent) => setSpeedChoice({ locationKey, scoreId: selected.id, percent })}
          />
        </>
      )}

      {!embedded &&
      selected &&
      selected.id === scoreId &&
      selected.mimeType === 'application/pdf' &&
      (!repertoireItemId || remoteMode) ? (
        <AnnotatedPdfExport
          key={`pdf-export:${user?.id ?? 'local'}:${selected.id}`}
          score={selected}
          regions={navigationRegions}
          annotations={annotations}
          offset={measureMap?.measureNumberOffset ?? 0}
          {...(remoteMode && user && repertoireItemId
            ? { project: { client, userId: user.id, repertoireId: repertoireItemId } }
            : {})}
        />
      ) : null}
      {!embedded && remoteMode && repertoireItemId && selected?.id === scoreId && selected ? (
        <SharedPracticeLibrary
          key={`shared-practice:${user?.id}:${selected.id}`}
          client={client}
          scoreId={selected.id}
          canManage={
            !usingOfflineCache &&
            (repertoireAccess.data?.role === 'owner' || repertoireAccess.data?.role === 'leader')
          }
          playing={metronome.playing}
          canSave={Boolean(
            !usingOfflineCache &&
            playbackReady &&
            playbackSection &&
            playbackMap.repertoireItemId === repertoireItemId,
          )}
          activeId={requestedVersionId}
          {...(practiceVersion ? { activeName: practiceVersion.name } : {})}
          {...(practice.error ? { activeError: practice.error.message } : {})}
          unapprovedParts={Boolean(
            accompanimentParts.length &&
            accompanimentSelection?.sourceScore === selected.blob &&
            accompanimentSelection.approved === false,
          )}
          withdrawn={Boolean(practice.data?.withdrawn)}
          withCountIn={withCountIn}
          onCountInChange={(enabled) =>
            setCountInChoice({ scoreId: selected.id, versionId: requestedVersionId, enabled })
          }
          onOpen={(id) => {
            const path =
              '/repertoire/' +
              encodeURIComponent(repertoireItemId) +
              '/scores/' +
              encodeURIComponent(selected.id);
            setMode('view');
            setAutoPageFollowing(true);
            void navigate(
              id ? path + '?sharedPractice=' + encodeURIComponent(id) : path + '?measure=1',
            );
          }}
          snapshot={() => ({
            tempoMapRevision: playbackMap.revision,
            expectedMeasureMapId: storedMeasureMap?.remoteId ?? null,
            expectedMeasureMapRevision: measureMapRevision,
            startMeasure: practiceLoop?.startMeasure ?? currentMeasure,
            ...(practiceLoop ? { practiceLoop } : {}),
            withCountIn,
            withBeatClicks,
            practiceSpeedPercent,
            concertAHz,
            selectedPartIds: accompanimentParts.map((part) => part.id),
            selectedPartNames: Object.fromEntries(
              accompanimentParts
                .filter(
                  (part) => part.name && part.name !== part.id && [...part.name].length <= 256,
                )
                .map((part) => [part.id, part.name]),
            ),
            approvedJobId:
              accompanimentParts.length && accompanimentSelection?.sourceScore === selected.blob
                ? (accompanimentSelection.jobId ?? null)
                : null,
          })}
        />
      ) : null}
      {!embedded && !repertoireItemId && selected && selected.id === scoreId ? (
        <>
          {requestedVersionId ? (
            <div className="practice-library__active">
              <strong>
                {practice.error
                  ? practice.error.message
                  : practiceVersion
                    ? `연습 버전 · ${practiceVersion.name}`
                    : '연습 버전을 여는 중…'}
              </strong>
              <Button disabled={metronome.playing} onClick={() => openPracticeVersion(selected.id)}>
                원래 악보 설정으로
              </Button>
            </div>
          ) : null}
          <PracticeLibrary
            scores={parts}
            selectedId={selected.id}
            {...(requestedVersionId ? { activeVersionId: requestedVersionId } : {})}
            disabled={metronome.playing}
            canSave={Boolean(playbackReady && playbackSection)}
            withCountIn={withCountIn}
            onCountInChange={(enabled) =>
              setCountInChoice({ scoreId: selected.id, versionId: requestedVersionId, enabled })
            }
            onOpen={openPracticeVersion}
            onActiveVersionRenamed={practice.reload}
            snapshot={() => ({
              tempoMap: playbackMap,
              startMeasure: practiceLoop?.startMeasure ?? currentMeasure,
              ...(practiceLoop ? { practiceLoop } : {}),
              withCountIn,
              withBeatClicks,
              practiceSpeedPercent,
              concertAHz,
              selectedPartIds: accompanimentParts.map((part) => part.id),
              partNames: [...new Set(accompanimentParts.map((part) => part.name))],
              ...(measureMap ? { measureMap } : {}),
              ...(practiceVersion
                ? { accompaniment: practiceVersion.accompaniment }
                : { accompaniment: selected.accompaniment }),
            })}
          />
        </>
      ) : null}
      {!embedded &&
      !remoteMode &&
      !requestedVersionId &&
      selected &&
      !selected.mimeType.includes('musicxml') ? (
        <LocalAccompanimentFile
          key={`companion:${selected.id}`}
          score={selected}
          playing={metronome.playing}
          onSave={(score) => {
            if (activeScoreIdRef.current === score.id) setSelected(score);
          }}
        />
      ) : null}
      {practiceVersion && 'sharedFileName' in practiceVersion && practiceVersion.sharedFileName ? (
        <p>저장한 공유 반주 파일 · {practiceVersion.sharedFileName}</p>
      ) : null}
      {!embedded && selected && accompanimentParts.length > 0 ? (
        <div className="score-accompaniment">
          {hasPitchedNotes && (
            <ScoreConcertPitch
              hz={concertAHz}
              playing={accompanimentBusy}
              fixed={Boolean(requestedVersionId)}
              onChange={(hz) => setTuningChoice({ locationKey, score: selected.blob, hz })}
            />
          )}
          <label>
            <input
              type="checkbox"
              checked={withBeatClicks}
              disabled={accompanimentBusy}
              onChange={(event) =>
                setBeatClickChoice({
                  locationKey,
                  scoreId: selected.id,
                  enabled: event.currentTarget.checked,
                })
              }
            />
            반주 중 메트로놈 클릭
          </label>
          {!withBeatClicks && <p className="subtle">예비박은 설정대로 들립니다.</p>}
        </div>
      ) : null}
      {recognizedReview ? <RecognizedNoteReview {...recognizedReview} /> : null}
      {accompanimentBlob && selected ? (
        <ScoreAccompanimentControls
          key={`parts:${selected.id}`}
          blob={accompanimentBlob}
          useOmrReleases={Boolean(recognizedReview?.trimmed)}
          selectedParts={accompanimentParts}
          playing={accompanimentBusy}
          onChange={(parts) =>
            setAccompanimentSelection({
              sourceScore: selected.blob,
              versionId: requestedVersionId,
              blob: accompanimentBlob,
              parts,
            })
          }
        />
      ) : null}

      {!embedded &&
      remoteMode &&
      !requestedVersionId &&
      selected &&
      !usingOfflineCache &&
      (selected.mimeType === 'application/pdf' || selected.mimeType.startsWith('image/')) ? (
        <RecognizedAccompaniment
          panelRef={accompanimentPanelRef}
          key={`${user?.id}:${selected.id}`}
          client={client}
          scoreId={selected.id}
          scoreName={selected.name}
          startMeasure={currentMeasure}
          tempoMapUnconfirmed={playbackNotice ? playbackNotice.tone !== 'empty' : !playbackReady}
          {...(practiceLoop ? { practiceLoop } : {})}
          canManage={canManageScores}
          playing={accompanimentBusy}
          reviewLocation={{
            ...(playbackReady ? { map: playbackMap } : {}),
            offset: measureMap?.measureNumberOffset ?? 0,
            savedRegions: navigationRegions,
            ...(omrDraft ? { draft: omrDraft } : {}),
            onInspect: (region, canonical) => {
              if (metronome.playing) return;
              setMode('view');
              setToolsOpen(false);
              if (canonical === undefined) setPage(region.page);
              else void selectCanonicalMeasure(canonical, region.page);
              setOmrInspection({
                blob: selected.blob,
                region,
                current: canonical ?? currentMeasure,
              });
            },
          }}
          {...(omrDraft?.scoreId === selected.id && omrDraft.status === 'succeeded'
            ? { draftId: omrDraft.id }
            : {})}
          {...(accompanimentSelection?.sourceScore === selected.blob
            ? { selection: accompanimentSelection }
            : {})}
          onTempoDraft={async (blob) => {
            if (
              !repertoireItemId ||
              (pendingTempoDraft && !window.confirm('검토 중인 템포맵 초안을 바꿀까요?'))
            )
              return false;
            const next = await prepareTempoDraft(
              new File([blob], 'recognized.musicxml', { type: MUSIC_XML_MIME }),
              selected.name,
              repertoireItemId,
            );
            if (
              activeScoreIdRef.current !== selected.id ||
              activeRepertoireIdRef.current !== repertoireItemId
            )
              return false;
            setPendingTempoDraft(next);
            return true;
          }}
          onRelease={releaseAccompaniment}
          onChange={(blob, parts, jobId, approved) =>
            setAccompanimentSelection({
              sourceScore: selected.blob,
              blob,
              parts,
              ...(jobId ? { jobId } : {}),
              approved,
            })
          }
        />
      ) : null}

      {!scores.loading && !scores.error && parts.length === 0 ? (
        <Card>
          <EmptyState
            icon={<BookOpen size={40} aria-hidden />}
            title="악보를 추가하세요"
            description="MusicXML은 마디와 템포를 자동 인식합니다. PDF와 사진도 지원합니다."
            action={
              <Button
                variant="primary"
                disabled={uploading || scores.loading || (remoteMode && !canManageScores)}
                onClick={() => inputRef.current?.click()}
              >
                {uploading ? '업로드 중…' : '파일 선택'}
              </Button>
            }
          />
        </Card>
      ) : parts.length > 0 ? (
        <>
          <div className="score-parts" role="tablist" aria-label="총보와 파트보">
            {parts.map((score, index) => (
              <button
                key={score.id}
                id={`score-part-tab-${score.id}`}
                role="tab"
                aria-selected={selected?.id === score.id}
                aria-controls="score-part-panel"
                tabIndex={selected?.id === score.id ? 0 : -1}
                className={selected?.id === score.id ? 'score-part--active' : ''}
                onClick={() => {
                  openScore(score.id);
                }}
                onKeyDown={(event) => selectPartFromKeyboard(event, index)}
              >
                {score.kind === 'full' ? (
                  <FileMusic size={16} aria-hidden />
                ) : (
                  <FileText size={16} aria-hidden />
                )}
                {score.instrument ?? (score.kind === 'full' ? '총보' : score.name)}
              </button>
            ))}
          </div>
          <div
            id="score-part-panel"
            className="score-layout"
            role="tabpanel"
            aria-labelledby={selected ? `score-part-tab-${selected.id}` : undefined}
          >
            <Card className="score-toolbar" data-open={toolsOpen || undefined}>
              <Button
                className="score-toolbar__toggle"
                variant="ghost"
                aria-expanded={toolsOpen}
                aria-controls="score-tools"
                onClick={() => setToolsOpen((current) => !current)}
              >
                악보 도구
                <ChevronDown size={18} aria-hidden />
              </Button>
              <div id="score-tools" className="score-toolbar__content">
                <div className="score-toolbar__group">
                  <span className="fmr-field__label">도구</span>
                  <Button
                    variant={mode === 'view' ? 'primary' : 'secondary'}
                    aria-pressed={mode === 'view'}
                    onClick={() => setMode('view')}
                  >
                    <MousePointer2 size={17} /> 보기
                  </Button>
                  <Button
                    ref={mappingButtonRef}
                    variant={mode === 'system' || mode === 'boundaries' ? 'primary' : 'secondary'}
                    aria-pressed={mode === 'system' || mode === 'boundaries'}
                    disabled={usingOfflineCache || !canManageScores}
                    onClick={() => setMode('system')}
                  >
                    <MapIcon size={17} /> 마디 매핑
                  </Button>
                  <Button
                    variant={mode === 'pen' ? 'primary' : 'secondary'}
                    aria-pressed={mode === 'pen'}
                    disabled={usingOfflineCache}
                    onClick={() => setMode('pen')}
                  >
                    <PenLine size={17} /> 펜
                  </Button>
                  <Button
                    variant={mode === 'text' ? 'primary' : 'secondary'}
                    aria-pressed={mode === 'text'}
                    disabled={usingOfflineCache}
                    onClick={() => setMode('text')}
                  >
                    <Type size={17} /> 텍스트
                  </Button>
                  <Button
                    variant={mode === 'stamp' ? 'primary' : 'secondary'}
                    aria-pressed={mode === 'stamp'}
                    disabled={usingOfflineCache}
                    onClick={() => setMode('stamp')}
                  >
                    <Stamp size={17} /> 기호
                  </Button>
                </div>
                <Field
                  label="현재 마디"
                  type="number"
                  min={1}
                  value={currentMeasure}
                  readOnly={embedded}
                  onChange={(event) => {
                    const next = Math.max(1, Number(event.target.value));
                    currentMeasureRef.current = next;
                    setCurrentMeasure(next);
                    const scoreMeasure = scoreMeasureNumber(
                      next,
                      measureMap?.measureNumberOffset ?? 0,
                    );
                    const target = measureMap?.regions.find(
                      (region) => region.measureNumber === scoreMeasure,
                    );
                    if (target) setPage(target.page);
                  }}
                />
                {embedded ? (
                  <p className="subtle">시작·정지·재생 마디 이동은 세션에서 제어합니다.</p>
                ) : null}
                {mode === 'pen' || mode === 'text' || mode === 'stamp' ? (
                  <div className="score-annotation-settings">
                    {mode === 'text' || mode === 'stamp' ? (
                      <>
                        <Field
                          label={mode === 'text' ? '필기 내용' : '기호'}
                          value={annotationText}
                          onChange={(event) => setAnnotationText(event.target.value)}
                        />
                        <Button
                          disabled={!annotationText.trim() || usingOfflineCache}
                          onClick={() => void saveAnnotation({ x: 0.5, y: 0.5 }, 'measure')}
                        >
                          현재 마디 중앙에 추가
                        </Button>
                      </>
                    ) : null}
                    <fieldset>
                      <legend className="fmr-field__label">공유 범위</legend>
                      <label>
                        <input
                          type="radio"
                          name="annotation-scope"
                          checked={annotationScope === 'private'}
                          onChange={() => setAnnotationScope('private')}
                        />{' '}
                        나만 보기
                      </label>
                      <label>
                        <input
                          type="radio"
                          name="annotation-scope"
                          checked={annotationScope === 'project'}
                          onChange={() => setAnnotationScope('project')}
                        />{' '}
                        프로젝트 공유
                      </label>
                    </fieldset>
                    {visibleEditableAnnotations.length ? (
                      <div className="score-annotation-list" aria-label="이 페이지 필기 목록">
                        <strong>이 페이지 필기</strong>
                        {visibleEditableAnnotations.map((annotation) => {
                          const text = annotation.payload.text;
                          const label =
                            typeof text === 'string' && text.trim()
                              ? text
                              : annotation.kind === 'pen'
                                ? '펜 스트로크'
                                : '필기';
                          const own = !remoteMode || annotation.authorId === user?.id;
                          const shareLabel = remoteMode ? '프로젝트에 공유' : '공유 PDF에 포함';
                          return (
                            <div key={annotation.id} aria-busy={changingScopeId === annotation.id}>
                              <span className="score-annotation-list__name">{label}</span>
                              {own && (remoteMode || selected?.mimeType === 'application/pdf') ? (
                                <label className="score-annotation-list__scope">
                                  <input
                                    type="checkbox"
                                    aria-label={`${shareLabel}: ${label}`}
                                    checked={annotation.scope === 'project'}
                                    disabled={usingOfflineCache || Boolean(changingScopeId)}
                                    onChange={(event) =>
                                      void changeAnnotationScope(
                                        annotation,
                                        event.target.checked ? 'project' : 'private',
                                      )
                                    }
                                  />
                                  {changingScopeId === annotation.id ? '저장 중…' : shareLabel}
                                </label>
                              ) : null}
                              {own || canManageScores ? (
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  aria-label={`필기 삭제: ${label}`}
                                  disabled={usingOfflineCache}
                                  onClick={() => void removeAnnotation(annotation)}
                                >
                                  <Trash2 size={16} aria-hidden />
                                </Button>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {mode === 'system' ? (
                  <div className="stack">
                    <div className="mapping-help">
                      <PenLine size={18} aria-hidden />
                      <p>한 시스템(단) 전체를 드래그하세요.</p>
                    </div>
                    <details className="keyboard-region-editor">
                      <summary>키보드로 마디 영역 추가</summary>
                      <Field
                        label="마디 번호"
                        type="number"
                        min={1}
                        value={firstMeasure}
                        onChange={(event) => setFirstMeasure(Number(event.target.value))}
                      />
                      {(['x', 'y', 'w', 'h'] as const).map((field) => (
                        <Field
                          key={field}
                          label={
                            field === 'x'
                              ? '왼쪽 위치 (%)'
                              : field === 'y'
                                ? '위쪽 위치 (%)'
                                : field === 'w'
                                  ? '너비 (%)'
                                  : '높이 (%)'
                          }
                          type="number"
                          min={field === 'w' || field === 'h' ? 1 : 0}
                          max={100}
                          value={keyboardRegion[field]}
                          onChange={(event) =>
                            setKeyboardRegion((current) => ({
                              ...current,
                              [field]: Number(event.target.value),
                            }))
                          }
                        />
                      ))}
                      <Button variant="primary" onClick={() => void addKeyboardRegion()}>
                        영역 추가
                      </Button>
                    </details>
                  </div>
                ) : null}
                {mode === 'boundaries' ? (
                  <div className="stack">
                    <Field
                      label="첫 마디 번호"
                      type="number"
                      min={1}
                      value={firstMeasure}
                      onChange={(event) => setFirstMeasure(Number(event.target.value))}
                    />
                    <p className="subtle">각 마디 경계를 차례로 클릭한 뒤 완료하세요.</p>
                    <Button variant="primary" onClick={() => void finishSystem()}>
                      <Save size={17} /> 시스템 완료
                    </Button>
                  </div>
                ) : null}
                <StatusBadge tone="info">
                  <Highlighter size={13} /> {measureMap?.regions.length ?? 0}마디 매핑됨
                  {remoteMode ? ` · r${measureMapRevision}` : ''}
                </StatusBadge>
                {remoteMode && selected && !usingOfflineCache ? (
                  <StatusBadge
                    tone={
                      annotationConnectionState === 'live'
                        ? 'success'
                        : annotationConnectionState === 'offline' ||
                            annotationConnectionState === 'closed'
                          ? 'warning'
                          : 'info'
                    }
                  >
                    {annotationConnectionState === 'live'
                      ? '공동 필기 실시간 연결됨'
                      : annotationConnectionState === 'reconnecting'
                        ? '공동 필기 다시 동기화 중…'
                        : annotationConnectionState === 'offline'
                          ? '공동 필기 오프라인'
                          : annotationConnectionState === 'closed'
                            ? '공동 필기 권한 확인 필요'
                            : '공동 필기 연결 중…'}
                  </StatusBadge>
                ) : null}
                {remoteMode &&
                selected &&
                (selected.mimeType === 'application/pdf' ||
                  selected.mimeType.startsWith('image/')) ? (
                  <section className="omr-draft-panel" aria-labelledby="omr-draft-heading">
                    <strong id="omr-draft-heading">Audiveris OMR 초안</strong>
                    {omrDraftCreationEnabled ? (
                      <>
                        <p className="subtle">
                          자동 인식은 시작점만 제공합니다. 저장하기 전에 모든 페이지와 마디 영역을
                          확인하세요.
                        </p>
                        {omrScope && latestOmr.loading && !omrDraft ? (
                          <p role="status">최근 인식 작업을 확인하는 중입니다.</p>
                        ) : null}
                        {omrScope && latestOmr.error && !omrDraft ? (
                          <div className="omr-draft-status" role="alert">
                            <span>이 악보의 최근 인식 작업을 불러오지 못했습니다.</span>
                            <Button onClick={latestOmr.reload}>인식 상태 다시 확인</Button>
                          </div>
                        ) : null}
                        {!omrDraft && (!omrScope || (!latestOmr.loading && !latestOmr.error)) ? (
                          <Button
                            disabled={omrRequesting || usingOfflineCache || !canManageScores}
                            onClick={() => void requestOmrDraft()}
                          >
                            <MapIcon size={17} aria-hidden />
                            {omrRequesting ? '요청 중…' : 'OMR 초안 생성'}
                          </Button>
                        ) : null}
                        {omrDraft?.status === 'pending' || omrDraft?.status === 'running' ? (
                          <div role="status" aria-live="polite" className="omr-draft-status">
                            <span>
                              {omrDraft.status === 'pending' ? '분석 대기 중…' : '악보 분석 중…'}
                            </span>
                            {omrPollingError ? (
                              <>
                                <span className="danger-text">{omrPollingError}</span>
                                <Button
                                  onClick={() => {
                                    setOmrPollingError(undefined);
                                    setPollAttempt((current) => current + 1);
                                  }}
                                >
                                  상태 다시 확인
                                </Button>
                              </>
                            ) : null}
                          </div>
                        ) : null}
                        {omrDraft?.status === 'failed' ? (
                          <div role="alert" className="omr-draft-status">
                            <span>
                              {omrFailureMessage(omrDraft.error)} 원본을 보며 마디를 직접 지정하거나
                              반주 파일을 선택할 수 있습니다.
                            </span>
                            <div className="omr-draft-actions">
                              <Button
                                onClick={() => {
                                  setMode('system');
                                  mappingButtonRef.current?.focus();
                                }}
                              >
                                마디 직접 지정
                              </Button>
                              {!embedded ? (
                                <Button
                                  onClick={() => {
                                    const panel = accompanimentPanelRef.current;
                                    if (!panel) return;
                                    panel.open = true;
                                    panel.querySelector('summary')?.focus();
                                  }}
                                >
                                  그룹 반주 열기
                                </Button>
                              ) : null}
                              <Button
                                variant="ghost"
                                disabled={omrRequesting}
                                onClick={() => void requestOmrDraft()}
                              >
                                {omrRequesting ? '요청 중…' : '다시 분석'}
                              </Button>
                            </div>
                            {omrDraft.error &&
                            omrDraft.error !== omrFailureMessage(omrDraft.error) ? (
                              <details>
                                <summary>인식 오류 상세</summary>
                                <p>{omrDraft.error}</p>
                              </details>
                            ) : null}
                          </div>
                        ) : null}
                        {omrDraft?.status === 'succeeded' ? (
                          <div className="omr-draft-result">
                            <span>{omrDraft.regions.length}개 마디 영역을 인식했습니다.</span>
                            <OmrMovementDownload
                              client={client}
                              userId={user?.id}
                              scoreId={selected.id}
                              draft={omrDraft}
                              canManage={canManageScores && !usingOfflineCache}
                              onRefresh={() => {
                                setOmrUpdate(undefined);
                                latestOmr.reload();
                                repertoireAccess.reload();
                              }}
                            />
                            {omrDraft.expectedMeasureMapRevision !== measureMapRevision ? (
                              <p className="subtle">
                                이 초안은 마디 맵 r{omrDraft.expectedMeasureMapRevision}에서
                                만들었습니다. 현재 맵은 r{measureMapRevision}입니다. 새 영역을
                                저장하려면 다시 분석하세요.
                              </p>
                            ) : null}
                            {omrDraft.warnings.map((warning) => (
                              <span key={warning} className="subtle">
                                {warning}
                              </span>
                            ))}
                            <div className="omr-draft-actions">
                              <Button
                                aria-pressed={showOmrPreview}
                                onClick={() => setShowOmrPreview((current) => !current)}
                              >
                                {showOmrPreview ? '초안 미리보기 닫기' : '초안 영역 미리보기'}
                              </Button>
                              <Button
                                variant="primary"
                                disabled={
                                  usingOfflineCache ||
                                  !canManageScores ||
                                  omrDraft.expectedMeasureMapRevision !== measureMapRevision
                                }
                                onClick={() => void applyOmrDraft()}
                              >
                                초안을 마디 맵으로 저장
                              </Button>
                              <Button
                                variant="ghost"
                                disabled={omrRequesting}
                                onClick={() => void requestOmrDraft()}
                              >
                                다시 분석
                              </Button>
                            </div>
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <p className="subtle" role="status">
                        현재 서버 구성에서는 OMR 자동 인식을 제공하지 않습니다. 도구 모음의 ‘마디
                        매핑’으로 직접 영역을 지정할 수 있습니다.
                      </p>
                    )}
                  </section>
                ) : null}
                {usingOfflineCache ? (
                  <StatusBadge tone="warning">오프라인 읽기 전용</StatusBadge>
                ) : null}
                <details className="score-metadata">
                  <summary>악보 정보 · 번호 보정</summary>
                  <label className="fmr-field">
                    <span className="fmr-field__label">악보 종류</span>
                    <select
                      className="fmr-input"
                      disabled={!canManageScores || usingOfflineCache}
                      value={requestedVersionId ? (versionKind ?? '') : scoreKind}
                      onChange={(event) => setScoreKind(event.target.value as 'full' | 'part')}
                    >
                      {requestedVersionId && !versionKind ? (
                        <option value="">{missingMetadata}</option>
                      ) : null}
                      <option value="full">총보</option>
                      <option value="part">파트보</option>
                    </select>
                  </label>
                  <Field
                    label="악기"
                    disabled={!canManageScores || usingOfflineCache}
                    value={requestedVersionId ? (versionInstrument ?? missingMetadata) : instrument}
                    placeholder={
                      requestedVersionId
                        ? '악기 미지정'
                        : scoreKind === 'full'
                          ? '총보'
                          : '예: Violin 1'
                    }
                    onChange={(event) => setInstrument(event.target.value)}
                  />
                  <Field
                    label="공통 마디 번호 오프셋"
                    hint="악보의 1마디가 곡의 11마디라면 10을 입력합니다."
                    type="number"
                    disabled={!canManageScores || usingOfflineCache}
                    value={requestedVersionId ? versionOffset : measureNumberOffset}
                    onChange={(event) => setMeasureNumberOffset(Number(event.target.value))}
                  />
                  <Button
                    disabled={savingMetadata || usingOfflineCache || !canManageScores}
                    onClick={() => void saveMetadata()}
                  >
                    <Save size={17} aria-hidden /> {savingMetadata ? '저장 중…' : '정보 저장'}
                  </Button>
                </details>
              </div>
            </Card>

            <div className="score-stage-wrap">
              {selected &&
              engravingLayout?.blob === selected.blob &&
              engravingLayout.warnings.length ? (
                <div className="subtle" role="note" aria-label="악보의 마디 확인">
                  {engravingLayout.warnings.map((message) => (
                    <p key={message}>{message}</p>
                  ))}
                </div>
              ) : null}
              <div className="score-view-controls" aria-label="악보 보기 설정">
                <Button
                  size="icon"
                  aria-label="악보 축소"
                  disabled={scoreZoom <= 1}
                  onClick={() => setScoreZoom((current) => Math.max(1, current - 0.25))}
                >
                  <ZoomOut size={18} aria-hidden />
                </Button>
                <span className="fmr-tabular" aria-live="polite">
                  {Math.round(scoreZoom * 100)}%
                </span>
                <Button
                  size="icon"
                  aria-label="악보 확대"
                  disabled={scoreZoom >= 2}
                  onClick={() => setScoreZoom((current) => Math.min(2, current + 0.25))}
                >
                  <ZoomIn size={18} aria-hidden />
                </Button>
                {embedded &&
                  (sessionActions ? createPortal(resumeButton, sessionActions) : resumeButton)}
              </div>
              <div ref={viewerRef} className={`score-stage score-stage--${mode}`}>
                <div
                  className="score-page-surface"
                  style={{ width: `${scoreZoom * 100}%` }}
                  role="group"
                  tabIndex={0}
                  aria-label={`${page}페이지 악보. 화살표 키로 매핑된 마디를 이동합니다.`}
                  onKeyDown={scoreSurfaceKeyDown}
                  onPointerDown={pointerDown}
                  onPointerMove={pointerMove}
                  onPointerUp={pointerUp}
                  onPointerCancel={pointerCancel}
                >
                  {selected ? (
                    <ScoreSurface
                      key={selected.id}
                      prepareAdjacent={mode === 'view'}
                      preparePage={nextPdfPage}
                      score={selected}
                      page={page}
                      onMusicXmlLayout={onMusicXmlLayout}
                      onPageCount={setPageCount}
                    />
                  ) : null}
                  <svg
                    className="score-overlay"
                    viewBox="0 0 1 1"
                    preserveAspectRatio="none"
                    aria-label="마디 매핑과 필기"
                  >
                    {visibleRegions.map((region) => {
                      const number = canonicalMeasureNumber(
                        region.measureNumber,
                        measureMap?.measureNumberOffset ?? 0,
                      );
                      return (
                        <rect
                          key={region.id}
                          data-score-measure={number}
                          data-browsed={
                            browsedMeasure !== undefined && number === browsedMeasure
                              ? true
                              : undefined
                          }
                          className={
                            number === currentMeasure
                              ? 'measure-region measure-region--current'
                              : 'measure-region'
                          }
                          x={region.rect.x}
                          y={region.rect.y}
                          width={region.rect.w}
                          height={region.rect.h}
                        />
                      );
                    })}
                    {currentRegion &&
                    metronome.playing &&
                    mode === 'view' &&
                    playbackSection &&
                    metronome.position.measureNumber === currentMeasure ? (
                      <ScoreBeatGuide
                        region={currentRegion}
                        position={metronome.position}
                        section={playbackSection}
                        pickupBeats={
                          currentMeasure === 1 ? playbackMap.anacrusis?.beats : undefined
                        }
                      />
                    ) : null}
                    {visibleOmrRegions.map((region, index) => (
                      <rect
                        key={`omr:${omrDraft?.id}:${index}`}
                        className="measure-region measure-region--omr-draft"
                        x={region.rect.x}
                        y={region.rect.y}
                        width={region.rect.w}
                        height={region.rect.h}
                      >
                        <title>OMR 초안 {region.measureNumber}마디</title>
                      </rect>
                    ))}
                    {inspectedOmrRegion && (
                      <rect
                        data-omr-inspection={inspectedOmrRegion.region.measureNumber}
                        className="measure-region measure-region--current"
                        data-browsed="true"
                        pointerEvents="none"
                        x={inspectedOmrRegion.region.rect.x}
                        y={inspectedOmrRegion.region.rect.y}
                        width={inspectedOmrRegion.region.rect.w}
                        height={inspectedOmrRegion.region.rect.h}
                      >
                        <title>
                          원본 대조 · 악보 {inspectedOmrRegion.region.measureNumber}마디
                        </title>
                      </rect>
                    )}
                    {systemRect ? (
                      <>
                        <rect
                          className="system-selection"
                          x={systemRect.x}
                          y={systemRect.y}
                          width={systemRect.w}
                          height={systemRect.h}
                        />
                        {boundaries.map((boundary) => (
                          <line
                            key={boundary}
                            className="boundary-line"
                            x1={systemRect.x + systemRect.w * boundary}
                            y1={systemRect.y}
                            x2={systemRect.x + systemRect.w * boundary}
                            y2={systemRect.y + systemRect.h}
                          />
                        ))}
                      </>
                    ) : null}
                    {visibleAnnotations.map((annotation) => {
                      const x = Number(annotation.payload.x ?? 0);
                      const y = Number(annotation.payload.y ?? 0);
                      const annotationText = annotation.payload.text;
                      const content =
                        typeof annotationText === 'string' || typeof annotationText === 'number'
                          ? String(annotationText)
                          : '';
                      if (annotation.kind === 'pen') {
                        const points = penPoints(annotation.payload);
                        return points.length > 1 ? (
                          <polyline
                            key={annotation.id}
                            className={`annotation-pen annotation-pen--${annotation.scope}`}
                            points={points.map((point) => `${point.x},${point.y}`).join(' ')}
                          />
                        ) : null;
                      }
                      return annotation.kind === 'stamp' ? (
                        <text key={annotation.id} className="annotation-stamp" x={x} y={y}>
                          {content}
                        </text>
                      ) : (
                        <text key={annotation.id} className="annotation-text" x={x} y={y}>
                          {content}
                        </text>
                      );
                    })}
                    {visibleMeasureAnnotations.map(({ annotation, x, y }) => {
                      const text = annotation.payload.text;
                      const content =
                        typeof text === 'string' || typeof text === 'number' ? String(text) : '';
                      return (
                        <text
                          key={`transferred:${annotation.id}`}
                          className={
                            annotation.kind === 'stamp'
                              ? 'annotation-stamp annotation-transferred'
                              : 'annotation-text annotation-transferred'
                          }
                          x={x}
                          y={y}
                        >
                          {content}
                        </text>
                      );
                    })}
                    {activePenPoints.length > 1 ? (
                      <polyline
                        className="annotation-pen annotation-pen--draft"
                        points={activePenPoints.map((point) => `${point.x},${point.y}`).join(' ')}
                      />
                    ) : null}
                    {visiblePracticeMarkers.map(({ marker, x, y }) => (
                      <g
                        key={`${marker.logId}:${marker.measureNumber ?? marker.page}:${marker.x ?? x}:${marker.y ?? y}`}
                        className="practice-marker"
                      >
                        <circle cx={x} cy={y} r="0.009" />
                        <title>
                          {marker.authorName}: {marker.content}
                        </title>
                      </g>
                    ))}
                  </svg>
                </div>
              </div>
              <ScoreMeasureIndex
                page={page}
                measures={pageMeasures}
                current={browsedMeasure ?? currentMeasure}
                onSelect={(measure, targetPage) => void selectCanonicalMeasure(measure, targetPage)}
              />
              {currentPracticeMarkers.length ? (
                <Card
                  className="score-practice-notes"
                  aria-label={`${currentMeasure}마디 연습 메모`}
                >
                  <strong>{currentMeasure}마디 연습 메모</strong>
                  {currentPracticeMarkers.map((marker) => (
                    <article key={`${marker.logId}:${marker.measureNumber}`}>
                      <span className="subtle">{marker.authorName}</span>
                      <MarkdownContent>{marker.content}</MarkdownContent>
                    </article>
                  ))}
                </Card>
              ) : null}
              {pageCount > 1 ? (
                <div className="score-pagination">
                  <Button
                    size="icon"
                    aria-label="이전 페이지"
                    disabled={page <= 1}
                    onClick={() => {
                      setAutoPageFollowing(false);
                      setPage((current) => Math.max(1, current - 1));
                    }}
                  >
                    <ChevronLeft size={18} />
                  </Button>
                  <span className="fmr-tabular">
                    {page} / {pageCount}
                  </span>
                  <Button
                    size="icon"
                    aria-label="다음 페이지"
                    disabled={page >= pageCount}
                    onClick={() => {
                      setAutoPageFollowing(false);
                      setPage((current) => Math.min(pageCount, current + 1));
                    }}
                  >
                    <ChevronRight size={18} />
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
