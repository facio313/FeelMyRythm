import { storageErrorMessage } from '../components/StoragePressureNotice';
import { readJournal, readJournalPosition } from '../lib/practiceJournal';
import { isNetworkFailure } from '../lib/requestTransport';
import {
  assertWritableTempoMap,
  tempoMapFromServer,
  tempoMapRevisionRows,
} from '../lib/tempoMapRevision';
import { playbackIssue } from '../lib/scoreAccompaniment';
import { AnnotatedPdfExport } from '../components/AnnotatedPdfExport';
import { OmrMovementDownload } from '../components/OmrMovementDownload';
import { downloadBlob, fileSaveError } from '../lib/download';
import { penStrokes, projectMeasureAnnotations } from '../lib/scoreAnnotations';
import {
  boundaryAt,
  ensureDecodableImage,
  penSamples,
  ScoreGesture,
  surfacePoint,
} from '../lib/scoreGesture';
import { ScorePracticeSpeed } from '../components/ScorePracticeSpeed';
import { ScoreConcertPitch } from '../components/ScoreConcertPitch';
import { requireConcertAHz, type ConcertAPreset } from '@feelmyrythm/audio';
import { readTunerA4 } from '../lib/tunerPreference';
import { ScorePracticeLoop } from '../components/ScorePracticeLoop';
import { ORIGINAL_SPEED, practiceSpeedRatio } from '../lib/scorePracticeSpeed';
import { PracticeLibrary, type PracticeLibraryPosition } from '../components/PracticeLibrary';
import { SharedPracticeLibrary } from '../components/SharedPracticeLibrary';
import { loadSharedPractice } from '../lib/sharedPractice';
import { ScoreMeasureIndex } from '../components/ScoreMeasureIndex';
import { ScoreBeatGuide } from '../components/ScoreBeatGuide';
import { followScoreRegion, pauseOnManualScoreScroll } from '../lib/scoreViewport';
import { omrFailureKind, omrReplacement } from '../lib/omrReview';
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
  assertPlayableTempoMap,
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
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { PdfPage } from '../components/PdfPage';
import { ScoreImage } from '../components/ScoreImage';
import { MarkdownContent } from '../components/MarkdownContent';
import { type ApiClient, ApiError } from '../lib/api';
import { AnnotationSyncClient, type AnnotationConnectionState } from '../lib/annotationClient';
import { useAuth } from '../lib/auth';
import { localSongId, scorePartName, scoreParts } from '../lib/scoreLibrary';
import {
  cacheScoreAnnotations,
  invalidateScoreAccess,
  readScoreAnnotationSnapshot,
  scoreAccessRevoked,
} from '../lib/scoreAnnotationCache';
import { localDb, type LocalMeasureMap, type LocalScore, type LocalTempoMap } from '../lib/localDb';
import { parseScoreDocument } from '../lib/musicxml-elements';
import {
  isCompressedMusicXml,
  isMusicXmlName,
  MUSIC_XML_FILES,
  musicXmlToTempoMap,
  readMusicXml,
  renderMusicXml,
} from '../lib/musicxml';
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
  getScoreSettings as getRemoteScoreSettings,
  getOmrDraft,
  getLatestOmrDraft,
  getScore as getRemoteScore,
  listRepertoireAnnotations,
  listScores as listRemoteScores,
  localScoreListItem,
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

interface DrawingAnchor {
  scoreId: string;
  page: number;
  measureNumber: number;
  scope: AnnotationScope;
}

interface PendingTempoDraft {
  draft: MusicXmlDraft;
  sourceLabel?: string;
  filename: string;
  repertoireItemId: string;
  expectedRevision: number;
  mapId: string;
  before?: Map<string, string>;
}

function annotationRevision(annotation: unknown, fallback = 0): number {
  if (typeof annotation !== 'object' || annotation === null || !('revision' in annotation)) {
    return fallback;
  }
  const revision = annotation.revision;
  return typeof revision === 'number' && Number.isInteger(revision) ? revision : fallback;
}

function offlineCopyText(label: string, count: number, savedAt?: string) {
  const saved =
    savedAt && Number.isFinite(Date.parse(savedAt))
      ? new Date(savedAt).toLocaleString('ko-KR')
      : '저장 시각 미상';
  return `${label} 사본 · ${count ? count + '개' : '저장 당시 비어 있음'} · ${saved}`;
}

async function localPracticeMarkers(
  repertoireItemId: string,
  scoreId: string,
): Promise<PracticeAnchorMarker[]> {
  const records = await readJournal(repertoireItemId);
  return records.flatMap((log): PracticeAnchorMarker[] =>
    log.measureNumber
      ? [
          {
            logId: log.id,
            authorName: log.authorDisplayName,
            content: log.bodyMarkdown,
            measureNumber: log.measureNumber,
            scoreId,
          },
        ]
      : [],
  );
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

function draftWarning(message: string): string {
  if (/[가-힣]/.test(message)) return message;
  const measure = /^measure (\d+):/i.exec(message)?.[1];
  const prefix = measure ? '악보 ' + measure + '마디 · ' : '';
  const additive = /additive meter grouping flattened to (\d+\/\d+)/i.exec(message)?.[1];
  if (additive)
    return prefix + '덧셈 박자표를 ' + additive + '박자로 합쳤습니다. 강세 묶음을 확인하세요.';
  const warnings: [RegExp, string][] = [
    [
      /tempo not found; quarter=100 draft default applied/i,
      '템포 표시가 없어 4분음표 기준 100 BPM을 적용했습니다.',
    ],
    [
      /mid-measure tempo\/navigation offset applied at boundary/i,
      '마디 안의 템포·이동 지시를 마디 경계에서 적용했습니다.',
    ],
    [
      /missing measures; aligned by their written measure numbers/i,
      '악보 번호로 누락 마디의 위치를 맞췄습니다. 해당 파트의 다음 진입을 확인하세요.',
    ],
    [
      /forward repeat has no backward repeat/i,
      '도돌이 끝 표시가 없어 시작 표시를 적용하지 않았습니다.',
    ],
    [
      /different measure counts|missing measures|primary part/i,
      '파트마다 마디 수가 달라 첫 파트를 기준으로 삼았습니다. 누락 위치와 진입을 확인하세요.',
    ],
    [
      /meter|signature|denominator/i,
      '박자표를 모두 반영하지 못했습니다. 사용한 박자와 박 단위를 확인하세요.',
    ],
    [
      /metronome|beat-unit|tempo|bpm|ritardando/i,
      '속도 지시를 그대로 옮기지 못했습니다. BPM과 박 단위를 확인하세요.',
    ],
    [/pickup|implicit/i, '못갖춘마디의 길이와 첫 박을 확인하세요.'],
    [
      /divisions|duration|offset/i,
      '음표 길이나 지시 위치를 읽지 못했습니다. 마디 안의 시작 위치를 확인하세요.',
    ],
    [/ending|volta/i, '반복 괄호 범위와 회차를 확인하세요.'],
    [
      /repeat|navigation|coda|segno|fine|jump|da capo/i,
      '도돌이와 이동 지시를 모두 반영하지 못했습니다. 연주 순서와 도착 마디를 확인하세요.',
    ],
    [/fermata|breath|hold/i, '늘임표와 숨표를 확인하세요.'],
  ];
  return (
    prefix +
    (warnings.find(([pattern]) => pattern.test(message))?.[1] ??
      '자동으로 옮기지 못한 지시가 있습니다. 원문과 악보를 대조하세요.')
  );
}

function reviewTempoDraft(draft: PendingTempoDraft) {
  try {
    const map = tempoMapFromMusicXmlDraft(
      draft.draft,
      draft.repertoireItemId,
      draft.expectedRevision,
      draft.mapId,
    );
    assertWritableTempoMap(map);
    return {
      rows: [...tempoMapRevisionRows(map)],
      order: expandTimeline(map)
        .entries.map((entry) => entry.measureNumber)
        .join(' → '),
    };
  } catch (error) {
    return {
      error:
        '이 초안은 연주할 수 없습니다. 박자와 이동 순서를 확인하세요. ' +
        (error instanceof Error ? error.message : String(error)),
    };
  }
}

function legacyXmlType(mimeType: string): boolean {
  return /^(?:text\/xml|application\/(?:xml|zip|x-zip-compressed|vnd\.recordare\.musicxml(?:\+xml)?))(?:\s*;|$)/iu.test(
    mimeType,
  );
}

async function prepareRemoteXml(name: string, contentType: string, downloaded: Blob) {
  const legacyName = !isMusicXmlName(name);
  if (legacyName && !legacyXmlType(contentType)) return { blob: downloaded, mimeType: contentType };
  // Older servers truncated the extension. .musicmxl accepts both a ZIP signature
  // and uncompressed XML without guessing the original name for display.
  const source = new File([downloaded], legacyName ? 'score.musicmxl' : name, {
    type: contentType,
  });
  const xml = await readMusicXml(source);
  if (legacyName) parseScoreDocument(xml);
  return { blob: new Blob([xml], { type: MUSIC_XML_MIME }), mimeType: MUSIC_XML_MIME };
}

export async function localScoreFromRemote(
  record: ScoreRecord,
  downloaded: Blob,
): Promise<LocalScore> {
  const { blob, mimeType } = await prepareRemoteXml(
    record.filename,
    record.contentType,
    downloaded,
  );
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

export function omrDraftCreationEnabled(settings: object): boolean {
  return 'omrEnabled' in settings && settings.omrEnabled === true;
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

// Normalized positions follow both dimensions of the page, but glyphs and
// dots need the same scale on both axes. Observe the page, not the SVG ink.
function trackMarkAspect(overlay: SVGSVGElement | null) {
  const surface = overlay?.parentElement;
  if (!overlay || !surface) return;
  const update = ({ width, height }: DOMRectReadOnly) => {
    if (width > 0 && height > 0)
      overlay.style.setProperty('--score-mark-aspect', String(width / height));
  };
  update(surface.getBoundingClientRect());
  if (typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) update(entry.contentRect);
  });
  observer.observe(surface);
  return () => observer.disconnect();
}

function markStyle(y: number, focused = false) {
  return {
    // Keep y fixed by translating by y * (1 - scale). WebKit may resolve a
    // percentage transform-origin against the glyph bounds instead of the page.
    transformOrigin: '0 0',
    transform: `matrix(1, 0, 0, var(--score-mark-aspect, 1), 0, calc(${y} * (1 - var(--score-mark-aspect, 1))))`,
    ...(focused ? { fill: 'var(--accent)', fontWeight: 900 } : {}),
  };
}

function MusicXmlPage({
  blob,
  onLayout,
  onRender,
  flow,
}: {
  flow: boolean;
  onRender: (blob: Blob, success: boolean) => void;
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
        onRender(blob, false);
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
          (regions, warnings) => {
            if (!controller.signal.aborted) {
              onLayout(blob, regions, warnings);
              onRender(blob, true);
            }
          },
          flow ? 'flow' : 'fixed-960',
        );
        if (!controller.signal.aborted) setRenderError(undefined);
      })
      .catch(reportError);
    return () => {
      controller.abort();
    };
  }, [blob, renderAttempt, onLayout, onRender, flow]);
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
  onRender,
  legacyFlow,
}: {
  legacyFlow: boolean;
  onRender: (blob: Blob, success: boolean) => void;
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
        onRender={onRender}
      />
    );
  }
  if (score.mimeType.includes('musicxml') || score.name.endsWith('.musicxml')) {
    return (
      <MusicXmlPage
        blob={score.blob}
        onLayout={onMusicXmlLayout}
        onRender={onRender}
        flow={legacyFlow}
      />
    );
  }
  if (score.mimeType.startsWith('image/')) {
    return <ScoreImage blob={score.blob} name={score.name} onRender={onRender} />;
  }
  return <div className="unsupported-score">이 악보 형식은 미리보기를 지원하지 않습니다.</div>;
}

export interface SynchronizedScorePlayback {
  runVersion?: number | undefined;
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
  const { user } = useAuth();
  const { repertoireItemId } = useParams();
  const [params] = useSearchParams();
  const location = useLocation();
  const repertoire = props.repertoireItemId ?? repertoireItemId ?? params.get('repertoire')?.trim();
  const owner = user?.id;
  const identity = JSON.stringify([owner, repertoire]);
  const [denied, setDenied] = useState<string>();
  const onAccessLost = useCallback(() => setDenied(identity), [identity]);
  if (repertoire && !owner) {
    return (
      <div className="page score-page">
        <h1>프로젝트 악보</h1>
        <Card>
          <p>이 프로젝트에 참여한 계정으로 로그인해 주세요.</p>
          <Link to="/login" state={{ returnTo: location.pathname + location.search }}>
            로그인 후 악보 열기
          </Link>
        </Card>
      </div>
    );
  }
  if (denied === identity) {
    return (
      <div className="page score-page">
        {synchronizedPlayback ? <h2>함께 보는 악보</h2> : <h1>프로젝트 악보</h1>}
        <Card role="alert" className="score-data-message">
          <strong>이 곡에 접근할 권한이 없거나 곡이 삭제되었습니다.</strong>
          <Button onClick={() => setDenied(undefined)}>권한 다시 확인</Button>
          <Link to="/dashboard">그룹 목록</Link>
        </Card>
      </div>
    );
  }
  if (synchronizedPlayback) {
    return (
      <ScoresPageContent
        key={identity}
        onAccessLost={onAccessLost}
        {...props}
        playbackMap={synchronizedPlayback.tempoMap}
        metronome={synchronizedPlayback}
      />
    );
  }
  return <StandaloneScoresPage key={identity} {...props} onAccessLost={onAccessLost} />;
}

