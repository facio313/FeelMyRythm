import { recentRoom, rememberJoinedRoom } from '../lib/recentRoom';
import { readActiveCalibration } from '../lib/outputCalibration';
import { BeatVisualizer, Button, Card, Field, Modal, StatusBadge, useToast } from '@feelmyrythm/ui';
import {
  assertPlayableTempoMap,
  buildCountIn,
  seekPoint,
  expandTimeline,
  type TempoMap,
} from '@feelmyrythm/core';
import type { components } from '@feelmyrythm/protocol';
import {
  Bluetooth,
  BookOpen,
  CheckCircle2,
  Copy,
  LogIn,
  Play,
  Radio,
  RotateCw,
  Square,
  SlidersHorizontal,
  UsersRound,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { Activity, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { useAuth } from '../lib/auth';
import { useAsync } from '../lib/useAsync';
import { useMetronome } from '../lib/useMetronome';
import { loadWorkspace, type WorkspaceLoadResult } from '../lib/workspace';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';
import { RoomClient, type RoomConnectionState, type RoomSnapshot } from '../lib/roomClient';
import { ApiError } from '../lib/api';
import { readPracticeDefaults } from '../lib/practiceDefaults';
import { sessionInviteUrl } from '../lib/paths';
import { ScoresPage } from './ScoresPage';

type CreatedRoom = components['schemas']['RoomOut'];
type ServerTempoMap = components['schemas']['TempoMapOut'];
type Participant = RoomSnapshot['roster'][number];
type PendingKind = 'transport' | 'ready';
type PendingCommand = { id: string; timer: ReturnType<typeof setTimeout> };
type PendingCommands = Partial<Record<PendingKind, PendingCommand>>;
const roomUuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function invitationRoomId(value: string): string | undefined {
  const code = value.trim();
  if (roomUuid.test(code)) return code.toLowerCase();
  try {
    const url = new URL(code);
    const id = url.pathname.split('/').filter(Boolean).at(-1);
    if (!id || !roomUuid.test(id) || url.username || url.password) return;
    const expected = new URL(sessionInviteUrl(id));
    if (url.origin === expected.origin && url.pathname.replace(/\/$/, '') === expected.pathname)
      return id.toLowerCase();
  } catch {
    return;
  }
}

function duplicateLabels<T extends { label: string }>(items: T[]) {
  const byLabel = new Map<string, T[]>();
  for (const item of items) {
    const key = item.label.normalize().trim().replace(/\s+/g, ' ');
    const group = byLabel.get(key);
    if (group) group.push(item);
    else byLabel.set(key, [item]);
  }
  return [...byLabel.values()].filter((group) => group.length > 1);
}

function sessionChoices(groups: WorkspaceLoadResult['groups']) {
  const choices = groups
    .filter((group) => group.myRole === 'owner' || group.myRole === 'leader')
    .flatMap((group) =>
      group.projects.flatMap((project) =>
        project.repertoire
          .filter((item) => item.currentTempoMapRevision > 0)
          .map((item) => ({
            ...item,
            label: `${group.name} · ${project.name} · ${item.title} · rev.${item.currentTempoMapRevision}`,
            needsDetail: false,
          })),
      ),
    );
  for (const group of duplicateLabels(choices)) {
    for (const item of group) {
      item.needsDetail = true;
      item.label += ` · ${item.composer.trim() || '작곡가 미입력'} · 악보 ${item.scoreCount} · 할 일 ${item.openTodoCount}`;
    }
    for (const matches of duplicateLabels(group)) {
      // Only adjacent sorted IDs can share the longest prefix. Keep the menu in workspace order.
      matches.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      matches.forEach((item, i) => {
        let shortId = item.id.slice(0, 8);
        while (
          shortId.length < item.id.length &&
          (matches[i - 1]?.id.startsWith(shortId) || matches[i + 1]?.id.startsWith(shortId))
        ) {
          shortId = item.id.slice(0, shortId.length + 1);
        }
        item.label = `곡 ID ${shortId} · ${item.label}`;
      });
    }
  }
  return choices;
}

const initialSnapshot: RoomSnapshot = {
  transport: null,
  roster: [],
  connectionState: 'idle',
  connected: false,
  reconnecting: false,
  offsetMs: Number.NaN,
  rttMs: Number.POSITIVE_INFINITY,
  error: undefined,
};

export function describeRoomConnection(state: RoomConnectionState): {
  label: string;
  tone: 'neutral' | 'success' | 'danger' | 'info' | 'warning';
} {
  switch (state) {
    case 'connecting':
      return { label: '세션 인증 중', tone: 'info' };
    case 'authenticating':
      return { label: '인증 갱신 중', tone: 'warning' };
    case 'joined':
      return { label: '방 연결됨', tone: 'success' };
    case 'reconnecting':
      return { label: '재연결 중', tone: 'warning' };
    case 'offline':
      return { label: '오프라인', tone: 'danger' };
    case 'closed':
      return { label: '연결 종료됨', tone: 'danger' };
    case 'idle':
      return { label: '연결 준비 중', tone: 'neutral' };
  }
  return { label: '연결 상태 확인 중', tone: 'neutral' };
}

export function hasDetectedBluetooth(storage: Pick<Storage, 'getItem'>): boolean {
  try {
    return (
      storage.getItem('fmr.bluetoothDetected') === 'true' ||
      storage.getItem('fmr.bluetoothManualWireless') === 'true'
    );
  } catch {
    return false;
  }
}

export function readBluetoothDetectionStatus(
  storage: Pick<Storage, 'getItem'>,
): 'unknown' | 'detected' | 'not-detected' {
  if (hasDetectedBluetooth(storage)) return 'detected';
  let status;
  try {
    status = storage.getItem('fmr.bluetoothDetectionStatus');
  } catch {
    return 'unknown';
  }
  return status === 'detected' || status === 'not-detected' ? status : 'unknown';
}

export function shouldStopRoomAfterLocalEnd(options: {
  wasPlaying: boolean;
  playing: boolean;
  canControl: boolean;
  connectionState: RoomConnectionState;
  transportStatus: NonNullable<RoomSnapshot['transport']>['status'] | undefined;
}): boolean {
  return (
    options.wasPlaying &&
    !options.playing &&
    options.canControl &&
    options.connectionState === 'joined' &&
    (options.transportStatus === 'armed' || options.transportStatus === 'playing')
  );
}

const graphemes =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('ko', { granularity: 'grapheme' })
    : undefined;

function readSessionOutput(userId: string | undefined) {
  const calibration = readActiveCalibration(userId);
  const wireless = hasDetectedBluetooth(localStorage);
  return {
    calibration,
    wireless,
    detection: readBluetoothDetectionStatus(localStorage),
    report: {
      ...(calibration?.serverCalibrationId
        ? { calibrationId: calibration.serverCalibrationId }
        : {}),
      locallyCalibrated: !!calibration,
      bluetooth: wireless,
    },
  };
}

function ParticipantList({
  participants,
  me,
  stoppedVersion,
}: {
  participants: Participant[];
  me: string;
  stoppedVersion: number | undefined;
}) {
  const rows = useMemo(() => {
    const names = new Map<string, number>();
    const listed = participants.map((person) => {
      const order = (names.get(person.displayName) ?? 0) + 1;
      names.set(person.displayName, order);
      return { person, order };
    });
    // Number identical names before moving the current user to the top.
    return listed
      .sort((a, b) => Number(b.person.userId === me) - Number(a.person.userId === me))
      .map(({ person, order }) => ({
        person,
        label:
          (names.get(person.displayName) ?? 0) > 1
            ? person.displayName + ' · ' + order
            : person.displayName,
        avatar:
          graphemes?.segment(person.displayName)[Symbol.iterator]().next().value?.segment ??
          Array.from(person.displayName)[0],
      }));
  }, [participants, me]);
  return (
    <div className="roster-list">
      {participants.length === 0 ? (
        <p className="roster-list__empty" role="status">
          참가자 연결을 기다리고 있습니다.
        </p>
      ) : null}
      {rows.map(({ person: participant, label, avatar }) => (
        <div key={participant.userId} className="participant-row">
          <span className="participant-avatar" aria-hidden>
            {avatar}
          </span>
          <span>
            <strong>{label}</strong>
            {participant.userId === me ? <span> (나)</span> : null}
            <small>{{ leader: '리더', owner: '소유자', member: '단원' }[participant.role]}</small>
          </span>
          <div className="participant-signals">
            <StatusBadge tone={participant.ready ? 'success' : 'neutral'}>
              {participant.ready ? '준비 완료' : '준비 중'}
            </StatusBadge>
            {stoppedVersion !== undefined ? (
              <StatusBadge
                tone={participant.stoppedVersion === stoppedVersion ? 'success' : 'neutral'}
              >
                {participant.stoppedVersion === stoppedVersion ? '정지 수신' : '수신 미확인'}
              </StatusBadge>
            ) : null}
            {participant.calibrated ? (
              <CheckCircle2 size={16} aria-label="출력 지연 보정됨" />
            ) : (
              <StatusBadge tone="warning">미보정</StatusBadge>
            )}
            {participant.bluetooth ? (
              <Bluetooth className="warning-icon" size={16} aria-label="블루투스 사용 중" />
            ) : null}
            <span className="fmr-tabular">{participant.rttMs?.toFixed(0) ?? '—'}ms</span>
          </div>
        </div>
      ))}
    </div>
  );
}

export function SessionMobileControls({
  participantCount,
  rosterOpen,
  ready,
  canControl,
  controlsEnabled,
  stopEnabled = controlsEnabled,
  transportActive,
  onOpenRoster,
  onToggleReady,
  onStart,
  onStop,
}: {
  participantCount: number;
  rosterOpen: boolean;
  ready: boolean;
  canControl: boolean;
  controlsEnabled: boolean;
  stopEnabled?: boolean;
  transportActive: boolean;
  onOpenRoster: () => void;
  onToggleReady: () => void;
  onStart: () => void;
  onStop: () => void;
}) {
  return (
    <div
      className={`session-mobile-bar${canControl ? ' session-mobile-bar--leader' : ''}`}
      role="group"
      aria-label="세션 빠른 조작"
    >
      <Button
        className="session-mobile-bar__button"
        variant="secondary"
        onClick={onOpenRoster}
        aria-haspopup="dialog"
        aria-expanded={rosterOpen}
      >
        <UsersRound size={18} aria-hidden />
        <span>참가자</span>
        <StatusBadge>{participantCount}</StatusBadge>
      </Button>
      <Button
        className="session-mobile-bar__button"
        onClick={onToggleReady}
        variant={ready ? 'secondary' : 'primary'}
        disabled={!controlsEnabled}
      >
        <CheckCircle2 size={18} aria-hidden /> {ready ? '준비 취소' : '준비'}
      </Button>
      {canControl ? (
        transportActive ? (
          <Button
            className="session-mobile-bar__button"
            variant="primary"
            disabled={!stopEnabled}
            onClick={onStop}
          >
            <Square size={18} fill="currentColor" aria-hidden /> 정지
          </Button>
        ) : (
          <Button
            className="session-mobile-bar__button"
            variant="primary"
            disabled={!controlsEnabled}
            onClick={onStart}
          >
            <Play size={18} fill="currentColor" aria-hidden /> 시작
          </Button>
        )
      ) : null}
    </div>
  );
}

export function SessionPage() {
  const { roomId } = useParams();
  const { user } = useAuth();
  return <Session key={JSON.stringify([roomId, user?.id])} />;
}

function Session() {
  const { roomId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, tokens, client: api } = useAuth();
  const { notify } = useToast();
  const roomClientRef = useRef<RoomClient | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<RoomSnapshot>(initialSnapshot);
  const [scoreRunVersion, setScoreRunVersion] = useState<number>();
  const [joinCode, setJoinCode] = useState('');
  const invitationField = useRef<HTMLInputElement>(null);
  const invitationAttempt = useRef(0);
  const [anchorMeasure, setAnchorMeasure] = useState(1);
  const [anchorPass, setAnchorPass] = useState(1);
  const [withCountIn, setWithCountIn] = useState(true);
  const [draft, setDraft] = useState({ measure: 1, pass: 1, countIn: true });
  const creation = useRef<{ key: string; requestId: string; pending: boolean } | null>(null);
  const preparingAudioRef = useRef<AbortController | undefined>(undefined);
  const alive = useRef(true);
  const accessToken = useRef(tokens?.accessToken);
  const [volume, setVolume] = useState(() => readPracticeDefaults().volume);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      preparingAudioRef.current?.abort();
    };
  }, []);
  useEffect(() => {
    accessToken.current = tokens?.accessToken;
    if (tokens) roomClientRef.current?.updateToken?.(tokens.accessToken);
  }, [tokens]);
  const [creating, setCreating] = useState(false);
  const [selectedRepertoire, setSelectedRepertoire] = useState<{
    id: string;
    currentTempoMapRevision: number;
  }>();
  const [roomMetadata, setRoomMetadata] = useState<CreatedRoom>();
  const [roomLoadError, setRoomLoadError] = useState<{ message: string; retry: boolean }>();
  const [roomLoadAttempt, setRoomLoadAttempt] = useState(0);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [scoreSeen, setScoreSeen] = useState(false);
  const [scoreOpen, setScoreOpen] = useState(false);
  const [scoreActions, setScoreActions] = useState<HTMLDivElement | null>(null);
  const [audioPrepared, setAudioPrepared] = useState(false);
  const [preparingAudio, setPreparingAudio] = useState(false);
  const announceAudioJoin = useRef(false);
  const [inviteFallbackUrl, setInviteFallbackUrl] = useState<string>();
  const [pendingCommand, setPendingCommand] = useState<PendingKind[]>([]);
  const pendingCommandRef = useRef<PendingCommands>({});
  const controlGeneration = useRef(0);
  const cancelPendingStart = useCallback(() => {
    controlGeneration.current++;
    preparingAudioRef.current?.abort();
  }, []);
  const endedStart = useRef<number | undefined>(undefined);
  const [missedStart, setMissedStart] = useState<number>();
  const [tempoMap, setTempoMap] = useState<TempoMap>(() => createDefaultTempoMap());
  const previous = useAsync(
    async (signal) => (user && tokens && !roomId ? recentRoom(api, user.id, signal) : null),
    [api, user?.id, roomId, Boolean(tokens)],
  );
  const workspace = useAsync(
    async () => (user && !roomId ? loadWorkspace(api) : { groups: [], failures: [] }),
    [api, user?.id, roomId],
  );
  const availableRepertoire = useMemo(
    () => sessionChoices(workspace.data?.groups ?? []),
    [workspace.data],
  );
  const selection = selectedRepertoire
    ? availableRepertoire.find(
        (item) =>
          item.id === selectedRepertoire.id &&
          item.currentTempoMapRevision === selectedRepertoire.currentTempoMapRevision,
      )
    : availableRepertoire[0];
  const repertoireId = selection?.id ?? '';
  const invitedRoom = invitationRoomId(joinCode);
  const scheduledStartRef = useRef<number | undefined>(undefined);
  const handleAudioInterruption = useCallback(() => {
    preparingAudioRef.current?.abort();
    announceAudioJoin.current = false;
    scheduledStartRef.current = undefined;
    endedStart.current = undefined;
    roomClientRef.current?.setReady(false);
    setAudioPrepared(false);
  }, []);
  const metronome = useMetronome(tempoMap, 'settings', handleAudioInterruption, user?.id);
  const { playing, prepareAudio, startSynchronized, stop: stopMetronome } = metronome;
  const timeline = useMemo(
    () => metronome.timeline ?? expandTimeline(tempoMap),
    [metronome.timeline, tempoMap],
  );
  const previousLocalPlayingRef = useRef(playing);
  const hasAuthSession = Boolean(user && tokens);
  const clearPendingCommand = useCallback((kind: PendingKind) => {
    const pending = pendingCommandRef.current;
    if (!pending[kind]) return;
    clearTimeout(pending[kind].timer);
    delete pending[kind];
    setPendingCommand(Object.keys(pending) as PendingKind[]);
  }, []);

  const beginPendingCommand = useCallback(
    (kind: PendingKind) => {
      const id = roomClientRef.current?.lastCommandId;
      if (!id) return;
      const timer = setTimeout(() => {
        if (pendingCommandRef.current[kind]?.id !== id) return;
        clearPendingCommand(kind);
        notify({
          title: '세션 명령 응답이 지연되고 있습니다.',
          description: '연결 상태를 확인한 뒤 다시 시도해 주세요.',
          tone: 'danger',
        });
      }, 5000);
      pendingCommandRef.current[kind] = { id, timer };
      setPendingCommand(Object.keys(pendingCommandRef.current) as PendingKind[]);
    },
    [clearPendingCommand, notify],
  );

  const acknowledgePendingCommand = useCallback(
    (next: RoomSnapshot) => {
      for (const kind of ['transport', 'ready'] as const) {
        const command = pendingCommandRef.current[kind];
        if (command && (next.connectionState !== 'joined' || next.responseId === command.id))
          clearPendingCommand(kind);
      }
    },
    [clearPendingCommand],
  );

  useEffect(
    () => () => {
      for (const command of Object.values(pendingCommandRef.current)) clearTimeout(command.timer);
      pendingCommandRef.current = {};
    },
    [],
  );

  const refreshRoomAuthorization = useCallback(
    async (rejectedAccessToken: string): Promise<string | null> => {
      try {
        return (await api.refreshAccessToken(rejectedAccessToken)).accessToken;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
    [api],
  );

  useEffect(
    () => () => {
      stopMetronome();
      scheduledStartRef.current = undefined;
      previousLocalPlayingRef.current = false;
    },
    [hasAuthSession, roomId, stopMetronome, user?.id],
  );

  useEffect(() => {
    if (!roomId || !hasAuthSession) return;
    let cancelled = false;
    let loadingPinnedMap = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setRoomMetadata(undefined);
      setRoomLoadError(undefined);
      setSnapshot(initialSnapshot);
    });
    void api
      .get<CreatedRoom>(`/rooms/${roomId}`)
      .then(async (room) => {
        if (cancelled) return;
        if (room.roomId !== roomId) throw new Error('초대된 방과 서버가 알려 준 방이 다릅니다.');
        loadingPinnedMap = true;
        const response = await api.get<ServerTempoMap>(
          `/repertoire/${room.repertoireId}/tempomap/revisions/${room.tempoMapRevision}`,
        );
        if (cancelled) return;
        const data: unknown = response.data;
        assertPlayableTempoMap(data);
        if (
          response.revision !== room.tempoMapRevision ||
          (response.repertoireId && response.repertoireId !== room.repertoireId) ||
          data.repertoireItemId !== room.repertoireId ||
          data.revision !== room.tempoMapRevision
        )
          throw new Error('합주방의 곡 또는 버전이 일치하지 않습니다.');
        setRoomLoadError(undefined);
        setRoomMetadata(room);
        setTempoMap(data);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          const status = error instanceof ApiError ? error.status : 0;
          setRoomLoadError(
            status === 404
              ? {
                  message: loadingPinnedMap
                    ? '이 방에서 고정한 템포맵 버전을 찾을 수 없습니다. 리더에게 새 방을 요청해 주세요.'
                    : '만료된 방이거나 곡을 찾을 수 없습니다. 새 초대 링크를 요청해 주세요.',
                  retry: false,
                }
              : status === 403 || status === 401
                ? {
                    message:
                      '현재 계정으로 참가할 수 없습니다. 그룹 초대와 로그인 계정을 확인해 주세요.',
                    retry: false,
                  }
                : {
                    message:
                      status >= 500
                        ? '합주 서버가 응답하지 않습니다. 잠시 후 다시 시도해 주세요.'
                        : error instanceof TypeError
                          ? '네트워크 연결과 서버 상태를 확인해 주세요.'
                          : error instanceof Error
                            ? error.message
                            : String(error),
                    retry: true,
                  },
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, roomId, roomLoadAttempt, hasAuthSession]);

  useEffect(() => {
    if (
      !roomId ||
      !hasAuthSession ||
      !accessToken.current ||
      roomMetadata?.roomId !== roomId ||
      tempoMap.revision !== roomMetadata.tempoMapRevision
    ) {
      return;
    }
    const roomClient = new RoomClient(
      roomId,
      accessToken.current,
      readSessionOutput(user?.id).report,
      {
        onUnauthorized: refreshRoomAuthorization,
        expected: {
          repertoireId: roomMetadata.repertoireId,
          revision: roomMetadata.tempoMapRevision,
        },
        durationMs: (anchor, countIn) => {
          const main = seekPoint(timeline, anchor.measure, anchor.pass);
          const first = countIn
            ? (buildCountIn(tempoMap, main, timeline)[0]?.timeSec ?? main)
            : main;
          return Math.ceil((timeline.totalDurationSec - first) * 1000);
        },
      },
    );
    roomClientRef.current = roomClient;
    let controlled = false;
    const unsubscribe = roomClient.subscribe((nextSnapshot) => {
      if (nextSnapshot.connectionState !== 'joined') {
        invitationAttempt.current++;
        preparingAudioRef.current?.abort();
      }
      const role = nextSnapshot.roster.find((person) => person.userId === user?.id)?.role;
      const controls = role === 'leader' || role === 'owner';
      if (controlled && !controls) {
        cancelPendingStart();
        clearPendingCommand('transport');
        setSettingsOpen(false);
        if (role === 'member') {
          notify({
            title: '단원으로 역할이 바뀌어 합주를 시작하거나 정지할 수 없습니다.',
            tone: 'info',
          });
        }
      }
      controlled = controls;
      const nextTransport = nextSnapshot.transport;
      // A reconnect temporarily clears transport before the new snapshot.
      // Preserve the score's manual page until the server confirms another run.
      if (nextTransport || nextSnapshot.connectionState === 'closed') {
        setScoreRunVersion(
          nextTransport?.status === 'armed' || nextTransport?.status === 'playing'
            ? nextTransport.version
            : undefined,
        );
      }
      const scheduledStart = scheduledStartRef.current;
      if (
        scheduledStart !== undefined &&
        nextTransport &&
        (nextTransport.status === 'idle' ||
          nextTransport.status === 'stopped' ||
          (nextTransport.serverStartTime !== undefined &&
            nextTransport.serverStartTime !== scheduledStart))
      ) {
        // Cancel in the socket handler: a render can otherwise let a retired beat fire.
        // Only a natural end of the active run can stop playback for the whole room.
        scheduledStartRef.current = undefined;
        previousLocalPlayingRef.current = false;
        endedStart.current = undefined;
        stopMetronome();
      }
      acknowledgePendingCommand(nextSnapshot);
      setSnapshot(nextSnapshot);
    });
    roomClient.connect();
    return () => {
      cancelPendingStart();
      unsubscribe();
      roomClient.disconnect();
      roomClientRef.current = undefined;
    };
  }, [
    acknowledgePendingCommand,
    cancelPendingStart,
    clearPendingCommand,
    notify,
    refreshRoomAuthorization,
    roomId,
    roomMetadata,
    stopMetronome,
    tempoMap,
    timeline,
    hasAuthSession,
    user?.id,
  ]);

  const me = snapshot.roster.find((participant) => participant.userId === user?.id);
  const canControl = me?.role === 'owner' || me?.role === 'leader';
  const joined = snapshot.connectionState === 'joined';
  useEffect(() => {
    if (joined && roomMetadata && user && roomId === roomMetadata.roomId)
      rememberJoinedRoom(user.id, roomMetadata);
  }, [joined, roomId, roomMetadata, user]);
  const clockReady =
    joined && Number.isFinite(snapshot.offsetMs) && Number.isFinite(snapshot.rttMs);
  const controlsEnabled =
    clockReady && !!me && !!snapshot.transport && !pendingCommand.length && !preparingAudio;
  const stopEnabled = joined && !pendingCommand.includes('transport');
  const connection = describeRoomConnection(snapshot.connectionState);
  const deferredRtt = joined ? snapshot.deferredRttMs : undefined;
  const measuredRtt =
    snapshot.connectionState === 'joined' && Number.isFinite(snapshot.rttMs) && snapshot.rttMs >= 0
      ? snapshot.rttMs
      : undefined;
  const latestRtt = deferredRtt ?? measuredRtt;
  const [deviceOutput, setDeviceOutput] = useState(() => readSessionOutput(user?.id));
  useEffect(() => {
    if (!roomId || !hasAuthSession) return;
    const refresh = () => {
      const next = readSessionOutput(user?.id);
      setDeviceOutput(next);
      roomClientRef.current?.updateOutput(next.report);
    };
    const storage = (event: StorageEvent) => {
      if (
        !event.key ||
        event.key.startsWith('fmr.bluetooth') ||
        event.key.startsWith('fmr.activeCalibration.') ||
        event.key.startsWith('fmr.output')
      )
        refresh();
    };
    const devices = navigator.mediaDevices;
    devices?.addEventListener?.('devicechange', refresh);
    window.addEventListener('storage', storage);
    return () => {
      devices?.removeEventListener?.('devicechange', refresh);
      window.removeEventListener('storage', storage);
    };
  }, [roomId, hasAuthSession, user?.id]);
  const bluetoothDetectionStatus = deviceOutput.detection;
  const transport = snapshot.transport;

  const prepareLocalAudio = useCallback(async () => {
    if (preparingAudioRef.current) return false;
    const controller = new AbortController();
    preparingAudioRef.current = controller;
    setPreparingAudio(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const client = roomClientRef.current;
    try {
      await Promise.race([
        prepareAudio(),
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener(
            'abort',
            () => reject(new DOMException('Cancelled', 'AbortError')),
            { once: true },
          );
          timer = setTimeout(() => reject(new Error('Audio preparation timed out')), 10_000);
        }),
      ]);
      if (!alive.current || controller.signal.aborted || client !== roomClientRef.current)
        return false;
      setAudioPrepared(true);
      return true;
    } catch (error) {
      if (
        !alive.current ||
        controller.signal.aborted ||
        (error instanceof Error && error.name === 'AbortError')
      )
        return false;
      stopMetronome();
      handleAudioInterruption();
      notify({
        title: '소리를 켜지 못했습니다.',
        description: '기기의 오디오 출력을 확인한 뒤 다시 눌러 주세요.',
        tone: 'danger',
      });
      return false;
    } finally {
      clearTimeout(timer);
      if (preparingAudioRef.current === controller) {
        preparingAudioRef.current = undefined;
        if (alive.current) setPreparingAudio(false);
      }
    }
  }, [notify, prepareAudio, stopMetronome, handleAudioInterruption]);

  const sendStart = useCallback(async () => {
    if (!controlsEnabled || Object.keys(pendingCommandRef.current).length) return;
    if (
      !timeline.entries.some(
        (entry) => entry.measureNumber === anchorMeasure && entry.pass === anchorPass,
      )
    ) {
      setSettingsOpen(true);
      notify({ title: '곡에 있는 시작 마디와 반복 차수를 선택해 주세요.', tone: 'danger' });
      return;
    }
    const generation = controlGeneration.current;
    if (!(await prepareLocalAudio()) || generation !== controlGeneration.current) return;
    const sent = roomClientRef.current?.start(
      { measure: anchorMeasure, pass: anchorPass },
      withCountIn,
    );
    if (sent) {
      announceAudioJoin.current = !me?.ready;
      beginPendingCommand('transport');
    }
  }, [
    me?.ready,
    anchorMeasure,
    anchorPass,
    beginPendingCommand,
    notify,
    prepareLocalAudio,
    controlsEnabled,
    timeline,
    withCountIn,
  ]);

  const sendStop = useCallback(() => {
    if (pendingCommandRef.current.transport || !stopEnabled) return;
    const sent = roomClientRef.current?.stop();
    if (sent) beginPendingCommand('transport');
  }, [beginPendingCommand, stopEnabled]);

  const toggleReady = useCallback(async () => {
    if (!controlsEnabled || Object.keys(pendingCommandRef.current).length) return;
    const targetReady = !me?.ready;
    if (targetReady && !(await prepareLocalAudio())) return;
    const sent = roomClientRef.current?.setReady(targetReady);
    if (sent) {
      beginPendingCommand('ready');
      announceAudioJoin.current = false;
      if (!targetReady) {
        scheduledStartRef.current = undefined;
        previousLocalPlayingRef.current = false;
        setAudioPrepared(false);
        stopMetronome();
      }
    }
  }, [beginPendingCommand, me?.ready, prepareLocalAudio, controlsEnabled, stopMetronome]);

  useEffect(() => {
    if (!window.matchMedia) return;
    const desktop = window.matchMedia('(min-width: 840px)');
    const closeCompactRoster = (event: MediaQueryListEvent | MediaQueryList) => {
      if (event.matches) setRosterOpen(false);
    };
    closeCompactRoster(desktop);
    desktop.addEventListener('change', closeCompactRoster);
    return () => desktop.removeEventListener('change', closeCompactRoster);
  }, []);
  useEffect(() => {
    if (snapshot.connectionState === 'closed') stopMetronome();
  }, [snapshot.connectionState, stopMetronome]);

  useEffect(() => {
    const wasPlaying = previousLocalPlayingRef.current;
    previousLocalPlayingRef.current = playing;
    if (audioPrepared && wasPlaying && !playing && scheduledStartRef.current !== undefined) {
      endedStart.current = scheduledStartRef.current;
    }
    if (
      endedStart.current !== undefined &&
      endedStart.current === transport?.serverStartTime &&
      canControl &&
      stopEnabled &&
      (transport.status === 'armed' || transport.status === 'playing')
    ) {
      sendStop();
    }
  }, [audioPrepared, canControl, playing, sendStop, stopEnabled, transport]);

  useEffect(() => {
    if (
      audioPrepared &&
      joined &&
      (transport?.status === 'armed' || transport?.status === 'playing') &&
      transport.serverStartTime &&
      transport.serverStartTime !== missedStart &&
      transport.anchor &&
      Number.isFinite(snapshot.rttMs) &&
      Number.isFinite(snapshot.offsetMs) &&
      transport.revision === tempoMap.revision &&
      scheduledStartRef.current !== transport.serverStartTime
    ) {
      scheduledStartRef.current = transport.serverStartTime;
      void startSynchronized({
        measure: transport.anchor.measure,
        pass: transport.anchor.pass,
        serverStartTimeMs: transport.serverStartTime,
        serverOffsetMs: snapshot.offsetMs,
        latestServerOffsetMs: () => roomClientRef.current?.clockOffsetMs ?? snapshot.offsetMs,
        withCountIn: transport.countIn,
      })
        .then(() => {
          if (scheduledStartRef.current !== transport.serverStartTime || !announceAudioJoin.current)
            return;
          announceAudioJoin.current = false;
          if (roomClientRef.current?.setReady(true)) beginPendingCommand('ready');
        })
        .catch((error: unknown) => {
          if (scheduledStartRef.current !== transport.serverStartTime) return;
          scheduledStartRef.current = undefined;
          if (error instanceof Error && 'code' in error && error.code === 'no-remaining-measure') {
            setMissedStart(transport.serverStartTime);
            return;
          }
          setAudioPrepared(false);
          roomClientRef.current?.setReady(false);
          notify({
            title: '동기 재생을 예약하지 못했습니다.',
            description: error instanceof Error ? error.message : String(error),
            tone: 'danger',
          });
        });
    }
  }, [
    audioPrepared,
    beginPendingCommand,
    joined,
    notify,
    missedStart,
    snapshot.offsetMs,
    snapshot.rttMs,
    startSynchronized,
    tempoMap.revision,
    transport,
  ]);

  async function createRoom() {
    if (!user || !selection || creation.current?.pending || workspace.loading) return;
    const key = JSON.stringify([user.id, repertoireId, selection.currentTempoMapRevision]);
    const attempt =
      creation.current?.key === key
        ? creation.current
        : { key, requestId: crypto.randomUUID(), pending: false };
    attempt.pending = true;
    creation.current = attempt;
    setCreating(true);
    try {
      const room = await api.post<CreatedRoom>('/rooms', {
        repertoireId,
        tempoMapRevision: selection.currentTempoMapRevision,
        requestId: attempt.requestId,
      });
      if (!alive.current || creation.current !== attempt) return;
      if (
        room.repertoireId !== repertoireId ||
        room.tempoMapRevision !== selection.currentTempoMapRevision
      )
        throw new Error('선택한 곡과 버전이 다릅니다. 목록을 새로 고쳐 주세요.');
      void navigate(`/session/${room.roomId}`);
    } catch (error) {
      if (!alive.current) return;
      if (error instanceof ApiError && error.status === 409) creation.current = null;
      notify({
        title: '세션을 열지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    } finally {
      attempt.pending = false;
      if (alive.current) setCreating(false);
    }
  }

  const canInvite = !!roomMetadata && joined && !!me;
  const copyInvite = async () => {
    if (!canInvite || !roomId) return;
    const attempt = ++invitationAttempt.current;
    const inviteUrl = sessionInviteUrl(roomId);
    try {
      if (!navigator.clipboard?.writeText) throw new Error('클립보드 API를 사용할 수 없습니다.');
      await navigator.clipboard.writeText(inviteUrl);
      if (!alive.current || invitationAttempt.current !== attempt) return;
      setInviteFallbackUrl(undefined);
      notify({ title: '초대 링크를 복사했습니다.', tone: 'success' });
    } catch (error) {
      if (!alive.current || invitationAttempt.current !== attempt) return;
      setInviteFallbackUrl(inviteUrl);
      notify({
        title: '초대 링크를 자동으로 복사하지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    }
  };

  const transportActive = transport?.status === 'playing' || transport?.status === 'armed';
  const lastLocalPosition = transport?.status === 'stopped' && !!metronome.position.sectionId;
  const currentMeasure =
    playing || lastLocalPosition
      ? metronome.position.measureNumber
      : transportActive
        ? (transport.anchor?.measure ?? anchorMeasure)
        : anchorMeasure;
  const currentPass =
    playing || lastLocalPosition
      ? metronome.position.pass
      : transportActive
        ? (transport.anchor?.pass ?? anchorPass)
        : anchorPass;
  const repeatedMeasures = useMemo(() => {
    const repeated = new Set<number>();
    if (tempoMap.jumps.length) {
      for (const entry of timeline.entries) if (entry.pass > 1) repeated.add(entry.measureNumber);
    }
    return repeated;
  }, [tempoMap.jumps, timeline]);
  const previewEntry = useMemo(
    () =>
      playing
        ? undefined
        : timeline.entries.find(
            (entry) => entry.measureNumber === currentMeasure && entry.pass === currentPass,
          ),
    [playing, timeline, currentMeasure, currentPass],
  );
  const draftValid = useMemo(
    () =>
      settingsOpen &&
      timeline.entries.some(
        (entry) => entry.measureNumber === draft.measure && entry.pass === draft.pass,
      ),
    [settingsOpen, timeline, draft.measure, draft.pass],
  );
  const missed =
    transportActive && missedStart !== undefined && missedStart === transport.serverStartTime;
  const leadSeconds = (roomMetadata?.leadTimeMs ?? 3000) / 1000;
  const currentSection = useMemo(
    () =>
      tempoMap.sections.find(
        (section) => currentMeasure >= section.startMeasure && currentMeasure <= section.endMeasure,
      ) ?? tempoMap.sections[0],
    [tempoMap.sections, currentMeasure],
  );
  const sectionBpm =
    currentSection?.tempoChange?.type === 'aTempo'
      ? currentSection.tempoChange.targetBpm
      : currentSection?.bpm;
  const displayedBpm = playing
    ? (metronome.position.bpm ?? sectionBpm)
    : (previewEntry?.beats[0]?.bpm ?? sectionBpm);
  const stoppedVersion = transport?.status === 'stopped' ? transport.version : undefined;
  const receiptCount = snapshot.roster.filter(
    (person) => person.stoppedVersion === stoppedVersion,
  ).length;
  const readyCount = snapshot.roster.filter((participant) => participant.ready).length;

  const previewBeatCount = Math.max(
    1,
    ...(previewEntry?.beats.map((beat) => beat.beatIndex + 1) ?? [4]),
  );
  const sessionFrameSource = playing
    ? metronome.frameSource
    : () => ({
        beatIndex: previewEntry?.beats[0]?.beatIndex ?? 0,
        beatCount: previewBeatCount,
        accent: previewEntry?.beats[0]?.accent ?? (2 as const),
        progress: 0,
        measureNumber: currentMeasure,
      });

  if (!user || !tokens) {
    return (
      <div className="page page--narrow">
        <PageHeader
          eyebrow="Synchronized rehearsal"
          title="앙상블 세션"
          description="동기 세션은 템포맵 revision과 시작 시각을 안전하게 공유하기 위해 로그인이 필요합니다."
        />
        <Card className="session-gate">
          <Radio size={40} aria-hidden />
          <h2>그룹 계정으로 연결하세요</h2>
          <p className="subtle">솔로 메트로놈은 로그인 없이 계속 사용할 수 있습니다.</p>
          <Button
            variant="primary"
            onClick={() => {
              void navigate('/login', {
                state: { returnTo: `${location.pathname}${location.search}` },
              });
            }}
          >
            <LogIn size={18} aria-hidden /> 로그인
          </Button>
        </Card>
      </div>
    );
  }

  if (!roomId) {
    return (
      <div className="page page--narrow">
        <PageHeader
          eyebrow="Synchronized rehearsal"
          title="앙상블 세션"
          description="같은 템포맵과 서버 시작 시각으로 모든 기기가 로컬에서 박을 전개합니다."
        />
        {previous.data ? (
          <Card className="session-entry">
            <h2>최근 참여한 방</h2>
            <p>
              {workspace.data?.groups
                .flatMap((group) => group.projects.flatMap((project) => project.repertoire))
                .find((piece) => piece.id === previous.data?.piece)?.title ?? '이전 합주'}{' '}
              · 고정 버전 {previous.data.revision}
            </p>
            <p>다른 기기에서 같은 계정으로 참여 중이라면 그 기기의 연결이 종료됩니다.</p>
            <Button
              onClick={() => {
                if (previous.data) void navigate('/session/' + previous.data.id);
              }}
            >
              이전 방으로 돌아가기
            </Button>
          </Card>
        ) : null}
        <div className="session-entry-grid">
          <Card className="session-entry">
            <UsersRound size={32} aria-hidden />
            <h2>새 세션 열기</h2>
            <p className="subtle">리더가 시작 마디와 예비박을 정하고 멤버를 초대합니다.</p>
            <label>
              <span className="fmr-field__label">레퍼토리</span>
              <select
                className="fmr-input"
                value={repertoireId}
                aria-describedby={selection?.needsDetail ? 'session-song-detail' : undefined}
                onChange={(event) => {
                  const song = availableRepertoire.find((item) => item.id === event.target.value);
                  if (song)
                    setSelectedRepertoire({
                      id: song.id,
                      currentTempoMapRevision: song.currentTempoMapRevision,
                    });
                }}
                disabled={workspace.loading || creating}
              >
                {availableRepertoire.length === 0 ? (
                  <option value="">
                    {workspace.loading
                      ? '레퍼토리 불러오는 중…'
                      : workspace.error || workspace.data?.failures.length
                        ? '불러온 레퍼토리가 없습니다'
                        : '지금 열 수 있는 합주곡이 없습니다'}
                  </option>
                ) : null}
                {availableRepertoire.length > 0 && !selection ? (
                  <option value="">곡 또는 버전이 바뀌었습니다. 다시 선택하세요.</option>
                ) : null}
                {availableRepertoire.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            {selection?.needsDetail ? (
              <p className="subtle session-song-detail" id="session-song-detail" aria-live="polite">
                선택한 곡 · {selection.label}
              </p>
            ) : null}
            {workspace.loading ? (
              <p className="session-entry__status" role="status" aria-live="polite">
                참여 가능한 레퍼토리를 불러오는 중…
              </p>
            ) : null}
            {workspace.error ? (
              <div className="session-entry__error" role="alert">
                <span>레퍼토리를 불러오지 못했습니다.</span>
                <Button size="compact" variant="ghost" onClick={workspace.reload}>
                  다시 시도
                </Button>
              </div>
            ) : null}
            {workspace.data && workspace.data.failures.length > 0 ? (
              <div className="session-entry__error" role="alert">
                <span>
                  작업 공간 일부를 불러오지 못했습니다. 표시된 레퍼토리는 그대로 사용할 수 있습니다.
                </span>
                <Button size="compact" variant="ghost" onClick={workspace.reload}>
                  누락된 정보 다시 시도
                </Button>
              </div>
            ) : null}
            {!workspace.loading &&
            !workspace.error &&
            !workspace.data?.failures.length &&
            !availableRepertoire.length ? (
              <>
                <p className="subtle" role="status">
                  {!workspace.data?.groups.length
                    ? '먼저 그룹을 만들거나 초대를 받아 주세요.'
                    : !workspace.data.groups.some((group) => group.myRole !== 'member')
                      ? '세션은 소유자와 리더가 열 수 있습니다. 리더에게 초대 링크를 요청하세요.'
                      : '그룹의 곡에 템포맵을 저장한 뒤 세션을 열어 주세요.'}
                </p>
                {workspace.data?.groups.length &&
                workspace.data.groups.every((group) => group.myRole === 'member') ? (
                  <Button onClick={() => invitationField.current?.focus()}>
                    초대 링크 입력하기
                  </Button>
                ) : (
                  <Button onClick={() => void navigate('/dashboard')}>
                    {workspace.data?.groups.length ? '곡 관리 열기' : '그룹 관리 열기'}
                  </Button>
                )}
              </>
            ) : null}
            <p className="subtle">
              선택한 템포맵 버전과 연주 시각을 공유합니다. 그룹 연습 버전의 악보·악기·반주는 각자
              선택합니다.
            </p>
            <Button
              variant="primary"
              onClick={() => void createRoom()}
              disabled={creating || !repertoireId || workspace.loading}
            >
              {creating ? '여는 중…' : '세션 열기'}
            </Button>
          </Card>
          <Card className="session-entry">
            <Radio size={32} aria-hidden />
            <h2>세션 참가</h2>
            <Field
              ref={invitationField}
              label="방 코드"
              value={joinCode}
              onChange={(event) => setJoinCode(event.target.value.trim())}
              placeholder="방 코드 또는 초대 링크"
              aria-invalid={!!joinCode && !invitedRoom}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && invitedRoom) void navigate(`/session/${invitedRoom}`);
              }}
            />
            {joinCode && !invitedRoom ? (
              <p role="alert">이 서비스의 초대 링크나 전체 방 코드를 입력하세요.</p>
            ) : null}
            <Button
              onClick={() => {
                if (invitedRoom) void navigate(`/session/${invitedRoom}`);
              }}
              disabled={!invitedRoom}
            >
              참가
            </Button>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className={`page session-page${scoreOpen ? ' session-page--score' : ''}`}>
      <PageHeader
        title="앙상블 세션"
        actions={
          <>
            <Button
              aria-pressed={scoreOpen}
              disabled={!roomMetadata}
              onClick={() => {
                setScoreSeen(true);
                setScoreOpen((open) => !open);
              }}
            >
              <BookOpen size={17} aria-hidden /> {scoreOpen ? '박자 크게' : '악보 보기'}
            </Button>
            {canControl ? (
              <Button
                aria-label="재생 설정"
                title="재생 설정"
                onClick={() => {
                  setDraft({ measure: anchorMeasure, pass: anchorPass, countIn: withCountIn });
                  setSettingsOpen(true);
                }}
              >
                <SlidersHorizontal size={18} aria-hidden />
              </Button>
            ) : null}
            <Button
              aria-label="초대 링크"
              title="초대 링크"
              disabled={!canInvite}
              onClick={() => void copyInvite()}
            >
              <Copy size={17} aria-hidden />
            </Button>
          </>
        }
      />
      {canInvite && inviteFallbackUrl ? (
        <Card className="session-entry__error" role="alert">
          <strong>초대 링크를 직접 복사해 주세요.</strong>
          <label>
            <span className="fmr-field__label">초대 링크</span>
            <input
              className="fmr-input"
              value={inviteFallbackUrl}
              readOnly
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
          <Button size="compact" variant="ghost" onClick={() => void copyInvite()}>
            다시 복사
          </Button>
        </Card>
      ) : null}
      {metronome.playbackError ? (
        <div className="connection-alert" role="alert">
          {metronome.playbackError}
        </div>
      ) : stoppedVersion !== undefined && joined ? (
        <div className="session-loading" role="status">
          정지 신호 수신 확인 {receiptCount}/{snapshot.roster.length} · 각 기기가 신호를 받는 즉시
          멈춥니다. 연결 지연에 따라 마지막 박이 다를 수 있습니다.
        </div>
      ) : null}
      {preparingAudio ? (
        <div className="session-loading">
          <span role="status">이 기기의 소리를 준비하고 있습니다.</span>
          <Button
            size="compact"
            onClick={() => {
              preparingAudioRef.current?.abort();
              if (!playing) stopMetronome();
            }}
          >
            소리 준비 취소
          </Button>
        </div>
      ) : null}
      {pendingCommand.length > 0 ? (
        <div className="session-loading" role="status" aria-live="polite" aria-busy="true">
          {pendingCommand.includes('transport') ? '재생 명령을' : '준비 상태를'} 서버에 반영하는 중…
        </div>
      ) : null}
      {snapshot.error ? (
        <div className="connection-alert" role="alert">
          {snapshot.reconnecting ? <RotateCw className="spin" /> : <WifiOff />}
          <span>{snapshot.error}</span>
          {!metronome.playbackError ? (
            <strong>
              {snapshot.connectionState === 'closed'
                ? '로컬 재생도 안전하게 중지했습니다.'
                : playing
                  ? '예약된 로컬 재생은 계속됩니다.'
                  : ''}
            </strong>
          ) : null}
        </div>
      ) : null}
      {roomLoadError ? (
        <div className="connection-alert" role="alert">
          <WifiOff />
          <span>{roomLoadError.message}</span>
          {roomLoadError.retry ? (
            <Button
              size="compact"
              variant="ghost"
              onClick={() => {
                setRoomMetadata(undefined);
                setRoomLoadError(undefined);
                setSnapshot(initialSnapshot);
                setRoomLoadAttempt((attempt) => attempt + 1);
              }}
            >
              다시 시도
            </Button>
          ) : (
            <Button onClick={() => void navigate('/session')}>다른 방 참가</Button>
          )}
        </div>
      ) : null}
      {!roomMetadata && !roomLoadError ? (
        <div className="session-loading" role="status" aria-live="polite" aria-busy="true">
          방 정보와 고정된 템포맵 revision을 불러오는 중…
        </div>
      ) : null}
      {metronome.foregroundAudioOnly ? (
        <p role="status">
          이 기기에서 전경 소리만 사용할 수 있습니다. 화면을 잠그면 재생이 멈출 수 있습니다. 앱을
          업데이트한 뒤 다시 시도해 주세요.
        </p>
      ) : null}
      {roomMetadata ? (
        <>
          <div className="session-layout">
            <Card className="session-stage">
              <div className="session-status">
                <StatusBadge tone={deferredRtt === undefined ? connection.tone : 'warning'}>
                  {snapshot.connectionState === 'joined' ? (
                    <Wifi size={13} aria-hidden />
                  ) : (
                    <WifiOff size={13} aria-hidden />
                  )}
                  {connection.label}
                </StatusBadge>
                {deferredRtt !== undefined ? <span role="status">응답 지연</span> : null}
                <span role="status" aria-live="polite">
                  {!joined
                    ? connection.label
                    : !me
                      ? '참가자 확인 중…'
                      : !clockReady
                        ? '시계 맞추는 중…'
                        : `준비 ${readyCount}/${snapshot.roster.length}명`}
                </span>
              </div>
              <BeatVisualizer
                className="session-visualizer"
                countInDisplay="overlay"
                running={playing}
                frameSource={sessionFrameSource}
                label="앙상블 동기 박자"
              />
              <div className="session-transport-state">
                <strong role="status" aria-live="polite">
                  {metronome.position.isWaiting && playing
                    ? transport?.anchor &&
                      (currentMeasure !== transport.anchor.measure ||
                        currentPass !== transport.anchor.pass)
                      ? '합류 예정'
                      : '시작 대기'
                    : metronome.position.isResting && playing
                      ? '숨 고르기'
                      : metronome.position.isFermata && playing
                        ? '페르마타'
                        : metronome.position.isCountIn && playing
                          ? metronome.position.countInMeasures &&
                            metronome.position.countInMeasures > 1 &&
                            metronome.position.countInMeasure
                            ? `예비박 ${metronome.position.countInMeasure}/${metronome.position.countInMeasures}`
                            : '예비박'
                          : playing
                            ? '연주 중'
                            : transportActive
                              ? missed
                                ? '다음 연주 대기'
                                : '합류 대기'
                              : lastLocalPosition
                                ? '마지막 위치'
                                : '대기'}
                </strong>
                <span className="fmr-tabular">
                  {transportActive && !playing ? '연주 시작점 ' : ''}
                  {currentMeasure}마디
                  {repeatedMeasures.has(currentMeasure) ? ` · ${currentPass}회차` : ''} ·{' '}
                  {displayedBpm === undefined ? '—' : Math.round(displayedBpm * 10) / 10} BPM ·{' '}
                  {currentSection?.timeSignature.num}/{currentSection?.timeSignature.denom}
                </span>
              </div>
              {canControl &&
              (!transportActive ||
                settingsOpen ||
                (transport.anchor &&
                  (anchorMeasure !== transport.anchor.measure ||
                    anchorPass !== transport.anchor.pass ||
                    withCountIn !== transport.countIn))) ? (
                <span className="subtle session-next-start">
                  다음 시작 {anchorMeasure}마디
                  {repeatedMeasures.has(anchorMeasure) ? ` · ${anchorPass}회차` : ''} ·{' '}
                  {leadSeconds}초 대기 · 예비박{' '}
                  {withCountIn ? `${tempoMap.countIn.measures}마디` : '없음'}
                </span>
              ) : null}
              {missed ? (
                <p role="status">합류할 다음 마디가 없습니다. 다음 연주를 기다려 주세요.</p>
              ) : null}
              {transportActive && !audioPrepared && joined && !missed ? (
                <Button
                  className="session-audio-resume"
                  variant="primary"
                  disabled={preparingAudio || !me}
                  onClick={() => {
                    announceAudioJoin.current = !me?.ready;
                    void prepareLocalAudio();
                  }}
                >
                  <Play size={18} aria-hidden />{' '}
                  {preparingAudio ? '소리 준비 중…' : '소리 켜고 합류'}
                </Button>
              ) : null}
              {canControl ? (
                <Button
                  className="session-controls__desktop-transport"
                  variant="primary"
                  disabled={transportActive ? !stopEnabled : !controlsEnabled}
                  onClick={transportActive ? sendStop : () => void sendStart()}
                >
                  {transportActive ? (
                    <>
                      <Square size={18} fill="currentColor" aria-hidden /> 정지
                    </>
                  ) : (
                    <>
                      <Play size={18} fill="currentColor" aria-hidden /> {leadSeconds}초 뒤 시작
                    </>
                  )}
                </Button>
              ) : null}
              <SessionMobileControls
                participantCount={snapshot.roster.length}
                rosterOpen={rosterOpen}
                ready={Boolean(me?.ready)}
                canControl={canControl}
                controlsEnabled={controlsEnabled}
                stopEnabled={stopEnabled}
                transportActive={transportActive}
                onOpenRoster={() => setRosterOpen(true)}
                onToggleReady={() => void toggleReady()}
                onStart={() => void sendStart()}
                onStop={sendStop}
              />
              {scoreOpen ? <div className="session-score-actions" ref={setScoreActions} /> : null}
            </Card>
            <Card className="roster-panel roster-panel--desktop">
              <header>
                <h2>참가자</h2>
                <StatusBadge>{snapshot.roster.length}명</StatusBadge>
              </header>
              <Button
                onClick={() => void toggleReady()}
                variant={me?.ready ? 'secondary' : 'primary'}
                disabled={!controlsEnabled}
              >
                {me?.ready ? '준비 취소' : '준비 완료'}
              </Button>
              <ParticipantList
                participants={snapshot.roster}
                me={user.id}
                stoppedVersion={stoppedVersion}
              />
            </Card>
          </div>
          {scoreSeen && roomMetadata ? (
            <Activity mode={scoreOpen ? 'visible' : 'hidden'}>
              <ScoresPage
                repertoireItemId={roomMetadata.repertoireId}
                sessionActions={scoreActions}
                synchronizedPlayback={{
                  tempoMap,
                  runVersion: scoreRunVersion,
                  playing,
                  position: playing
                    ? metronome.position
                    : { ...metronome.position, measureNumber: currentMeasure, pass: currentPass },
                  frameSource: playing ? metronome.frameSource : sessionFrameSource,
                }}
              />
            </Activity>
          ) : null}
          {joined && me && !snapshot.roster.some((person) => person.role !== 'member') ? (
            <p role="status">
              현재 진행자가 없습니다. 그룹 소유자나 리더에게 이 방의 초대 링크를 보내 주세요.
            </p>
          ) : null}
          {volume === 0 ? (
            <Button
              onClick={() => {
                metronome.setVolume(0.75);
                setVolume(0.75);
              }}
            >
              내 소리 켜기
            </Button>
          ) : null}
          <details className="session-details">
            <summary>
              연결 정보{latestRtt === undefined ? '' : ' · 왕복 ' + latestRtt.toFixed(1) + ' ms'}
              {bluetoothDetectionStatus === 'unknown' ? ' · 무선 오디오 미확인' : ''}
            </summary>
            {roomMetadata.groupName && roomMetadata.projectName && roomMetadata.repertoireTitle ? (
              <p>
                {roomMetadata.groupName} · {roomMetadata.projectName} ·{' '}
                {roomMetadata.repertoireTitle}
              </p>
            ) : null}
            <p className="session-song-detail">곡 ID {roomMetadata.repertoireId}</p>
            <p>방 코드 {roomId}</p>
            <p>
              초대 링크는 이 그룹의 구성원만 사용할 수 있습니다. 참여 중에는 방의 만료 시각이
              연장됩니다.
            </p>
            <label>
              내 소리 크기 {Math.round(volume * 100)}% · 이 기기의 기본값으로 저장
              <input
                type="range"
                min="0"
                max="100"
                value={Math.round(volume * 100)}
                onChange={(event) => {
                  const value = Number(event.target.value) / 100;
                  setVolume(value);
                  try {
                    metronome.setVolume(value);
                  } catch {
                    notify({ title: '이 기기에 음량을 저장하지 못했습니다.', tone: 'danger' });
                  }
                }}
              />
            </label>
            <p>
              시작 요청 후 {leadSeconds}초 대기 · 예비박{' '}
              {(transportActive ? transport.countIn : withCountIn)
                ? `${tempoMap.countIn.measures}마디`
                : '없음'}
            </p>
            <p>명단의 보정·무선 정보는 각 기기가 알려 준 상태입니다.</p>
            {deviceOutput.calibration ? (
              <p>
                이 기기에 보정값 {deviceOutput.calibration.offsetMs}ms 적용 ·{' '}
                {deviceOutput.calibration.serverCalibrationId ? '서버에 저장됨' : '기기에만 저장됨'}
              </p>
            ) : (
              <p>이 출력에 적용한 사용자 보정값이 없습니다.</p>
            )}
            {deviceOutput.wireless ? (
              <p>
                무선 오디오 사용을 직접 지정했습니다. 지연을 줄이려면 유선이나 내장 출력을
                이용하세요.
              </p>
            ) : bluetoothDetectionStatus === 'detected' ? (
              <p>
                무선 장치가 목록에 있습니다. 현재 출력은 기기에서 확인하고, 무선을 사용한다면 출력
                보정에서 직접 지정하세요.
              </p>
            ) : null}
            <p>고정 템포맵 revision {roomMetadata?.tempoMapRevision ?? '—'}</p>
            {measuredRtt === undefined ? (
              <p>서버와 이 기기의 시계 차이를 추정할 왕복 측정을 기다리는 중입니다.</p>
            ) : (
              <>
                {deferredRtt !== undefined ? (
                  <p>
                    최근 왕복 시간은 {deferredRtt.toFixed(1)} ms입니다. 응답이 평소보다 늦어 이
                    측정값은 시계 보정에 사용하지 않았습니다. 이전 시계 차이를 유지하며 다시
                    측정하고 있습니다.
                  </p>
                ) : null}
                <p>
                  최근 채택한 왕복 시간(RTT) {measuredRtt.toFixed(1)} ms
                  {snapshot.clockUpdatedAtMs !== undefined
                    ? ' · 마지막 시계 갱신 ' +
                      new Date(snapshot.clockUpdatedAtMs).toLocaleTimeString('ko-KR', {
                        hourCycle: 'h23',
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })
                    : null}
                </p>
                <p>
                  이 표본에서 송수신 경로 때문에 가능한 시계 차이는 중간 추정값 기준 ±
                  {(Math.ceil((measuredRtt / 2) * 10) / 10).toFixed(1)} ms입니다. 왕복 시간만으로는
                  가는 길과 오는 길에 각각 얼마나 걸렸는지 알 수 없습니다.
                </p>
                <p>
                  기기의 송신·수신 시각과 서버의 수신 시각을 사용하며, 서버 송신 시각도 받으면 처리
                  시간을 뺍니다. 실제 클릭이 들리는 시각에는 각 기기의 오디오 출력 지연도 영향을
                  줍니다.
                </p>
              </>
            )}
            <p>
              준비 버튼으로 이 기기의 소리를 켜세요. 준비를 취소하면 이 기기의 소리가 멈추고
              자동으로 합류하지 않습니다. 재생 중 직접 합류하면 다음 마디부터 따라가고 준비 상태도
              갱신합니다. 템포맵 수정은 새 세션부터 적용됩니다.
            </p>
            {bluetoothDetectionStatus === 'unknown' ? (
              <p>
                <Bluetooth size={16} aria-hidden /> 무선 오디오 상태가 확인되지 않았습니다. 출력
                보정에서 확인해 주세요. 확인 전에는 동기 오차가 커질 수 있습니다.
              </p>
            ) : null}
          </details>
          <Modal
            open={settingsOpen && canControl}
            onOpenChange={setSettingsOpen}
            title="재생 설정"
            description={
              transportActive
                ? '지금 바꾸는 값은 다음 시작부터 적용됩니다. 현재 연주를 정지하고 다시 시작하면 선택한 마디로 이동합니다.'
                : '모든 참가자가 시작할 마디와 반복 차수, 예비박을 정합니다.'
            }
          >
            <div className="session-settings">
              <Field
                label="시작 마디"
                type="number"
                min={1}
                max={tempoMap.totalMeasures}
                step={1}
                value={draft.measure || ''}
                onChange={(event) => setDraft({ ...draft, measure: Number(event.target.value) })}
                disabled={!controlsEnabled}
              />
              <Field
                label="반복 차수"
                type="number"
                min={1}
                step={1}
                value={draft.pass || ''}
                onChange={(event) => setDraft({ ...draft, pass: Number(event.target.value) })}
                disabled={!controlsEnabled}
              />
              <p className="subtle">
                반복 차수는 연주 순서에서 이 마디를 지나는 횟수입니다. 두 번째로 지날 때 시작하려면
                2를 입력하세요.
              </p>
              <label className="session-count-in-toggle">
                <input
                  type="checkbox"
                  checked={draft.countIn}
                  onChange={(event) => setDraft({ ...draft, countIn: event.target.checked })}
                  disabled={!controlsEnabled}
                />
                예비박
              </label>
              {!draftValid ? <p role="alert">곡에 있는 마디와 반복 차수를 입력해 주세요.</p> : null}
              <p>
                시작 대기 {leadSeconds}초 · 예비박{' '}
                {draft.countIn ? `${tempoMap.countIn.measures}마디` : '없음'}
              </p>
              <Button
                disabled={!draftValid || !controlsEnabled}
                onClick={() => {
                  setAnchorMeasure(draft.measure);
                  setAnchorPass(draft.pass);
                  setWithCountIn(draft.countIn);
                  setSettingsOpen(false);
                }}
              >
                설정 완료
              </Button>
            </div>
          </Modal>

          <Modal
            open={rosterOpen}
            onOpenChange={setRosterOpen}
            title="참가자와 준비 상태"
            description={`${snapshot.roster.length}명이 연결되어 있습니다. 연결 상태를 확인하고 내 준비 상태를 바꿀 수 있습니다.`}
          >
            <div className="session-roster-sheet">
              <ParticipantList
                participants={snapshot.roster}
                me={user.id}
                stoppedVersion={stoppedVersion}
              />
              <Button
                onClick={() => void toggleReady()}
                variant={me?.ready ? 'secondary' : 'primary'}
                disabled={!controlsEnabled}
              >
                {me?.ready ? '준비 취소' : '준비 완료'}
              </Button>
            </div>
          </Modal>
        </>
      ) : null}
    </div>
  );
}
