import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type * as FeelMyRythmUi from '@feelmyrythm/ui';
import { expandTimeline, type TempoMap } from '@feelmyrythm/core';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { ApiError } from '../lib/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomClient, RoomSnapshot } from '../lib/roomClient';
import type { MetronomeController, useMetronome } from '../lib/useMetronome';
import type { ScoresPageProps } from './ScoresPage';

const authState = vi.hoisted(() => ({
  user: {
    id: 'user-1',
    email: 'player@example.test',
    displayName: 'Player',
  } as { id: string; email: string; displayName: string } | null,
  tokens: {
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    tokenType: 'bearer',
  } as { accessToken: string; refreshToken: string; tokenType: string } | null,
  client: {
    get: vi.fn<(path: string) => Promise<unknown>>(() => new Promise(() => undefined)),
    post: vi.fn(),
    refreshAccessToken: vi.fn(),
  },
}));
const metronome = vi.hoisted(() => ({
  playing: false,
  playbackError: '',
  position: {
    measureNumber: 1,
    pass: 1,
    beatIndex: 0,
    beatCount: 4,
    sectionId: 'section-1',
    isCountIn: false,
  },
  frameSource: vi.fn(() => ({ beatIndex: 0, beatCount: 4, progress: 0, accent: 2 })),
  prepareAudio: vi.fn<() => Promise<void>>(),
  start: vi.fn(),
  startSynchronized: vi.fn<MetronomeController['startSynchronized']>(),
  stop: vi.fn(),
  setVolume: vi.fn(),
}));
const metronomeHook = vi.hoisted(() =>
  vi.fn<(...args: Parameters<typeof useMetronome>) => typeof metronome>(),
);
const scoreBoundary = vi.hoisted(() => vi.fn<(props: ScoresPageProps) => void>());
const notify = vi.hoisted(() => vi.fn());
const roomState = vi.hoisted(() => ({
  snapshot: undefined as RoomSnapshot | undefined,
  listener: undefined as ((snapshot: RoomSnapshot) => void) | undefined,
}));
const roomClient = vi.hoisted(() => ({
  subscribe: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  updateToken: vi.fn(),
  updateOutput: vi.fn(),
  get clockOffsetMs() {
    return roomState.snapshot?.offsetMs;
  },
  lastCommandId: 'command-1',
  start: vi.fn(),
  stop: vi.fn(),
  setReady: vi.fn(),
}));
const createRoomClient = vi.hoisted(() =>
  vi.fn<(...args: ConstructorParameters<typeof RoomClient>) => typeof roomClient>(function () {
    return roomClient;
  }),
);
const workspaceState = vi.hoisted(() => ({
  data: { groups: [], failures: [] } as { groups: unknown[]; failures: unknown[] },
  loading: false,
  error: undefined as Error | undefined,
  reload: vi.fn(),
}));

vi.mock('../lib/auth', () => ({ useAuth: () => authState }));
vi.mock('../lib/useAsync', () => ({
  useAsync: () => workspaceState,
}));
vi.mock('../lib/useMetronome', () => ({ useMetronome: metronomeHook }));
vi.mock('../lib/roomClient', () => ({ RoomClient: createRoomClient }));
vi.mock('./ScoresPage', () => ({
  ScoresPage: (props: ScoresPageProps) => {
    scoreBoundary(props);
    return (
      <div aria-label="세션 악보">고정 악보 r{props.synchronizedPlayback?.tempoMap.revision}</div>
    );
  },
}));
vi.mock('@feelmyrythm/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof FeelMyRythmUi>();
  return {
    ...actual,
    useToast: () => ({ notify }),
    BeatVisualizer: ({ label }: { label: string }) => <div role="img" aria-label={label} />,
  };
});

import {
  describeRoomConnection,
  hasDetectedBluetooth,
  readBluetoothDetectionStatus,
  SessionMobileControls,
  SessionPage,
  shouldStopRoomAfterLocalEnd,
} from './SessionPage';

const fixedTempoMap: TempoMap = {
  id: 'room-map',
  repertoireItemId: 'repertoire-1',
  revision: 2,
  totalMeasures: 4,
  sections: [
    {
      id: 'section-1',
      startMeasure: 1,
      endMeasure: 4,
      timeSignature: { num: 3, denom: 4 },
      bpm: 150,
      beatUnit: 'quarter',
    },
  ],
  jumps: [],
  countIn: { measures: 1, useSectionMeter: true },
};

function joinedSnapshot(role: 'leader' | 'member' = 'leader'): RoomSnapshot {
  return {
    transport: {
      roomId: 'room-1',
      repertoireId: fixedTempoMap.repertoireItemId,
      revision: fixedTempoMap.revision,
      status: 'stopped',
      countIn: false,
    },
    roster: [
      {
        userId: 'user-1',
        displayName: 'Player',
        role,
        ready: false,
        calibrated: true,
        bluetooth: false,
      },
      {
        userId: 'user-2',
        displayName: 'Partner',
        role: 'member',
        ready: true,
        calibrated: true,
        bluetooth: false,
      },
    ],
    connectionState: 'joined',
    connected: true,
    reconnecting: false,
    offsetMs: 12,
    rttMs: 20,
    error: undefined,
  };
}

function storedValues(values: Map<string, string>) {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
    clear: () => values.clear(),
  });
}

function songGroup(name: string) {
  return {
    name,
    myRole: 'leader',
    projects: [
      {
        name: 'Project ' + name,
        repertoire: [{ id: 'song-' + name, title: 'Suite', currentTempoMapRevision: 4 }],
      },
    ],
  };
}

function lobby(path = '/session') {
  return (
    <MemoryRouter initialEntries={[path]}>
      <RouteLocation />
      <Link to="/session">세션 목록으로</Link>
      <Link to="/session/other">다른 방으로</Link>
      <Routes>
        <Route path="session/:roomId?" element={<SessionPage />} />
        <Route path="dashboard" element={<div />} />
      </Routes>
    </MemoryRouter>
  );
}

function RouteLocation() {
  const location = useLocation();
  return <output aria-label="현재 경로">{location.pathname}</output>;
}