function StandaloneScoresPage(
  props: Omit<ScoresPageProps, 'synchronizedPlayback'> & { onAccessLost: () => void },
) {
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
  onAccessLost,
  repertoireItemId: explicitRepertoireId,
  playbackMap,
  setPlaybackMap,
  metronome,
  localController,
  sessionActions,
}: {
  repertoireItemId?: string;
  onAccessLost: () => void;
  playbackMap: TempoMap;
  setPlaybackMap?: (map: TempoMap) => void;
  metronome: Pick<MetronomeController, 'playing' | 'position' | 'frameSource'> & {
    runVersion?: number | undefined;
  };
  localController?: MetronomeController;
  sessionActions?: HTMLElement | null;
}) {
  const embedded = !localController;
  const [embeddedScoreId, setEmbeddedScoreId] = useState<string>();
  const pendingNoteInspection = useRef<{ scoreId: string; measure: number } | undefined>(undefined);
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
  const [canCreateOmr, setCanCreateOmr] = useState(false);
  const remoteCacheScope = useMemo(() => ({ userId: user?.id ?? '' }), [user?.id]);
  const inputRef = useRef<HTMLInputElement>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const pageRoot = useRef<HTMLDivElement>(null);
  const keyboardPartFocusIdRef = useRef<string | null>(null);
  const [loadedScore, setSelected] = useState<LocalScore>();
  const selected = loadedScore?.id === scoreId ? loadedScore : undefined;
  const requestedVersionId = !embedded
    ? searchParams.get(repertoireItemId ? 'sharedPractice' : 'practiceVersion')
    : null;
  const versionSource = selected?.id === scoreId ? selected : undefined;
  const route = useLocation();
  const locationKey = route.key;
  const [offlineMapInfo, setOfflineMapInfo] = useState<string>();
  const [offlineNotesInfo, setOfflineNotesInfo] = useState<string>();
  const [offlineOriginal, setOfflineOriginal] = useState(false);
  const [offlineNotes, setOfflineNotes] = useState(false);
  const [offlineList, setOfflineList] = useState(false);
  const [connected, setConnected] = useState(() => navigator.onLine !== false);
  const usingOfflineCache =
    remoteMode && (offlineOriginal || offlineNotes || offlineList || !connected);
  const [acceptedMissingParts, setAcceptedMissingParts] = useState<string[]>();
  const [audioReload, setAudioReload] = useState(0);
  const [libraryPositions, setLibraryPositions] = useState<Record<string, PracticeLibraryPosition>>(
    {},
  );
  const practice = useAsync(async () => {
    if (!requestedVersionId || !versionSource || usingOfflineCache) return null;
    const version = repertoireItemId
      ? remoteMode
        ? await loadSharedPractice(client, repertoireItemId, versionSource.id, requestedVersionId)
        : undefined
      : await localDb.getPracticeVersion(requestedVersionId);
    if (!version || version.scoreId !== versionSource.id)
      throw new Error('이 악보의 연습 버전을 찾지 못했습니다.');
    assertPlayableTempoMap(version.tempoMap);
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
    const missingParts = withdrawn
      ? []
      : version.selectedPartIds.filter((id) => !parts.some((part) => part.id === id));
    return { version, parts, withdrawn, concertAHz, missingParts };
  }, [
    requestedVersionId,
    locationKey,
    versionSource,
    client,
    repertoireItemId,
    remoteMode,
    user?.id,
    usingOfflineCache,
  ]);
  const missingParts = practice.data?.missingParts;
  const needsPartChoice = Boolean(missingParts?.length && missingParts !== acceptedMissingParts);
  const practiceVersion = needsPartChoice ? undefined : practice.data?.version;
  const versionPending = Boolean(requestedVersionId && !practiceVersion);
  const practiceError =
    practice.error instanceof ApiError
      ? [403, 404].includes(practice.error.status)
        ? '이 연습 버전이 삭제되었거나 접근 권한이 없습니다.'
        : '그룹 연습 버전을 불러오지 못했습니다.'
      : practice.error?.message;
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
  const deviceA4 = useMemo(
    () => (!embedded && versionSource && !requestedVersionId ? readTunerA4() : 440),
    [embedded, versionSource, requestedVersionId],
  );
  const [startingScoreAudio, setStartingScoreAudio] = useState<{
    locationKey: string;
    score: Blob;
  }>();
  const preparingScoreAudio = Boolean(
    startingScoreAudio &&
    startingScoreAudio.locationKey === locationKey &&
    startingScoreAudio.score === versionSource?.blob,
  );
  const accompanimentBusy = metronome.playing || preparingScoreAudio;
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
    clearedByMapChange?: boolean;
  }>();
  const scoreLoop =
    loopChoice?.locationKey === locationKey && loopChoice.scoreId === scoreId
      ? loopChoice
      : undefined;
  const currentLoop =
    scoreLoop?.map.id === playbackMap.id && scoreLoop.map.revision === playbackMap.revision
      ? scoreLoop
      : undefined;
  const practiceLoop = currentLoop ? currentLoop.loop : practiceVersion?.practiceLoop;
  const browseDuringPlayback = embedded || Boolean(practiceLoop && metronome.playing);
  const [countInChoice, setCountInChoice] = useState<{
    locationKey: string;
    scoreId: string;
    versionId: string | null;
    enabled: boolean;
  }>();
  const withCountIn =
    countInChoice &&
    countInChoice.locationKey === locationKey &&
    countInChoice.scoreId === scoreId &&
    countInChoice.versionId === requestedVersionId
      ? countInChoice.enabled
      : (practiceVersion?.withCountIn ?? true);
  const [accompanimentSelection, setAccompanimentSelection] = useState<{
    locationKey: string;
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
  const activeSelection =
    !embedded &&
    selected &&
    !practice.data?.withdrawn &&
    accompanimentSelection?.locationKey === locationKey &&
    accompanimentSelection.sourceScore === selected.blob &&
    (accompanimentSelection.versionId ?? null) === requestedVersionId &&
    (accompanimentSelection.blob === accompanimentBlob ||
      (remoteMode && !requestedVersionId && !accompanimentBlob))
      ? accompanimentSelection
      : undefined;
  const accompanimentParts =
    practice.data?.withdrawn || versionPending
      ? noAccompanimentParts
      : (activeSelection?.parts ?? practice.data?.parts ?? noAccompanimentParts);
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
  useEffect(() => {
    // Browser back can revisit the same history key. Discard old local overrides on every transition.
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setAccompanimentSelection((current) =>
        current?.locationKey === locationKey ? current : undefined,
      );
      setCountInChoice((current) => (current?.locationKey === locationKey ? current : undefined));
      setBeatClickChoice((current) => (current?.locationKey === locationKey ? current : undefined));
    });
    return () => {
      active = false;
    };
  }, [locationKey]);
  useEffect(
    () => () => stopScorePlayback?.(),
    [stopScorePlayback, scoreId, repertoireItemId, requestedVersionId, user?.id],
  );
  const activeScoreIdRef = useRef(scoreId);
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [knownPages, setKnownPages] = useState<Blob>();
  const recordPageCount = useCallback(
    (count: number) => {
      setPageCount(count);
      setKnownPages(selected?.blob);
    },
    [selected?.blob],
  );
  const journalPoint = useMemo(
    () =>
      embedded || !scoreId || requestedVersionId
        ? undefined
        : readJournalPosition(new URLSearchParams(queryString)),
    [embedded, scoreId, requestedVersionId, queryString],
  );
  const journalPage = journalPoint?.page;
  const pageCountKnown =
    !!selected && (selected.mimeType !== 'application/pdf' || selected.blob === knownPages);
  const journalMarker = useRef<HTMLSpanElement>(null);
  const shownPoint = useRef<string | undefined>(undefined);
  const [storedMeasureMap, setMeasureMap] = useState<LocalMeasureMap>();
  const measureMap = requestedVersionId ? practiceVersion?.measureMap : storedMeasureMap;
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
  const musicXml = Boolean(selected?.mimeType.includes('musicxml'));
  const [layoutReview, setLayoutReview] = useState<'fixed' | 'prior' | 'compare'>('fixed');
  const priorLayout = musicXml && layoutReview === 'prior';
  const navigationRegions = useMemo<ScoreRegion[]>(() => {
    const saved =
      selected && measureMap?.scoreId === selected.id
        ? measureMap.regions.filter(
            (region) =>
              !musicXml ||
              layoutReview === 'compare' ||
              (layoutReview === 'prior'
                ? region.layout !== 'fixed-960'
                : region.layout === 'fixed-960'),
          )
        : [];
    if (!selected || engravingLayout?.blob !== selected.blob) return saved;
    // Explicitly mapped bars take precedence over renderer-generated geometry.
    const mapped = new Set(saved.map((region) => region.measureNumber));
    return [
      ...saved,
      ...engravingLayout.regions.filter((region) => !mapped.has(region.measureNumber)),
    ];
  }, [selected, engravingLayout, measureMap, musicXml, layoutReview]);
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
  const [measureInput, setMeasureInput] = useState<string>();
  const [pageInput, setPageInput] = useState<string>();
  const [pendingPage, setPendingPage] = useState<number>();
  const invalidPage =
    pageInput !== undefined &&
    (!Number.isSafeInteger(Number(pageInput)) ||
      Number(pageInput) < 1 ||
      Number(pageInput) > pageCount);
  const [gesture] = useState(() => new ScoreGesture());
  const [penOnly, setPenOnly] = useState(false);
  const [panMode, setPanMode] = useState(false);
  const fingerPan = useRef<{ id: number; x: number; y: number } | undefined>(undefined);
  function openPage(next: number) {
    if (next < 1 || next > pageCount || !Number.isSafeInteger(next)) return;
    if (gesture.id !== undefined || savingMetadata) return;
    setPageInput(undefined);
    if (next === page) return;
    setAutoPageFollowing(false);
    if (mode === 'boundaries' && systemRect) {
      setPendingPage(next);
      setToolsOpen(true);
      return;
    }
    setPage(next);
  }
  const invalidMeasure =
    measureInput !== undefined &&
    (!Number.isSafeInteger(Number(measureInput)) || Number(measureInput) < 1);
  const currentMeasureRef = useRef(initialMeasure);
  const [mode, setActiveMode] = useState<AnnotationMode>('view');
  const [toolsOpen, setToolsOpen] = useState(false);
  const stickyPlayback = Boolean(selected && !embedded && metronome.playing && mode === 'view');
  useLayoutEffect(() => {
    const root = pageRoot.current;
    if (!root || !stickyPlayback) return;
    const playback = root.querySelector<HTMLElement>('.score-playback');
    if (!playback) return;
    const measure = () =>
      root.style.setProperty(
        '--score-playback-height',
        `${Math.ceil(playback.getBoundingClientRect().height)}px`,
      );
    measure();
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(playback);
    return () => {
      observer?.disconnect();
      root.style.removeProperty('--score-playback-height');
    };
  }, [stickyPlayback]);
  const [changingScopeId, setChangingScopeId] = useState<string>();
  const [annotationScope, setAnnotationScope] = useState<AnnotationScope>('private');
  const [systemRect, setSystemRect] = useState<
    NormalizedRect & { page: number; scoreId: string }
  >();
  const drawingAnchor = useRef<DrawingAnchor | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number }>();
  const [activePenPoints, setActivePenPoints] = useState<PenPoint[]>([]);
  const [boundaries, setBoundaries] = useState<number[]>([]);
  const [firstMeasure, setFirstMeasure] = useState<number | ''>(1);
  const validFirstMeasure =
    firstMeasure !== '' &&
    Number.isSafeInteger(firstMeasure) &&
    firstMeasure >= 1 &&
    Number.isSafeInteger(firstMeasure + boundaries.length);
  const [splitRegion, setSplitRegion] = useState(false);
  const [previousRegions, setPreviousRegions] = useState<LocalMeasureMap['regions']>();
  const settingsWrite = useRef<string | null>(null);
  const cancelDrawing = useCallback(() => {
    gesture.cancel();
    fingerPan.current = undefined;
    drawingAnchor.current = null;
    setDragStart(undefined);
    setActivePenPoints([]);
  }, [gesture]);
  useEffect(() => {
    window.addEventListener('blur', cancelDrawing);
    document.addEventListener('visibilitychange', cancelDrawing);
    return () => {
      window.removeEventListener('blur', cancelDrawing);
      document.removeEventListener('visibilitychange', cancelDrawing);
    };
  }, [cancelDrawing]);
  const setMode = useCallback(
    (next: AnnotationMode) => {
      cancelDrawing();
      setPanMode(false);
      if (next !== 'boundaries') {
        setPendingPage(undefined);
        setSystemRect(undefined);
        setBoundaries([]);
      }
      setActiveMode(next);
    },
    [cancelDrawing],
  );
  const [keyboardRegion, setKeyboardRegion] = useState({ x: 10, y: 10, w: 80, h: 15 });
  const [textDraft, setTextDraft] = useState('crescendo');
  const [stampDraft, setStampDraft] = useState('mf');
  const annotationText = mode === 'stamp' ? stampDraft : textDraft;
  const annotationField = useRef<HTMLInputElement>(null);
  const [editingNote, setEditingNote] = useState<{ note: VersionedAnnotation; text: string }>();
  const [focusedNote, setFocusedNote] = useState<string>();
  const pendingNoteWrites = useRef(new Set<string>());
  const uncertainWrites = useRef(new Set<string>());
  const [savingCenter, setSavingCenter] = useState<string>();
  const [editingPending, setEditingPending] = useState(false);
  const practiceDetails = useRef(new Map<PracticeAnchorMarker, HTMLDetailsElement>());
  const [practiceMarkers, setPracticeMarkers] = useState<PracticeAnchorMarker[]>([]);
  const [scoreKind, setScoreKind] = useState<'full' | 'part'>('full');
  const [instrument, setInstrument] = useState('');
  const [measureNumberOffset, setMeasureNumberOffset] = useState<number | ''>(0);
  const instrumentTooLong = remoteMode && Array.from(instrument.trim()).length > 120;
  const validOffset =
    measureNumberOffset !== '' &&
    Number.isSafeInteger(measureNumberOffset) &&
    measureNumberOffset >= -2147483648 &&
    measureNumberOffset <= 2147483647;
  const [metadataConflict, setMetadataConflict] = useState<{
    previous: { kind: LocalScore['kind']; instrument: string; offset: number };
    draft: { kind: LocalScore['kind']; instrument: string; offset: number | '' };
  }>();
  const [pendingTempoDraft, setPendingTempoDraft] = useState<PendingTempoDraft>();
  const [tempoSource, setTempoSource] = useState<string>();
  const draftReview = useMemo(
    () => (pendingTempoDraft ? reviewTempoDraft(pendingTempoDraft) : undefined),
    [pendingTempoDraft],
  );
  const mappingButtonRef = useRef<HTMLButtonElement>(null);
  const accompanimentPanelRef = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    if (!audioReload || !accompanimentPanelRef.current) return;
    accompanimentPanelRef.current.open = true;
    accompanimentPanelRef.current.querySelector('summary')?.focus();
  }, [audioReload]);
  const [pollAttempt, setPollAttempt] = useState(0);
  const [omrRequesting, setOmrRequesting] = useState(false);
  const [omrPollingError, setOmrPollingError] = useState<string>();
  const [omrInspection, setOmrInspection] = useState<{
    blob: Blob;
    region: ReviewRegion;
    current: number;
  }>();
  const [previewedJob, setPreviewedJob] = useState<{ id: string; revision: number }>();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [reviewedJob, setReviewedJob] = useState<string>();
  const [draftPages, setDraftPages] = useState<number[]>();
  const [draftIndex, setDraftIndex] = useState(0);
  const [checkedAt, setCheckedAt] = useState<number>();
  const [omrReturn, setOmrReturn] = useState(false);
  const omrHeading = useRef<HTMLElement>(null);
  const pendingRequest = useRef<string | undefined>(undefined);
  const [savingMetadata, setSavingMetadata] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [mapUnavailable, setMapUnavailable] = useState(false);
  const [notesWarning, setNotesWarning] = useState<string>();
  const [annotationConnectionError, setAnnotationConnectionError] = useState<string>();
  const [syncAttempt, setSyncAttempt] = useState(0);
  const [scoreReloadToken, setScoreReloadToken] = useState(0);
  const [tempoReload, setTempoReload] = useState(0);
  const [renderedBlob, setRenderedBlob] = useState<Blob>();
  const [failedBlob, setFailedBlob] = useState<Blob>();
  const surfaceReady = Boolean(
    selected && selected.blob === renderedBlob && selected.blob !== failedBlob,
  );
  const onRender = useCallback(
    (blob: Blob, success: boolean) => {
      if (success) setRenderedBlob(blob);
      else cancelDrawing();
      setFailedBlob(success ? undefined : blob);
    },
    [cancelDrawing],
  );
  const annotationsLocked =
    usingOfflineCache || priorLayout || Boolean(notesWarning) || versionPending;
  const unsavedMetadata =
    selected &&
    !requestedVersionId &&
    (scoreKind !== selected.kind ||
      instrument !== (selected.instrument ?? '') ||
      measureNumberOffset !== (storedMeasureMap?.measureNumberOffset ?? 0));
  const [localPlaybackReady, setPlaybackReady] = useState(false);
  const playbackKey = JSON.stringify([
    remoteMode ? repertoireItemId : scoreId,
    remoteMode ? null : selected?.tempoMapId,
    requestedVersionId,
    tempoReload,
    scoreReloadToken,
  ]);
  const [loadedPlaybackKey, setLoadedPlaybackKey] = useState<string>();
  const playbackReady =
    embedded ||
    (loadedPlaybackKey === playbackKey &&
      localPlaybackReady &&
      (!requestedVersionId || (practiceVersion && playbackMap === practiceVersion.tempoMap)));
  // Only a confirmed replacement invalidates a range. Discard the old choice so
  // relinking a former map cannot silently reactivate its repeat count.
  if (!embedded && playbackReady && selected?.id === scoreId && scoreLoop?.loop && !currentLoop) {
    setLoopChoice({ ...scoreLoop, map: playbackMap, loop: undefined, clearedByMapChange: true });
  }
  const playbackCheckStart = metronome.playing
    ? undefined
    : (practiceLoop?.startMeasure ?? currentMeasure);
  const invalidAccompaniment = useMemo(
    () =>
      !playbackReady || playbackCheckStart === undefined
        ? undefined
        : playbackIssue(
            playbackMap,
            accompanimentParts,
            measureMap?.measureNumberOffset ?? 0,
            playbackCheckStart,
            practiceLoop,
            withBeatClicks,
          ),
    [
      playbackReady,
      playbackCheckStart,
      playbackMap,
      accompanimentParts,
      measureMap?.measureNumberOffset,
      practiceLoop,
      withBeatClicks,
    ],
  );
  const [linkingTempoMap, setLinkingTempoMap] = useState(false);
  const playbackLoad = useRef<AbortController | undefined>(undefined);
  const [playbackNotice, setPlaybackNotice] = useState<
    { tone: 'empty' } | { message: string; tone: 'warning' | 'danger' }
  >();
  const [uploading, setUploading] = useState(false);
  const [uploadKind, setUploadKind] = useState<'full' | 'part'>('full');
  const [uploadSong, setUploadSong] = useState('');
  const [uploadInstrument, setUploadInstrument] = useState('');
  const initialInstrument = uploadInstrument.trim();
  const initialInstrumentTooLong = remoteMode && Array.from(initialInstrument).length > 120;
  const [songChoice, setSongChoice] = useState('');
  const [deletingScore, setDeletingScore] = useState(false);
  const uploadController = useRef<AbortController | null>(null);
  const [uploadStep, setUploadStep] = useState<'preparing' | 'uploading' | 'confirming'>(
    'preparing',
  );
  const [uploadFile, setUploadFile] = useState('');
  const [newScoreId, setNewScoreId] = useState<string>();
  useEffect(
    () => () => {
      uploadController.current?.abort();
    },
    [],
  );
  const [scoreLoadError, setScoreLoadError] = useState<{ missing: boolean; message: string }>();
  const [scoreDataWarnings, setScoreDataWarnings] = useState<string[]>([]);
  const [autoPageFollowing, setAutoPageFollowing] = useState(true);
  const [inspectedMeasure, setInspectedMeasure] = useState<number>();
  // Browsing in the lobby is local to that wait. An incoming run, including
  // a new run at the same measure, starts with its own following state.
  const [observedRun, setObservedRun] = useState<number | true | undefined>();
  const activeRun = embedded
    ? (metronome.runVersion ?? (metronome.playing ? true : undefined))
    : undefined;
  if (observedRun !== activeRun) {
    setObservedRun(activeRun);
    if (activeRun !== undefined && mode === 'view') {
      setAutoPageFollowing(true);
      setInspectedMeasure(undefined);
      const first = scoreMeasureNumber(
        metronome.position.measureNumber,
        measureMap?.measureNumberOffset ?? 0,
      );
      const region = measureMap?.regions.find((item) => item.measureNumber === first);
      if (region && region.page !== page) setPage(region.page);
    }
  }
  const [scoreZoom, setScoreZoom] = useState(1);

  useLayoutEffect(() => {
    activeScoreIdRef.current = scoreId;
    return () => {
      activeScoreIdRef.current = undefined;
    };
  }, [scoreId]);

  useLayoutEffect(() => {
    if (!scoreId || keyboardPartFocusIdRef.current !== scoreId) return;
    // Commit focus with the selected tab. A later frame may belong to another key press.
    keyboardPartFocusIdRef.current = null;
    const tab = document.getElementById(`score-part-tab-${scoreId}`);
    tab?.focus({ preventScroll: true });
    tab?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [scoreId]);

  useLayoutEffect(() => {
    activeRepertoireIdRef.current = repertoireItemId;
    return () => {
      activeRepertoireIdRef.current = undefined;
    };
  }, [repertoireItemId]);

  const scorePath = useCallback(
    (nextScoreId?: string, measure?: number): string => {
      if (routeRepertoireId) {
        const root = `/repertoire/${encodeURIComponent(routeRepertoireId)}/scores`;
        return nextScoreId ? `${root}/${encodeURIComponent(nextScoreId)}` : root;
      }
      const root = nextScoreId ? `/scores/${encodeURIComponent(nextScoreId)}` : '/scores';
      if (!queryRepertoireId) return root;
      const params = new URLSearchParams(queryString);
      params.delete('sharedPractice');
      for (const key of ['page', 'x', 'y']) params.delete(key);
      params.set('repertoire', queryRepertoireId);
      if (nextScoreId && measure !== undefined) params.set('measure', String(measure));
      return `${root}?${params.toString()}`;
    },
    [queryRepertoireId, queryString, routeRepertoireId],
  );

  const openScore = useCallback(
    (nextScoreId: string, replace = false, noteMeasure?: number) => {
      if (nextScoreId === scoreId && !replace) return;
      const origin =
        noteMeasure && Number.isSafeInteger(noteMeasure) && noteMeasure > 0
          ? noteMeasure
          : undefined;
      if (embedded) {
        // A note opens a reading position, never a seek in the shared transport.
        pendingNoteInspection.current = origin
          ? { scoreId: nextScoreId, measure: origin }
          : undefined;
        setEmbeddedScoreId(nextScoreId);
      } else {
        const destination = scorePath(nextScoreId, origin ?? currentMeasureRef.current);
        const start =
          origin ??
          (!scoreId && Number.isSafeInteger(requestedMeasure) && requestedMeasure > 0
            ? requestedMeasure
            : undefined);
        // A query-based repertoire path already includes the measure and drops old page anchors.
        void navigate(
          start && !destination.includes('?') ? `${destination}?measure=${start}` : destination,
          {
            replace,
          },
        );
      }
    },
    [embedded, navigate, scorePath, scoreId, requestedMeasure],
  );

  const revokeAccess = useCallback(() => {
    if (!repertoireItemId || !remoteMode) return;
    onAccessLost();
    void invalidateScoreAccess(repertoireItemId, remoteCacheScope).catch((error: unknown) => {
      notify({
        title: '이 곡의 오프라인 사본을 모두 지우지 못했습니다.',
        description: String(error),
        tone: 'danger',
      });
    });
  }, [notify, onAccessLost, remoteCacheScope, remoteMode, repertoireItemId]);

  const scores = useAsync<ScoreListItem[]>(
    async (signal) => {
      if (remoteMode && repertoireItemId) {
        try {
          const records = await listRemoteScores(client, repertoireItemId, signal);
          signal.throwIfAborted();
          try {
            const remoteIds = new Set(records.map((record) => record.id));
            const cachedIds = await localDb.listCachedScoreIds(repertoireItemId, remoteCacheScope);
            // An old response must not prune downloads after navigation or a newer reload.
            signal.throwIfAborted();
            await Promise.all(
              cachedIds
                .filter((id) => !remoteIds.has(id))
                .map((id) => localDb.deleteScore(id, remoteCacheScope)),
            );
          } catch (cacheError) {
            signal.throwIfAborted();
            notify({
              title: '오프라인 악보 목록을 정리하지 못했습니다.',
              description: cacheError instanceof Error ? cacheError.message : String(cacheError),
              tone: 'info',
            });
          }
          signal.throwIfAborted();
          setOfflineList(false);
          return scoreParts(
            records.filter((score) => score.uploadStatus === 'ready').map(scoreListItem),
          );
        } catch (error) {
          signal.throwIfAborted();
          if (!isNetworkFailure(error)) throw error;
          try {
            if (!scoreAccessRevoked(repertoireItemId, remoteCacheScope)) {
              const cached = await localDb.listScoreSummaries(repertoireItemId, remoteCacheScope);
              signal.throwIfAborted();
              if (cached.length) {
                setOfflineList(true);
                return scoreParts(
                  cached
                    .filter((score) => score.repertoireItemId === repertoireItemId)
                    .map(localScoreListItem),
                );
              }
            }
          } catch (cacheError) {
            signal.throwIfAborted();
            notify({
              title: '저장된 악보 목록을 읽지 못했습니다.',
              description: String(cacheError),
              tone: 'info',
            });
          }
          throw error;
        }
      }
      return (await localDb.listScoreSummaries()).map(localScoreListItem);
    },
    [client, notify, remoteCacheScope, remoteMode, repertoireItemId],
  );

  const repertoireAccess = useAsync<{ role: 'owner' | 'leader' | 'member'; groupId?: string }>(
    async (signal) =>
      remoteMode && repertoireItemId
        ? client.get(`/repertoire/${encodeURIComponent(repertoireItemId)}/access`, signal)
        : { role: 'owner' },
    [client, remoteMode, repertoireItemId],
  );
  const reloadScores = scores.reload;
  const reloadAccess = repertoireAccess.reload;

  // A denied write can mean a demotion or loss of the whole membership.
  // Only the access endpoint can distinguish those two cases.
  function recheckDeniedWrite(error: unknown) {
    if (remoteMode && error instanceof ApiError && error.status === 403) reloadAccess();
  }

  useEffect(() => {
    if (repertoireAccess.data?.role !== 'member' || (mode !== 'system' && mode !== 'boundaries'))
      return;
    let active = true;
    queueMicrotask(() => {
      if (active) setMode('view');
    });
    return () => {
      active = false;
    };
  }, [mode, repertoireAccess.data?.role, setMode]);

  useLayoutEffect(() => {
    if (
      remoteMode &&
      (scoreLoadError?.missing ||
        (practice.error instanceof ApiError && [403, 404].includes(practice.error.status)))
    ) {
      // The link may have outlived this user's membership. Recheck before offering group links.
      reloadAccess();
    }
  }, [practice.error, reloadAccess, remoteMode, scoreLoadError?.missing]);
  useLayoutEffect(() => {
    if (remoteMode && scoreLoadError?.missing) reloadScores();
  }, [reloadScores, remoteMode, scoreLoadError?.missing]);
  const groupId = repertoireAccess.data?.groupId;
  const previousSearch: unknown = route.state;
  const fromLibrary =
    previousSearch && typeof previousSearch === 'object' && 'groupPracticeFrom' in previousSearch
      ? previousSearch.groupPracticeFrom
      : undefined;
  const previousQuery =
    fromLibrary &&
    typeof fromLibrary === 'object' &&
    'groupId' in fromLibrary &&
    fromLibrary.groupId === groupId &&
    'query' in fromLibrary &&
    typeof fromLibrary.query === 'string'
      ? fromLibrary.query
      : '';
  const groupResults = groupId
    ? '/dashboard/groups/' +
      encodeURIComponent(groupId) +
      '/practice-versions' +
      (previousQuery ? '?' + previousQuery : '')
    : undefined;
  const resync = useCallback(() => {
    reloadScores();
    reloadAccess();
    setScoreReloadToken((current) => current + 1);
  }, [reloadScores, reloadAccess]);
  useEffect(() => {
    if (!remoteMode) return;
    const offline = () => setConnected(false);
    const online = () => {
      setConnected(true);
      if (offlineOriginal || offlineNotes || offlineList || scoreLoadError) resync();
    };
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    return () => {
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
    };
  }, [remoteMode, offlineOriginal, offlineNotes, offlineList, resync, scoreLoadError]);
  useEffect(() => {
    if (
      [repertoireAccess.error, scores.error].some(
        (error) => error instanceof ApiError && (error.status === 403 || error.status === 404),
      )
    )
      revokeAccess();
  }, [repertoireAccess.error, scores.error, revokeAccess]);

  const canManageScores =
    !mapUnavailable &&
    !usingOfflineCache &&
    !priorLayout &&
    !requestedVersionId &&
    (!remoteMode ||
      repertoireAccess.data?.role === 'owner' ||
      repertoireAccess.data?.role === 'leader');

  const recoverableScoreId =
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
  const recordOmrResponse = useCallback((scope: NonNullable<typeof omrScope>, job: OmrDraft) => {
    setCheckedAt(Date.now());
    setOmrUpdate({ scope, job });
  }, []);
  const omrDraft =
    omrUpdate && omrUpdate.scope === omrScope ? omrUpdate.job : (latestOmr.data ?? undefined);

  const activeDraft =
    omrDraft?.status === 'succeeded' && omrDraft.scoreId === selected?.id ? omrDraft : undefined;
  const previewed = Boolean(
    activeDraft &&
    previewedJob?.id === activeDraft.id &&
    previewedJob.revision === measureMapRevision,
  );
  const showOmrPreview = previewed && previewOpen && mode === 'view';
  const replacement = useMemo(
    () =>
      activeDraft ? omrReplacement(activeDraft, measureMap?.regions ?? [], draftPages) : undefined,
    [activeDraft, measureMap, draftPages],
  );
  const appliedDraft = Boolean(
    activeDraft &&
    replacement?.same.length &&
    measureMapRevision === activeDraft.expectedMeasureMapRevision + 1,
  );
  const reviewKey = JSON.stringify([activeDraft?.id, measureMapRevision, draftPages]);
  const reviewReady = Boolean(
    previewed &&
    reviewedJob === reviewKey &&
    replacement?.added &&
    replacement.changedPages.length &&
    activeDraft?.expectedMeasureMapRevision === measureMapRevision &&
    !systemRect,
  );
  const requestLocked =
    omrRequesting || savingMetadata || !canManageScores || deletingScore || !canCreateOmr;
  const failureKind = omrFailureKind(omrDraft?.error ?? null);
  const localTempoMaps = useAsync<LocalTempoMap[]>(async () => {
    if (remoteMode || embedded) return [];
    return (await localDb.listTempoMaps()).filter((map) => {
      try {
        assertPlayableTempoMap(map);
        return true;
      } catch {
        return false;
      }
    });
  }, [embedded, remoteMode, selected?.tempoMapId]);

  const localScoreId = !remoteMode ? selected?.id : undefined;
  const localTempoMapId = !remoteMode ? selected?.tempoMapId : undefined;
  const localRepertoireId = !remoteMode ? selected?.repertoireItemId : undefined;

  useEffect(() => {
    if (!setPlaybackMap) return;
    const load = new AbortController();
    playbackLoad.current = load;
    void (async () => {
      await Promise.resolve();
      if (load.signal.aborted) return;
      setPlaybackReady(false);
      setLoadedPlaybackKey(playbackKey);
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
          assertPlayableTempoMap(data);
          const map = { ...data, repertoireItemId, revision: response.revision };
          setPlaybackMap(map);
          setPlaybackReady(true);
          try {
            await localDb.putTempoMap(map, remoteCacheScope);
          } catch (cacheError) {
            if (!load.signal.aborted) {
              notify({
                title: '재생은 준비됐지만 템포맵 사본을 저장하지 못했습니다.',
                description: storageErrorMessage(cacheError),
                tone: 'info',
              });
            }
          }
          return;
        }
        if (!localScoreId || !localRepertoireId) return;
        const localMap = localTempoMapId
          ? await localDb.getTempoMap(localTempoMapId)
          : createDefaultTempoMap(localRepertoireId);
        if (load.signal.aborted) return;
        if (!localMap) {
          setPlaybackNotice({
            message: '이 악보에 연결된 로컬 템포맵을 찾지 못했습니다.',
            tone: 'danger',
          });
          return;
        }
        assertPlayableTempoMap(localMap);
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
        let cached: TempoMap | undefined;
        try {
          cached = await localDb.getTempoMapForRepertoire(repertoireItemId, remoteCacheScope);
          if (cached) assertPlayableTempoMap(cached);
        } catch (cacheError) {
          if (!load.signal.aborted)
            setPlaybackNotice({
              message:
                '기기에 저장된 템포맵을 사용할 수 없습니다. ' +
                (cacheError instanceof Error ? cacheError.message : String(cacheError)),
              tone: 'danger',
            });
          return;
        }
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
    tempoReload,
    playbackKey,
    localScoreId,
    localTempoMapId,
    localRepertoireId,
    setPlaybackMap,
    practiceVersion,
    requestedVersionId,
  ]);

  const restoredStart = useRef<string | undefined>(undefined);
  useEffect(() => {
    const start = practiceVersion?.startMeasure ?? requestedMeasure;
    const point =
      journalPage !== undefined && pageCountKnown && journalPage <= pageCount
        ? journalPage
        : undefined;
    const targetKey = JSON.stringify([scoreId, requestedVersionId, start, point]);
    if (
      embedded ||
      !selected ||
      (journalPage !== undefined && !pageCountKnown) ||
      (!point && (!Number.isSafeInteger(start) || start < 1)) ||
      restoredStart.current === targetKey
    )
      return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      restoredStart.current = targetKey;
      if (point !== undefined) setPage(point);
      if (!Number.isSafeInteger(start) || start < 1) return;
      currentMeasureRef.current = start;
      setCurrentMeasure(start);
      const scoreMeasure = scoreMeasureNumber(start, measureMap?.measureNumberOffset ?? 0);
      const target = measureMap?.regions.find((region) => region.measureNumber === scoreMeasure);
      if (target && !point) setPage(target.page);
    });
    return () => {
      active = false;
    };
  }, [
    embedded,
    journalPage,
    pageCount,
    pageCountKnown,
    measureMap,
    requestedMeasure,
    practiceVersion,
    selected,
    scoreId,
    requestedVersionId,
  ]);

  useEffect(() => {
    if (
      !journalPoint ||
      !surfaceReady ||
      !pageCountKnown ||
      journalPoint.page !== page ||
      metronome.playing ||
      shownPoint.current === locationKey
    )
      return;
    const marker = journalMarker.current;
    if (!marker) return;
    const frame = requestAnimationFrame(() => {
      if (!marker.isConnected) return;
      shownPoint.current = locationKey;
      marker.scrollIntoView?.({ block: 'center', inline: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [journalPoint, locationKey, page, pageCountKnown, surfaceReady, metronome.playing]);

  // The audio cursor, page bitmap and highlighted measure must commit together.
  // An effect followed by a microtask left the previous page in a visible frame.
  const playedMeasure =
    metronome.playing || embedded ? metronome.position.measureNumber : undefined;
  const [observedMeasure, setObservedMeasure] = useState<number>();
  if (observedMeasure !== playedMeasure) {
    setObservedMeasure(playedMeasure);
    if (playedMeasure !== undefined && playedMeasure !== currentMeasure) {
      setCurrentMeasure(playedMeasure);
      const number = scoreMeasureNumber(playedMeasure, measureMap?.measureNumberOffset ?? 0);
      const target = measureMap?.regions.find((region) => region.measureNumber === number);
      if (target && autoPageFollowing && target.page !== page) {
        if (dragStart || activePenPoints.length || systemRect) setAutoPageFollowing(false);
        else setPage(target.page);
      }
    }
  }
  const followingRef = useRef(autoPageFollowing);
  useLayoutEffect(() => {
    currentMeasureRef.current = currentMeasure;
    followingRef.current = autoPageFollowing;
  }, [currentMeasure, autoPageFollowing]);

  const remoteNotes = useRef<VersionedAnnotation[]>([]);
  const saveNoteCopy = useCallback(
    (notes: VersionedAnnotation[], fullSync = false) => {
      if (!repertoireItemId) return;
      void cacheScoreAnnotations(repertoireItemId, remoteCacheScope, notes, fullSync).catch(
        (error: unknown) => {
          notify({
            title:
              '기기의 필기 사본을 갱신하지 못했습니다. 다시 동기화할 때까지 사본을 표시하지 않습니다.',
            description: storageErrorMessage(error),
            tone: 'info',
          });
        },
      );
    },
    [notify, remoteCacheScope, repertoireItemId],
  );
  const replaceNotes = useCallback(
    (notes: VersionedAnnotation[], cache = false) => {
      annotationVersionsRef.current = new Map(
        notes.map((note) => [note.id, { revision: annotationRevision(note), deleted: false }]),
      );
      remoteNotes.current = notes;
      setAnnotations(notes);
      if (cache) saveNoteCopy(notes, true);
    },
    [saveNoteCopy],
  );
  const applyNoteChange = useCallback(
    (id: string, revision: number, note?: VersionedAnnotation) => {
      const known = annotationVersionsRef.current.get(id);
      if (
        known &&
        (known.revision > revision || (known.revision === revision && (known.deleted || note)))
      )
        return;
      annotationVersionsRef.current.set(id, { revision, deleted: !note });
      const current = remoteNotes.current;
      const next = note
        ? current.some((item) => item.id === id)
          ? current.map((item) => (item.id === id ? note : item))
          : [...current, note]
        : current.filter((item) => item.id !== id);
      remoteNotes.current = next;
      setAnnotations(next);
      saveNoteCopy(next);
    },
    [saveNoteCopy],
  );

  // React Activity restarts effects when returning from the full-size beat view.
  // Recheck access and the file, but keep the reader's view of the same part.
  const lastEmbeddedPart = useRef<string | undefined>(undefined);
  useEffect(() => {
    let active = true;
    const requestedScoreId = scoreId;
    const restoreView = embedded && !!scoreId && lastEmbeddedPart.current === scoreId;
    const load = new AbortController();
    function applyLoadedSettings(score: LocalScore, map?: LocalMeasureMap, revision = 0) {
      setSelected(score);
      setScoreKind(score.kind);
      setInstrument(score.instrument ?? '');
      setSongChoice(localSongId(score));
      setMeasureMap(map);
      setFirstMeasure(nextMeasureNumber(map));
      setMeasureMapRevision(revision);
      setMeasureNumberOffset(map?.measureNumberOffset ?? 0);
      const inspection = pendingNoteInspection.current;
      const target = inspection?.scoreId === score.id ? inspection.measure : undefined;
      if (target !== undefined) {
        pendingNoteInspection.current = undefined;
        setAutoPageFollowing(false);
        setInspectedMeasure(target);
      } else if (restoreView && !followingRef.current) return;
      setPage(
        map?.regions.find(
          (region) =>
            canonicalMeasureNumber(region.measureNumber, map.measureNumberOffset) ===
            (target ?? currentMeasureRef.current),
        )?.page ?? 1,
      );
    }

    function cacheWarning(error: unknown) {
      if (active)
        notify({
          title: '기기에 저장된 악보 사본을 확인하지 못했습니다.',
          description: storageErrorMessage(error),
          tone: 'info',
        });
    }

    async function readNotes(repertoire: string) {
      try {
        return await readScoreAnnotationSnapshot(repertoire, remoteCacheScope);
      } catch (error) {
        cacheWarning(error);
        return undefined;
      }
    }

    function showCachedNotes(snapshot: Awaited<ReturnType<typeof readNotes>>) {
      replaceNotes(snapshot?.notes ?? []);
      if (snapshot)
        setOfflineNotesInfo(
          offlineCopyText('곡 전체 필기', snapshot.notes.length, snapshot.savedAt),
        );
      else setNotesWarning('사용할 수 있는 필기 사본이 없습니다.');
    }

    void (async () => {
      await Promise.resolve();
      if (!active) return;
      setSelected(undefined);
      setRenderedBlob(undefined);
      setFailedBlob(undefined);
      setMeasureMap(undefined);
      setMeasureMapRevision(0);
      setOmrUpdate(undefined);
      setCanCreateOmr(false);
      setOmrRequesting(false);
      setOmrPollingError(undefined);
      setPreviewedJob(undefined);
      setPreviewOpen(false);
      setReviewedJob(undefined);
      setDraftPages(undefined);
      setCheckedAt(undefined);
      setOmrReturn(false);
      setOmrInspection(undefined);
      replaceNotes([]);
      setAnnotationConnectionState('idle');
      setAnnotationConnectionError(undefined);
      setLayoutReview('fixed');
      setTextDraft('crescendo');
      setStampDraft('mf');
      setEditingNote(undefined);
      setFocusedNote(undefined);
      setAnnotationScope('private');
      setPracticeMarkers([]);
      setOfflineOriginal(false);
      setOfflineMapInfo(undefined);
      setOfflineNotesInfo(undefined);
      setOfflineNotes(false);
      setNotesWarning(undefined);
      setMapUnavailable(false);
      setSavingMetadata(false);
      setMetadataConflict(undefined);
      setPreviousRegions(undefined);
      setSplitRegion(false);
      settingsWrite.current = null;
      setScoreLoadError(undefined);
      setScoreDataWarnings([]);
      lastEmbeddedPart.current = embedded ? requestedScoreId : undefined;
      if (!restoreView) {
        setPage(1);
        setPageCount(1);
        setAutoPageFollowing(true);
        setInspectedMeasure(undefined);
        setScoreZoom(1);
      }
      setKnownPages(undefined);
      setPageInput(undefined);
      setMode('view');
      setSystemRect(undefined);
      setBoundaries([]);
      setActivePenPoints([]);
      setDragStart(undefined);
      setFirstMeasure(1);
      setMeasureInput(undefined);
      setScoreKind('full');
      setInstrument('');
      setMeasureNumberOffset(0);
      if (!requestedScoreId) return;
      try {
        if (remoteMode && repertoireItemId) {
          const snapshot = await getRemoteScoreSettings(
            client,
            requestedScoreId,
            load.signal,
          ).catch(async (error: unknown) => {
            if (!(error instanceof ApiError) || error.status < 500) throw error;
            // A settings server error must not be interpreted as an empty, editable map.
            const score = await getRemoteScore(client, requestedScoreId, load.signal);
            return { score, measureMap: undefined, unavailable: true };
          });
          if (!active) return;
          const { score: record, measureMap: remoteMap } = snapshot;
          setCanCreateOmr(omrDraftCreationEnabled(snapshot));
          if (record.id !== requestedScoreId || record.repertoireId !== repertoireItemId)
            throw new Error('이 악보는 현재 레퍼토리에 속하지 않습니다.');
          const [download, annotationResult] = await Promise.allSettled([
            downloadScore(client, record, load.signal).then((blob) =>
              localScoreFromRemote(record, blob),
            ),
            listRepertoireAnnotations(client, repertoireItemId),
          ]);
          if (!active) return;
          if (
            annotationResult.status === 'rejected' &&
            annotationResult.reason instanceof ApiError &&
            (annotationResult.reason.status === 403 || annotationResult.reason.status === 404)
          ) {
            revokeAccess();
            return;
          }
          if (download.status === 'rejected') throw download.reason;
          // A signed file or slow annotation response can outlive the score. Keep the original
          // settings/map revision pair intact, but recheck membership and existence before use.
          const current = await getRemoteScore(client, requestedScoreId, load.signal);
          if (!active) return;
          if (
            current.id !== requestedScoreId ||
            current.repertoireId !== repertoireItemId ||
            current.uploadStatus !== 'ready'
          )
            throw new Error('현재 곡에서 이 악보를 확인할 수 없습니다. 목록을 다시 확인해 주세요.');
          const warnings: string[] = [];
          if ('unavailable' in snapshot) {
            setMapUnavailable(true);
            warnings.push('악보 설정을 불러오지 못해 마디 정보와 악보 관리 기능을 잠갔습니다.');
          }
          if (annotationResult.status === 'fulfilled') {
            replaceNotes(annotationResult.value, true);
          } else {
            const network = isNetworkFailure(annotationResult.reason);
            const notes = network ? await readNotes(repertoireItemId) : undefined;
            if (!active) return;
            setOfflineNotes(network);
            if (network) showCachedNotes(notes);
            else
              setNotesWarning('필기를 불러오지 못해 필기 편집을 잠갔습니다. 다시 시도해 주세요.');
          }
          if (!active) return;
          applyLoadedSettings(download.value, remoteMap?.map, remoteMap?.revision);
          setScoreDataWarnings(warnings);
          return;
        }
        const { score, map } = await localDb.getScoreSettings(requestedScoreId);
        if (!score) throw new Error('로컬 악보를 찾지 못했습니다.');
        const localScores = await localDb.listScoreSummaries();
        const ids = new Set([
          score.id,
          ...localScores
            .filter((item) => localSongId(item) === localSongId(score))
            .map((item) => item.id),
        ]);
        const groups = await Promise.all([...ids].map((id) => localDb.listAnnotations(id)));
        if (!active) return;
        applyLoadedSettings(score, map);
        setAnnotations(groups.flat());
      } catch (error) {
        if (!active) return;
        if (remoteMode && error instanceof ApiError && error.status === 403) {
          revokeAccess();
          return;
        }
        if (remoteMode && error instanceof ApiError && error.status === 404) {
          await localDb.deleteScore(requestedScoreId, remoteCacheScope).catch(cacheWarning);
        }
        let detail = error instanceof Error ? error.message : String(error);
        if (remoteMode && repertoireItemId && isNetworkFailure(error)) {
          try {
            if (scoreAccessRevoked(repertoireItemId, remoteCacheScope)) {
              if (active) onAccessLost();
              return;
            }
            const {
              score: cached,
              map,
              mapSavedAt,
            } = await localDb.getScoreSettings(requestedScoreId, remoteCacheScope);
            if (!active) return;
            if (cached?.repertoireItemId === repertoireItemId && cached.id === requestedScoreId) {
              const notes = await readNotes(repertoireItemId);
              if (!active) return;
              const recovered =
                !isMusicXmlName(cached.name) && legacyXmlType(cached.mimeType)
                  ? await prepareRemoteXml(cached.name, cached.mimeType, cached.blob)
                  : undefined;
              if (!active) return;
              applyLoadedSettings(recovered ? { ...cached, ...recovered } : cached, map);
              showCachedNotes(notes);
              if (map || mapSavedAt)
                setOfflineMapInfo(
                  offlineCopyText('마디 위치', map?.regions.length ?? 0, mapSavedAt),
                );
              else setScoreDataWarnings(['기기에 저장된 마디 맵이 없습니다.']);
              setOfflineOriginal(true);
              return;
            }
            detail = cached
              ? '이 악보는 현재 곡에 속하지 않습니다. 이 곡에 저장된 다른 파트를 선택하세요.'
              : '연결할 수 없고 기기에 이 악보의 사본이 없습니다.';
          } catch (cacheError) {
            cacheWarning(cacheError);
          }
        }
        if (!active) return;
        setScoreLoadError({
          missing: error instanceof ApiError && error.status === 404,
          message:
            remoteMode && error instanceof ApiError && error.status >= 500
              ? '원본 악보를 지금 불러올 수 없습니다. 잠시 후 다시 시도하세요.'
              : remoteMode && error instanceof ApiError && error.status === 404
                ? '이 악보를 찾을 수 없습니다. 남아 있는 다른 파트를 선택해 주세요.'
                : detail,
        });
      }
    })();
    return () => {
      active = false;
      load.abort();
    };
  }, [
    client,
    notify,
    remoteCacheScope,
    remoteMode,
    repertoireItemId,
    embedded,
    scoreId,
    scoreReloadToken,
    replaceNotes,
    revokeAccess,
    onAccessLost,
    setMode,
  ]);

  // The previous offline original remains intact until the viewer has actually drawn this file.
  const cacheableScore =
    remoteMode && !offlineOriginal && !mapUnavailable && selected?.blob === renderedBlob
      ? selected
      : undefined;
  const cachedBlob = useRef<Blob | undefined>(undefined);
  useEffect(() => {
    if (!cacheableScore || cachedBlob.current === cacheableScore.blob) return;
    cachedBlob.current = cacheableScore.blob;
    void localDb
      .putScoreSettings(cacheableScore, storedMeasureMap, remoteCacheScope)
      .catch((error: unknown) => {
        notify({
          title: '오프라인 악보 사본을 갱신하지 못했습니다.',
          description: storageErrorMessage(error),
          tone: 'info',
        });
      });
  }, [cacheableScore, storedMeasureMap, notify, remoteCacheScope]);

  const accessTokenRef = useRef(tokens?.accessToken);
  const hasAccessToken = Boolean(tokens?.accessToken);
  useLayoutEffect(() => {
    accessTokenRef.current = tokens?.accessToken;
  }, [tokens?.accessToken]);
  const syncedScore = selected?.id;
  useEffect(() => {
    const token = accessTokenRef.current;
    if (
      !remoteMode ||
      !repertoireItemId ||
      !hasAccessToken ||
      !token ||
      !syncedScore ||
      offlineOriginal
    )
      return;
    let active = true;
    const sync = new AnnotationSyncClient(repertoireItemId, token, {
      onSnapshot: (snapshot) => {
        if (!active) return;
        replaceNotes(snapshot, true);
        setOfflineNotes(false);
        setOfflineNotesInfo(undefined);
        setNotesWarning(undefined);
      },
      onEvent: (event) => {
        if (!active) return;
        applyNoteChange(
          event.annotationId,
          event.revision,
          event.operation === 'delete' ? undefined : event.annotation,
        );
      },
      onStatus: ({ state, error }) => {
        if (!active) return;
        setAnnotationConnectionState(state);
        setAnnotationConnectionError(error);
      },
      onAccessLost: () => {
        if (active) revokeAccess();
      },
      onUnauthorized: async (rejectedAccessToken) =>
        (await client.refreshAccessToken(rejectedAccessToken)).accessToken,
    });
    sync.connect();
    return () => {
      active = false;
      sync.disconnect();
    };
  }, [
    client,
    hasAccessToken,
    remoteMode,
    repertoireItemId,
    syncedScore,
    offlineOriginal,
    replaceNotes,
    applyNoteChange,
    revokeAccess,
    syncAttempt,
  ]);

  useEffect(() => {
    const jobId = omrDraft?.id;
    const scoreAtStart = omrDraft?.scoreId;
    if (!omrScope || !jobId || !scoreAtStart || !['pending', 'running'].includes(omrDraft.status))
      return;
    let active = true;
    let timer: number | undefined;
    let retries = 0;
    let querying = false;
    let terminal = false;
    const resume = () => {
      if (!terminal && !querying) {
        window.clearTimeout(timer);
        void poll();
      }
    };
    const poll = async () => {
      if (querying || terminal || !active) return;
      querying = true;
      try {
        const next = await getOmrDraft(client, jobId);
        if (!active || activeOmrScope.current !== omrScope) return;
        retries = 0;
        recordOmrResponse(omrScope, next);
        setOmrPollingError(undefined);
        if (next.status === 'pending' || next.status === 'running') {
          timer = window.setTimeout(() => void poll(), 1_000);
        }
      } catch (error) {
        if (!active || activeOmrScope.current !== omrScope) return;
        if (
          isNetworkFailure(error) ||
          (error instanceof ApiError && (error.status >= 500 || error.status === 429))
        ) {
          const seconds = Math.min(30, 2 ** Math.min(5, ++retries));
          setOmrPollingError(`서버와 연결되지 않습니다. ${seconds}초 뒤 상태를 다시 확인합니다.`);
          timer = window.setTimeout(() => void poll(), seconds * 1000);
        } else {
          terminal = true;
          setOmrPollingError(
            error instanceof ApiError && [401, 403].includes(error.status)
              ? '인식 작업 조회 권한이 없습니다. 자동 확인을 중단했습니다.'
              : error instanceof ApiError && error.status === 404
                ? '인식 작업이 삭제되었습니다. 자동 확인을 중단했습니다.'
                : '인식 작업을 확인할 수 없어 자동 확인을 중단했습니다.',
          );
        }
      } finally {
        querying = false;
      }
    };
    window.addEventListener('online', resume);
    timer = window.setTimeout(() => void poll(), 500);
    return () => {
      active = false;
      window.removeEventListener('online', resume);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [
    client,
    omrDraft?.id,
    omrDraft?.scoreId,
    omrDraft?.status,
    omrScope,
    pollAttempt,
    recordOmrResponse,
  ]);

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
              await localDb
                .putPracticeLogs(repertoireItemId, logs, remoteCacheScope)
                .catch((cacheError: unknown) => {
                  if (active)
                    notify({
                      title: '연습 메모를 기기에 저장하지 못했습니다.',
                      description: storageErrorMessage(cacheError),
                      tone: 'info',
                    });
                });
            } catch (error) {
              // The log list requires access to this same repertoire. A rejected
              // membership check also invalidates the already downloaded score.
              if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
                if (active) revokeAccess();
                return;
              }
              if (!isNetworkFailure(error)) throw error;
              logs = await localDb.getPracticeLogs(repertoireItemId, remoteCacheScope);
            }
          }
          markers = practiceAnchorMarkers(logs, selected.id);
        } else {
          markers = await localPracticeMarkers(repertoireItemId ?? 'local', selected.id);
        }
        if (active) setPracticeMarkers(markers);
      } catch (error) {
        if (!active) return;
        setPracticeMarkers([]);
        notify({
          title: '악보에 연결된 연습 메모를 불러오지 못했습니다.',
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
    revokeAccess,
    selected,
    usingOfflineCache,
  ]);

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

  async function prepareTempoDraft(
    file: File,
    filename: string,
    targetId: string,
    signal?: AbortSignal,
  ): Promise<PendingTempoDraft> {
    const [draft, current] = await Promise.all([
      signal
        ? createMusicXmlDraft(client, targetId, file, signal)
        : createMusicXmlDraft(client, targetId, file),
      readScoreTempoMap(client, targetId),
    ]);
    return {
      draft,
      filename,
      repertoireItemId: targetId,
      expectedRevision: current?.revision ?? 0,
      mapId: current?.data.id ?? crypto.randomUUID(),
      ...(current?.data
        ? { before: tempoMapRevisionRows(tempoMapFromServer(current, targetId)) }
        : {}),
    };
  }

  const [reanalyzing, setReanalyzing] = useState(false);
  const draftBusy = savingDraft || reanalyzing || uploading;
  async function reanalyzeScore() {
    if (
      !selected ||
      !repertoireItemId ||
      !musicXml ||
      !canManageScores ||
      draftBusy ||
      uploadController.current
    )
      return;
    if (pendingTempoDraft && !window.confirm('검토 중인 템포맵 초안을 새 분석으로 바꿀까요?'))
      return;
    setReanalyzing(true);
    try {
      const source = new File([selected.blob], selected.name.replace(/\.[^.]+$/u, '.musicxml'), {
        type: MUSIC_XML_MIME,
      });
      const candidate = await prepareTempoDraft(source, selected.name, repertoireItemId);
      if (
        activeScoreIdRef.current !== selected.id ||
        activeRepertoireIdRef.current !== repertoireItemId
      )
        return;
      setPendingTempoDraft(candidate);
      window.requestAnimationFrame(() =>
        pageRoot.current
          ?.querySelector<HTMLElement>('.score-draft-review')
          ?.scrollIntoView?.({ block: 'center' }),
      );
    } catch (reason) {
      if (activeScoreIdRef.current === selected.id)
        notify({
          title: '템포맵을 다시 분석하지 못했습니다.',
          description: reason instanceof Error ? reason.message : String(reason),
          tone: 'danger',
        });
    } finally {
      setReanalyzing(false);
    }
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file || draftBusy || uploadController.current || initialInstrumentTooLong) return;
    const controller = new AbortController();
    const initialSelection = activeScoreIdRef.current;
    const followUpload = (id: string) => {
      setUploadInstrument('');
      scores.reload();
      if (activeScoreIdRef.current === initialSelection) openScore(id);
      else setNewScoreId(id);
    };
    uploadController.current = controller;
    setUploadFile(file.name);
    setUploadStep('preparing');
    setUploading(true);
    try {
      if (remoteMode && (usingOfflineCache || !canManageScores)) {
        throw new Error('리더 이상만 프로젝트 악보를 업로드할 수 있습니다.');
      }
      if (file.size <= 0) throw new Error('빈 파일은 올릴 수 없습니다.');
      if (remoteMode && Array.from(file.name.trim()).length > 255)
        throw new Error(
          '프로젝트 악보 파일명은 확장자를 포함해 255자까지입니다. 이름을 줄여서 다시 선택해 주세요.',
        );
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
      if (mimeType.startsWith('image/')) await ensureDecodableImage(file, controller.signal);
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
          const xml = await readMusicXml(file);
          if (embedded) musicXmlToTempoMap(xml, file.name);
          if (!embedded) {
            const targetRepertoireId = repertoireItemId;
            remoteTempoDraft = await prepareTempoDraft(
              file,
              file.name,
              targetRepertoireId,
              controller.signal,
            );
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
          assertWritableTempoMap(localTempoDraft);
          storedBlob = new Blob([xml], { type: MUSIC_XML_MIME });
          mimeType = MUSIC_XML_MIME;
        }
      }
      controller.signal.throwIfAborted();
      const kind = uploadKind;
      if (remoteMode && repertoireItemId) {
        const score = await uploadScore(client, repertoireItemId, file, {
          contentType: mimeType,
          kind,
          instrument: initialInstrument,
          signal: controller.signal,
          onPhase: setUploadStep,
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
        followUpload(score.id);
        notify({ title: '악보를 서버에 저장했습니다.', tone: 'success' });
        return;
      }
      const id = crypto.randomUUID();
      const score: LocalScore = {
        id,
        repertoireItemId: uploadSong || 'local:' + id,
        name: file.name,
        kind,
        ...(initialInstrument ? { instrument: initialInstrument } : {}),
        mimeType,
        blob: storedBlob,
        ...(localTempoDraft ? { tempoMapId: localTempoDraft.id } : {}),
        ...(localWarnings.length ? { tempoWarnings: localWarnings } : {}),
        updatedAt: new Date().toISOString(),
      };
      setUploadStep('confirming');
      await localDb.importLocalScore(score, localTempoDraft);
      setUploadSong('');
      setUploadKind('full');
      if (localTempoDraft) {
        notify({
          title: 'MusicXML에서 템포맵을 저장했습니다.',
          description:
            localTempoDraft.totalMeasures +
            '마디와 ' +
            localTempoDraft.sections.length +
            '개 구간을 인식했습니다.' +
            (localWarnings.length
              ? ' 악보의 가져오기 경고 ' + localWarnings.length + '건을 확인하세요.'
              : ''),
          tone: 'success',
        });
      }
      followUpload(score.id);
    } catch (error) {
      recheckDeniedWrite(error);
      if (controller.signal.aborted) {
        notify({ title: '악보 가져오기를 취소했습니다.', tone: 'info' });
        return;
      }
      const tooLarge = error instanceof ApiError && error.status === 413;
      const detail = tooLarge ? error.payload.detail : undefined;
      const limit =
        typeof detail === 'object' &&
        detail &&
        'maxUploadBytes' in detail &&
        typeof detail.maxUploadBytes === 'number' &&
        Number.isSafeInteger(detail.maxUploadBytes) &&
        detail.maxUploadBytes > 0
          ? detail.maxUploadBytes
          : undefined;
      notify({
        title: '악보를 가져오지 못했습니다.',
        description: limit
          ? `파일이 너무 큽니다. ${limit.toLocaleString('ko-KR')}바이트 이하로 줄여 주세요.`
          : tooLarge
            ? '파일이 전송 한도를 넘었습니다. 정확한 한도를 확인할 수 없습니다. 파일 크기를 줄이거나 나눠서 다시 올려 주세요.'
            : storageErrorMessage(error),
        tone: 'danger',
      });
    } finally {
      uploadController.current = null;
      setUploading(false);
      event.target.value = '';
    }
  }

  async function removeScore() {
    if (!selected || deletingScore || !canManageScores || usingOfflineCache || savingMetadata)
      return;
    const score = selected;
    const message = remoteMode
      ? '프로젝트의 모든 단원에게서 삭제됩니다.'
      : '이 기기에서 삭제됩니다.';
    if (
      !window.confirm(
        `“${score.name}” 악보를 삭제할까요?\n${message} 이 악보의 필기, 마디 영역, 반주와 연습 버전도 삭제되며 되돌릴 수 없습니다.`,
      )
    )
      return;
    setDeletingScore(true);
    try {
      let alreadyRemoved = false;
      if (remoteMode) {
        try {
          await client.delete('/scores/' + encodeURIComponent(score.id));
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 404)) throw error;
          alreadyRemoved = true;
        }
        await updateOfflineCopy(localDb.deleteScore(score.id, remoteCacheScope), '삭제한 악보');
        if (!notesWarning)
          saveNoteCopy(remoteNotes.current.filter((note) => note.scoreId !== score.id));
      } else await localDb.deleteScore(score.id);
      if (activeScoreIdRef.current === score.id) {
        if (localController?.playing) localController.stop();
        const index = parts.findIndex((item) => item.id === score.id);
        // A concurrent removal may also have taken the surrounding scores.
        // Let the refreshed list choose a remaining part instead of reopening a stale id.
        const next = alreadyRemoved
          ? undefined
          : (parts[index + 1] ?? parts[index - 1] ?? library.find((item) => item.id !== score.id));
        if (next) openScore(next.id, true);
        else if (embedded) setEmbeddedScoreId(undefined);
        else void navigate(scorePath(), { replace: true });
      }
      scores.reload();
      setUploadSong('');
      setNewScoreId(undefined);
      notify(
        alreadyRemoved
          ? { title: '악보를 찾을 수 없습니다. 목록을 다시 확인합니다.', tone: 'info' }
          : { title: '악보를 삭제했습니다.', tone: 'success' },
      );
    } catch (error) {
      recheckDeniedWrite(error);
      notify({
        title: '악보를 삭제하지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    } finally {
      setDeletingScore(false);
    }
  }

  const surfaceIsInteractive = (element: Element, target: EventTarget, navigatingByKey = false) =>
    !panMode &&
    !element.querySelector('.score-render-error') &&
    (navigatingByKey
      ? selected && selected.blob !== failedBlob
      : surfaceReady && !element.querySelector('[data-render-pending]')) &&
    !(
      target instanceof Element &&
      target.closest('button, a, input, select, textarea, [role="alert"]')
    );

  const scoreSurfaceKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // The measure index belongs to this score and can precede even its first paint.
    // Ink, marks and recognition still need the final geometry.
    const navigatingByKey =
      mode === 'view' && !showOmrPreview && event.target === event.currentTarget;
    if (!surfaceIsInteractive(event.currentTarget, event.target, navigatingByKey)) return;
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
    if (showOmrPreview && activeDraft) {
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? activeDraft.regions.length - 1
            : ['ArrowLeft', 'ArrowUp'].includes(event.key)
              ? Math.max(0, draftIndex - 1)
              : ['ArrowRight', 'ArrowDown'].includes(event.key)
                ? Math.min(activeDraft.regions.length - 1, draftIndex + 1)
                : undefined;
      if (next !== undefined) {
        event.preventDefault();
        showDraftRegion(next);
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setPreviewOpen(false);
        focusOmrTool('panel');
      }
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
    if (
      !selected ||
      savingMetadata ||
      deletingScore ||
      priorLayout ||
      !surfaceIsInteractive(event.currentTarget, event.target)
    )
      return;
    if (mode === 'pen' && penOnly && event.pointerType === 'touch') {
      if (!fingerPan.current && gesture.id === undefined) {
        fingerPan.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      return;
    }
    if (event.button !== 0 || !gesture.begin(event, mode === 'pen' || mode === 'system')) return;
    if (event.pointerType === 'touch' && !event.isPrimary) {
      gesture.cancel();
      return;
    }
    if (mode === 'pen' || mode === 'system') {
      drawingAnchor.current = {
        scoreId: selected.id,
        page,
        measureNumber: currentMeasure,
        scope: annotationScope,
      };
    }
    if (mode === 'system') {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragStart(surfacePoint(event, event.currentTarget.getBoundingClientRect()));
      return;
    }
    if (mode === 'pen') {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      setActivePenPoints([surfacePoint(event, event.currentTarget.getBoundingClientRect())]);
    } else if (mode !== 'view') {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };

  const pointerMove = (event: ReactPointerEvent) => {
    const pan = fingerPan.current;
    if (pan?.id === event.pointerId) {
      const stage = viewerRef.current;
      if (stage && gesture.id === undefined) {
        stage.scrollLeft += pan.x - event.clientX;
        const scroll =
          stage.scrollHeight > stage.clientHeight ? stage : stage.closest<HTMLElement>('main');
        if (scroll) scroll.scrollTop += pan.y - event.clientY;
      }
      fingerPan.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      return;
    }
    gesture.move(event);
    if (
      mode !== 'pen' ||
      gesture.id !== event.pointerId ||
      !event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      return;
    }
    const bounds = event.currentTarget.getBoundingClientRect();
    const samples = event.nativeEvent.getCoalescedEvents?.() ?? [];
    const points = [...samples, event.nativeEvent];
    setActivePenPoints((current) => penSamples(current, points, bounds));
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
    const { score: latestRecord, measureMap: latestMap } = await getRemoteScoreSettings(
      client,
      targetScore.id,
    );
    const latestScore = mergeRemoteScoreMetadata(latestRecord, targetScore);
    if (targetScore.blob === renderedBlob)
      await updateOfflineCopy(
        localDb.putScoreSettings(latestScore, latestMap?.map, remoteCacheScope),
        '최신 악보 정보',
      );
    if (activeScoreIdRef.current !== targetScore.id) return false;
    const previous = {
      kind: targetScore.kind,
      instrument: targetScore.instrument ?? '',
      offset: measureMap?.measureNumberOffset ?? 0,
    };
    const draft = { kind: scoreKind, instrument, offset: measureNumberOffset };
    setMetadataConflict({ previous, draft });
    setSelected(latestScore);
    if (scoreKind === previous.kind) setScoreKind(latestRecord.kind);
    if (instrument === previous.instrument) setInstrument(latestRecord.instrument);
    if (measureNumberOffset === previous.offset)
      setMeasureNumberOffset(latestMap?.map.measureNumberOffset ?? 0);
    setMeasureMap(latestMap?.map);
    setMeasureMapRevision(latestMap?.revision ?? 0);
    setPreviousRegions(undefined);
    updatePart(latestScore);
    return true;
  }

  function showSavedRemoteAnnotation(saved: VersionedAnnotation, score: LocalScore) {
    if (activeScoreIdRef.current !== score.id) return;
    applyNoteChange(saved.id, annotationRevision(saved), saved);
  }

  async function refreshConflictingAnnotations(targetScore: LocalScore, error: ApiError) {
    try {
      const versions = annotationVersionsRef.current;
      const before = new Map(versions);
      const latest = await listRepertoireAnnotations(client, targetScore.repertoireItemId);
      if (activeScoreIdRef.current !== targetScore.id || annotationVersionsRef.current !== versions)
        return;
      const merged = new Map(latest.map((item) => [item.id, item]));
      const live = new Map(remoteNotes.current.map((item) => [item.id, item]));
      for (const [id, version] of versions) {
        if (version === before.get(id) || annotationRevision(merged.get(id)) > version.revision)
          continue;
        const item = live.get(id);
        if (version.deleted || !item) merged.delete(id);
        else merged.set(id, item);
      }
      const notes = [...merged.values()];
      replaceNotes(notes, true);
      for (const [id, version] of versions) {
        if (version.deleted && !merged.has(id)) annotationVersionsRef.current.set(id, version);
      }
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
      annotationsLocked ||
      (remoteMode && annotation.authorId !== user?.id)
    )
      return;
    setChangingScopeId(annotation.id);
    try {
      if (remoteMode) {
        const saved = await updateAnnotation(client, annotation, scope);
        showSavedRemoteAnnotation(saved, score);
      } else {
        const saved = await localDb.setLocalAnnotationScope(annotation.id, scope);
        if (activeScoreIdRef.current === score.id) {
          setAnnotations((current) => current.map((item) => (item.id === saved.id ? saved : item)));
        }
      }
    } catch (error) {
      recheckDeniedWrite(error);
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

  async function saveLegacyPen(note: VersionedAnnotation) {
    if (!note.legacyPen) return;
    const copy = {
      scoreId: note.scoreId,
      scope: note.scope,
      authorId: note.authorId,
      authorName: note.authorName,
      revision: note.revision,
      updatedAt: note.updatedAt,
      data: note.legacyPen.source,
    };
    try {
      const saved = await downloadBlob(
        new Blob([JSON.stringify(copy, null, 2)], { type: 'application/json' }),
        `이전-펜필기-${note.scope === 'private' ? '개인' : '공유'}-${note.id.slice(0, 8)}.json`,
      );
      if (saved !== 'cancelled')
        notify({
          title:
            saved === 'saved'
              ? '이전 펜 필기 원본을 저장했습니다.'
              : '펜 필기 원본 다운로드를 요청했습니다.',
          tone: 'success',
        });
    } catch {
      notify({ title: fileSaveError, tone: 'danger' });
    }
  }

  function describeNote(note: VersionedAnnotation) {
    const author = !remoteMode || note.authorId === user?.id ? '나' : (note.authorName ?? '단원');
    const notePage = note.legacyPen?.pages.includes(page) ? page : note.page;
    const point = note.kind === 'pen' ? penStrokes(note, notePage)[0]?.[0] : note.payload;
    const x = Number(point?.x);
    const y = Number(point?.y);
    const position =
      note.payload.anchorType !== 'measure' && Number.isFinite(x) && Number.isFinite(y)
        ? ` · 가로 ${Math.round(x * 100)}% 세로 ${Math.round(y * 100)}%`
        : '';
    return `${author} · ${notePage}쪽${note.measureNumber ? ' · ' + note.measureNumber + '마디' : ''}${position} · ${note.scope === 'private' ? '나만 보기' : remoteMode ? '프로젝트 공유' : '공유 PDF에 포함'}`;
  }

  async function editNote() {
    if (!selected || !editingNote || editingPending || annotationsLocked) return;
    const { note, text } = editingNote;
    if (
      note.scoreId !== selected.id ||
      !text.trim() ||
      (remoteMode && note.authorId !== user?.id && (!canManageScores || note.scope !== 'project'))
    )
      return;
    const updated = {
      ...note,
      payload: { ...note.payload, text: text.trim() },
      updatedAt: new Date().toISOString(),
    };
    setEditingPending(true);
    try {
      if (remoteMode) showSavedRemoteAnnotation(await updateAnnotation(client, updated), selected);
      else {
        await localDb.putAnnotation(updated);
        if (activeScoreIdRef.current === selected.id)
          setAnnotations((current) =>
            current.map((item) => (item.id === note.id ? updated : item)),
          );
      }
      if (activeScoreIdRef.current === selected.id) setEditingNote(undefined);
    } catch (error) {
      recheckDeniedWrite(error);
      if (error instanceof ApiError && error.status === 409) {
        await refreshConflictingAnnotations(selected, error);
        setEditingNote(undefined);
      } else
        notify({
          title: '필기 내용을 수정하지 못했습니다.',
          description: String(error),
          tone: 'danger',
        });
    } finally {
      setEditingPending(false);
    }
  }

  async function saveAnnotation(
    point: { x: number; y: number },
    anchorType: 'page' | 'measure' = 'page',
  ): Promise<void> {
    if (
      (mode !== 'text' && mode !== 'stamp') ||
      !selected ||
      annotationsLocked ||
      !surfaceReady ||
      Boolean(viewerRef.current?.querySelector('[data-render-pending="true"]'))
    )
      return;
    if (!annotationText.trim()) {
      const field = annotationField.current;
      setToolsOpen(true);
      window.requestAnimationFrame(() => {
        if (field && annotationField.current === field) field.focus();
      });
      return;
    }
    if (anchorType === 'measure' && !currentRegion) return;
    const targetScore = selected;
    // A tap always adds. Editing is an explicit action on an identified note in the list.
    const annotation: VersionedAnnotation = {
      id: crypto.randomUUID(),
      scoreId: targetScore.id,
      scope: annotationScope,
      kind: mode,
      page,
      measureNumber: currentMeasure,
      payload: {
        x: point.x,
        y: point.y,
        text: annotationText.trim(),
        anchorType,
        ...(musicXml && anchorType === 'page' ? { layout: 'fixed-960' } : {}),
      },
      updatedAt: new Date().toISOString(),
    };
    const key = JSON.stringify([
      targetScore.id,
      page,
      mode,
      anchorType,
      currentMeasure,
      annotationScope,
      point.x,
      point.y,
    ]);
    if (pendingNoteWrites.current.has(key)) return;
    pendingNoteWrites.current.add(key);
    if (anchorType === 'measure') setSavingCenter(key);
    const recover = async () => {
      const list = await listRepertoireAnnotations(client, targetScore.repertoireItemId);
      const found = list.find(
        (item) =>
          item.scoreId === targetScore.id &&
          item.authorId === user?.id &&
          item.page === page &&
          item.measureNumber === currentMeasure &&
          item.kind === mode &&
          item.scope === annotationScope &&
          item.payload.anchorType === anchorType &&
          item.payload.x === point.x &&
          item.payload.y === point.y &&
          item.payload.text === annotationText.trim(),
      );
      if (found) showSavedRemoteAnnotation(found, targetScore);
      return Boolean(found);
    };
    try {
      if (remoteMode) {
        if (uncertainWrites.current.has(key)) {
          const recovered = await recover();
          uncertainWrites.current.delete(key);
          if (recovered) return;
        }
        try {
          const saved = await createAnnotation(client, annotation);
          showSavedRemoteAnnotation(saved, targetScore);
        } catch (error) {
          if (!isNetworkFailure(error) && !(error instanceof ApiError && error.status >= 500))
            throw error;
          uncertainWrites.current.add(key);
          if (!(await recover())) throw error;
          uncertainWrites.current.delete(key);
        }
        return;
      }
      await localDb.putAnnotation(annotation);
      if (activeScoreIdRef.current !== targetScore.id) return;
      setAnnotations((current) => [...current, annotation]);
    } catch (error) {
      recheckDeniedWrite(error);
      if (activeScoreIdRef.current !== targetScore.id) return;
      if (remoteMode && error instanceof ApiError && error.status === 409) {
        await refreshConflictingAnnotations(targetScore, error);
        return;
      }
      notify({
        title: '필기를 저장하지 못했습니다.',
        description: storageErrorMessage(error),
        tone: 'danger',
      });
    } finally {
      pendingNoteWrites.current.delete(key);
      if (anchorType === 'measure')
        setSavingCenter((current) => (current === key ? undefined : current));
    }
  }

  async function savePenAnnotation(points: PenPoint[], anchor: DrawingAnchor): Promise<void> {
    if (!selected || anchor.scoreId !== selected.id || points.length < 2 || annotationsLocked)
      return;
    const targetScore = selected;
    const annotation: VersionedAnnotation = {
      id: crypto.randomUUID(),
      ...anchor,
      kind: 'pen',
      payload: { points, ...(musicXml ? { layout: 'fixed-960' } : {}) },
      updatedAt: new Date().toISOString(),
    };
    try {
      if (remoteMode) {
        const saved = await createAnnotation(client, annotation);
        showSavedRemoteAnnotation(saved, targetScore);
      } else {
        await localDb.putAnnotation(annotation);
        if (activeScoreIdRef.current === targetScore.id) {
          setAnnotations((current) => [...current, annotation]);
        }
      }
    } catch (error) {
      recheckDeniedWrite(error);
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
        description: storageErrorMessage(error),
        tone: 'danger',
      });
    }
  }

  async function removeAnnotation(annotation: VersionedAnnotation): Promise<void> {
    if (!selected || annotation.scoreId !== selected.id || annotationsLocked) return;
    if (remoteMode && annotation.authorId !== user?.id && !canManageScores) return;
    const label =
      typeof annotation.payload.text === 'string'
        ? annotation.payload.text
        : annotation.kind === 'pen'
          ? '펜 스트로크'
          : '필기';
    if (
      !window.confirm(
        `“${label}”을(를) 삭제할까요?\n${describeNote(annotation)}\n이 필기는 원본 악보와 다른 연습 버전에서도 삭제됩니다.`,
      )
    )
      return;
    const targetScore = selected;
    try {
      if (remoteMode) {
        await deleteRemoteAnnotation(client, annotation.id, annotation.revision);
        if (activeScoreIdRef.current === targetScore.id)
          applyNoteChange(annotation.id, annotationRevision(annotation));
      } else {
        await localDb.deleteAnnotation(annotation.id);
      }
      if (activeScoreIdRef.current !== targetScore.id) return;
      if (!remoteMode)
        setAnnotations((current) => current.filter((item) => item.id !== annotation.id));
      notify({ title: '필기를 삭제했습니다.', tone: 'success' });
    } catch (error) {
      recheckDeniedWrite(error);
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
    if (fingerPan.current?.id === event.pointerId) {
      fingerPan.current = undefined;
      return;
    }
    if (gesture.id !== event.pointerId) return;
    if (
      savingMetadata ||
      deletingScore ||
      priorLayout ||
      !surfaceIsInteractive(event.currentTarget, event.target) ||
      !gesture.finish(event)
    ) {
      cancelDrawing();
      return;
    }
    const bounds = event.currentTarget.getBoundingClientRect();
    const point = surfacePoint(event, bounds);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const anchor = drawingAnchor.current;
    drawingAnchor.current = null;
    if (mode === 'pen') {
      const points = penSamples(
        activePenPoints,
        [...(event.nativeEvent.getCoalescedEvents?.() ?? []), event.nativeEvent],
        bounds,
      );
      setActivePenPoints([]);
      if (anchor) void savePenAnnotation(points, anchor);
      return;
    }
    if (mode === 'view') {
      if (showOmrPreview && activeDraft) {
        const index = activeDraft.regions.findIndex(
          (r) =>
            r.page === page &&
            point.x >= r.rect.x &&
            point.x <= r.rect.x + r.rect.w &&
            point.y >= r.rect.y &&
            point.y <= r.rect.y + r.rect.h,
        );
        if (index !== -1) showDraftRegion(index);
        return;
      }
      if (!metronome.playing && pagePracticeMarkers.length) {
        // The marks scale with the page, but their hit areas stay in CSS pixels.
        const radius = event.pointerType === 'touch' ? 24 : 22;
        let first: HTMLDetailsElement | undefined;
        for (const marker of pagePracticeMarkers) {
          if (marker.x === undefined || marker.y === undefined) continue;
          const dx = (point.x - marker.x) * bounds.width;
          const dy = (point.y - marker.y) * bounds.height;
          if (Math.abs(dx) > radius || Math.abs(dy) > radius) continue;
          const details = practiceDetails.current.get(marker);
          if (!details) continue;
          details.open = true;
          first ??= details;
        }
        if (first) {
          first.querySelector('summary')?.focus({ preventScroll: true });
          first.scrollIntoView({ block: 'center', inline: 'nearest' });
          return;
        }
      }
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
    if (
      mode === 'system' &&
      dragStart &&
      anchor &&
      anchor.page === page &&
      anchor.scoreId === scoreId
    ) {
      const rect = {
        x: Math.min(point.x, dragStart.x),
        y: Math.min(point.y, dragStart.y),
        w: Math.abs(point.x - dragStart.x),
        h: Math.abs(point.y - dragStart.y),
      };
      if (rect.w > 0.03 && rect.h > 0.02) {
        setSystemRect({ ...rect, page: anchor.page, scoreId: anchor.scoreId });
        setBoundaries([]);
        setMode('boundaries');
      }
      setDragStart(undefined);
      return;
    }
    if (mode === 'boundaries' && systemRect) {
      const relative = boundaryAt(point, systemRect, bounds.height);
      if (relative !== undefined) {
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
    if (fingerPan.current?.id === event.pointerId) fingerPan.current = undefined;
    if (gesture.id === event.pointerId) cancelDrawing();
  };

  const requestOmrDraft = async () => {
    if (
      !selected ||
      !omrScope ||
      requestLocked ||
      settingsWrite.current ||
      pendingRequest.current === selected.id
    )
      return;
    const targetScore = selected;
    pendingRequest.current = targetScore.id;
    setOmrRequesting(true);
    setOmrPollingError(undefined);
    setPreviewOpen(false);
    try {
      const created = await createOmrDraft(client, targetScore.id, measureMapRevision);
      if (activeOmrScope.current !== omrScope) return;
      setReviewedJob(undefined);
      setPreviewedJob(undefined);
      setDraftPages(undefined);
      recordOmrResponse(omrScope, created);
      notify({
        title: '악보 인식 요청을 확인했습니다.',
        description: '이 악보를 다시 열어 진행 상황을 확인할 수 있습니다.',
        tone: 'info',
      });
    } catch (error) {
      recheckDeniedWrite(error);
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
      if (pendingRequest.current === targetScore.id) pendingRequest.current = undefined;
      if (activeOmrScope.current === omrScope) setOmrRequesting(false);
    }
  };

  async function persistRegions(
    regions: LocalMeasureMap['regions'],
    message: string,
    undo = false,
  ) {
    if (
      !selected ||
      !canManageScores ||
      usingOfflineCache ||
      settingsWrite.current ||
      deletingScore
    )
      return false;
    const target = selected;
    const replaceUnmapped = Boolean(measureMap?.unmappedNumbers?.length);
    if (
      replaceUnmapped &&
      (!regions.length ||
        !window.confirm(
          '이전 악보에는 마디 번호만 있고 위치 정보가 없습니다. 직접 확인한 새 마디 영역으로 이전 기록을 교체할까요?',
        ))
    )
      return false;
    settingsWrite.current = target.id;
    setSavingMetadata(true);
    const next: LocalMeasureMap = {
      scoreId: target.id,
      measureNumberOffset: measureMap?.measureNumberOffset ?? 0,
      regions,
      updatedAt: new Date().toISOString(),
    };
    try {
      const saved = remoteMode
        ? await putRemoteMeasureMap(client, next, measureMapRevision, replaceUnmapped)
        : undefined;
      if (!remoteMode) await localDb.putMeasureMap(next);
      else if (saved && renderedBlob === target.blob)
        await updateOfflineCopy(
          localDb.putScoreSettings(target, saved.map, remoteCacheScope),
          '마디 맵',
        );
      if (activeScoreIdRef.current !== target.id) return false;
      setPreviousRegions(undo || replaceUnmapped ? undefined : (measureMap?.regions ?? []));
      setMeasureMap(saved?.map ?? next);
      if (saved) setMeasureMapRevision(saved.revision);
      setFirstMeasure(nextMeasureNumber(saved?.map ?? next));
      setSplitRegion(false);
      notify({ title: message, tone: 'success' });
      return true;
    } catch (error) {
      recheckDeniedWrite(error);
      if (activeScoreIdRef.current !== target.id) return false;
      if (remoteMode && error instanceof ApiError && error.status === 409) {
        try {
          if (await refreshScoreSettingsAfterConflict(target)) {
            notify({
              title: '마디 맵이 다른 곳에서 수정되었습니다.',
              description: '최신 맵을 불러왔습니다. 영역을 다시 확인해 주세요.',
              tone: 'danger',
            });
          }
        } catch (refreshError) {
          notify({
            title: '마디 맵 충돌 후 최신 정보를 불러오지 못했습니다.',
            description: String(refreshError),
            tone: 'danger',
          });
        }
      } else
        notify({
          title: '마디 맵을 저장하지 못했습니다.',
          description: storageErrorMessage(error),
          tone: 'danger',
        });
      return false;
    } finally {
      if (settingsWrite.current === target.id) {
        settingsWrite.current = null;
        setSavingMetadata(false);
      }
    }
  }

  function addRegions(regions: LocalMeasureMap['regions']) {
    if (musicXml) regions = regions.map((region) => ({ ...region, layout: 'fixed-960' }));
    const ids = new Set(regions.map((region) => region.measureNumber));
    const current = measureMap?.regions ?? [];
    if (
      !splitRegion &&
      musicXml &&
      current.some(
        (item) => item.page === page && ids.has(item.measureNumber) && item.layout !== 'fixed-960',
      ) &&
      !window.confirm('이전 화면에서 지정한 같은 쪽의 마디 영역을 새 위치로 바꿀까요?')
    )
      return false;
    const keep = splitRegion
      ? current
      : current.filter((region) => region.page !== page || !ids.has(region.measureNumber));
    return persistRegions(
      [...keep, ...regions],
      keep.length < current.length
        ? '같은 쪽의 기존 마디 위치를 교체했습니다.'
        : `${regions.length}개 마디를 매핑했습니다.`,
    );
  }

  const focusOmrTool = (target: 'map' | 'panel') => {
    setToolsOpen(true);
    setOmrReturn(false);
    window.requestAnimationFrame(() => {
      (target === 'panel' ? omrHeading.current : mappingButtonRef.current)?.focus();
    });
  };
  const showDraftRegion = (index: number) => {
    const region = activeDraft?.regions[index];
    if (!region || !activeDraft || systemRect || region.page > pageCount || savingMetadata) return;
    setMode('view');
    setToolsOpen(false);
    setAutoPageFollowing(false);
    setPage(region.page);
    setDraftIndex(index);
    setOmrInspection(undefined);
    setPreviewedJob({ id: activeDraft.id, revision: measureMapRevision });
    setPreviewOpen(true);
    setOmrReturn(true);
  };
  const applyOmrDraft = async () => {
    if (
      !activeDraft ||
      !replacement ||
      !reviewReady ||
      !selected ||
      !canManageScores ||
      savingMetadata ||
      omrRequesting ||
      settingsWrite.current ||
      pendingRequest.current === selected.id
    )
      return;
    if (
      replacement.replaced &&
      !window.confirm(
        `기존 영역 ${replacement.replaced}개를 초안 ${replacement.added}개로 교체할까요?\n변경할 쪽 ${replacement.changedPages.join(', ')}\n사라질 마디 ${replacement.missing.join(', ') || '없음'}\n현재 악보를 열어 둔 동안 마지막 마디 편집을 되돌릴 수 있습니다.`,
      )
    )
      return;
    if (
      await persistRegions(
        replacement.regions,
        'OMR 초안을 마디 맵으로 저장했습니다. 각 위치를 확인해 주세요.',
      )
    ) {
      setPreviewOpen(false);
      setOmrReturn(false);
      setReviewedJob(undefined);
    }
  };

  const finishSystem = async () => {
    if (
      !selected ||
      !systemRect ||
      systemRect.scoreId !== selected.id ||
      systemRect.page !== page ||
      !validFirstMeasure
    )
      return;
    const normalizedFirstMeasure = firstMeasure;
    const cuts = [0, ...boundaries, 1];
    const regions = cuts.slice(0, -1).map((start, index) => {
      const end = cuts[index + 1] ?? 1;
      return {
        id: crypto.randomUUID(),
        page: systemRect.page,
        measureNumber: normalizedFirstMeasure + index,
        rect: {
          x: systemRect.x + systemRect.w * start,
          y: systemRect.y,
          w: systemRect.w * (end - start),
          h: systemRect.h,
        },
      };
    });
    if (await addRegions(regions)) {
      setMode('system');
      if (pendingPage !== undefined) setPage(pendingPage);
    }
  };

  const addKeyboardRegion = async () => {
    if (!selected || !validFirstMeasure) return;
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
    await addRegions([{ id: crypto.randomUUID(), page, measureNumber: firstMeasure, rect }]);
  };

  const saveMetadata = async () => {
    if (
      measureMap?.unmappedNumbers?.length ||
      !selected ||
      usingOfflineCache ||
      !canManageScores ||
      settingsWrite.current ||
      deletingScore ||
      !validOffset ||
      instrumentTooLong
    )
      return;
    const targetScore = selected;
    settingsWrite.current = targetScore.id;
    const offset = measureNumberOffset;
    const nextScore: LocalScore = {
      ...targetScore,
      ...(remoteMode ? {} : { repertoireItemId: songChoice || 'local:' + crypto.randomUUID() }),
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
        if (renderedBlob === targetScore.blob)
          await updateOfflineCopy(
            localDb.putScoreSettings(savedScore, saved.measureMap.map, remoteCacheScope),
            '악보 정보',
          );
        if (activeScoreIdRef.current !== targetScore.id) return;
        setSelected(savedScore);
        updatePart(savedScore);
        setMeasureMap(saved.measureMap.map);

        setMeasureMapRevision(saved.measureMap.revision);
      } else {
        await localDb.putScoreSettings(nextScore, nextMap);
        if (activeScoreIdRef.current !== targetScore.id) return;
        setSelected(nextScore);
        updatePart(nextScore);
        setSongChoice(localSongId(nextScore));
        if (localSongId(targetScore) !== localSongId(nextScore)) {
          setAnnotations((current) => current.filter((item) => item.scoreId === nextScore.id));
          setScoreReloadToken((current) => current + 1);
        }
        setMeasureMap(nextMap);
      }
      setMetadataConflict(undefined);
      setMeasureNumberOffset(offset);
      notify({ title: '악보 정보와 마디 번호 보정을 저장했습니다.', tone: 'success' });
    } catch (error) {
      recheckDeniedWrite(error);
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
        description: storageErrorMessage(error),
        tone: 'danger',
      });
    } finally {
      if (settingsWrite.current === targetScore.id) {
        settingsWrite.current = null;
        setSavingMetadata(false);
      }
    }
  };

  const savePendingTempoDraft = async () => {
    if (
      !setPlaybackMap ||
      !canManageScores ||
      draftBusy ||
      uploadController.current ||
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
      assertWritableTempoMap(map);
      const response = await client.put<ServerTempoMap>(
        `/repertoire/${encodeURIComponent(targetRepertoireId)}/tempomap`,
        { expectedRevision: targetDraft.expectedRevision, data: map },
      );
      const data: unknown = response.data;
      assertPlayableTempoMap(data);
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
      recheckDeniedWrite(error);
      notify({
        title: 'MusicXML 템포맵 초안을 저장하지 못했습니다.',
        description:
          error instanceof ApiError && error.status === 409
            ? musicXml && selected?.name === targetDraft.filename
              ? '다른 사용자가 템포맵을 저장했습니다. ‘이 파일로 템포맵 다시 분석’을 눌러 최신 버전과 비교하세요.'
              : '검토 중에 다른 사용자가 템포맵을 저장했습니다. 최신 설정을 확인하고 초안을 다시 불러오세요.'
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
    if (!selected || remoteMode || embedded || linkingTempoMap || metronome.playing) return;
    const targetScore = selected;
    setLinkingTempoMap(true);
    try {
      const linked = await localDb.connectLocalScoreTempo(
        targetScore.id,
        targetScore.tempoMapId,
        mapId || undefined,
      );
      if (activeScoreIdRef.current !== targetScore.id) return;
      localController?.stop();
      setSelected(linked);
      notify({
        title: mapId
          ? '악보에 템포맵을 연결했습니다.'
          : '연결을 해제했습니다. 템포맵 원본은 기기에 남아 있습니다.',
        tone: 'success',
      });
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
        await localDb.connectLocalScoreTempo(targetScore.id, targetScore.tempoMapId, map);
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

  const startScorePlayback = async (measure: number, countIn: boolean, resumePass?: number) => {
    if (!localController || !selected || !playbackReady || preparingScoreAudio) return;
    const issue = playbackIssue(
      playbackMap,
      accompanimentParts,
      measureMap?.measureNumberOffset ?? 0,
      measure,
      practiceLoop,
      withBeatClicks,
    );
    if (issue) throw new Error(issue);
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
      const args: [
        number,
        number,
        boolean,
        typeof accompaniment,
        typeof practiceSpeedPercent,
        typeof practiceLoop,
      ] = [measure, resumePass ?? 1, countIn, accompaniment, practiceSpeedPercent, practiceLoop];
      if (resumePass !== undefined) await localController.start(...args, true);
      else await localController.start(...args);
    } finally {
      setStartingScoreAudio((current) => (current === request ? undefined : current));
    }
  };

  function resumeFollowing(measure: number) {
    if (drawingAnchor.current || systemRect) {
      setAutoPageFollowing(false);
      return;
    }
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
    if (preparingScoreAudio) {
      setStartingScoreAudio(undefined);
      localController.stop();
      return;
    }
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

  const [stoppedSelection, setStoppedSelection] = useState<{
    measure: number;
    page: number;
    scoreId: string | undefined;
  }>();
  async function selectCanonicalMeasure(canonical: number, targetPage?: number): Promise<void> {
    if (
      preparingScoreAudio ||
      !Number.isSafeInteger(canonical) ||
      canonical < 1 ||
      drawingAnchor.current
    )
      return;
    if (systemRect && targetPage !== undefined && targetPage !== page) {
      openPage(targetPage);
      return;
    }
    setMeasureInput(undefined);
    if (browseDuringPlayback) {
      setAutoPageFollowing(false);
      setInspectedMeasure(canonical);
      if (targetPage !== undefined) setPage(targetPage);
      return;
    }
    currentMeasureRef.current = canonical;
    setCurrentMeasure(canonical);
    if (!metronome.playing && targetPage !== undefined)
      setStoppedSelection({ measure: canonical, page: targetPage, scoreId });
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

  function commitMeasureInput(value: string) {
    const measure = Number(value);
    if (!Number.isSafeInteger(measure) || measure < 1) return;
    setMeasureInput(undefined);
    const target = indexedMeasures.find(([canonical]) => canonical === measure);
    void selectCanonicalMeasure(measure, target?.[1].page);
  }

  useEffect(() => {
    const stage = viewerRef.current;
    if (
      !stage ||
      metronome.playing ||
      mode !== 'view' ||
      !stoppedSelection ||
      stoppedSelection.scoreId !== scoreId ||
      stoppedSelection.page !== page ||
      stoppedSelection.measure !== currentMeasure
    )
      return;
    return followScoreRegion(stage, `[data-score-measure="${currentMeasure}"]`);
  }, [stoppedSelection, scoreId, currentMeasure, page, mode, metronome.playing]);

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
  const pageMeasures = useMemo(() => {
    const entries = new Map<number, ScoreRegion>();
    for (const region of navigationRegions) {
      if (region.page !== page) continue;
      const measure = canonicalMeasureNumber(
        region.measureNumber,
        measureMap?.measureNumberOffset ?? 0,
      );
      if (measure !== undefined && !entries.has(measure)) entries.set(measure, region);
    }
    return [...entries].sort(([a], [b]) => a - b);
  }, [navigationRegions, measureMap?.measureNumberOffset, page]);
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
  useLayoutEffect(() => {
    const stage = viewerRef.current;
    if (!stage || !currentRegion || !metronome.playing || !autoPageFollowing || mode !== 'view')
      return;
    return followScoreRegion(stage);
  }, [currentRegion, metronome.playing, autoPageFollowing, mode]);

  useEffect(() => {
    if (!metronome.playing || !autoPageFollowing || mode !== 'view') return;
    const stage = viewerRef.current;
    if (!stage) return;
    return pauseOnManualScoreScroll(stage, () => setAutoPageFollowing(false));
  }, [metronome.playing, autoPageFollowing, mode]);
  const visibleOmrRegions =
    showOmrPreview && omrDraft?.status === 'succeeded' && omrDraft.scoreId === selected?.id
      ? omrDraft.regions.filter((region) => region.page === page)
      : [];
  const previewRegion = showOmrPreview ? activeDraft?.regions[draftIndex] : undefined;
  const previewMeasure = previewRegion
    ? canonicalMeasureNumber(previewRegion.measureNumber, measureMap?.measureNumberOffset ?? 0)
    : undefined;
  useEffect(() => {
    const stage = viewerRef.current;
    if (!stage || !previewRegion || previewRegion.page !== page) return;
    stage.querySelector<HTMLElement>('.score-page-surface')?.focus({ preventScroll: true });
    return followScoreRegion(stage, '[data-selected-draft]');
  }, [page, previewRegion]);
  const legacyRegionCount = musicXml
    ? (measureMap?.regions.filter((region) => region.layout !== 'fixed-960').length ?? 0)
    : 0;
  const legacyNoteCount = musicXml
    ? annotations.filter(
        (note) =>
          note.scoreId === selected?.id &&
          note.payload.anchorType !== 'measure' &&
          note.payload.layout !== 'fixed-960',
      ).length
    : 0;
  const archivedPens = annotations.filter(
    (note) => note.scoreId === selected?.id && note.legacyPen,
  );
  const visibleAnnotations = annotations.filter(
    (annotation) =>
      annotation.scoreId === selected?.id &&
      (annotation.legacyPen
        ? annotation.legacyPen.pages.includes(page)
        : annotation.page === page) &&
      annotation.payload.anchorType !== 'measure' &&
      (!musicXml ||
        layoutReview === 'compare' ||
        (priorLayout
          ? annotation.payload.layout !== 'fixed-960'
          : annotation.payload.layout === 'fixed-960')),
  );
  const visibleMeasureAnnotations = projectMeasureAnnotations(
    annotations,
    visibleRegions,
    measureMap?.measureNumberOffset ?? 0,
  );
  const mappedNumbers = new Set(indexedMeasures.map(([number]) => number));
  const unplacedNotes = annotations.filter(
    (note) =>
      note.scoreId === selected?.id &&
      note.payload.anchorType === 'measure' &&
      (note.measureNumber === undefined || !mappedNumbers.has(note.measureNumber)),
  );
  const visibleEditableAnnotations = [
    ...visibleAnnotations,
    ...visibleMeasureAnnotations.map(({ annotation }) => annotation),
    ...unplacedNotes,
  ];
  const measureNoteGroups = new Map<number, typeof visibleMeasureAnnotations>();
  for (const item of visibleMeasureAnnotations) {
    const number = item.annotation.measureNumber;
    if (number === undefined) continue;
    const group = measureNoteGroups.get(number) ?? [];
    group.push(item);
    measureNoteGroups.set(number, group);
  }
  const pagePracticeMarkers = practiceMarkers.filter(
    (marker) =>
      marker.scoreId === selected?.id &&
      marker.page === page &&
      marker.x !== undefined &&
      marker.y !== undefined &&
      marker.measureNumber !== currentMeasure,
  );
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
  const [savedParts, setSavedParts] = useState<{
    source: ScoreListItem[] | null;
    changes: Map<string, ScoreListItem>;
  }>();
  function updatePart(score: LocalScore) {
    const item = localScoreListItem(score);
    setSavedParts((current) => ({
      source: scores.data,
      changes: new Map(current?.source === scores.data ? current.changes : undefined).set(
        item.id,
        item,
      ),
    }));
  }
  const library = (scores.data ?? []).map((part) =>
    savedParts?.source === scores.data ? (savedParts.changes.get(part.id) ?? part) : part,
  );
  const songOptions = new Map(library.map((item) => [localSongId(item), item]));
  const uploadSettingsLocked =
    draftBusy ||
    scores.loading ||
    usingOfflineCache ||
    deletingScore ||
    (remoteMode && !canManageScores);
  const disableUpload = uploadSettingsLocked || initialInstrumentTooLong;
  const selectedPart = library.find((part) => part.id === scoreId) ?? selected;
  const parts =
    remoteMode || !selectedPart
      ? library
      : library.filter((part) => localSongId(part) === localSongId(selectedPart));
  const focusablePartId = parts.find((part) => part.id === scoreId)?.id ?? parts[0]?.id;
  const playbackMeasure =
    metronome.playing || embedded
      ? metronome.position.measureNumber
      : (practiceLoop?.startMeasure ?? currentMeasure);
  const nextMeasure = metronome.position.nextMeasureNumber;
  const nextPdfPage = useMemo(() => {
    if (
      (!metronome.playing && !embedded) ||
      !autoPageFollowing ||
      selected?.mimeType !== 'application/pdf' ||
      selected.id !== measureMap?.scoreId
    )
      return undefined;
    // A joining player can be sent past an insert before any local audio cursor exists.
    // Warm the next mapped sheet while waiting for the room's start position.
    if (!metronome.playing) {
      let next: number | undefined;
      for (const region of measureMap.regions) {
        if (region.page > page && (next === undefined || region.page < next)) next = region.page;
      }
      return next;
    }
    const pageFor = (measure: number) => {
      const number = scoreMeasureNumber(measure, measureMap.measureNumberOffset);
      return measureMap.regions.find((region) => region.measureNumber === number)?.page;
    };
    // Keep the incoming bitmap until the playback cursor and page agree.
    const incoming = pageFor(playbackMeasure);
    if (incoming !== undefined && incoming !== page) return incoming;
    return nextMeasure === undefined ? undefined : pageFor(nextMeasure);
  }, [
    autoPageFollowing,
    embedded,
    measureMap,
    metronome.playing,
    nextMeasure,
    page,
    playbackMeasure,
    selected,
  ]);
  const sessionPageHint =
    embedded &&
    metronome.playing &&
    autoPageFollowing &&
    mode === 'view' &&
    selected?.mimeType === 'application/pdf' &&
    currentRegion ? (
      <span className="score-page-turn fmr-tabular">
        현재 {page}쪽
        {nextMeasure !== undefined && nextPdfPage !== undefined && nextPdfPage !== page
          ? ` · 다음 ${nextMeasure}마디는 ${nextPdfPage}쪽`
          : null}
      </span>
    ) : null;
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
  const temporaryMap = !remoteMode && !requestedVersionId && !selected?.tempoMapId;
  const pickupBeats = playbackMeasure === 1 ? playbackMap.anacrusis?.beats : undefined;
  const idleBeatIndex = pickupBeats ? Math.max(0, playbackBeatCount - pickupBeats) : 0;
  const idleAccent =
    playbackSection?.accentPattern?.[idleBeatIndex] ??
    (idleBeatIndex === 0 ? (2 as const) : (1 as const));
  const scoreFrameSource = useCallback(
    () =>
      metronome.playing || embedded
        ? metronome.frameSource()
        : {
            beatIndex: idleBeatIndex,
            beatCount: playbackBeatCount,
            progress: 0,
            accent: idleAccent,
            measureNumber: playbackMeasure,
          },
    [playbackMeasure, idleBeatIndex, idleAccent, embedded, metronome, playbackBeatCount],
  );
  const openPracticeVersion = (targetId: string, versionId?: string) => {
    const params = new URLSearchParams(
      versionId ? { practiceVersion: versionId } : { measure: '1' },
    );
    setMode('view');
    setAutoPageFollowing(true);
    if (targetId === scoreId && versionId && versionId === requestedVersionId) {
      practice.reload();
      return;
    }
    void navigate(`/scores/${encodeURIComponent(targetId)}?${params}`, {
      replace: Boolean(requestedVersionId && !versionId),
    });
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
    if (next.id === scoreId) {
      keyboardPartFocusIdRef.current = null;
      return;
    }
    keyboardPartFocusIdRef.current = next.id;
    openScore(next.id);
  };

  return (
    <div ref={pageRoot} className={`page score-page${embedded ? ' score-page--embedded' : ''}`}>
      {embedded ? (
        <div className="score-embedded-header">
          <h2>함께 보는 악보</h2>
          <p className="subtle">
            세션 r{playbackMap.revision} ·{' '}
            {autoPageFollowing
              ? currentMeasure + '마디를 따라갑니다.'
              : '다른 쪽 보는 중 · 연주 ' + currentMeasure + '마디'}
          </p>
          <Button disabled={disableUpload} onClick={() => inputRef.current?.click()}>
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
                disabled={disableUpload}
                onClick={() => inputRef.current?.click()}
              >
                <Upload size={18} aria-hidden /> {uploading ? '업로드 중…' : '악보 가져오기'}
              </Button>
            </>
          }
        />
      )}
      {!remoteMode || canManageScores ? (
        <details className="score-metadata">
          <summary style={{ overflowWrap: 'anywhere' }}>
            가져오기 설정 ·{' '}
            {remoteMode ? '프로젝트 곡' : uploadSong ? songOptions.get(uploadSong)?.name : '새 곡'}{' '}
            · {uploadKind === 'full' ? '총보' : '파트보'}
            {initialInstrumentTooLong
              ? ' · 악기 이름을 120자 이내로 줄여 주세요.'
              : initialInstrument && ' · ' + initialInstrument}
          </summary>
          {!remoteMode ? (
            <label className="fmr-field">
              <span className="fmr-field__label">가져올 곡</span>
              <select
                className="fmr-input"
                value={uploadSong}
                disabled={uploadSettingsLocked}
                onChange={(event) => {
                  setUploadSong(event.target.value);
                  setUploadKind(event.target.value ? 'part' : 'full');
                }}
              >
                <option value="">새 곡으로 추가</option>
                {[...songOptions].map(([id, item]) => (
                  <option key={id} value={id}>
                    {item.name}와 같은 곡
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="fmr-field">
            <span className="fmr-field__label">가져올 파일의 종류</span>
            <select
              className="fmr-input"
              value={uploadKind}
              disabled={uploadSettingsLocked}
              onChange={(event) => setUploadKind(event.target.value === 'part' ? 'part' : 'full')}
            >
              <option value="full">총보</option>
              <option value="part">파트보</option>
            </select>
          </label>
          <Field
            label="가져올 파일의 악기"
            placeholder="선택 사항 · 바이올린 1"
            disabled={uploadSettingsLocked}
            value={uploadInstrument}
            onChange={(event) => setUploadInstrument(event.target.value)}
            {...(remoteMode ? { hint: '악기 이름은 120자까지 입력할 수 있습니다.' } : {})}
            {...(initialInstrumentTooLong
              ? { error: '악기 이름을 120자 이내로 줄여 주세요.' }
              : {})}
          />
        </details>
      ) : null}
      <details className="score-file-limits">
        <summary>MusicXML 파일 형식과 용량</summary>
        <p>
          UTF-8로 내보낸 MusicXML을 사용하세요. 악보는 원본과 압축 해제 후 각각 50 MiB 이하,
          압축률은 100배까지입니다. 반주는 8,388,608자, 태그 40만 개, 파트 64개, 파트 마디 합계
          32,000개, 음표 10만 개까지 분석합니다. 그룹 공유는 압축을 푼 UTF-8 본문이 8 MiB 이하여야
          합니다. 한글과 같은 문자는 한 글자당 여러 바이트를 사용합니다.
        </p>
      </details>
      {uploading ? (
        <Card className="score-data-message" role="status">
          <strong>{uploadFile}</strong>
          <span>
            {
              {
                preparing: '파일 확인 중…',
                uploading: '원본 전송 중…',
                confirming: '저장 결과 확인 중…',
              }[uploadStep]
            }
          </span>
          {uploadStep !== 'confirming' ? (
            <Button onClick={() => uploadController.current?.abort()}>가져오기 취소</Button>
          ) : null}
        </Card>
      ) : null}
      {newScoreId && newScoreId !== scoreId && library.some((item) => item.id === newScoreId) ? (
        <Card role="status" className="score-data-message">
          <span>{uploadFile} 가져오기를 마쳤습니다.</span>
          <Button
            onClick={() => {
              openScore(newScoreId);
              setNewScoreId(undefined);
            }}
          >
            가져온 악보 열기
          </Button>
        </Card>
      ) : null}
      <input
        disabled={disableUpload}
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
            {pendingTempoDraft.sourceLabel && (
              <p className="subtle">
                분석한 자료 · <bdi>{pendingTempoDraft.sourceLabel}</bdi>
                {tempoSource && tempoSource !== pendingTempoDraft.sourceLabel && (
                  <>
                    <br />
                    현재 반주와 다른 자료입니다. 저장 전에 대조하세요. 현재 반주 ·{' '}
                    <bdi>{tempoSource}</bdi>
                  </>
                )}
              </p>
            )}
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
              {draftReview?.rows ? (
                <>
                  {pendingTempoDraft.before && (
                    <details>
                      <summary>현재 버전과 달라지는 내용</summary>
                      <ul>
                        {draftReview.rows
                          .filter(
                            ([label, value]) => pendingTempoDraft.before?.get(label) !== value,
                          )
                          .map(([label, value]) => (
                            <li key={label}>
                              {label} · {pendingTempoDraft.before?.get(label) ?? '없음'} → {value}
                            </li>
                          ))}
                        {[...pendingTempoDraft.before]
                          .filter(([label]) => !draftReview.rows?.some(([key]) => key === label))
                          .map(([label, value]) => (
                            <li key={label}>
                              {label} · {value} → 삭제
                            </li>
                          ))}
                      </ul>
                    </details>
                  )}
                  <ul>
                    {draftReview.rows.map(([label, value]) => (
                      <li key={label}>
                        <strong>{label}</strong> · {value}
                      </li>
                    ))}
                  </ul>
                  {pendingTempoDraft.draft.jumps.length ? (
                    <p>
                      D.C.는 처음으로, D.S.는 표시한 세뇨 마디로 돌아갑니다. Fine에서 마치거나 To
                      Coda에서 코다 마디로 이동합니다.
                    </p>
                  ) : (
                    <p className="subtle">반복 또는 이동 지시는 인식되지 않았습니다.</p>
                  )}
                  <details>
                    <summary>실제 연주 마디 순서</summary>
                    <p>{draftReview.order}</p>
                  </details>
                </>
              ) : null}
            </details>
            {draftReview?.error ? <p role="alert">{draftReview.error}</p> : null}
            {pendingTempoDraft.draft.warnings.length ? (
              <ul>
                {pendingTempoDraft.draft.warnings.map((warning) => (
                  <li key={warning}>
                    {draftWarning(warning)}
                    {!/[가-힣]/.test(warning) ? (
                      <details>
                        <summary>분석 원문</summary>
                        {warning}
                      </details>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <div className="cluster">
            <Button disabled={draftBusy} onClick={() => setPendingTempoDraft(undefined)}>
              초안 버리기
            </Button>
            <Button
              variant="primary"
              disabled={draftBusy || !canManageScores || Boolean(draftReview?.error)}
              onClick={() => void savePendingTempoDraft()}
            >
              <Save size={17} aria-hidden /> {savingDraft ? '저장 중…' : '템포맵으로 저장'}
            </Button>
          </div>
        </Card>
      ) : null}

      {scores.loading && !scores.data ? (
        <Card className="loading-panel" role="status" aria-live="polite">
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

      {selected && archivedPens.length > 0 ? (
        <details className="score-file-limits">
          <summary>
            이전 펜 필기 {archivedPens.length}건 · 읽기 전용
            {archivedPens.some((p) => !p.legacyPen?.lines.length || p.legacyPen.unreadable)
              ? ' · 복원하지 못한 획 있음'
              : ''}
          </summary>
          <p>
            원본을 그대로 보존했습니다. 쪽 번호나 위치를 확인할 수 없는 획은 악보와 PDF에 그리지
            않습니다. 원본을 저장해 대조한 뒤 펜으로 다시 그릴 수 있습니다.
          </p>
          {archivedPens.map((note) => (
            <div key={note.id}>
              <p>
                {note.authorName ?? (note.authorId === user?.id ? '나' : '단원')} ·{' '}
                {note.scope === 'private' ? '나만 보기' : '프로젝트 공유'} ·{' '}
                {note.legacyPen?.lines.length
                  ? `${note.legacyPen.pages.join(', ')}쪽 · ${note.legacyPen.lines.length}획 복원`
                  : '확인 가능한 획 없음'}
                {note.legacyPen?.unreadable ? ` · ${note.legacyPen.unreadable}획 위치 불명` : ''}
              </p>
              <Button onClick={() => void saveLegacyPen(note)}>
                이전 필기 원본 저장 · {note.id.slice(0, 8)}
              </Button>
            </div>
          ))}
        </details>
      ) : null}
      {selected && (legacyRegionCount > 0 || legacyNoteCount > 0 || layoutReview !== 'fixed') ? (
        <Card role="status" className="score-data-message">
          <strong>
            이전 배치에서 만든 마디 영역 {legacyRegionCount}개와 위치 필기 {legacyNoteCount}개를
            확인해 주세요.
          </strong>
          <span>
            줄바꿈이 달라질 수 있어 고정 배치에는 이전 좌표를 자동으로 표시하지 않습니다. 원래 화면
            너비에서 대조하고, 필요하면 새 배치에서 같은 마디를 다시 지정하거나 필기를 다시 그려
            주세요. 대조만으로 기존 기록이 변경되지는 않습니다.
          </span>
          <Button
            aria-pressed={layoutReview === 'prior'}
            onClick={() => {
              setMode('view');
              setLayoutReview('prior');
            }}
          >
            이전 화면 배치로 대조
          </Button>
          <Button
            aria-pressed={layoutReview === 'compare'}
            onClick={() => {
              setMode('view');
              setLayoutReview('compare');
            }}
          >
            고정 배치에 이전 좌표 함께 보기
          </Button>
          <Button
            aria-pressed={layoutReview === 'fixed'}
            onClick={() => {
              setMode('view');
              setLayoutReview('fixed');
            }}
          >
            고정 배치로 돌아가기
          </Button>
        </Card>
      ) : null}
      {selected && measureMap?.unmappedNumbers?.length ? (
        <Card className="score-data-message" role="alert">
          <strong>이전 악보에 위치가 없는 마디 번호가 있습니다.</strong>
          <span>
            {measureMap.unmappedNumbers.join(', ')}마디의 위치를 확인해야 합니다. 번호 보정과 악보
            정보는 새 위치를 확인한 뒤 저장할 수 있습니다.
          </span>
          {canManageScores ? (
            <Button
              onClick={() => {
                setToolsOpen(true);
                setFirstMeasure(measureMap.unmappedNumbers?.[0] ?? 1);
                setMode('system');
                mappingButtonRef.current?.focus();
              }}
            >
              마디 위치 다시 지정
            </Button>
          ) : (
            <span>프로젝트 리더에게 마디 위치 확인을 요청해 주세요.</span>
          )}
        </Card>
      ) : null}
      {usingOfflineCache ? (
        <Card className="score-data-message" role="status">
          <strong>오프라인 읽기 전용</strong>
          {offlineList ? (
            <span>기기에 저장한 파트만 표시합니다. 프로젝트에 다른 파트가 있을 수 있습니다.</span>
          ) : null}
          {offlineOriginal ? <span>이 기기에 저장한 악보 원본입니다.</span> : null}
          {offlineMapInfo && <span>{offlineMapInfo}</span>}
          {offlineNotesInfo && <span>{offlineNotesInfo}</span>}
          <Button onClick={resync}>서버와 다시 동기화</Button>
        </Card>
      ) : null}
      {selected &&
      selected.blob === failedBlob &&
      (remoteMode || selected.mimeType.startsWith('image/')) ? (
        <Card className="score-data-message" role="alert">
          <strong>악보 원본을 표시하지 못했습니다.</strong>
          <Button onClick={resync}>{remoteMode ? '원본 다시 내려받기' : '원본 다시 열기'}</Button>
          {selected.mimeType.startsWith('image/') ? (
            <>
              <span>
                사진을 JPEG 또는 PNG로 변환해 새 악보로 가져올 수 있습니다. 기존 필기는 원본에
                남습니다.
              </span>
              {canManageScores ? (
                <Button disabled={disableUpload} onClick={() => inputRef.current?.click()}>
                  새 이미지 가져오기
                </Button>
              ) : null}
            </>
          ) : null}
        </Card>
      ) : null}
      {scoreLoadError ? (
        <Card className="error-panel score-data-message" role="alert">
          <strong>선택한 악보를 열지 못했습니다.</strong>
          <span>
            {requestedVersionId && remoteMode && scoreLoadError.missing
              ? '이 그룹 버전의 원본 악보를 찾지 못했거나 현재 접근할 수 없습니다.'
              : scoreLoadError.message}
          </span>
          {requestedVersionId && remoteMode && repertoireAccess.data && !usingOfflineCache ? (
            <>
              <Link to={scorePath()} replace>
                이 곡의 다른 악보 보기
              </Link>
              {groupResults ? (
                <Link to={groupResults} replace>
                  그룹 연습 버전 검색으로
                </Link>
              ) : null}
            </>
          ) : null}
          <Button onClick={resync}>다시 시도</Button>
        </Card>
      ) : null}

      {scoreDataWarnings.length || notesWarning ? (
        <Card className="score-data-message" role="status">
          <strong>악보 본문은 열렸지만 일부 공동 데이터를 갱신하지 못했습니다.</strong>
          <ul>
            {notesWarning ? <li>{notesWarning}</li> : null}
            {scoreDataWarnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
          <Button onClick={resync}>다시 동기화</Button>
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
          <Button onClick={() => setTempoReload((current) => current + 1)}>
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

      {!embedded && selected && playbackReady && !metronome.playing && practiceLoop ? (
        <p role="status">
          다음 시작 {practiceLoop.startMeasure}마디 · 보고 있는 {currentMeasure}마디. 시작점을
          바꾸려면 연습 구간을 편집하거나 전체 악보로 돌아가세요.
        </p>
      ) : null}
      {!embedded && selected && playbackReady && !metronome.playing && temporaryMap ? (
        <p className="subtle">
          이 파일에서 박자와 길이를 확인하지 못해 임시 연습 설정을 사용합니다. 구간 편집에서 길이와
          속도를 맞추거나 저장한 템포맵을 연결하세요.
        </p>
      ) : null}
      {!embedded &&
      selected &&
      playbackReady &&
      currentLoop?.clearedByMapChange &&
      !practiceLoop ? (
        <p role="status">
          연결한 템포맵이나 버전이 바뀌어 기존 연습 구간을 해제했습니다. 새 마디 범위를 확인하세요.
          {currentMeasure > playbackMap.totalMeasures && (
            <Button disabled={accompanimentBusy} onClick={() => commitMeasureInput('1')}>
              새 템포맵 첫 마디로 이동
            </Button>
          )}
        </p>
      ) : null}
      {!embedded && selected && invalidAccompaniment ? (
        <Card role="alert" className="score-data-message">
          <strong>반주를 확인한 뒤 재생하거나 연습 버전을 저장할 수 있습니다.</strong>
          <span>{invalidAccompaniment}</span>
        </Card>
      ) : null}
      {!embedded &&
      selected &&
      (localController?.playbackError || localController?.interruption) ? (
        <Card className="score-data-message" role="alert">
          {localController.playbackError}
          {localController.interruption && !localController.playing && (
            <Button
              disabled={!playbackReady || !!startingScoreAudio}
              onClick={() => {
                const resume = localController.interruption;
                if (!resume) return;
                resumeFollowing(resume.measure);
                void startScorePlayback(resume.measure, withCountIn, resume.pass).catch(
                  (error: unknown) =>
                    notify({
                      title: '멈춘 마디를 다시 시작할 수 없습니다. 구간과 반주 설정을 확인하세요.',
                      description: error instanceof Error ? error.message : String(error),
                      tone: 'danger',
                    }),
                );
              }}
            >
              {localController.interruption.measure}마디 {localController.interruption.pass}회차부터
              다시 시작
            </Button>
          )}
        </Card>
      ) : null}
      {!embedded &&
      selected &&
      localController?.foregroundAudioOnly &&
      !accompanimentParts.length ? (
        <Card className="score-data-message" role="status">
          이 기기에서 전경 소리만 사용할 수 있습니다. 화면을 잠그면 재생이 멈출 수 있습니다. 앱을
          업데이트한 뒤 다시 시도해 주세요.
        </Card>
      ) : null}

      {!embedded && selected ? (
        <Card
          className="score-playback"
          aria-label="악보 재생"
          data-playing={metronome.playing || undefined}
          data-mode={mode}
        >
          {playbackReady ? (
            <>
              <div className="score-playback__status fmr-tabular">
                <strong>
                  {playbackMeasure} / {playbackMap.totalMeasures}마디
                  {practiceLoop &&
                    metronome.playing &&
                    ` · ${metronome.position.practiceIteration ?? 1}/${practiceLoop.times}회`}
                </strong>
                <span>
                  {playbackSection
                    ? `${temporaryMap ? '임시 연습 설정' : '원곡'} ${formatBpm(originalBpm)} BPM · ${practiceSpeedPercent}% · 재생 ${formatBpm(playbackBpm)} BPM · ${playbackSection.timeSignature.num}/${playbackSection.timeSignature.denom}`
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
                          : `${metronome.playing ? metronome.position.beatIndex + 1 : idleBeatIndex + 1} / ${playbackBeatCount}박`}
                  {!metronome.playing && pickupBeats ? ' · 못갖춘마디 ' + pickupBeats + '박' : null}
                </span>
              </div>
              <BeatVisualizer
                className="score-playback__visualizer"
                countInDisplay="overlay"
                frameSource={scoreFrameSource}
                running={metronome.playing}
                label="악보 박자 시각화"
              />
            </>
          ) : (
            <span role="status">
              {playbackNotice || practice.error
                ? '재생할 템포맵이 없습니다.'
                : '이 악보의 템포맵을 확인하고 있습니다.'}
            </span>
          )}
          <div className="score-playback__actions">
            <Button
              aria-label={
                preparingScoreAudio
                  ? '악보 재생 준비 취소'
                  : metronome.playing
                    ? '악보 재생 정지'
                    : practiceLoop
                      ? '선택 구간 재생'
                      : '이 마디부터 재생'
              }
              disabled={
                !accompanimentBusy &&
                (!playbackReady || !playbackSection || Boolean(invalidAccompaniment))
              }
              variant="primary"
              onClick={() => void togglePlayback()}
            >
              {metronome.playing ? (
                <Square size={17} aria-hidden />
              ) : (
                <Play size={17} aria-hidden />
              )}
              {preparingScoreAudio ? '준비 중 · 취소' : metronome.playing ? '정지' : '재생'}
            </Button>
            <Button
              className="score-edit-tempo"
              aria-label={linkingTempoMap ? '템포맵 준비 중…' : '마디 구간 편집'}
              disabled={
                preparingScoreAudio || linkingTempoMap || usingOfflineCache || !canManageScores
              }
              onClick={() => void openTempoEditor()}
            >
              <PenLine size={17} aria-hidden />
              {linkingTempoMap ? '준비 중…' : '구간 편집'}
            </Button>
            {resumeButton}
          </div>
          {remoteMode && musicXml && canManageScores && !embedded && (
            <div className="score-tempo-link">
              <p>
                악보를 중복 등록하지 않고 현재 파일의 MusicXML 본문을 서버에 보내 최신 템포맵과
                비교합니다.
              </p>
              <Button disabled={draftBusy} onClick={() => void reanalyzeScore()}>
                {reanalyzing ? '템포맵 분석 중…' : '이 파일로 템포맵 다시 분석'}
              </Button>
            </div>
          )}
          {!remoteMode && !requestedVersionId ? (
            <>
              {selected.tempoWarnings?.length ? (
                <details className="score-tempo-link">
                  <summary>MusicXML 가져오기 경고 {selected.tempoWarnings.length}건</summary>
                  <p>
                    악보를 처음 가져왔을 때의 정보입니다. 원본 기호와 지금 연결한 템포맵을
                    비교하세요.
                  </p>
                  <ul>
                    {selected.tempoWarnings.map((message, index) => (
                      <li key={index}>{message}</li>
                    ))}
                  </ul>
                </details>
              ) : null}
              <details className="score-tempo-link">
                <summary>저장한 템포맵 연결</summary>
                <p className="subtle">
                  구간마다 BPM·박자표를 편집해 저장한 템포맵을 이 악보에 연결합니다.
                </p>
                {selected.tempoMapId ? (
                  <Button
                    disabled={linkingTempoMap || accompanimentBusy}
                    onClick={() => void linkLocalTempoMap('')}
                  >
                    템포맵 연결 해제
                  </Button>
                ) : null}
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
                      disabled={linkingTempoMap || localTempoMaps.loading || accompanimentBusy}
                      onChange={(event) => void linkLocalTempoMap(event.target.value)}
                    >
                      <option value="" disabled>
                        템포맵을 선택하세요
                      </option>
                      {(localTempoMaps.data ?? []).map((map, index) => (
                        <option key={map.id} value={map.id}>
                          {index + 1}. {map.name?.trim() || map.sections[0]?.label || '템포맵'} ·{' '}
                          {map.totalMeasures}마디 · {map.sections.length}구간 ·{' '}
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
            </>
          ) : null}
        </Card>
      ) : null}

      {!embedded && selected && playbackReady && (
        <>
          <ScorePracticeLoop
            key={JSON.stringify([locationKey, selected.id, playbackMap.id, playbackMap.revision])}
            map={playbackMap}
            currentMeasure={currentMeasure}
            practiceSpeedPercent={practiceSpeedPercent}
            loop={practiceLoop}
            playing={accompanimentBusy}
            validate={(loop) =>
              playbackIssue(
                playbackMap,
                accompanimentParts,
                measureMap?.measureNumberOffset ?? 0,
                loop.startMeasure,
                loop,
                withBeatClicks,
              )
            }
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
            playing={accompanimentBusy}
            onChange={(percent) => setSpeedChoice({ locationKey, scoreId: selected.id, percent })}
          />
        </>
      )}

      {!embedded &&
      selected &&
      selected.id === scoreId &&
      selected.mimeType === 'application/pdf' &&
      !versionPending &&
      !mapUnavailable &&
      (!repertoireItemId || remoteMode) ? (
        <AnnotatedPdfExport
          key={`pdf-export:${user?.id ?? 'local'}:${selected.id}:${requestedVersionId ?? ''}`}
          revision={measureMapRevision}
          {...(practiceVersion ? { version: practiceVersion.name } : {})}
          refresh={resync}
          score={selected}
          regions={navigationRegions}
          annotations={annotations}
          offset={measureMap?.measureNumberOffset ?? 0}
          {...(remoteMode && user && repertoireItemId
            ? { project: { client, userId: user.id, repertoireId: repertoireItemId } }
            : {})}
        />
      ) : null}
      {!embedded && selected && unsavedMetadata ? (
        <Card className="score-data-message" role="status">
          <strong>저장하지 않은 악보 정보가 있습니다.</strong>
          <span>
            정보를 먼저 저장하거나 기존 값으로 돌린 뒤 연습 버전을 저장하세요. 기존 값은{' '}
            {selected.kind === 'full' ? '총보' : '파트보'} · {selected.instrument || '악기 미지정'}{' '}
            · 마디 보정 {storedMeasureMap?.measureNumberOffset ?? 0}입니다.
          </span>
          <Button
            disabled={savingMetadata || accompanimentBusy}
            onClick={() => {
              setScoreKind(selected.kind);
              setInstrument(selected.instrument ?? '');
              setMeasureNumberOffset(storedMeasureMap?.measureNumberOffset ?? 0);
              setMetadataConflict(undefined);
            }}
          >
            기존 악보 정보 사용
          </Button>
        </Card>
      ) : null}
      {needsPartChoice && missingParts ? (
        <Card role="alert" className="score-data-message">
          <strong>원본에서 찾지 못한 반주 파트가 있습니다.</strong>
          <span>{missingParts.join(', ')} · 저장한 버전은 변경되지 않습니다.</span>
          <Button onClick={() => setAcceptedMissingParts(missingParts)}>
            누락된 파트 없이 열기
          </Button>
        </Card>
      ) : null}
      {versionPending && selected ? (
        <p role="status">버전의 마디 위치가 확인될 때까지 필기를 잠급니다.</p>
      ) : null}
      {practiceError && groupResults && !usingOfflineCache ? (
        <Link to={groupResults} replace>
          그룹 연습 버전 검색으로
        </Link>
      ) : null}
      {!embedded && remoteMode && repertoireItemId && selected?.id === scoreId && selected ? (
        <SharedPracticeLibrary
          key={`shared-practice:${user?.id}:${selected.id}`}
          client={client}
          scoreId={selected.id}
          scoreName={selected.name}
          offline={usingOfflineCache}
          onRetry={practice.reload}
          onAccessDenied={reloadAccess}
          onRefresh={(source) => {
            if (source === 'tempo') setTempoReload((current) => current + 1);
            else if (source === 'audio') {
              setAccompanimentSelection(undefined);
              setAudioReload((current) => current + 1);
            } else
              void refreshScoreSettingsAfterConflict(selected).catch((error: unknown) => {
                if (activeScoreIdRef.current !== selected.id) return;
                if (error instanceof ApiError && error.status === 403) reloadAccess();
                notify({ title: '악보 설정을 다시 불러오지 못했습니다.', tone: 'danger' });
              });
          }}
          canManage={
            !usingOfflineCache &&
            (repertoireAccess.data?.role === 'owner' || repertoireAccess.data?.role === 'leader')
          }
          playing={accompanimentBusy}
          canSave={Boolean(
            !usingOfflineCache &&
            !mapUnavailable &&
            !unsavedMetadata &&
            !savingMetadata &&
            playbackReady &&
            !invalidAccompaniment &&
            playbackSection &&
            playbackMap.repertoireItemId === repertoireItemId,
          )}
          activeId={requestedVersionId}
          {...(practiceVersion ? { activeName: practiceVersion.name } : {})}
          {...(practiceError ? { activeError: practiceError } : {})}
          unapprovedParts={Boolean(
            accompanimentParts.length && activeSelection?.approved === false,
          )}
          withdrawn={Boolean(practice.data?.withdrawn)}
          withCountIn={withCountIn}
          onCountInChange={(enabled) =>
            setCountInChoice({
              locationKey,
              scoreId: selected.id,
              versionId: requestedVersionId,
              enabled,
            })
          }
          onOpen={(id) => {
            const path =
              '/repertoire/' +
              encodeURIComponent(repertoireItemId) +
              '/scores/' +
              encodeURIComponent(selected.id);
            setMode('view');
            setAutoPageFollowing(true);
            if (!id && !usingOfflineCache) resync();
            void navigate(
              id ? path + '?sharedPractice=' + encodeURIComponent(id) : path + '?measure=1',
              { replace: !id, state: previousSearch },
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
              accompanimentParts.length && activeSelection ? (activeSelection.jobId ?? null) : null,
          })}
        />
      ) : null}
      {!embedded && !repertoireItemId && selected && selected.id === scoreId ? (
        <>
          {requestedVersionId ? (
            <div className="practice-library__active">
              <strong role={practiceError ? 'alert' : 'status'}>
                {practiceError
                  ? practiceError
                  : practiceVersion
                    ? `연습 버전 · ${practiceVersion.name}`
                    : '연습 버전을 여는 중…'}
              </strong>
              {practiceError ? (
                <Button disabled={accompanimentBusy} onClick={practice.reload}>
                  버전 다시 열기
                </Button>
              ) : null}
              <Button disabled={accompanimentBusy} onClick={() => openPracticeVersion(selected.id)}>
                원래 악보 설정으로
              </Button>
            </div>
          ) : null}
          <PracticeLibrary
            key={locationKey}
            {...(libraryPositions[locationKey] || libraryPositions.last
              ? { initialPosition: libraryPositions[locationKey] ?? libraryPositions.last! }
              : {})}
            onRemember={(position) =>
              setLibraryPositions((previous) => ({
                ...previous,
                [locationKey]: position,
                last: position,
              }))
            }
            scores={parts}
            selectedId={selected.id}
            {...(requestedVersionId && !practiceError && practiceVersion
              ? { activeVersionId: requestedVersionId }
              : {})}
            {...(!practiceVersion && requestedVersionId && !practiceError
              ? { pendingVersionId: requestedVersionId }
              : {})}
            {...(practiceVersion ? { activeVersion: practiceVersion } : {})}
            disabled={accompanimentBusy}
            canSave={Boolean(
              playbackReady &&
              !invalidAccompaniment &&
              playbackSection &&
              !unsavedMetadata &&
              !savingMetadata &&
              !versionPending,
            )}
            withCountIn={withCountIn}
            onCountInChange={(enabled) =>
              setCountInChoice({
                locationKey,
                scoreId: selected.id,
                versionId: requestedVersionId,
                enabled,
              })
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
          onEdit={() => void openTempoEditor()}
          score={selected}
          playing={accompanimentBusy}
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
          {...(playbackReady ? { map: playbackMap } : {})}
          offset={measureMap?.measureNumberOffset ?? 0}
          playing={accompanimentBusy}
          onChange={(parts) =>
            setAccompanimentSelection({
              locationKey,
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
          key={`${user?.id}:${selected.id}:${audioReload}`}
          client={client}
          scoreId={selected.id}
          scoreName={selected.name}
          startMeasure={currentMeasure}
          tempoMapUnconfirmed={playbackNotice ? playbackNotice.tone !== 'empty' : !playbackReady}
          tempoDraftBusy={draftBusy}
          {...(practiceLoop ? { practiceLoop } : {})}
          canManage={canManageScores}
          playing={accompanimentBusy}
          measureMapRevision={measureMapRevision}
          onRefreshReview={async () => {
            const { measureMap: latest } = await getRemoteScoreSettings(client, selected.id);
            if (activeScoreIdRef.current !== selected.id) return;
            if ((latest?.revision ?? 0) !== measureMapRevision)
              await refreshScoreSettingsAfterConflict(selected);
            setTempoReload((value) => value + 1);
          }}
          onHearCorrection={async (measure) => {
            if (!localController || !playbackReady || accompanimentBusy) return;
            const issue = playbackIssue(
              playbackMap,
              accompanimentParts,
              measureMap?.measureNumberOffset ?? 0,
              measure,
              undefined,
              withBeatClicks,
            );
            if (issue) throw new Error(issue);
            setLoopChoice({ locationKey, scoreId: selected.id, map: playbackMap, loop: undefined });
            currentMeasureRef.current = measure;
            setCurrentMeasure(measure);
            resumeFollowing(measure);
            const request = { locationKey, score: selected.blob };
            setStartingScoreAudio(request);
            try {
              await localController.start(
                measure,
                1,
                withCountIn,
                {
                  parts: accompanimentParts,
                  measureNumberOffset: measureMap?.measureNumberOffset ?? 0,
                  withBeatClicks,
                  concertAHz,
                },
                practiceSpeedPercent,
              );
            } finally {
              setStartingScoreAudio((current) => (current === request ? undefined : current));
            }
          }}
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
          {...(activeSelection ? { selection: activeSelection } : {})}
          onTempoSource={setTempoSource}
          onTempoDraft={async (blob, fileName, sourceLabel) => {
            if (
              draftBusy ||
              uploadController.current ||
              !canManageScores ||
              !repertoireItemId ||
              (pendingTempoDraft && !window.confirm('검토 중인 템포맵 초안을 바꿀까요?'))
            )
              return false;
            setReanalyzing(true);
            try {
              const next = await prepareTempoDraft(
                new File(
                  [blob],
                  fileName?.replace(/\.(?:mxl|musicmxl)$/iu, '.musicxml') ?? 'recognized.musicxml',
                  { type: MUSIC_XML_MIME },
                ),
                fileName ?? selected.name,
                repertoireItemId,
              );
              if (
                activeScoreIdRef.current !== selected.id ||
                activeRepertoireIdRef.current !== repertoireItemId
              )
                return false;
              setPendingTempoDraft(sourceLabel ? { ...next, sourceLabel } : next);
              return true;
            } finally {
              setReanalyzing(false);
            }
          }}
          onRelease={releaseAccompaniment}
          onChange={(blob, parts, jobId, approved) =>
            setAccompanimentSelection({
              locationKey,
              sourceScore: selected.blob,
              blob,
              parts,
              ...(jobId ? { jobId } : {}),
              approved,
            })
          }
        />
      ) : null}

      {!remoteMode && library.length > 1 ? (
        <label className="fmr-field">
          <span>개인 보관함 악보 선택</span>
          <select value={scoreId ?? ''} onChange={(event) => openScore(event.target.value)}>
            {library.map((item) => (
              <option value={item.id} key={item.id}>
                {item.name} · {scorePartName(item, library)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {!scores.loading && !scores.error && parts.length === 0 ? (
        <Card>
          <EmptyState
            icon={<BookOpen size={40} aria-hidden />}
            title={
              remoteMode && !canManageScores ? '아직 등록된 악보가 없습니다.' : '악보를 추가하세요'
            }
            description={
              remoteMode && !canManageScores
                ? '프로젝트 리더에게 악보 등록을 요청해 주세요.'
                : 'MusicXML은 마디와 템포를 자동 인식합니다. PDF와 사진도 지원합니다.'
            }
            action={
              remoteMode && !canManageScores ? null : (
                <Button
                  variant="primary"
                  disabled={disableUpload}
                  onClick={() => inputRef.current?.click()}
                >
                  {uploading ? '업로드 중…' : '파일 선택'}
                </Button>
              )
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
                aria-selected={scoreId === score.id}
                aria-controls="score-part-panel"
                data-preserve-scroll
                tabIndex={focusablePartId === score.id ? 0 : -1}
                className={scoreId === score.id ? 'score-part--active' : ''}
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
                {scorePartName(score, parts)}
              </button>
            ))}
          </div>
          <div
            id="score-part-panel"
            className="score-layout"
            role="tabpanel"
            aria-busy={Boolean(scoreId && !selected && !scoreLoadError)}
            aria-labelledby={focusablePartId ? `score-part-tab-${focusablePartId}` : undefined}
          >
            {selected ? (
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
                      disabled={annotationsLocked}
                      onClick={() => setMode('pen')}
                    >
                      <PenLine size={17} /> 펜
                    </Button>
                    <Button
                      variant={mode === 'text' ? 'primary' : 'secondary'}
                      aria-pressed={mode === 'text'}
                      disabled={annotationsLocked}
                      onClick={() => setMode('text')}
                    >
                      <Type size={17} /> 텍스트
                    </Button>
                    <Button
                      variant={mode === 'stamp' ? 'primary' : 'secondary'}
                      aria-pressed={mode === 'stamp'}
                      disabled={annotationsLocked}
                      onClick={() => setMode('stamp')}
                    >
                      <Stamp size={17} /> 기호
                    </Button>
                  </div>
                  <Field
                    label="현재 마디"
                    type="number"
                    min={1}
                    value={measureInput ?? currentMeasure}
                    readOnly={embedded || preparingScoreAudio}
                    {...(invalidMeasure ? { error: '마디는 1 이상의 정수로 입력해 주세요.' } : {})}
                    onChange={(event) => {
                      const value = event.target.value;
                      setMeasureInput(value);
                      if (!metronome.playing) commitMeasureInput(value);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && measureInput !== undefined) {
                        event.preventDefault();
                        commitMeasureInput(measureInput);
                      }
                      if (event.key === 'Escape') setMeasureInput(undefined);
                    }}
                    onBlur={() => {
                      if (measureInput !== undefined) commitMeasureInput(measureInput);
                    }}
                  />
                  {embedded ? (
                    <p className="subtle">시작·정지·재생 마디 이동은 세션에서 제어합니다.</p>
                  ) : null}
                  {mode === 'pen' || mode === 'text' || mode === 'stamp' ? (
                    <div className="score-annotation-settings">
                      {mode === 'pen' ? (
                        <label className="score-pen-option">
                          <input
                            type="checkbox"
                            checked={penOnly}
                            onChange={(event) => {
                              cancelDrawing();
                              setPenOnly(event.target.checked);
                            }}
                          />
                          펜으로만 쓰고 손가락으로 이동
                        </label>
                      ) : null}
                      {mode === 'text' || mode === 'stamp' ? (
                        <>
                          <Field
                            ref={annotationField}
                            label={mode === 'text' ? '필기 내용' : '기호'}
                            {...(!annotationText.trim()
                              ? {
                                  error:
                                    mode === 'text'
                                      ? '남길 필기 내용을 입력해 주세요.'
                                      : '기호를 입력하거나 아래에서 선택해 주세요.',
                                }
                              : {})}
                            value={annotationText}
                            onChange={(event) =>
                              mode === 'stamp'
                                ? setStampDraft(event.target.value)
                                : setTextDraft(event.target.value)
                            }
                          />
                          {mode === 'stamp' ? (
                            <div className="score-toolbar__group" aria-label="자주 쓰는 기호">
                              {['pp', 'p', 'mp', 'mf', 'f', 'ff', '𝄐', '>'].map((symbol) => (
                                <Button
                                  key={symbol}
                                  aria-pressed={symbol === stampDraft}
                                  onClick={() => setStampDraft(symbol)}
                                >
                                  {symbol}
                                </Button>
                              ))}
                            </div>
                          ) : null}
                          <Button
                            disabled={
                              !annotationText.trim() ||
                              annotationsLocked ||
                              Boolean(savingCenter) ||
                              !surfaceReady ||
                              !currentRegion
                            }
                            aria-busy={Boolean(savingCenter)}
                            onClick={() => void saveAnnotation({ x: 0.5, y: 0.5 }, 'measure')}
                          >
                            현재 마디 중앙에 추가
                          </Button>
                          {!currentRegion ? (
                            <p className="subtle">
                              이 페이지에 현재 마디 위치가 없습니다. 악보의 원하는 지점을 눌러 이
                              페이지에 남기거나 마디 영역을 먼저 지정하세요.
                            </p>
                          ) : null}
                        </>
                      ) : null}
                      {remoteMode || selected.mimeType === 'application/pdf' ? (
                        <fieldset disabled={annotationsLocked}>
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
                            {remoteMode ? '프로젝트 공유' : '공유 PDF에 포함'}
                          </label>
                        </fieldset>
                      ) : (
                        <span className="subtle">이 기기에서 나만 보는 필기입니다.</span>
                      )}
                      {visibleEditableAnnotations.length ? (
                        <div className="score-annotation-list" aria-label="이 페이지 필기 목록">
                          <p id="score-practice-note-scope">
                            공유 범위를 바꾸거나 필기를 삭제하면 원본 악보와 다른 연습 버전에도
                            적용됩니다.
                          </p>
                          <strong>
                            {unplacedNotes.length
                              ? '이 페이지와 위치가 없는 필기'
                              : '이 페이지 필기'}
                          </strong>
                          {unplacedNotes.length ? (
                            <p>
                              마디 위치가 없는 필기 {unplacedNotes.length}개는 마디 영역을 지정하면
                              악보에 표시됩니다.
                            </p>
                          ) : null}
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
                            const source = library.find((item) => item.id === annotation.scoreId);
                            const transferred = annotation.scoreId !== selected.id;
                            const hint = describeNote(annotation);
                            const mayEdit =
                              !annotation.legacyPen &&
                              !transferred &&
                              (own || (canManageScores && annotation.scope === 'project'));
                            return (
                              <div
                                key={annotation.id}
                                aria-busy={changingScopeId === annotation.id}
                              >
                                <span className="score-annotation-list__name">
                                  {unplacedNotes.includes(annotation) ? '위치 없음 · ' : null}
                                  {label}
                                  <br />
                                  <small>{hint}</small>
                                </span>
                                <Button
                                  variant="ghost"
                                  aria-label={`악보에서 강조 ${label} · ${hint}`}
                                  disabled={unplacedNotes.includes(annotation)}
                                  aria-pressed={focusedNote === annotation.id}
                                  onClick={() =>
                                    setFocusedNote((current) =>
                                      current === annotation.id ? undefined : annotation.id,
                                    )
                                  }
                                >
                                  강조
                                </Button>
                                {transferred ? (
                                  <Button
                                    disabled={!source && usingOfflineCache}
                                    onClick={() =>
                                      openScore(annotation.scoreId, false, annotation.measureNumber)
                                    }
                                  >
                                    {source ? scorePartName(source, library) : '다른 파트'} 원본
                                    열기
                                  </Button>
                                ) : null}
                                {mayEdit && annotation.kind !== 'pen' ? (
                                  editingNote?.note.id === annotation.id ? (
                                    <div className="stack">
                                      <Field
                                        label="수정할 필기 내용"
                                        disabled={editingPending}
                                        value={editingNote.text}
                                        onChange={(event) =>
                                          setEditingNote({
                                            ...editingNote,
                                            text: event.target.value,
                                          })
                                        }
                                      />
                                      <Button
                                        disabled={
                                          editingPending ||
                                          !editingNote.text.trim() ||
                                          annotationsLocked
                                        }
                                        onClick={() => void editNote()}
                                      >
                                        내용 저장
                                      </Button>
                                      <Button
                                        disabled={editingPending}
                                        onClick={() => setEditingNote(undefined)}
                                      >
                                        수정 취소
                                      </Button>
                                    </div>
                                  ) : (
                                    <Button
                                      disabled={annotationsLocked}
                                      aria-label={`내용 수정 ${label} · ${hint}`}
                                      onClick={() =>
                                        setEditingNote({ note: annotation, text: label })
                                      }
                                    >
                                      내용 수정
                                    </Button>
                                  )
                                ) : null}
                                {own &&
                                !annotation.legacyPen &&
                                !transferred &&
                                (remoteMode || selected?.mimeType === 'application/pdf') ? (
                                  <label className="score-annotation-list__scope">
                                    <input
                                      type="checkbox"
                                      aria-label={`${shareLabel}: ${label} · ${hint}`}
                                      aria-describedby="score-practice-note-scope"
                                      checked={annotation.scope === 'project'}
                                      disabled={annotationsLocked || Boolean(changingScopeId)}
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
                                {mayEdit ? (
                                  <Button
                                    size="icon"
                                    variant="ghost"
                                    aria-label={`필기 삭제: ${label} · ${hint}`}
                                    disabled={annotationsLocked}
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
                          disabled={savingMetadata}
                          aria-invalid={!validFirstMeasure}
                          onChange={(event) =>
                            setFirstMeasure(
                              event.target.value === '' ? '' : Number(event.target.value),
                            )
                          }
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
                        <Button
                          disabled={savingMetadata || !validFirstMeasure}
                          variant="primary"
                          onClick={() => void addKeyboardRegion()}
                        >
                          영역 추가
                        </Button>
                      </details>
                    </div>
                  ) : null}
                  {mode === 'boundaries' && systemRect ? (
                    <div className="stack">
                      <Field
                        label="첫 마디 번호"
                        type="number"
                        min={1}
                        value={firstMeasure}
                        disabled={savingMetadata}
                        aria-invalid={!validFirstMeasure}
                        onChange={(event) =>
                          setFirstMeasure(
                            event.target.value === '' ? '' : Number(event.target.value),
                          )
                        }
                      />
                      <p className="subtle">각 마디 경계를 차례로 클릭한 뒤 완료하세요.</p>
                      {pendingPage !== undefined ? (
                        <div role="alert" className="stack">
                          <strong>{page}쪽에 지정 중인 영역이 있습니다.</strong>
                          <span>
                            시스템을 완료하면 현재 쪽에 저장한 뒤 {pendingPage}쪽으로 이동합니다.
                          </span>
                          <Button
                            disabled={savingMetadata}
                            onClick={() => {
                              setMode('system');
                              setPage(pendingPage);
                            }}
                          >
                            임시 영역 버리고 이동
                          </Button>
                          <Button
                            disabled={savingMetadata}
                            onClick={() => setPendingPage(undefined)}
                          >
                            이동 취소
                          </Button>
                        </div>
                      ) : null}
                      <p role="status">이 영역에 {boundaries.length + 1}마디를 저장합니다.</p>
                      <Button
                        disabled={savingMetadata || !validFirstMeasure}
                        variant="primary"
                        onClick={() => void finishSystem()}
                      >
                        <Save size={17} /> 시스템 완료
                      </Button>
                    </div>
                  ) : null}
                  {mode === 'system' || mode === 'boundaries' ? (
                    <div className="stack">
                      {!validFirstMeasure ? (
                        <span role="alert">마디 번호를 1 이상의 정수로 입력해 주세요.</span>
                      ) : null}
                      <label>
                        <input
                          type="checkbox"
                          checked={splitRegion}
                          disabled={savingMetadata}
                          onChange={(event) => setSplitRegion(event.target.checked)}
                        />{' '}
                        같은 쪽에 이미 있는 마디를 분할 추가
                      </label>
                      <span className="subtle">
                        기본 설정은 같은 쪽과 번호의 영역을 교체합니다. 다른 쪽에 이어지는 영역은
                        보존합니다.
                      </span>
                      {previousRegions ? (
                        <Button
                          disabled={savingMetadata}
                          onClick={() =>
                            void persistRegions(
                              previousRegions,
                              '마지막 마디 편집을 되돌렸습니다.',
                              true,
                            )
                          }
                        >
                          마지막 마디 편집 되돌리기
                        </Button>
                      ) : null}
                      {measureMap?.regions.some((item) => item.page === page) ? (
                        <details>
                          <summary>이 쪽의 마디 영역 관리</summary>
                          {measureMap.regions
                            .filter((item) => item.page === page)
                            .map((item, index) => (
                              <Button
                                key={item.id}
                                disabled={savingMetadata}
                                onClick={() =>
                                  void persistRegions(
                                    measureMap.regions.filter((region) => region.id !== item.id),
                                    '마디 영역을 삭제했습니다.',
                                  )
                                }
                              >
                                {item.measureNumber}마디 · {index + 1}번 영역 삭제
                              </Button>
                            ))}
                        </details>
                      ) : null}
                    </div>
                  ) : null}
                  <StatusBadge tone="info">
                    <Highlighter size={13} /> {measureMap?.regions.length ?? 0}마디 매핑됨
                    {remoteMode
                      ? requestedVersionId
                        ? practiceVersion && 'savedMapRevision' in practiceVersion
                          ? practiceVersion.savedMapRevision
                            ? ` · 버전 r${practiceVersion.savedMapRevision}`
                            : ' · 버전 마디 미등록'
                          : ' · 버전 마디 확인 전'
                        : ` · r${measureMapRevision}`
                      : ''}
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
                              ? (annotationConnectionError ?? '공동 필기 연결 종료')
                              : '공동 필기 연결 중…'}
                    </StatusBadge>
                  ) : null}
                  {remoteMode &&
                  selected &&
                  !offlineOriginal &&
                  annotationConnectionState !== 'live' &&
                  annotationConnectionError ? (
                    <div role="status">
                      {annotationConnectionState !== 'closed' ? (
                        <p>{annotationConnectionError}</p>
                      ) : null}
                      <Button onClick={() => setSyncAttempt((current) => current + 1)}>
                        공동 필기 다시 연결
                      </Button>
                    </div>
                  ) : null}
                  {remoteMode &&
                  selected &&
                  (selected.mimeType === 'application/pdf' ||
                    selected.mimeType.startsWith('image/')) ? (
                    omrScope ? (
                      <section className="omr-draft-panel" aria-labelledby="omr-draft-heading">
                        <strong id="omr-draft-heading" tabIndex={-1} ref={omrHeading}>
                          Audiveris OMR 초안
                        </strong>
                        {!canCreateOmr ? (
                          <p role="status">
                            현재 서버 구성에서는 새 OMR 인식을 시작할 수 없습니다. 이전 결과를
                            보거나 ‘마디 매핑’으로 영역을 지정하세요.
                          </p>
                        ) : (
                          <p className="subtle">
                            자동 인식은 시작점만 제공합니다. 저장하기 전에 원본과 마디 영역을
                            확인하세요.
                          </p>
                        )}
                        {latestOmr.loading && !omrDraft && (
                          <p role="status">최근 인식 작업을 확인하는 중입니다.</p>
                        )}
                        {latestOmr.error && !omrDraft ? (
                          <div className="omr-draft-status" role="alert">
                            <span>이 악보의 최근 인식 작업을 불러오지 못했습니다.</span>
                            <Button onClick={latestOmr.reload}>인식 상태 다시 확인</Button>
                          </div>
                        ) : null}
                        {canCreateOmr && !omrDraft && !latestOmr.loading && !latestOmr.error && (
                          <Button disabled={requestLocked} onClick={() => void requestOmrDraft()}>
                            <MapIcon size={17} aria-hidden />
                            {omrRequesting ? '요청 중…' : 'OMR 초안 생성'}
                          </Button>
                        )}
                        {omrDraft && (
                          <OmrMovementDownload
                            client={client}
                            userId={user?.id}
                            scoreId={selected.id}
                            scoreName={selected.name}
                            draft={omrDraft}
                            canManage={canManageScores && !usingOfflineCache}
                            onRefresh={() => {
                              setOmrUpdate(undefined);
                              latestOmr.reload();
                              repertoireAccess.reload();
                            }}
                          />
                        )}
                        {omrDraft?.status === 'pending' || omrDraft?.status === 'running' ? (
                          <div className="omr-draft-status" role="status">
                            <span>
                              {omrDraft.status === 'pending' ? '분석 대기 중…' : '악보 분석 중…'}
                            </span>
                            <span>
                              작업 {omrDraft.id.slice(0, 8)} · 마지막 확인{' '}
                              {checkedAt ? new Date(checkedAt).toLocaleTimeString() : '확인 중'}
                              {checkedAt && Number.isFinite(Date.parse(omrDraft.createdAt))
                                ? ` · 요청 후 ${Math.max(0, Math.floor((checkedAt - Date.parse(omrDraft.createdAt)) / 1000))}초`
                                : ''}
                            </span>
                            {omrPollingError && (
                              <>
                                <span className="danger-text">{omrPollingError}</span>
                                <Button
                                  onClick={() => {
                                    setOmrPollingError(undefined);
                                    setPollAttempt((n) => n + 1);
                                  }}
                                >
                                  상태 다시 확인
                                </Button>
                              </>
                            )}
                          </div>
                        ) : null}
                        {omrDraft?.status === 'failed' && (
                          <div role="alert" className="omr-draft-status">
                            <span>
                              {omrFailureMessage(omrDraft.error)}{' '}
                              {failureKind === 'server'
                                ? '서버 설정은 관리자에게 확인해 주세요.'
                                : '원본을 보며 마디를 직접 지정하거나 반주 파일을 선택할 수 있습니다.'}
                            </span>
                            <div className="omr-draft-actions">
                              {failureKind === 'source' && (
                                <Button
                                  disabled={disableUpload}
                                  onClick={() => inputRef.current?.click()}
                                >
                                  크기를 조절한 사본 추가
                                </Button>
                              )}
                              {failureKind === 'retry' && canCreateOmr && (
                                <Button
                                  disabled={requestLocked}
                                  onClick={() => void requestOmrDraft()}
                                >
                                  {omrRequesting ? '요청 중…' : '다시 분석'}
                                </Button>
                              )}
                              <Button
                                disabled={Boolean(systemRect)}
                                onClick={() => {
                                  const compact = pageRoot.current
                                    ?.querySelector<HTMLElement>('.score-toolbar__toggle')
                                    ?.getClientRects().length;
                                  setMode('system');
                                  if (compact) {
                                    setToolsOpen(false);
                                    setOmrReturn(true);
                                    window.requestAnimationFrame(() =>
                                      viewerRef.current
                                        ?.querySelector<HTMLElement>('.score-page-surface')
                                        ?.focus(),
                                    );
                                  } else mappingButtonRef.current?.focus();
                                }}
                              >
                                마디 직접 지정
                              </Button>
                              {!embedded && (
                                <Button
                                  onClick={() => {
                                    const panel = accompanimentPanelRef.current;
                                    if (!panel) return;
                                    setToolsOpen(false);
                                    setOmrReturn(true);
                                    panel.open = true;
                                    window.requestAnimationFrame(() =>
                                      panel.querySelector('summary')?.focus(),
                                    );
                                  }}
                                >
                                  그룹 반주 열기
                                </Button>
                              )}
                              {failureKind === 'source' && canCreateOmr && (
                                <Button
                                  disabled={requestLocked}
                                  onClick={() => void requestOmrDraft()}
                                >
                                  같은 파일 다시 분석
                                </Button>
                              )}
                            </div>
                            {omrDraft.error &&
                              omrDraft.error !== omrFailureMessage(omrDraft.error) && (
                                <details>
                                  <summary>인식 오류 원문</summary>
                                  <p>{omrDraft.error}</p>
                                </details>
                              )}
                          </div>
                        )}
                        {activeDraft && replacement && (
                          <div className="omr-draft-result">
                            <span>{activeDraft.regions.length}개 마디 영역을 인식했습니다.</span>
                            <span>
                              작업 {activeDraft.id.slice(0, 8)} · 기준 마디 맵 r
                              {activeDraft.expectedMeasureMapRevision}
                            </span>
                            {activeDraft.expectedMeasureMapRevision !== measureMapRevision &&
                              (appliedDraft ? (
                                <p role="status">
                                  현재 마디 맵 r{measureMapRevision}에 초안과 같은 영역이 적용되어
                                  있습니다. 일치하는 쪽 {replacement.same.join(', ')}
                                </p>
                              ) : (
                                <p role="status">
                                  이 초안은 마디 맵 r{activeDraft.expectedMeasureMapRevision}에서
                                  만들었습니다. 현재 맵은 r{measureMapRevision}입니다.{' '}
                                  {canCreateOmr
                                    ? '새 영역을 저장하려면 다시 분석하세요.'
                                    : '새 위치는 직접 지정하세요.'}
                                </p>
                              ))}
                            {activeDraft.warnings.map((warning, i) => (
                              <span key={i} className="subtle">
                                {warning}
                              </span>
                            ))}
                            {activeDraft.regions.length > 0 && (
                              <>
                                <Button
                                  disabled={
                                    !surfaceReady ||
                                    savingMetadata ||
                                    Boolean(systemRect) ||
                                    omrRequesting
                                  }
                                  aria-pressed={showOmrPreview}
                                  onClick={() => {
                                    if (showOmrPreview) {
                                      setPreviewOpen(false);
                                      setOmrReturn(false);
                                    } else showDraftRegion(0);
                                  }}
                                >
                                  {showOmrPreview ? '초안 미리보기 닫기' : '초안 영역 미리보기'}
                                </Button>
                                {systemRect && (
                                  <p>현재 단을 저장하거나 취소한 뒤 초안을 검토하세요.</p>
                                )}
                                {replacement.pages.some((p) => p > pageCount) && (
                                  <p role="alert">
                                    악보의 전체 쪽 수를 넘는 초안이 있습니다. 원본에 있는 쪽만
                                    선택하세요.
                                  </p>
                                )}
                                {activeDraft.expectedMeasureMapRevision === measureMapRevision && (
                                  <fieldset
                                    className="score-omr-pages"
                                    disabled={omrRequesting || savingMetadata}
                                  >
                                    <legend>마디 위치 적용 범위</legend>
                                    <label>
                                      <input
                                        type="checkbox"
                                        checked={draftPages === undefined}
                                        onChange={(e) => {
                                          setDraftPages(e.target.checked ? undefined : []);
                                          setReviewedJob(undefined);
                                        }}
                                      />{' '}
                                      전체 교체 · 인식하지 못한 쪽도 지웁니다
                                    </label>
                                    <p>
                                      선택한 쪽만 교체하면 다른 쪽의 수동 위치와 음표 좌표는
                                      유지됩니다. 번호 보정은 그대로 둡니다.
                                    </p>
                                    {replacement.pages.map((p) => (
                                      <div key={p}>
                                        <label>
                                          <input
                                            type="checkbox"
                                            checked={
                                              draftPages === undefined || draftPages.includes(p)
                                            }
                                            disabled={p > pageCount}
                                            onChange={(e) => {
                                              const pages = draftPages ?? replacement.pages;
                                              setDraftPages(
                                                e.target.checked
                                                  ? [...pages, p]
                                                  : pages.filter((n) => n !== p),
                                              );
                                              setReviewedJob(undefined);
                                            }}
                                          />
                                          {p}쪽 적용
                                        </label>
                                        <Button
                                          disabled={
                                            p > pageCount || !surfaceReady || Boolean(systemRect)
                                          }
                                          onClick={() =>
                                            showDraftRegion(
                                              activeDraft.regions.findIndex((r) => r.page === p),
                                            )
                                          }
                                        >
                                          {p}쪽 검토
                                        </Button>
                                      </div>
                                    ))}
                                    <p>
                                      바뀔 쪽 {replacement.changedPages.join(', ') || '없음'} · 기존{' '}
                                      {replacement.replaced}개 → 새 영역 {replacement.added}개
                                    </p>
                                    <p>사라질 마디 {replacement.missing.join(', ') || '없음'}</p>
                                    {replacement.overlapping.length > 0 && (
                                      <p>
                                        보존할 다른 쪽과 겹치는 마디{' '}
                                        {replacement.overlapping.join(', ')}. 같은 마디가 이어지는지
                                        확인하세요.
                                      </p>
                                    )}
                                    <label>
                                      <input
                                        type="checkbox"
                                        disabled={!previewed || !replacement.added}
                                        checked={previewed && reviewedJob === reviewKey}
                                        onChange={(e) =>
                                          setReviewedJob(e.target.checked ? reviewKey : undefined)
                                        }
                                      />{' '}
                                      원본과 초안 위치, 교체 범위를 확인했습니다
                                    </label>
                                  </fieldset>
                                )}
                              </>
                            )}
                            <div className="omr-draft-actions">
                              <Button
                                variant="primary"
                                disabled={
                                  !reviewReady ||
                                  !canManageScores ||
                                  savingMetadata ||
                                  omrRequesting ||
                                  replacement.changedPages.some((p) => p > pageCount)
                                }
                                onClick={() => void applyOmrDraft()}
                              >
                                {savingMetadata ? '저장 중…' : '초안을 마디 맵으로 저장'}
                              </Button>
                              {canCreateOmr && (
                                <Button
                                  variant="ghost"
                                  disabled={requestLocked}
                                  onClick={() => void requestOmrDraft()}
                                >
                                  다시 분석
                                </Button>
                              )}
                            </div>
                          </div>
                        )}
                      </section>
                    ) : null
                  ) : null}
                  {usingOfflineCache ? (
                    <StatusBadge tone="warning">오프라인 읽기 전용</StatusBadge>
                  ) : null}
                  <details className="score-metadata">
                    <summary>악보 정보 · 번호 보정</summary>
                    {!remoteMode && !requestedVersionId ? (
                      <label className="fmr-field">
                        <span className="fmr-field__label">개인 보관함의 곡 연결</span>
                        <select
                          className="fmr-input"
                          disabled={savingMetadata}
                          value={songChoice}
                          onChange={(event) => setSongChoice(event.target.value)}
                        >
                          {[...songOptions].map(([id, item]) => (
                            <option key={id} value={id}>
                              {item.name}와 같은 곡
                            </option>
                          ))}
                          <option value="">별도 곡으로 분리</option>
                        </select>
                      </label>
                    ) : null}
                    <label className="fmr-field">
                      <span className="fmr-field__label">악보 종류</span>
                      <select
                        className="fmr-input"
                        disabled={
                          !canManageScores || usingOfflineCache || savingMetadata || deletingScore
                        }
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
                      {...(remoteMode ? { hint: '악기 이름은 120자까지 입력할 수 있습니다.' } : {})}
                      {...(instrumentTooLong
                        ? { error: '악기 이름을 120자 이내로 줄여 주세요.' }
                        : {})}
                      disabled={
                        !canManageScores || usingOfflineCache || savingMetadata || deletingScore
                      }
                      value={
                        requestedVersionId ? (versionInstrument ?? missingMetadata) : instrument
                      }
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
                      disabled={
                        !canManageScores || usingOfflineCache || savingMetadata || deletingScore
                      }
                      value={requestedVersionId ? versionOffset : measureNumberOffset}
                      aria-invalid={!validOffset}
                      onChange={(event) =>
                        setMeasureNumberOffset(
                          event.target.value === '' ? '' : Number(event.target.value),
                        )
                      }
                    />
                    {!validOffset ? (
                      <p role="alert">
                        번호 보정에는 빈칸이나 소수 대신 정수를 입력해 주세요. 음수도 사용할 수
                        있습니다.
                      </p>
                    ) : null}
                    {metadataConflict ? (
                      <section role="alert" className="score-data-message">
                        <strong>다른 사용자가 악보 정보를 변경했습니다.</strong>
                        <span>
                          내가 변경한 값은 입력란에 남겼습니다. 항목별로 비교한 뒤 정보 저장을 눌러
                          주세요.
                        </span>
                        {(['kind', 'instrument', 'offset'] as const).map((field) => {
                          const server =
                            field === 'kind'
                              ? selected.kind
                              : field === 'instrument'
                                ? (selected.instrument ?? '')
                                : (measureMap?.measureNumberOffset ?? 0);
                          const previous = metadataConflict.previous[field];
                          const draft = metadataConflict.draft[field];
                          const label = { kind: '종류', instrument: '악기', offset: '번호 보정' }[
                            field
                          ];
                          const display = (value: string | number) =>
                            value === ''
                              ? '미지정'
                              : field === 'kind'
                                ? value === 'full'
                                  ? '총보'
                                  : '파트보'
                                : String(value);
                          if (previous === server && draft === server) return null;
                          return (
                            <div key={field} className="stack">
                              <span>
                                {label} · 변경 전 {display(previous)} · 내 입력 {display(draft)} ·
                                최신 {display(server)}
                              </span>
                              <Button
                                disabled={savingMetadata}
                                onClick={() => {
                                  if (field === 'kind') setScoreKind(selected.kind);
                                  if (field === 'instrument')
                                    setInstrument(selected.instrument ?? '');
                                  if (field === 'offset')
                                    setMeasureNumberOffset(measureMap?.measureNumberOffset ?? 0);
                                }}
                              >
                                {label} 최신 값 사용
                              </Button>
                              <Button
                                disabled={savingMetadata}
                                onClick={() => {
                                  if (field === 'kind') setScoreKind(metadataConflict.draft.kind);
                                  if (field === 'instrument')
                                    setInstrument(metadataConflict.draft.instrument);
                                  if (field === 'offset')
                                    setMeasureNumberOffset(metadataConflict.draft.offset);
                                }}
                              >
                                {label} 내 입력 사용
                              </Button>
                            </div>
                          );
                        })}
                        <Button
                          disabled={savingMetadata}
                          onClick={() => {
                            setScoreKind(selected.kind);
                            setInstrument(selected.instrument ?? '');
                            setMeasureNumberOffset(measureMap?.measureNumberOffset ?? 0);
                            setMetadataConflict(undefined);
                          }}
                        >
                          내 변경 취소
                        </Button>
                      </section>
                    ) : null}
                    <Button
                      disabled={
                        savingMetadata ||
                        usingOfflineCache ||
                        !canManageScores ||
                        !validOffset ||
                        instrumentTooLong ||
                        deletingScore ||
                        Boolean(measureMap?.unmappedNumbers?.length)
                      }
                      onClick={() => void saveMetadata()}
                    >
                      <Save size={17} aria-hidden /> {savingMetadata ? '저장 중…' : '정보 저장'}
                    </Button>
                    {canManageScores ? (
                      <Button
                        variant="ghost"
                        disabled={deletingScore || savingMetadata || uploading}
                        onClick={() => void removeScore()}
                      >
                        <Trash2 size={17} aria-hidden />
                        {deletingScore ? '삭제 중…' : '이 악보 삭제'}
                      </Button>
                    ) : null}
                  </details>
                </div>
              </Card>
            ) : null}

            {journalPage !== undefined && pageCountKnown && journalPage > pageCount && (
              <p role="alert">
                일지의 {journalPage}쪽을 찾을 수 없습니다. 이 파트의 마지막 쪽은 {pageCount}
                쪽입니다.
              </p>
            )}
            <div className="score-stage-wrap">
              {omrReturn && omrDraft && (
                <div className="score-omr-return">
                  {showOmrPreview && (
                    <span role="status">
                      {previewRegion?.page === page
                        ? `인식 초안 · ${page}쪽 · 악보 ${previewRegion.measureNumber}마디 · ${previewMeasure === undefined ? '곡 번호 없음' : '곡 ' + previewMeasure + '마디'}`
                        : '이 쪽의 초안 영역을 선택하세요.'}{' '}
                      · 점선은 초안, 실선은 저장한 마디입니다.
                    </span>
                  )}
                  <Button onClick={() => focusOmrTool('panel')}>인식 결과로 돌아가기</Button>
                </div>
              )}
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
                {mode !== 'view' && (scoreZoom > 1 || panMode) ? (
                  <Button
                    aria-pressed={panMode}
                    onClick={() => {
                      cancelDrawing();
                      setPanMode((current) => !current);
                    }}
                  >
                    {panMode ? '편집 계속' : '화면 이동'}
                  </Button>
                ) : null}
                <Button
                  size="icon"
                  aria-label="악보 축소"
                  disabled={!selected || selected.blob === failedBlob || scoreZoom <= 1}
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
                  disabled={!selected || selected.blob === failedBlob || scoreZoom >= 2}
                  onClick={() => setScoreZoom((current) => Math.min(2, current + 0.25))}
                >
                  <ZoomIn size={18} aria-hidden />
                </Button>
                {embedded &&
                  (sessionActions
                    ? createPortal(resumeButton ?? sessionPageHint, sessionActions)
                    : (resumeButton ?? sessionPageHint))}
              </div>
              <div
                ref={viewerRef}
                className={`score-stage score-stage--${panMode ? 'view' : mode}`}
              >
                <div
                  className="score-page-surface"
                  style={{ width: `${scoreZoom * 100}%` }}
                  role="group"
                  tabIndex={0}
                  aria-label={
                    showOmrPreview
                      ? `${page}쪽 인식 초안. 화살표로 영역을 확인하고 Escape로 돌아갑니다.`
                      : `${page}페이지 악보. 화살표 키로 매핑된 마디를 이동합니다.`
                  }
                  onKeyDown={scoreSurfaceKeyDown}
                  onPointerDown={pointerDown}
                  onPointerMove={pointerMove}
                  onPointerUp={pointerUp}
                  onPointerCancel={pointerCancel}
                  onLostPointerCapture={pointerCancel}
                  onPointerLeave={(event) => {
                    if (
                      gesture.id === event.pointerId &&
                      !event.currentTarget.hasPointerCapture?.(event.pointerId)
                    )
                      pointerCancel(event);
                  }}
                >
                  {selected ? (
                    <ScoreSurface
                      key={selected.id}
                      prepareAdjacent={mode === 'view'}
                      preparePage={nextPdfPage}
                      score={selected}
                      page={page}
                      onMusicXmlLayout={onMusicXmlLayout}
                      legacyFlow={priorLayout}
                      onRender={onRender}
                      onPageCount={recordPageCount}
                    />
                  ) : null}
                  <svg
                    ref={trackMarkAspect}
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
                        data-selected-draft={previewRegion === region || undefined}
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
                    {systemRect &&
                    systemRect.scoreId === selected?.id &&
                    systemRect.page === page ? (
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
                        return penStrokes(annotation, page).map((points, i) => (
                          <polyline
                            key={annotation.id + '-' + i}
                            className={`annotation-pen annotation-pen--${annotation.scope}`}
                            style={
                              annotation.id === focusedNote
                                ? { stroke: 'var(--accent)', strokeWidth: 6 }
                                : undefined
                            }
                            points={points.map((point) => `${point.x},${point.y}`).join(' ')}
                          />
                        ));
                      }
                      return (
                        <text
                          key={annotation.id}
                          style={markStyle(y, annotation.id === focusedNote)}
                          className={
                            annotation.kind === 'stamp' ? 'annotation-stamp' : 'annotation-text'
                          }
                          x={x}
                          y={y}
                        >
                          {content}
                        </text>
                      );
                    })}
                    {[...measureNoteGroups].map(([number, group]) => {
                      const { annotation, x, y } =
                        group.find((item) => item.annotation.id === focusedNote) ?? group[0]!;
                      if (group.length > 1 && annotation.id !== focusedNote)
                        return (
                          <text
                            key={'group:' + number}
                            className="annotation-text annotation-transferred"
                            style={markStyle(y)}
                            x={x}
                            y={y}
                          >
                            필기 {group.length}개
                          </text>
                        );
                      const text = annotation.payload.text;
                      const content =
                        typeof text === 'string' || typeof text === 'number' ? String(text) : '';
                      return (
                        <text
                          key={`transferred:${annotation.id}`}
                          style={markStyle(y, annotation.id === focusedNote)}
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
                        <circle cx={x} cy={y} r="0.009" style={markStyle(y)} />
                        <title>
                          {marker.authorName}: {marker.content}
                        </title>
                      </g>
                    ))}
                  </svg>
                  {journalPoint &&
                    journalPoint.page === page &&
                    pageCountKnown &&
                    surfaceReady &&
                    mode === 'view' &&
                    !metronome.playing && (
                      <span
                        ref={journalMarker}
                        className="score-journal-location"
                        role="img"
                        aria-label={`연습일지에서 선택한 ${page}쪽 위치`}
                        style={{
                          left: `${journalPoint.x * 100}%`,
                          top: `${journalPoint.y * 100}%`,
                        }}
                      />
                    )}
                </div>
              </div>
              <ScoreMeasureIndex
                key={`${scoreId}:${page}`}
                page={page}
                measures={pageMeasures}
                current={browsedMeasure ?? currentMeasure}
                onSelect={(measure, targetPage) => void selectCanonicalMeasure(measure, targetPage)}
              />
              {[...measureNoteGroups]
                .filter(([, group]) => group.length > 1)
                .map(([measure, group]) => (
                  <Card key={measure} className="score-practice-notes">
                    <details>
                      <summary>
                        {measure}마디 필기 {group.length}개
                      </summary>
                      {group.map(({ annotation }) => (
                        <article key={annotation.id}>
                          <span className="subtle">{describeNote(annotation)}</span>
                          <strong>
                            {typeof annotation.payload.text === 'string'
                              ? annotation.payload.text
                              : ''}
                          </strong>
                          <Button
                            aria-pressed={focusedNote === annotation.id}
                            onClick={() =>
                              setFocusedNote((current) =>
                                current === annotation.id ? undefined : annotation.id,
                              )
                            }
                          >
                            이 필기 강조
                          </Button>
                        </article>
                      ))}
                    </details>
                  </Card>
                ))}
              {pagePracticeMarkers.length ? (
                <Card className="score-practice-notes" aria-label={`${page}쪽 위치 메모`}>
                  <strong>{page}쪽 위치 메모</strong>
                  {pagePracticeMarkers.map((marker, index) => (
                    <details
                      key={JSON.stringify([
                        selected?.id,
                        page,
                        marker.logId,
                        marker.measureNumber,
                        marker.x,
                        marker.y,
                        index,
                      ])}
                      ref={(node) => {
                        if (node) practiceDetails.current.set(marker, node);
                        else practiceDetails.current.delete(marker);
                      }}
                    >
                      <summary>
                        {index + 1}번 위치 ·{' '}
                        {marker.measureNumber !== undefined && `${marker.measureNumber}마디 · `}
                        {marker.authorName}
                      </summary>
                      <MarkdownContent>{marker.content}</MarkdownContent>
                    </details>
                  ))}
                </Card>
              ) : null}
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
                    onClick={() => openPage(page - 1)}
                  >
                    <ChevronLeft size={18} />
                  </Button>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      openPage(Number(pageInput ?? page));
                    }}
                  >
                    <input
                      className="fmr-input"
                      aria-label="페이지 바로 이동"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={pageCount}
                      style={{ width: '5.5rem' }}
                      aria-invalid={invalidPage}
                      value={pageInput ?? page}
                      onChange={(event) => setPageInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') setPageInput(undefined);
                      }}
                    />
                    <span className="fmr-tabular"> / {pageCount} </span>
                    <Button type="submit" disabled={invalidPage}>
                      이동
                    </Button>
                    {invalidPage ? (
                      <span role="alert">1~{pageCount}쪽 사이의 정수를 입력하세요.</span>
                    ) : null}
                  </form>
                  <Button
                    size="icon"
                    aria-label="다음 페이지"
                    disabled={page >= pageCount}
                    onClick={() => openPage(page + 1)}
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