const firstPosition = { ...metronome.position };
async function renderJoinedSession(
  snapshot = joinedSnapshot(),
  map = fixedTempoMap,
  leadTimeMs = 3000,
) {
  roomState.snapshot = snapshot;
  authState.client.get.mockImplementation(async (path) => {
    if (path === '/rooms/room-1') {
      return {
        roomId: 'room-1',
        repertoireId: fixedTempoMap.repertoireItemId,
        tempoMapRevision: fixedTempoMap.revision,
        leaderId: 'user-1',
        expiresAt: '2026-09-29T00:00:00.000Z',
        leadTimeMs,
      };
    }
    if (path === '/repertoire/repertoire-1/tempomap/revisions/2') {
      return { revision: fixedTempoMap.revision, data: map };
    }
    throw new Error(`Unexpected request ${path}`);
  });
  const view = render(
    <MemoryRouter initialEntries={['/session/room-1']}>
      <RouteLocation />
      <Routes>
        <Route path="session/:roomId" element={<SessionPage />} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByText('방 연결됨');
  return view;
}

describe('session device status', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
    });
    authState.user = {
      id: 'user-1',
      email: 'player@example.test',
      displayName: 'Player',
    };
    authState.tokens = {
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenType: 'bearer',
    };
    authState.client.get.mockReset().mockImplementation(() => new Promise(() => undefined));
    authState.client.post.mockReset();
    metronome.playing = false;
    metronome.playbackError = '';
    metronome.position = { ...firstPosition };
    metronome.prepareAudio.mockReset().mockResolvedValue(undefined);
    metronome.startSynchronized.mockReset().mockResolvedValue(undefined);
    metronome.stop.mockReset();
    metronomeHook.mockReset().mockReturnValue(metronome);
    scoreBoundary.mockReset();
    notify.mockReset();
    roomState.snapshot = undefined;
    roomState.listener = undefined;
    createRoomClient.mockClear();
    roomClient.connect.mockReset();
    roomClient.disconnect.mockReset();
    roomClient.updateOutput.mockReset();
    roomClient.updateToken.mockReset();
    metronome.setVolume.mockReset();
    roomClient.start.mockReset().mockReturnValue(true);
    roomClient.stop.mockReset().mockReturnValue(true);
    roomClient.setReady.mockReset().mockReturnValue(true);
    roomClient.subscribe
      .mockReset()
      .mockImplementation((listener: (snapshot: RoomSnapshot) => void) => {
        roomState.listener = listener;
        if (roomState.snapshot) listener(roomState.snapshot);
        return vi.fn();
      });
    workspaceState.data = { groups: [], failures: [] };
    workspaceState.loading = false;
    workspaceState.error = undefined;
    workspaceState.reload.mockReset();
  });

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(navigator, 'clipboard');
    vi.unstubAllGlobals();
  });

  it('prioritizes an unconfirmed native stop over room receipts and local stop confirmation', async () => {
    const snapshot = joinedSnapshot();
    snapshot.transport = { ...snapshot.transport!, version: 8 };
    const warning = '이 기기의 소리 정지를 확인할 수 없습니다.';
    metronome.playbackError = warning;
    await renderJoinedSession(snapshot);
    expect(screen.getByText(warning)).toHaveAttribute('role', 'alert');
    expect(screen.queryByText(/정지 신호 수신 확인/)).toBeNull();
    act(() =>
      roomState.listener?.({
        ...snapshot,
        connected: false,
        connectionState: 'closed',
        error: '방 연결이 종료되었습니다.',
      }),
    );
    expect(screen.getAllByText(warning)).toHaveLength(1);
    expect(screen.queryByText(/로컬 재생도 안전하게 중지/)).toBeNull();
    expect(roomClient.stop).not.toHaveBeenCalled();
  });

  it('shows a per-sample path interval and waits for new measurements after reconnect', async () => {
    const snapshot = joinedSnapshot();
    snapshot.rttMs = Number.POSITIVE_INFINITY;
    await renderJoinedSession(snapshot);
    fireEvent.click(screen.getByText(/^연결 정보/));
    expect(screen.getByText(/왕복 측정을 기다리는 중/)).toBeVisible();
    expect(screen.queryByText(/중간 추정값 기준/)).toBeNull();
    act(() => roomState.listener?.({ ...snapshot, rttMs: 173.01 }));
    expect(screen.getByText(/최근 채택한 왕복 시간/)).toHaveTextContent('173.0 ms');
    expect(screen.getByText(/중간 추정값 기준/)).toHaveTextContent('±86.6 ms');
    expect(screen.getByText(/오디오 출력 지연도/)).toBeVisible();
    act(() =>
      roomState.listener?.({ ...snapshot, rttMs: 173.01, connectionState: 'reconnecting' }),
    );
    expect(screen.getByText(/왕복 측정을 기다리는 중/)).toBeVisible();
    expect(screen.queryByText(/중간 추정값 기준/)).toBeNull();
  });

  it('surfaces the latest slow reply separately from the accepted clock sample', async () => {
    const snapshot = joinedSnapshot();
    await renderJoinedSession(snapshot);
    const clockUpdatedAtMs = new Date(2026, 0, 1, 11, 30, 12).getTime();
    act(() => roomState.listener?.({ ...snapshot, deferredRttMs: 187.2, clockUpdatedAtMs }));
    expect(screen.getByText('방 연결됨')).toBeVisible();
    expect(screen.getByText('응답 지연')).toBeVisible();
    expect(screen.getByText(/^연결 정보/)).toHaveTextContent('왕복 187.2 ms');
    fireEvent.click(screen.getByText(/^연결 정보/));
    expect(screen.getByText(/시계 보정에 사용하지 않았습니다/)).toHaveTextContent('187.2 ms');
    expect(screen.getByText(/최근 채택한 왕복 시간/)).toHaveTextContent(
      '20.0 ms · 마지막 시계 갱신 11:30:12',
    );
    expect(screen.getByText(/다시 측정하고 있습니다/)).toBeVisible();
    expect(screen.getByText(/중간 추정값 기준/)).toHaveTextContent('±10.0 ms');
    act(() => roomState.listener?.({ ...snapshot, rttMs: 22 }));
    expect(screen.queryByText('응답 지연')).toBeNull();
    expect(screen.getByText(/^연결 정보/)).toHaveTextContent('왕복 22.0 ms');
    expect(screen.queryByText(/시계 보정에 사용하지 않았습니다/)).toBeNull();
    expect(screen.getByText(/최근 채택한 왕복 시간/)).toHaveTextContent('22.0 ms');
  });

  it('refreshes wireless and calibration status on an output route change without replacing the session', async () => {
    const fakeMedia = new EventTarget();
    const values = new Map([
      ['fmr.outputInstallation.v1', 'install'],
      [
        'fmr.activeCalibration.v2."user-1"',
        JSON.stringify({ offsetMs: 0, outputLabel: 'USB', installation: 'install', route: null }),
      ],
      ['fmr.bluetoothManualWireless', 'true'],
    ]);
    vi.stubGlobal('navigator', { mediaDevices: fakeMedia });
    storedValues(values);
    await renderJoinedSession();
    expect(createRoomClient).toHaveBeenCalledWith(
      'room-1',
      'access-1',
      expect.objectContaining({ locallyCalibrated: true, bluetooth: true }),
      expect.anything(),
    );
    expect(screen.getByText(/이 기기에 보정값 0ms 적용/)).toBeInTheDocument();
    expect(screen.getByText(/무선 오디오 사용을 직접/)).toBeInTheDocument();
    act(() => {
      fakeMedia.dispatchEvent(new Event('devicechange'));
    });
    expect(roomClient.updateOutput).toHaveBeenCalledWith(
      expect.objectContaining({ locallyCalibrated: false, bluetooth: false }),
    );
    expect(screen.getByText(/무선 오디오 상태가 확인되지/)).toBeInTheDocument();
    expect(createRoomClient).toHaveBeenCalledOnce();
  });

  it('reports a detected Bluetooth output to the room client', () => {
    expect(hasDetectedBluetooth({ getItem: () => 'true' })).toBe(true);
    expect(hasDetectedBluetooth({ getItem: () => 'false' })).toBe(false);
    expect(hasDetectedBluetooth({ getItem: () => null })).toBe(false);
  });

  it('treats a missing or invalid detection status as unknown', () => {
    expect(readBluetoothDetectionStatus({ getItem: () => null })).toBe('unknown');
    expect(readBluetoothDetectionStatus({ getItem: () => 'invalid' })).toBe('unknown');
    expect(readBluetoothDetectionStatus({ getItem: () => 'detected' })).toBe('detected');
    expect(readBluetoothDetectionStatus({ getItem: () => 'not-detected' })).toBe('not-detected');
  });

  it('exposes distinct connection states for assistive status messaging', () => {
    expect(describeRoomConnection('idle')).toEqual({
      label: '연결 준비 중',
      tone: 'neutral',
    });
    expect(describeRoomConnection('connecting').label).toBe('세션 인증 중');
    expect(describeRoomConnection('authenticating').label).toBe('인증 갱신 중');
    expect(describeRoomConnection('joined')).toEqual({ label: '방 연결됨', tone: 'success' });
    expect(describeRoomConnection('reconnecting').label).toBe('재연결 중');
    expect(describeRoomConnection('offline')).toEqual({ label: '오프라인', tone: 'danger' });
    expect(describeRoomConnection('closed')).toEqual({ label: '연결 종료됨', tone: 'danger' });
  });

  it('stops local playback when authentication is lost without unmounting the route', () => {
    const view = () => (
      <MemoryRouter initialEntries={['/session/room-1']}>
        <Routes>
          <Route path="session/:roomId" element={<SessionPage />} />
        </Routes>
      </MemoryRouter>
    );
    const { rerender } = render(view());
    expect(metronome.stop).not.toHaveBeenCalled();

    authState.user = null;
    authState.tokens = null;
    rerender(view());
    expect(metronome.stop).toHaveBeenCalledOnce();
  });

  it('handles a missing token and a user switch while a previous room is still loading', async () => {
    const original = authState.tokens;
    let release: (() => void) | undefined;
    authState.client.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({ roomId: 'room-1', repertoireId: 'old-piece', tempoMapRevision: 9 });
        }),
    );
    const view = render(lobby('/session/room-1'));
    expect(await screen.findByText(/고정된 템포맵 revision을 불러오는 중/)).toBeInTheDocument();
    authState.tokens = null;
    view.rerender(lobby('/session/room-1'));
    expect(screen.getByRole('button', { name: '로그인' })).toBeEnabled();
    authState.tokens = original;
    view.rerender(lobby('/session/room-1'));
    authState.user = null;
    authState.tokens = null;
    view.rerender(lobby('/session/room-1'));
    authState.user = { id: 'new-user', displayName: 'New', email: 'new@example.test' };
    authState.tokens = { accessToken: 'new-token', refreshToken: 'renewed', tokenType: 'bearer' };
    authState.client.get
      .mockResolvedValueOnce({
        roomId: 'room-1',
        repertoireId: 'repertoire-1',
        tempoMapRevision: 2,
      })
      .mockResolvedValueOnce({ revision: 2, data: fixedTempoMap });
    roomState.snapshot = joinedSnapshot();
    view.rerender(lobby('/session/room-1'));
    await screen.findByText('방 연결됨');
    await act(async () => {
      release?.();
    });
    expect(authState.client.get).not.toHaveBeenCalledWith(
      '/repertoire/old-piece/tempomap/revisions/9',
    );
    expect(createRoomClient).toHaveBeenCalledOnce();
    expect(createRoomClient).toHaveBeenCalledWith(
      'room-1',
      'new-token',
      expect.anything(),
      expect.anything(),
    );
    expect(metronome.startSynchronized).not.toHaveBeenCalled();
  });

  it('distinguishes a refused renewal from network and temporary API errors for a socket', async () => {
    await renderJoinedSession();
    const renew = createRoomClient.mock.lastCall?.[3]?.onUnauthorized;
    if (!renew) throw new Error('Missing session renewal handler');
    const offline = new TypeError('offline');
    const unavailable = new ApiError(503, {});
    authState.client.refreshAccessToken
      .mockReset()
      .mockRejectedValueOnce(offline)
      .mockRejectedValueOnce(unavailable)
      .mockResolvedValueOnce({ accessToken: 'new' })
      .mockRejectedValueOnce(new ApiError(401, {}));
    await expect(renew('old')).rejects.toBe(offline);
    await expect(renew('old')).rejects.toBe(unavailable);
    await expect(renew('old')).resolves.toBe('new');
    await expect(renew('new')).resolves.toBeNull();
    expect(authState.client.refreshAccessToken.mock.calls).toEqual([
      ['old'],
      ['old'],
      ['old'],
      ['new'],
    ]);
    expect(createRoomClient).toHaveBeenCalledOnce();
  });

  it.each(['room', 'piece', 'revision', 'map piece', 'map revision'] as const)(
    'requires matching %s before connecting and accepts a corrected pinned response',
    async (mismatch) => {
      const room = { roomId: 'room-1', repertoireId: 'repertoire-1', tempoMapRevision: 2 };
      const song = { repertoireId: 'repertoire-1', revision: 2, data: fixedTempoMap };
      const first = {
        ...song,
        ...(mismatch === 'piece' ? { repertoireId: 'other' } : {}),
        ...(mismatch === 'revision' ? { revision: 3 } : {}),
        data: {
          ...fixedTempoMap,
          ...(mismatch === 'map piece' ? { repertoireItemId: 'other' } : {}),
          ...(mismatch === 'map revision' ? { revision: 3 } : {}),
        },
      };
      authState.client.get.mockResolvedValueOnce(
        mismatch === 'room' ? { ...room, roomId: 'other' } : room,
      );
      if (mismatch !== 'room') authState.client.get.mockResolvedValueOnce(first);
      authState.client.get.mockResolvedValueOnce(room).mockResolvedValueOnce(song);
      roomState.snapshot = joinedSnapshot();
      render(lobby('/session/room-1'));
      await waitFor(() =>
        expect(screen.queryByText(/고정된 템포맵 revision을 불러오는 중/)).toBeNull(),
      );
      expect(roomClient.connect).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent(/다릅니다|일치하지 않습니다/);
      expect(screen.queryByText(/BPM/)).toBeNull();
      expect(screen.getByRole('button', { name: '초대 링크' })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
      await screen.findByText('방 연결됨');
      expect(roomClient.connect).toHaveBeenCalledOnce();
      expect(createRoomClient.mock.lastCall?.[3]?.expected).toEqual({
        repertoireId: 'repertoire-1',
        revision: 2,
      });
      expect(metronome.startSynchronized).not.toHaveBeenCalled();
    },
  );

  it('discards the cancelled settings and accepts only a real nested pass for a new run', async () => {
    const map: TempoMap = {
      ...fixedTempoMap,
      totalMeasures: 6,
      sections: [{ ...fixedTempoMap.sections[0]!, endMeasure: 6 }],
      jumps: [
        { type: 'repeat', startMeasure: 1, endMeasure: 6, times: 2 },
        { type: 'repeat', startMeasure: 2, endMeasure: 3, times: 2 },
      ],
    };
    await renderJoinedSession(joinedSnapshot(), map);
    const settings = () => fireEvent.click(screen.getByRole('button', { name: '재생 설정' }));
    const measure = () => screen.getByLabelText('시작 마디');
    const pass = () => screen.getByLabelText('반복 차수');
    const submit = () => screen.getByRole('button', { name: '설정 완료' });
    settings();
    fireEvent.change(measure(), { target: { value: '2' } });
    for (const value of ['', '0', '1.5', '5']) {
      fireEvent.change(pass(), { target: { value } });
      expect(submit()).toBeDisabled();
    }
    fireEvent.change(pass(), { target: { value: '4' } });
    expect(submit()).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(roomClient.start).not.toHaveBeenCalled();
    settings();
    expect(measure()).toHaveValue(1);
    expect(pass()).toHaveValue(1);
    fireEvent.change(measure(), { target: { value: '2' } });
    fireEvent.change(pass(), { target: { value: '4' } });
    fireEvent.click(submit());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '3초 뒤 시작' }));
    });
    expect(roomClient.start).toHaveBeenCalledExactlyOnceWith({ measure: 2, pass: 4 }, true);
  });

  it('keeps local playback running when an authenticated token rotates', () => {
    const view = () => (
      <MemoryRouter initialEntries={['/session/room-1']}>
        <Routes>
          <Route path="session/:roomId" element={<SessionPage />} />
        </Routes>
      </MemoryRouter>
    );
    const { rerender } = render(view());

    authState.tokens = {
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
      tokenType: 'bearer',
    };
    rerender(view());

    expect(metronome.stop).not.toHaveBeenCalled();
  });

  it('distinguishes loading, missing groups, members and leaders without playable maps', () => {
    workspaceState.loading = true;
    const view = render(lobby());
    expect(screen.queryByText(/레퍼토리가 없습니다/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '세션 열기' })).toBeDisabled();
    workspaceState.loading = false;
    view.rerender(lobby());
    expect(screen.getByRole('button', { name: '그룹 관리 열기' })).toBeEnabled();
    workspaceState.data = { groups: [{ myRole: 'member', projects: [] }], failures: [] };
    view.rerender(lobby());
    fireEvent.click(screen.getByRole('button', { name: '초대 링크 입력하기' }));
    expect(screen.getByRole('textbox', { name: '방 코드' })).toHaveFocus();
    workspaceState.data = { groups: [{ myRole: 'leader', projects: [] }], failures: [] };
    view.rerender(lobby());
    fireEvent.click(screen.getByRole('button', { name: '곡 관리 열기' }));
    expect(screen.getByLabelText('현재 경로')).toHaveTextContent('/dashboard');
  });

  it.each(['aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaa1', 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaa2'])(
    'distinguishes otherwise identical songs and opens the chosen revision for %s',
    async (repertoireId) => {
      const song = {
        title: 'Suite',
        composer: 'Schumann',
        scoreCount: 2,
        openTodoCount: 1,
        currentTempoMapRevision: 4,
      };
      const choices = [
        { ...song, id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaa1' },
        { ...song, id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaa2' },
        { ...song, id: 'aaaaaaaa-bbbb-4aaa-aaaa-aaaaaaaaaaa1' },
        { ...song, id: 'bbbbbbbb-aaaa-4aaa-aaaa-aaaaaaaaaaa1' },
        { ...song, id: 'composer-unique', composer: 'Schubert' },
        { ...song, id: 'count-unique', scoreCount: 1 },
        { ...song, id: 'another-revision', currentTempoMapRevision: 5 },
      ];
      const groups = (repertoire: typeof choices) => [
        { ...songGroup('a'), projects: [{ name: 'Project a', repertoire }] },
      ];
      workspaceState.data = { groups: groups(choices), failures: [] };
      const view = render(lobby());
      const menu = screen.getByRole('combobox');
      const labels = screen.getAllByRole('option').map((option) => option.textContent);
      expect(new Set(labels).size).toBe(choices.length);
      expect(labels[2]).toMatch(/^곡 ID aaaaaaaa-b · /);
      expect(labels[3]).toMatch(/^곡 ID bbbbbbbb · /);
      expect(labels[4]).toContain('Schubert');
      expect(labels[4]).not.toContain('composer-unique');
      expect(labels[5]).toContain('악보 1 · 할 일 1');
      expect(labels[5]).not.toContain('count-unique');
      expect(labels[6]).toBe('a · Project a · Suite · rev.5');
      fireEvent.change(menu, { target: { value: repertoireId } });
      workspaceState.data = { groups: groups([...choices].reverse()), failures: [] };
      view.rerender(lobby());
      expect(menu).toHaveValue(repertoireId);
      expect(menu).toHaveAccessibleDescription(new RegExp(repertoireId));
      expect(screen.getByText(/^선택한 곡/)).toHaveTextContent('Suite · rev.4');
      const room = {
        roomId: 'room-1',
        repertoireId,
        tempoMapRevision: 4,
        groupName: 'a',
        projectName: 'Project a',
        repertoireTitle: 'Suite',
      };
      authState.client.post.mockResolvedValueOnce(room);
      authState.client.get.mockResolvedValueOnce(room).mockResolvedValueOnce({
        repertoireId,
        revision: 4,
        data: { ...fixedTempoMap, revision: 4, repertoireItemId: repertoireId },
      });
      const snapshot = joinedSnapshot();
      roomState.snapshot = {
        ...snapshot,
        transport: { ...snapshot.transport!, repertoireId, revision: 4 },
      };
      fireEvent.click(screen.getByRole('button', { name: '세션 열기' }));
      await screen.findByText('방 연결됨');
      expect(authState.client.post).toHaveBeenCalledWith('/rooms', {
        repertoireId,
        tempoMapRevision: 4,
        requestId: expect.any(String),
      });
      expect(authState.client.get.mock.calls[1]?.[0]).toBe(
        '/repertoire/' + repertoireId + '/tempomap/revisions/4',
      );
      fireEvent.click(screen.getByText(/^연결 정보/));
      expect(screen.getByText('곡 ID ' + repertoireId)).toBeVisible();
      expect(screen.getByText('고정 템포맵 revision 4')).toBeVisible();
    },
  );

  it('requires a fresh choice when the selected revision has been replaced during a reload', () => {
    const group = songGroup('b');
    workspaceState.data = { groups: [songGroup('a'), group], failures: [] };
    const view = render(lobby());
    const menu = screen.getByRole('combobox');
    fireEvent.change(menu, { target: { value: 'song-b' } });
    const next = songGroup('b');
    next.projects[0]!.repertoire[0]!.currentTempoMapRevision = 5;
    workspaceState.data = { groups: [next, songGroup('a')], failures: [] };
    view.rerender(lobby());
    expect(menu).toHaveValue('');
    const create = screen.getByRole('button', { name: '세션 열기' });
    expect(create).toBeDisabled();
    fireEvent.click(create);
    expect(authState.client.post).not.toHaveBeenCalled();
    fireEvent.change(menu, { target: { value: 'song-b' } });
    expect(menu).toHaveValue('song-b');
    expect(create).toBeEnabled();
  });

  it('does not replace a missing selection with a different piece during or after a refresh', () => {
    workspaceState.data = { groups: [songGroup('a'), songGroup('b')], failures: [] };
    const view = render(lobby());
    const menu = screen.getByRole('combobox');
    expect(
      screen.getByRole('option', { name: 'a · Project a · Suite · rev.4' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'b · Project b · Suite · rev.4' }),
    ).toBeInTheDocument();
    fireEvent.change(menu, { target: { value: 'song-b' } });
    workspaceState.loading = true;
    view.rerender(lobby());
    const create = screen.getByRole('button', { name: '세션 열기' });
    expect(create).toBeDisabled();
    workspaceState.loading = false;
    workspaceState.error = new Error('connection failed');
    workspaceState.data = { groups: [], failures: [] };
    view.rerender(lobby());
    expect(create).toBeDisabled();
    workspaceState.error = undefined;
    workspaceState.data = { groups: [songGroup('a')], failures: [] };
    view.rerender(lobby());
    expect(menu).toHaveValue('');
    expect(create).toBeDisabled();
    fireEvent.click(create);
    expect(authState.client.post).not.toHaveBeenCalled();
  });

  it('pins the selected piece and revision, reuses its request after a lost reply and discards a late arrival', async () => {
    workspaceState.data = { groups: [songGroup('a'), songGroup('b')], failures: [] };
    let finish: (() => void) | undefined;
    authState.client.post.mockRejectedValueOnce(new TypeError('lost')).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ roomId: 'late', repertoireId: 'song-b', tempoMapRevision: 4 });
        }),
    );
    render(lobby());
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'song-b' } });
    const create = screen.getByRole('button', { name: '세션 열기' });
    await act(async () => {
      fireEvent.click(create);
    });
    fireEvent.click(create);
    const calls = authState.client.post.mock.calls;
    expect(calls[0]).toEqual([
      '/rooms',
      { repertoireId: 'song-b', tempoMapRevision: 4, requestId: expect.any(String) },
    ]);
    expect(calls[1]).toEqual(calls[0]);
    fireEvent.click(screen.getByText('다른 방으로'));
    await act(async () => {
      finish?.();
    });
    expect(screen.getByLabelText('현재 경로')).toHaveTextContent('/session/other');
  });

  it('accepts a complete code or an invitation from this app and keeps a malformed link on the entry form', () => {
    const id = '18e628ec-cc12-4c53-85ed-bad31192a772';
    render(lobby());
    const entry = screen.getByRole('textbox', { name: '방 코드' });
    const submit = screen.getByRole('button', { name: '참가' });
    expect(submit).toBeDisabled();
    fireEvent.change(entry, {
      target: { value: ' https://elsewhere.test/feelmyrythm/session/' + id },
    });
    fireEvent.keyDown(entry, { key: 'Enter' });
    expect(submit).toBeDisabled();
    expect(screen.getByRole('alert')).toBeVisible();
    fireEvent.change(entry, { target: { value: ' ' + id.toUpperCase() + ' ' } });
    expect(submit).toBeEnabled();
    fireEvent.change(entry, {
      target: { value: ' ' + window.location.origin + '/feelmyrythm/session/' + id + ' ' },
    });
    fireEvent.keyDown(entry, { key: 'Enter' });
    expect(screen.getByLabelText('현재 경로')).toHaveTextContent('/session/' + id);
  });

  it.each([
    ['room', 403, '그룹 초대와 로그인 계정', '다른 방 참가'],
    ['room', 404, '새 초대 링크', '다른 방 참가'],
    ['map', 404, '고정한 템포맵 버전', '다른 방 참가'],
    ['map', 503, '잠시 후', '다시 시도'],
  ] as const)(
    'keeps invitations and preview disabled on %s failure %i',
    async (phase, status, description, action) => {
      if (phase === 'map')
        authState.client.get.mockResolvedValueOnce({
          roomId: 'room-1',
          repertoireId: 'repertoire-1',
          tempoMapRevision: 2,
        });
      authState.client.get.mockRejectedValueOnce(new ApiError(status, {}));
      render(lobby('/session/room-1'));
      const invite = screen.getByRole('button', { name: '초대 링크' });
      expect(invite).toBeDisabled();
      expect(await screen.findByRole('alert')).toHaveTextContent(description);
      expect(screen.getByRole('button', { name: action })).toBeEnabled();
      expect(screen.queryByText(/BPM/)).not.toBeInTheDocument();
      expect(invite).toBeDisabled();
      expect(roomClient.connect).not.toHaveBeenCalled();
    },
  );

  it('shows labels for this room, and never reports a rejected copy in the next room', async () => {
    const oldName = '가'.repeat(160);
    const currentName = '나'.repeat(160);
    let rejectCopy: (() => void) | undefined;
    const writeText = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectCopy = () => reject(new Error('refused'));
        }),
    );
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    authState.client.get.mockImplementation(async (path) => {
      if (path.startsWith('/rooms/'))
        return {
          roomId: path.slice(7),
          repertoireId: 'repertoire-1',
          tempoMapRevision: 2,
          groupName: path.endsWith('room-1') ? oldName : currentName,
          projectName: 'Concert',
          repertoireTitle: 'Suite',
        };
      return { revision: 2, data: fixedTempoMap };
    });
    roomState.snapshot = joinedSnapshot();
    render(lobby('/session/room-1'));
    await screen.findByText('방 연결됨');
    expect(screen.getByText(oldName + ' · Concert · Suite')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '악보 보기' }));
    expect(screen.getByLabelText('세션 악보')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '초대 링크' }));
    fireEvent.click(screen.getByText('다른 방으로'));
    await screen.findByText(currentName + ' · Concert · Suite');
    expect(screen.queryByLabelText('세션 악보')).toBeNull();
    expect(screen.getByRole('button', { name: '악보 보기' })).toBeEnabled();
    await act(async () => {
      rejectCopy?.();
    });
    expect(screen.queryByText(oldName + ' · Concert · Suite')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '초대 링크' })).not.toBeInTheDocument();
    expect(notify).not.toHaveBeenCalled();
    expect(roomClient.disconnect).toHaveBeenCalledOnce();
    expect(metronome.startSynchronized).not.toHaveBeenCalled();
  });

  it('clears the first invitation and stage during a failed second room load through the lobby', async () => {
    let failLoad!: (reason: Error) => void;
    let rejectCopy!: (reason: Error) => void;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: () =>
          new Promise<void>((_, reject) => {
            rejectCopy = reject;
          }),
      },
    });
    const firstRoom = {
      roomId: 'room-1',
      repertoireId: fixedTempoMap.repertoireItemId,
      tempoMapRevision: 2,
    };
    const other = { roomId: 'other', repertoireId: 'new-song', tempoMapRevision: 3 };
    const changed = {
      ...fixedTempoMap,
      repertoireItemId: 'new-song',
      revision: 3,
      sections: [{ ...fixedTempoMap.sections[0]!, bpm: 88, timeSignature: { num: 2, denom: 4 } }],
    };
    authState.client.get
      .mockResolvedValueOnce(firstRoom)
      .mockResolvedValueOnce({ revision: 2, data: fixedTempoMap })
      .mockResolvedValueOnce(other)
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            failLoad = reject;
          }),
      )
      .mockResolvedValueOnce(other)
      .mockResolvedValueOnce({ revision: 3, data: changed });
    roomState.snapshot = joinedSnapshot();
    render(lobby('/session/room-1'));
    await screen.findByText('방 연결됨');
    expect(screen.getByText(/150 BPM · 3\/4/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '초대 링크' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '준비 완료' }));
    });
    expect(roomClient.setReady).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByText('세션 목록으로'));
    expect(screen.getByRole('heading', { name: '새 세션 열기' })).toBeVisible();
    expect(roomClient.disconnect).toHaveBeenCalledOnce();
    const member = joinedSnapshot('member');
    roomState.snapshot = {
      ...member,
      transport: { ...member.transport!, roomId: 'other', repertoireId: 'new-song', revision: 3 },
    };
    fireEvent.click(screen.getByText('다른 방으로'));
    await waitFor(() =>
      expect(authState.client.get).toHaveBeenCalledWith(
        '/repertoire/new-song/tempomap/revisions/3',
      ),
    );
    expect(screen.queryByText(/BPM/)).toBeNull();
    expect(screen.getByRole('button', { name: '초대 링크' })).toBeDisabled();
    await act(async () => {
      rejectCopy(new Error('old request'));
      failLoad(new ApiError(503, {}));
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('잠시 후');
    expect(screen.queryByRole('textbox', { name: '초대 링크' })).toBeNull();
    expect(screen.queryByText(/BPM/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await screen.findByText('방 연결됨');
    expect(screen.getByText(/88 BPM · 2\/4/)).toBeVisible();
    expect(screen.getByRole('button', { name: '준비 완료' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: '재생 설정' })).toBeNull();
    expect(roomClient.setReady).toHaveBeenCalledTimes(1);
    expect(metronome.startSynchronized).not.toHaveBeenCalled();
  });

  it('shows a selectable invitation URL when clipboard permission is denied', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('permission denied'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    await renderJoinedSession();

    fireEvent.click(screen.getByRole('button', { name: '초대 링크' }));

    const fallback = await screen.findByRole('alert');
    expect(fallback).toHaveTextContent('초대 링크를 직접 복사해 주세요.');
    expect(screen.getByRole('textbox', { name: '초대 링크' })).toHaveValue(
      `${window.location.origin}/feelmyrythm/session/room-1`,
    );
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledOnce();
    });
  });

  it('requests one server stop only for a leader local-playing to ended transition', () => {
    const base = {
      canControl: true,
      connectionState: 'joined' as const,
      transportStatus: 'playing' as const,
    };
    expect(shouldStopRoomAfterLocalEnd({ ...base, wasPlaying: true, playing: false })).toBe(true);
    expect(shouldStopRoomAfterLocalEnd({ ...base, wasPlaying: false, playing: false })).toBe(false);
    expect(
      shouldStopRoomAfterLocalEnd({
        ...base,
        transportStatus: 'stopped',
        wasPlaying: true,
        playing: false,
      }),
    ).toBe(false);
  });

  it('keeps roster, ready, and leader transport actions in the compact control group', () => {
    const onOpenRoster = vi.fn();
    const onToggleReady = vi.fn();
    const onStart = vi.fn();
    render(
      <SessionMobileControls
        participantCount={3}
        rosterOpen={false}
        ready={false}
        canControl
        controlsEnabled
        transportActive={false}
        onOpenRoster={onOpenRoster}
        onToggleReady={onToggleReady}
        onStart={onStart}
        onStop={vi.fn()}
      />,
    );

    const group = screen.getByRole('group', { name: '세션 빠른 조작' });
    const roster = screen.getByRole('button', { name: /참가자/ });
    expect(roster).toHaveAttribute('aria-haspopup', 'dialog');
    expect(roster).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(roster);
    fireEvent.click(screen.getByRole('button', { name: '준비' }));
    fireEvent.click(screen.getByRole('button', { name: '시작' }));

    expect(group.querySelectorAll('button')).toHaveLength(3);
    expect(onOpenRoster).toHaveBeenCalledOnce();
    expect(onToggleReady).toHaveBeenCalledOnce();
    expect(onStart).toHaveBeenCalledOnce();
  });

  it('keeps roster details available but gates ready and transport while reconnecting', () => {
    render(
      <SessionMobileControls
        participantCount={1}
        rosterOpen
        ready
        canControl
        controlsEnabled={false}
        transportActive
        onOpenRoster={vi.fn()}
        onToggleReady={vi.fn()}
        onStart={vi.fn()}
        onStop={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: /참가자/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: '준비 취소' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '정지' })).toBeDisabled();
  });

  it('does not expose leader transport to a member', () => {
    render(
      <SessionMobileControls
        participantCount={2}
        rosterOpen={false}
        ready={false}
        canControl={false}
        controlsEnabled
        transportActive={false}
        onOpenRoster={vi.fn()}
        onToggleReady={vi.fn()}
        onStart={vi.fn()}
        onStop={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: /참가자/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: '준비' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: '시작' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '정지' })).not.toBeInTheDocument();
  });

  it('keeps healthy session repertoire selectable while offering a partial-load retry', () => {
    workspaceState.data = {
      groups: [
        {
          id: 'group-1',
          name: 'Quartet',
          myRole: 'leader',
          memberCount: 0,
          members: [],
          projects: [
            {
              id: 'project-1',
              groupId: 'group-1',
              name: 'Concert',
              repertoire: [
                {
                  id: 'repertoire-1',
                  projectId: 'project-1',
                  title: 'Available suite',
                  currentTempoMapRevision: 4,
                },
              ],
            },
          ],
        },
      ],
      failures: [
        {
          section: 'repertoire',
          groupId: 'group-1',
          groupName: 'Quartet',
          projectId: 'project-2',
          projectName: 'Chamber',
          message: '503 Service Unavailable',
        },
      ],
    };

    render(
      <MemoryRouter initialEntries={['/session']}>
        <Routes>
          <Route path="session" element={<SessionPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(
      screen.getByRole('option', { name: 'Quartet · Concert · Available suite · rev.4' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        '작업 공간 일부를 불러오지 못했습니다. 표시된 레퍼토리는 그대로 사용할 수 있습니다.',
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '누락된 정보 다시 시도' }));
    expect(workspaceState.reload).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: '세션 열기' })).toBeEnabled();
  });

  it('opens and closes scores without leaving the room or replacing its fixed playback revision', async () => {
    await renderJoinedSession();
    expect(createRoomClient).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '악보 보기' }));

    expect(screen.getByLabelText('세션 악보')).toHaveTextContent('고정 악보 r2');
    expect(scoreBoundary).toHaveBeenLastCalledWith({
      repertoireItemId: 'repertoire-1',
      sessionActions: document.querySelector('.session-score-actions'),
      synchronizedPlayback: {
        tempoMap: fixedTempoMap,
        playing: false,
        position: metronome.position,
        frameSource: expect.any(Function),
      },
    });
    act(() => {
      window.dispatchEvent(
        new CustomEvent('fmr:tempomap-updated', {
          detail: {
            repertoireId: 'repertoire-1',
            revision: 3,
            data: { ...fixedTempoMap, revision: 3 },
          },
        }),
      );
    });
    expect(metronomeHook.mock.lastCall?.[0]).toEqual(fixedTempoMap);
    expect(screen.getByLabelText('세션 악보')).toHaveTextContent('고정 악보 r2');
    expect(authState.client.get.mock.calls.map(([path]) => path)).toEqual([
      '/rooms/room-1',
      '/repertoire/repertoire-1/tempomap/revisions/2',
    ]);

    fireEvent.click(screen.getByRole('button', { name: '박자 크게' }));
    expect(screen.getByLabelText('세션 악보')).not.toBeVisible();
    expect(screen.getByLabelText('현재 경로')).toHaveTextContent('/session/room-1');
    expect(createRoomClient).toHaveBeenCalledOnce();
    expect(roomClient.connect).toHaveBeenCalledOnce();
    expect(roomClient.disconnect).not.toHaveBeenCalled();
    expect(metronome.stop).not.toHaveBeenCalled();
  });

  it('shows each participant readiness and updates the total from the server roster', async () => {
    const snapshot = joinedSnapshot();
    await renderJoinedSession(snapshot);
    const partnerRow = screen.getByText('Partner').closest('.participant-row');
    const playerRow = screen.getByText('Player').closest('.participant-row');
    expect(partnerRow).not.toBeNull();
    expect(playerRow).not.toBeNull();
    expect(within(partnerRow as HTMLElement).getByText('준비 완료')).toBeInTheDocument();
    expect(within(playerRow as HTMLElement).getByText('준비 중')).toBeInTheDocument();
    expect(screen.getByText('준비 1/2명')).toBeInTheDocument();

    act(() => {
      roomState.listener?.({
        ...snapshot,
        roster: snapshot.roster.map((participant) => ({ ...participant, ready: true })),
      });
    });
    expect(within(playerRow as HTMLElement).getByText('준비 완료')).toBeInTheDocument();
    expect(screen.getByText('준비 2/2명')).toBeInTheDocument();
  });

  it.each(['준비 완료', '3초 뒤 시작'])(
    'prepares local audio before %s and blocks duplicate ready/start commands',
    async (action) => {
      let completePreparation: (() => void) | undefined;
      metronome.prepareAudio.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            completePreparation = resolve;
          }),
      );
      await renderJoinedSession();

      fireEvent.click(screen.getByRole('button', { name: action }));
      fireEvent.click(screen.getByRole('button', { name: '준비 완료' }));
      fireEvent.click(screen.getByRole('button', { name: '3초 뒤 시작' }));
      expect(metronome.prepareAudio).toHaveBeenCalledOnce();
      expect(roomClient.setReady).not.toHaveBeenCalled();
      expect(roomClient.start).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: '준비 완료' })).toBeDisabled();
      expect(screen.getByRole('button', { name: '3초 뒤 시작' })).toBeDisabled();

      await act(async () => {
        completePreparation?.();
      });
      if (action === '준비 완료') {
        expect(roomClient.setReady).toHaveBeenCalledExactlyOnceWith(true);
        expect(roomClient.start).not.toHaveBeenCalled();
      } else {
        expect(roomClient.start).toHaveBeenCalledExactlyOnceWith({ measure: 1, pass: 1 }, true);
        expect(roomClient.setReady).not.toHaveBeenCalled();
      }
      fireEvent.click(screen.getByRole('button', { name: action }));
      expect(metronome.prepareAudio).toHaveBeenCalledOnce();
    },
  );

  it('prepares audio on late join but waits for a measured clock before scheduling', async () => {
    const snapshot = joinedSnapshot('member');
    snapshot.offsetMs = Number.NaN;
    snapshot.rttMs = Number.POSITIVE_INFINITY;
    snapshot.transport = {
      ...snapshot.transport!,
      status: 'playing',
      anchor: { measure: 2, pass: 1 },
      serverStartTime: 500_000,
    };
    await renderJoinedSession(snapshot);
    fireEvent.click(screen.getByRole('button', { name: '소리 켜고 합류' }));
    await waitFor(() => expect(metronome.prepareAudio).toHaveBeenCalledOnce());
    expect(metronome.startSynchronized).not.toHaveBeenCalled();
    act(() => roomState.listener?.({ ...snapshot, offsetMs: 0, rttMs: 10 }));
    await waitFor(() =>
      expect(metronome.startSynchronized).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ serverOffsetMs: 0 }),
      ),
    );
  });

  it.each(['member', 'leader'] as const)(
    'cancels a superseded %s playback on reconnect before the clock is ready',
    async (role) => {
      const snapshot = joinedSnapshot(role);
      const original = {
        ...snapshot.transport!,
        status: 'playing' as const,
        anchor: { measure: 1, pass: 1 },
        serverStartTime: 500_000,
      };
      await renderJoinedSession({ ...snapshot, transport: original });
      fireEvent.click(screen.getByRole('button', { name: '소리 켜고 합류' }));
      await waitFor(() => expect(metronome.startSynchronized).toHaveBeenCalledOnce());
      metronome.playing = true;
      act(() => roomState.listener?.({ ...snapshot, transport: original }));
      metronome.stop.mockClear();

      const reconnect = { ...snapshot, offsetMs: Number.NaN, rttMs: Number.POSITIVE_INFINITY };
      act(() => roomState.listener?.({ ...reconnect, transport: null }));
      act(() => roomState.listener?.({ ...reconnect, transport: original }));
      expect(metronome.stop).not.toHaveBeenCalled();

      const replacement = {
        ...original,
        anchor: { measure: 3, pass: 1 },
        serverStartTime: 515_000,
      };
      act(() => roomState.listener?.({ ...reconnect, transport: replacement }));
      expect(metronome.stop).toHaveBeenCalledOnce();
      metronome.playing = false;
      act(() => roomState.listener?.({ ...reconnect, transport: replacement }));
      expect(metronome.stop).toHaveBeenCalledOnce();
      expect(metronome.startSynchronized).toHaveBeenCalledTimes(1);
      expect(roomClient.stop).not.toHaveBeenCalled();

      act(() => roomState.listener?.({ ...snapshot, transport: replacement }));
      await waitFor(() => expect(metronome.startSynchronized).toHaveBeenCalledTimes(2));
      expect(metronome.startSynchronized.mock.lastCall?.[0]).toMatchObject({
        measure: 3,
        serverStartTimeMs: 515_000,
      });
      expect(metronome.prepareAudio).toHaveBeenCalledOnce();

      // After the replacement actually plays, its normal end still belongs to this run.
      metronome.playing = true;
      act(() => roomState.listener?.({ ...snapshot, transport: replacement }));
      metronome.playing = false;
      act(() => roomState.listener?.({ ...snapshot, transport: replacement }));
      expect(roomClient.stop).toHaveBeenCalledTimes(role === 'leader' ? 1 : 0);
    },
  );

  it('retires a pending local start when the room has already stopped', async () => {
    const snapshot = joinedSnapshot();
    const playing = {
      ...snapshot.transport!,
      status: 'playing' as const,
      anchor: { measure: 1, pass: 1 },
      serverStartTime: 500_000,
    };
    let failStart: ((error: Error) => void) | undefined;
    metronome.startSynchronized.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          failStart = reject;
        }),
    );
    await renderJoinedSession({ ...snapshot, transport: playing });
    fireEvent.click(screen.getByRole('button', { name: '소리 켜고 합류' }));
    await waitFor(() => expect(metronome.startSynchronized).toHaveBeenCalledOnce());
    metronome.stop.mockClear();

    act(() => roomState.listener?.(snapshot));
    expect(metronome.stop).toHaveBeenCalledOnce();
    await act(async () => {
      failStart?.(new Error('Cancelled audio start'));
    });
    expect(notify).not.toHaveBeenCalled();
    expect(roomClient.stop).not.toHaveBeenCalled();
    act(() =>
      roomState.listener?.({
        ...snapshot,
        transport: { ...playing, serverStartTime: 515_000 },
      }),
    );
    await waitFor(() => expect(metronome.startSynchronized).toHaveBeenCalledTimes(2));
  });

  it.each(['member', 'leader'] as const)(
    'rejoins the existing transport after a local %s audio interruption',
    async (role) => {
      const snapshot = joinedSnapshot(role);
      snapshot.transport = {
        ...snapshot.transport!,
        status: 'playing',
        anchor: { measure: 2, pass: 1 },
        serverStartTime: 500_000,
      };
      await renderJoinedSession(snapshot);
      fireEvent.click(screen.getByRole('button', { name: '소리 켜고 합류' }));
      await waitFor(() => expect(metronome.startSynchronized).toHaveBeenCalledOnce());
      metronome.playing = true;
      act(() => roomState.listener?.({ ...snapshot }));
      const interrupt = metronomeHook.mock.lastCall?.[2];
      if (!interrupt) throw new Error('The session did not subscribe to audio interruptions.');
      act(() => {
        metronome.playing = false;
        interrupt();
      });
      const rejoin = await screen.findByRole('button', { name: '소리 켜고 합류' });
      expect(roomClient.stop).not.toHaveBeenCalled();
      expect(metronome.startSynchronized).toHaveBeenCalledTimes(1);
      fireEvent.click(rejoin);
      await waitFor(() => expect(metronome.startSynchronized).toHaveBeenCalledTimes(2));
      expect(metronome.startSynchronized.mock.lastCall?.[0]).toMatchObject({
        measure: 2,
        pass: 1,
        serverStartTimeMs: 500_000,
      });
      expect(roomClient.start).not.toHaveBeenCalled();
    },
  );

  it.each([0, 12])(
    'waits for the late participant audio gesture before scheduling transport at %dms offset',
    async (offsetMs) => {
      const snapshot = joinedSnapshot('member');
      snapshot.offsetMs = offsetMs;
      snapshot.transport = {
        ...snapshot.transport!,
        status: 'playing',
        anchor: { measure: 2, pass: 1 },
        serverStartTime: 500_000,
      };
      await renderJoinedSession(snapshot);
      expect(metronome.prepareAudio).not.toHaveBeenCalled();
      expect(metronome.startSynchronized).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: '소리 켜고 합류' }));
      await waitFor(() =>
        expect(metronome.startSynchronized).toHaveBeenCalledExactlyOnceWith({
          measure: 2,
          pass: 1,
          serverStartTimeMs: 500_000,
          serverOffsetMs: offsetMs,
          latestServerOffsetMs: expect.any(Function),
          withCountIn: false,
        }),
      );
      const [{ latestServerOffsetMs }] = metronome.startSynchronized.mock.calls[0]!;
      expect(latestServerOffsetMs?.()).toBe(offsetMs);
      roomState.snapshot = { ...snapshot, offsetMs: offsetMs + 3 };
      expect(latestServerOffsetMs?.()).toBe(offsetMs + 3);
      expect(metronome.prepareAudio).toHaveBeenCalledOnce();
      expect(roomClient.start).not.toHaveBeenCalled();
    },
  );

  it('requires the same command ID even after a periodic transport or another controller update', async () => {
    const snapshot = joinedSnapshot();
    await renderJoinedSession(snapshot);
    const button = screen.getByRole('button', { name: '3초 뒤 시작' });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(button).toBeDisabled();
    act(() => roomState.listener?.({ ...snapshot, transport: { ...snapshot.transport! } }));
    expect(button).toBeDisabled();
    act(() =>
      roomState.listener?.({ ...snapshot, responseId: 'another-controller', error: '작업 중' }),
    );
    expect(button).toBeDisabled();
    act(() => roomState.listener?.({ ...snapshot, responseId: 'command-1', error: '명령 거부' }));
    expect(button).toBeEnabled();
  });

  it('can immediately stop a playing room while the ready acknowledgement is outstanding', async () => {
    const snapshot = joinedSnapshot();
    snapshot.transport = {
      ...snapshot.transport!,
      status: 'playing',
      anchor: { measure: 1, pass: 1 },
      serverStartTime: 1234,
    };
    await renderJoinedSession(snapshot);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '준비 완료' }));
    });
    expect(roomClient.setReady).toHaveBeenCalledWith(true);
    const stops = screen.getAllByRole('button', { name: '정지' });
    expect(stops.every((button) => !(button as HTMLButtonElement).disabled)).toBe(true);
    fireEvent.click(stops[0]!);
    expect(roomClient.stop).toHaveBeenCalledOnce();
    expect(stops[0]).toBeDisabled();
  });

  it('closes leader settings, retires pending commands and accepts a new start after promotion', async () => {
    const snapshot = joinedSnapshot();
    await renderJoinedSession(snapshot);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '3초 뒤 시작' }));
    });
    expect(roomClient.start).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '재생 설정' }));
    expect(screen.getByRole('dialog')).toBeVisible();
    act(() => roomState.listener?.(joinedSnapshot('member')));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: '재생 설정' })).toBeNull();
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringContaining('단원') }),
    );
    act(() => roomState.listener?.(snapshot));
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '3초 뒤 시작' }));
    });
    expect(roomClient.start).toHaveBeenCalledTimes(2);
  });

  it('does not finish an earlier start after a demotion during audio preparation', async () => {
    const snapshot = joinedSnapshot();
    await renderJoinedSession(snapshot);
    let resume: () => void = () => {
      throw new Error('Audio not requested');
    };
    metronome.prepareAudio.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resume = resolve;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: '3초 뒤 시작' }));
    act(() => roomState.listener?.(joinedSnapshot('member')));
    act(() => roomState.listener?.(snapshot));
    await act(async () => {
      resume();
    });
    expect(roomClient.start).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '3초 뒤 시작' }));
    });
    expect(roomClient.start).toHaveBeenCalledOnce();
  });

  it.each(['start', 'stop'] as const)(
    'keeps %s pending until matching acknowledgement or timeout',
    async (mode) => {
      const snapshot = joinedSnapshot();
      if (mode === 'stop')
        snapshot.transport = {
          ...snapshot.transport!,
          status: 'playing',
          anchor: { measure: 1, pass: 1 },
          serverStartTime: 1000,
        };
      await renderJoinedSession(snapshot);
      const control = screen.getAllByRole('button', {
        name: mode === 'stop' ? '정지' : '3초 뒤 시작',
      })[0]!;
      vi.useFakeTimers();
      try {
        await act(async () => {
          fireEvent.click(control);
        });
        act(() => roomState.listener?.({ ...snapshot, transport: { ...snapshot.transport! } }));
        act(() => roomState.listener?.({ ...snapshot, responseId: 'another-leader' }));
        fireEvent.click(control);
        expect(roomClient[mode]).toHaveBeenCalledOnce();
        act(() => {
          vi.advanceTimersByTime(4999);
        });
        expect(control).toBeDisabled();
        act(() => {
          vi.advanceTimersByTime(1);
        });
        expect(control).toBeEnabled();
        await act(async () => {
          fireEvent.click(control);
        });
        expect(roomClient[mode]).toHaveBeenCalledTimes(2);
        expect(control).toBeDisabled();
        act(() => roomState.listener?.({ ...snapshot, responseId: 'command-1' }));
        expect(control).toBeEnabled();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('sends a single automatic stop 4.9 seconds into an unanswered ready command', async () => {
    const snapshot = joinedSnapshot();
    snapshot.transport = {
      ...snapshot.transport!,
      status: 'playing',
      anchor: { measure: 1, pass: 1 },
      serverStartTime: 55000,
    };
    await renderJoinedSession(snapshot);
    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '준비 완료' }));
      });
      expect(metronome.startSynchronized).toHaveBeenCalledOnce();
      metronome.playing = true;
      act(() => roomState.listener?.({ ...snapshot }));
      act(() => {
        vi.advanceTimersByTime(4900);
      });
      metronome.playing = false;
      act(() => roomState.listener?.({ ...snapshot }));
      expect(roomClient.stop).toHaveBeenCalledOnce();
      act(() => roomState.listener?.({ ...snapshot, transport: { ...snapshot.transport! } }));
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(roomClient.stop).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the playing score and its server run identity across token rotation and reconnect', async () => {
    const snapshot = joinedSnapshot();
    snapshot.roster[0]!.ready = true;
    snapshot.transport = {
      ...snapshot.transport!,
      status: 'playing',
      version: 3,
      anchor: { measure: 2, pass: 1 },
      serverStartTime: 8000,
    };
    const view = await renderJoinedSession(snapshot);
    fireEvent.click(screen.getByRole('button', { name: '악보 보기' }));
    metronome.playing = true;
    authState.tokens = { accessToken: 'next', refreshToken: 'new', tokenType: 'bearer' };
    view.rerender(
      <MemoryRouter initialEntries={['/session/room-1']}>
        <RouteLocation />
        <Routes>
          <Route path="session/:roomId" element={<SessionPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(roomClient.updateToken).toHaveBeenCalledWith('next');
    expect(createRoomClient).toHaveBeenCalledOnce();
    expect(roomClient.disconnect).not.toHaveBeenCalled();
    expect(screen.getByText('준비 2/2명')).toBeInTheDocument();
    expect(screen.getByLabelText('세션 악보')).toBeVisible();
    expect(metronome.stop).not.toHaveBeenCalled();
    act(() =>
      roomState.listener?.({
        ...snapshot,
        connectionState: 'reconnecting',
        transport: null,
        roster: [],
      }),
    );
    expect(scoreBoundary.mock.lastCall?.[0]).toMatchObject({
      synchronizedPlayback: { runVersion: 3 },
    });
    act(() => roomState.listener?.(snapshot));
    expect(scoreBoundary.mock.lastCall?.[0]).toMatchObject({
      synchronizedPlayback: { runVersion: 3 },
    });
    act(() =>
      roomState.listener?.({
        ...snapshot,
        transport: { ...snapshot.transport!, version: 5, serverStartTime: 9000 },
      }),
    );
    expect(scoreBoundary.mock.lastCall?.[0]).toMatchObject({
      synchronizedPlayback: { runVersion: 5 },
    });
  });

  it.each(['leader', 'member'] as const)(
    'restores muted output for this %s only and sends no transport commands',
    async (role) => {
      storedValues(new Map([['fmr.volume', '0']]));
      await renderJoinedSession(joinedSnapshot(role));
      fireEvent.click(screen.getByRole('button', { name: '내 소리 켜기' }));
      expect(metronome.setVolume).toHaveBeenCalledWith(0.75);
      fireEvent.change(screen.getByRole('slider', { hidden: true }), { target: { value: '0' } });
      expect(metronome.setVolume).toHaveBeenLastCalledWith(0);
      expect(screen.getByRole('button', { name: '내 소리 켜기' })).toBeEnabled();
      expect(roomClient.stop).not.toHaveBeenCalled();
      expect(roomClient.start).not.toHaveBeenCalled();
    },
  );

  it('leaves the current performance in place when next-run settings change', async () => {
    const snapshot = joinedSnapshot();
    snapshot.transport = {
      ...snapshot.transport!,
      status: 'playing',
      version: 3,
      anchor: { measure: 2, pass: 1 },
      serverStartTime: 8000,
    };
    await renderJoinedSession(snapshot);
    fireEvent.click(screen.getByRole('button', { name: '재생 설정' }));
    expect(screen.getByText(/다음 시작부터 적용/)).toBeInTheDocument();
    const field = screen.getByLabelText('시작 마디');
    const apply = screen.getByRole('button', { name: '설정 완료' });
    for (const value of ['', '1.5', '6']) {
      fireEvent.change(field, { target: { value } });
      expect(apply).toBeDisabled();
    }
    fireEvent.change(field, { target: { value: '4' } });
    fireEvent.click(apply);
    expect(screen.getByText(/연주 시작점 2마디/)).toBeInTheDocument();
    expect(screen.getByText(/다음 시작 4마디/)).toBeInTheDocument();
    expect(roomClient.stop).not.toHaveBeenCalled();
    expect(roomClient.start).not.toHaveBeenCalled();
  });

  it('does not enable any previous role while a newly joined room has no roster yet', async () => {
    const snapshot = joinedSnapshot();
    await renderJoinedSession(snapshot);
    act(() =>
      roomState.listener?.({
        ...snapshot,
        connectionState: 'reconnecting',
        reconnecting: true,
        connected: false,
        roster: [],
      }),
    );
    expect(screen.queryByText('준비 1/2명')).not.toBeInTheDocument();
    act(() => roomState.listener?.({ ...snapshot, roster: [] }));
    expect(screen.queryByText('3초 뒤 시작')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '준비 완료' })).toBeDisabled();
    expect(screen.queryByText('준비 0/0명')).not.toBeInTheDocument();
    act(() => roomState.listener?.(joinedSnapshot('member')));
    expect(screen.getByText(/현재 진행자가 없습니다/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '준비 완료' })).toBeEnabled();
    act(() => roomState.listener?.(snapshot));
    expect(screen.queryByText(/현재 진행자가 없습니다/)).not.toBeInTheDocument();
  });

  it.each(['준비 완료', '3초 뒤 시작'])(
    'cancels pending hardware preparation for %s without sending the late request',
    async (action) => {
      let finish: (() => void) | undefined;
      metronome.prepareAudio.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      await renderJoinedSession();
      fireEvent.click(screen.getByRole('button', { name: action }));
      expect(screen.getByText('이 기기의 소리를 준비하고 있습니다.')).toBeVisible();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '소리 준비 취소' }));
      });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: action }));
      });
      await act(async () => {
        finish?.();
      });
      expect(metronome.prepareAudio).toHaveBeenCalledTimes(2);
      expect(roomClient.start).toHaveBeenCalledTimes(action === '준비 완료' ? 0 : 1);
      expect(roomClient.setReady).toHaveBeenCalledTimes(action === '준비 완료' ? 1 : 0);
      expect(notify).not.toHaveBeenCalled();
    },
  );

  it('releases audio preparation after ten seconds and ignores a reply after navigation', async () => {
    let finish: (() => void) | undefined;
    metronome.prepareAudio.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = await renderJoinedSession();
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: '3초 뒤 시작' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(screen.getByRole('button', { name: '3초 뒤 시작' })).toBeEnabled();
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ title: '소리를 켜지 못했습니다.' }),
      );
      view.unmount();
      await act(async () => {
        finish?.();
      });
      expect(roomClient.start).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('announces local readiness only after a manual rejoin succeeds and cancels it on interruption', async () => {
    const snapshot = joinedSnapshot('member');
    snapshot.transport = {
      ...snapshot.transport!,
      status: 'playing',
      anchor: { measure: 2, pass: 1 },
      serverStartTime: 500_000,
    };
    let join: (() => void) | undefined;
    metronome.startSynchronized.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          join = resolve;
        }),
    );
    await renderJoinedSession(snapshot);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '소리 켜고 합류' }));
    });
    expect(roomClient.setReady).not.toHaveBeenCalled();
    await act(async () => {
      join?.();
    });
    expect(roomClient.setReady).toHaveBeenCalledExactlyOnceWith(true);
    act(() => metronomeHook.mock.lastCall?.[2]?.());
    expect(roomClient.setReady).toHaveBeenLastCalledWith(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '소리 켜고 합류' }));
    });
    expect(roomClient.setReady).toHaveBeenNthCalledWith(3, true);
    expect(roomClient.stop).not.toHaveBeenCalled();
  });

  it('waits for a new start after the last available downbeat and skips automatic playback after cancelling ready', async () => {
    const snapshot = joinedSnapshot('member');
    const active = {
      ...snapshot.transport!,
      status: 'playing' as const,
      anchor: { measure: 4, pass: 1 },
      serverStartTime: 500_000,
    };
    snapshot.transport = active;
    metronome.startSynchronized.mockRejectedValueOnce(
      Object.assign(new Error('last measure'), { code: 'no-remaining-measure' }),
    );
    await renderJoinedSession(snapshot);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '소리 켜고 합류' }));
    });
    expect(screen.getByText(/합류할 다음 마디가 없습니다/)).toBeVisible();
    expect(roomClient.setReady).not.toHaveBeenCalled();
    act(() => roomState.listener?.({ ...snapshot, transport: { ...active } }));
    expect(metronome.startSynchronized).toHaveBeenCalledOnce();
    await act(async () => {
      roomState.listener?.({ ...snapshot, transport: { ...active, serverStartTime: 510_000 } });
    });
    expect(metronome.startSynchronized).toHaveBeenCalledTimes(2);
    const confirmed = {
      ...snapshot,
      transport: { ...active, serverStartTime: 510_000 },
      roster: snapshot.roster.map((p) => ({ ...p, ready: true })),
      responseId: 'command-1',
    };
    act(() => roomState.listener?.(confirmed));
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: '준비 취소' })[0]!);
    });
    expect(roomClient.setReady).toHaveBeenLastCalledWith(false);
    act(() =>
      roomState.listener?.({ ...snapshot, transport: { ...active, serverStartTime: 520_000 } }),
    );
    expect(metronome.startSynchronized).toHaveBeenCalledTimes(2);
  });

  it('keeps the last local position on stage and score while editing the next start independently', async () => {
    const snapshot = joinedSnapshot();
    const active = {
      ...snapshot.transport!,
      status: 'playing' as const,
      anchor: { measure: 1, pass: 1 },
      serverStartTime: 500_000,
      version: 1,
    };
    await renderJoinedSession({ ...snapshot, transport: active });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '소리 켜고 합류' }));
    });
    metronome.playing = true;
    metronome.position = { ...metronome.position, measureNumber: 3 };
    act(() => roomState.listener?.({ ...snapshot, transport: active, responseId: 'command-1' }));
    metronome.playing = false;
    act(() =>
      roomState.listener?.({
        ...snapshot,
        transport: { ...active, status: 'stopped', version: 2 },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: '재생 설정' }));
    fireEvent.change(screen.getByLabelText('시작 마디'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: '설정 완료' }));
    expect(screen.getByText(/3마디 · 150 BPM/)).toBeVisible();
    expect(screen.getByText(/다음 시작 4마디/)).toBeInTheDocument();
    expect(screen.queryByText(/1회차/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '악보 보기' }));
    expect(scoreBoundary.mock.lastCall?.[0]).toMatchObject({
      synchronizedPlayback: { position: { measureNumber: 3, pass: 1 } },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '3초 뒤 시작' }));
    });
    expect(roomClient.start).toHaveBeenCalledWith({ measure: 4, pass: 1 }, true);
  });

  it.each([
    ['accel', 3, 100, 180, 140, true],
    ['rit', 3, 180, 80, 130, false],
    ['aTempo', 3, 100, 127, 127, true],
    ['pickup', 1, 150, 150, 150, true],
    ['pickup', 1, 150, 150, 150, false],
  ] as const)(
    'previews the first sounding beat for %s at m%d (%d to %d, expected %d, count-in %s)',
    async (change, measure, bpm, targetBpm, expectedBpm, countIn) => {
      const pickup = change === 'pickup';
      const map: TempoMap = {
        ...fixedTempoMap,
        sections: [
          {
            ...fixedTempoMap.sections[0]!,
            timeSignature: { num: 4, denom: 4 },
            bpm,
            ...(change === 'rit' || change === 'accel'
              ? { tempoChange: { type: change, targetBpm } }
              : {}),
          },
        ],
        ...(pickup ? { anacrusis: { beats: 1 } } : {}),
        ...(change === 'aTempo'
          ? { measureExpressions: [{ measure, tempoChange: { type: change, targetBpm } }] }
          : {}),
      };
      metronome.position.sectionId = '';
      await renderJoinedSession(joinedSnapshot(), map);
      fireEvent.click(screen.getByRole('button', { name: '재생 설정' }));
      fireEvent.change(screen.getByLabelText('시작 마디'), { target: { value: String(measure) } });
      if (!countIn) fireEvent.click(screen.getByLabelText('예비박'));
      fireEvent.click(screen.getByRole('button', { name: '설정 완료' }));
      expect(screen.getByText(`${measure}마디 · ${expectedBpm} BPM · 4/4`)).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: '악보 보기' }));
      expect(scoreBoundary.mock.lastCall?.[0].synchronizedPlayback?.frameSource()).toMatchObject({
        beatCount: 4,
        beatIndex: pickup ? 3 : 0,
        accent: pickup ? 1 : 2,
        measureNumber: measure,
      });
      fireEvent.click(screen.getByRole('button', { name: '박자 크게' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '3초 뒤 시작' }));
      });
      expect(roomClient.start).toHaveBeenCalledWith({ measure, pass: 1 }, countIn);
    },
  );

  it('uses the configured lead time, count-in progress and cumulative pass for a repeated measure', async () => {
    const map: TempoMap = {
      ...fixedTempoMap,
      jumps: [{ type: 'repeat', startMeasure: 1, endMeasure: 2, times: 2 }],
      countIn: { measures: 2, useSectionMeter: true },
    };
    const snapshot = joinedSnapshot();
    await renderJoinedSession(snapshot, map, 1800);
    expect(screen.getByRole('button', { name: '1.8초 뒤 시작' })).toBeEnabled();
    expect(screen.getByText(/^1마디 · 1회차 · 150 BPM/)).toBeInTheDocument();
    metronome.playing = true;
    for (const countInMeasure of [1, 2]) {
      Object.assign(metronome.position, {
        isCountIn: true,
        pass: 2,
        countInMeasure,
        countInMeasures: 2,
      });
      act(() =>
        roomState.listener?.({
          ...snapshot,
          transport: {
            ...snapshot.transport!,
            status: 'playing',
            countIn: true,
            anchor: { measure: 1, pass: 2 },
            serverStartTime: 777,
          },
        }),
      );
      expect(screen.getByText('예비박 ' + countInMeasure + '/2')).toBeVisible();
      expect(screen.getByText(/1마디 · 2회차/)).toBeVisible();
    }
  });

  it('shows cumulative visits through alternate endings and D.S. al Coda, hiding the single visit', async () => {
    const piece: TempoMap = {
      ...fixedTempoMap,
      totalMeasures: 8,
      sections: [{ ...fixedTempoMap.sections[0]!, endMeasure: 8 }],
      jumps: [
        {
          type: 'repeat',
          startMeasure: 1,
          endMeasure: 4,
          times: 2,
          endings: [
            { measures: [3, 3], forPass: [1] },
            { measures: [4, 4], forPass: [2] },
          ],
        },
        { type: 'ds', atMeasure: 8, segnoMeasure: 2, alCoda: true },
        { type: 'coda', toCodaMeasure: 5, codaMeasure: 7 },
      ],
    };
    const snapshot = joinedSnapshot('member');
    await renderJoinedSession(snapshot, piece);
    const order = [1, 2, 3, 1, 2, 4, 5, 6, 7, 8, 2, 3, 1, 2, 4, 5, 7, 8];
    const entries = expandTimeline(piece).entries;
    expect(entries.map((entry) => entry.measureNumber)).toEqual(order);
    const visits = new Map<number, number>();
    metronome.playing = true;
    for (const { measureNumber, pass } of entries) {
      const visit = (visits.get(measureNumber) ?? 0) + 1;
      visits.set(measureNumber, visit);
      expect(pass).toBe(visit);
      Object.assign(metronome.position, { measureNumber, pass });
      act(() =>
        roomState.listener?.({
          ...snapshot,
          transport: {
            ...snapshot.transport!,
            status: 'playing',
            anchor: { measure: 1, pass: 1 },
            serverStartTime: 777,
          },
        }),
      );
      const label = measureNumber === 6 ? '6마디' : `${measureNumber}마디 · ${visit}회차`;
      expect(screen.getByText(label + ' · 150 BPM · 3/4')).toBeVisible();
    }
  });

  it('keeps a local label and a whole emoji for large duplicate-name rosters', async () => {
    const snapshot = joinedSnapshot('member');
    const name = '👩🏽‍🎻' + '음'.repeat(90);
    snapshot.roster = Array.from({ length: 21 }, (_, i) => ({
      ...snapshot.roster[1]!,
      role: i === 2 ? 'owner' : 'member',
      displayName: name,
      userId: i === 20 ? 'user-1' : 'u' + i,
    }));
    await renderJoinedSession(snapshot);
    const self = screen.getByText('(나)').closest('.participant-row');
    const header = screen.getAllByRole('button', { name: '준비 취소' }).at(-1)!;
    expect(self?.querySelector('.participant-avatar')).toHaveTextContent('👩🏽‍🎻');
    expect(self).toHaveTextContent(name + ' · 21');
    expect(self?.parentElement?.firstElementChild).toBe(self);
    expect(header.compareDocumentPosition(self!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('소유자')).toBeVisible();
  });

  it('requires a clock sample for readiness and starting and refuses an invalid measure/pass', async () => {
    const snapshot = joinedSnapshot();
    await renderJoinedSession({ ...snapshot, offsetMs: NaN, rttMs: Infinity });
    expect(screen.getByRole('button', { name: '준비 완료' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '3초 뒤 시작' })).toBeDisabled();
    act(() => roomState.listener?.(snapshot));
    fireEvent.click(screen.getByRole('button', { name: '재생 설정' }));
    fireEvent.change(screen.getByLabelText('반복 차수'), { target: { value: '95' } });
    expect(screen.getByRole('button', { name: '설정 완료' })).toBeDisabled();
  });
});
