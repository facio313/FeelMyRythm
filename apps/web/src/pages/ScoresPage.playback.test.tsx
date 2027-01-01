import { connectionFailure } from '../lib/requestTransport';
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { buildCountIn, expandTimeline, type TempoMap } from '@feelmyrythm/core';
import type * as FeelMyRythmUi from '@feelmyrythm/ui';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../lib/api';
import type { LocalAnnotation, LocalScore } from '../lib/localDb';
import type * as PracticeApi from '../lib/practiceApi';
import type * as ScoreApi from '../lib/scoreApi';
import type { MetronomeController } from '../lib/useMetronome';

const database = vi.hoisted(() => ({
  readPersonalJournal: vi.fn(),
  listScoreSummaries: vi.fn(),
  listCachedScoreIds: vi.fn(),
  getScore: vi.fn(),
  putScore: vi.fn(),
  importLocalScore: vi.fn(),
  connectLocalScoreTempo: vi.fn(),
  getScoreSettings: vi.fn(),
  putScoreSettings: vi.fn(),
  deleteScore: vi.fn(),
  getMeasureMap: vi.fn(),
  putMeasureMap: vi.fn(),
  deleteMeasureMap: vi.fn(),
  listAnnotations: vi.fn(),
  putAnnotation: vi.fn<(note: LocalAnnotation) => Promise<void>>(),
  putPracticeLogs: vi.fn(),
  getPracticeLogs: vi.fn(),
  replaceAnnotations: vi.fn(),
  listTempoMaps: vi.fn(),
  listPracticeVersions: vi.fn(),
  getTempoMap: vi.fn(),
  getPracticeVersion: vi.fn(),
  createPracticeVersion: vi.fn(),
  getTempoMapForRepertoire: vi.fn(),
  putTempoMap: vi.fn(),
}));
const remoteScores = vi.hoisted(() => ({
  listScores: vi.fn(),
  getScoreSettings: vi.fn(),
  getScore: vi.fn(),
  getMeasureMap: vi.fn(),
  downloadScore: vi.fn(),
  uploadScore: vi.fn(),
  listRepertoireAnnotations: vi.fn(),
  createMusicXmlDraft: vi.fn(),
  createAnnotation: vi.fn(),
  updateAnnotation: vi.fn(),
  updateScoreSettings: vi.fn(),
}));
const authState = vi.hoisted(() => ({
  user: null as { id: string } | null,
  tokens: null as null | { accessToken: string },
  client: {
    get: vi.fn(),
    put: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    refreshAccessToken: vi.fn(),
  },
}));
const listPracticeLogs = vi.hoisted(() => vi.fn());
const notify = vi.hoisted(() => vi.fn());
const useMetronome = vi.hoisted(() => vi.fn());

vi.mock('../lib/auth', () => ({ useAuth: () => authState }));
vi.mock('../lib/localDb', () => ({ localDb: database }));
vi.mock('../lib/useMetronome', () => ({ useMetronome }));
vi.mock('../lib/practiceApi', async (importOriginal) => {
  const actual = await importOriginal<typeof PracticeApi>();
  return { ...actual, listPracticeLogs };
});
vi.mock('../lib/scoreApi', async (importOriginal) => {
  const actual = await importOriginal<typeof ScoreApi>();
  return { ...actual, ...remoteScores };
});
vi.mock('@feelmyrythm/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof FeelMyRythmUi>();
  return {
    ...actual,
    useToast: () => ({ notify }),
    BeatVisualizer: ({ label }: { label: string }) => <div role="img" aria-label={label} />,
  };
});

import { ScoresPage, type ScoresPageProps } from './ScoresPage';

const violaA4 =
  '<score-partwise><part-list><score-part id="P1"><part-name>Viola</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes><note><pitch><step>A</step><octave>4</octave></pitch><duration>2</duration></note></measure></part></score-partwise>';

const map: TempoMap = {
  id: 'local-map',
  repertoireItemId: 'local',
  revision: 3,
  totalMeasures: 8,
  sections: [
    {
      id: 'slow',
      label: 'A',
      startMeasure: 1,
      endMeasure: 4,
      timeSignature: { num: 4, denom: 4 },
      bpm: 100,
      beatUnit: 'quarter',
    },
    {
      id: 'fast',
      label: 'B',
      startMeasure: 5,
      endMeasure: 8,
      timeSignature: { num: 3, denom: 4 },
      bpm: 150,
      beatUnit: 'quarter',
    },
  ],
  jumps: [],
  countIn: { measures: 1, useSectionMeter: true },
};

function makeScore(id = 'score-1'): LocalScore {
  return {
    id,
    repertoireItemId: 'local',
    name: `${id}.png`,
    kind: 'part',
    instrument: id,
    mimeType: 'image/png',
    blob: new Blob(['image'], { type: 'image/png' }),
    updatedAt: '2026-09-28T00:00:00.000Z',
  };
}

function Location() {
  const location = useLocation();
  return (
    <output aria-label="현재 경로">
      {location.pathname}
      {location.search}
    </output>
  );
}

// The <img> can be committed before ScoreImage attaches its load listener and assigns the URL.
function pendingImage(name: string) {
  return waitFor(() => {
    const image = screen.getByRole('img', { name });
    expect(image).toHaveAttribute('src', 'blob:score');
    return image;
  });
}

function scoreView(props: ScoresPageProps = {}, path = '/scores/score-1') {
  return (
    <MemoryRouter initialEntries={[path]}>
      <Location />
      <Routes>
        <Route path="/scores" element={<ScoresPage {...props} />} />
        <Route path="/scores/:scoreId" element={<ScoresPage {...props} />} />
        <Route
          path="/repertoire/:repertoireItemId/scores/:scoreId"
          element={<ScoresPage {...props} />}
        />
        <Route path="/session/:roomId" element={<ScoresPage {...props} />} />
        <Route path="/editor/:tempoMapId" element={<h1>템포맵 편집</h1>} />
      </Routes>
    </MemoryRouter>
  );
}

describe('score playback ownership and tempo map connections', () => {
  let controller: MetronomeController;

  it('shows the linked journal point even at a page edge', async () => {
    render(scoreView({}, '/scores/score-1?page=1&x=0&y=1&measure=4'));
    fireEvent.load(await pendingImage('score-1.png'));
    const marker = await screen.findByRole('img', { name: '연습일지에서 선택한 1쪽 위치' });
    expect(marker).toHaveStyle({ left: '0%', top: '100%' });
  });

  it('reports a missing page instead of showing the point on an unrelated page', async () => {
    render(scoreView({}, '/scores/score-1?page=2&x=0.5&y=0.2'));
    fireEvent.load(await pendingImage('score-1.png'));
    expect(await screen.findByText(/일지의 2쪽을 찾을 수 없습니다/)).toBeVisible();
    expect(screen.queryByRole('img', { name: /연습일지에서 선택한/ })).toBeNull();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    authState.user = null;
    authState.tokens = null;
    localStorage.clear();
    listPracticeLogs.mockResolvedValue([]);
    authState.client.get.mockResolvedValue({ role: 'owner' });
    for (const method of Object.values(database)) method.mockResolvedValue(undefined);
    database.listScoreSummaries.mockResolvedValue([makeScore()]);
    database.listCachedScoreIds.mockResolvedValue([]);
    database.getScore.mockImplementation(async (id: string) => makeScore(id));
    database.listAnnotations.mockResolvedValue([]);
    database.getPracticeLogs.mockResolvedValue([]);
    database.listTempoMaps.mockResolvedValue([map]);
    database.listPracticeVersions.mockResolvedValue([]);
    database.getTempoMap.mockResolvedValue(map);
    database.connectLocalScoreTempo.mockImplementation(
      async (id: string, _old: string | undefined, next: string | TempoMap | undefined) => ({
        ...makeScore(id),
        tempoMapId: typeof next === 'object' ? next.id : next,
      }),
    );
    database.getScoreSettings.mockImplementation(async (id: string, scope?: unknown) => ({
      score: await database.getScore(id, scope),
      map: await database.getMeasureMap(id, scope),
    }));
    remoteScores.getScoreSettings.mockImplementation(async (client: unknown, id: string) => ({
      score: await remoteScores.getScore(client, id),
      measureMap: await remoteScores.getMeasureMap(client, id),
    }));
    remoteScores.listScores.mockResolvedValue([]);
    remoteScores.listRepertoireAnnotations.mockResolvedValue([]);
    remoteScores.getMeasureMap.mockResolvedValue(undefined);
    remoteScores.downloadScore.mockResolvedValue(new Blob(['image'], { type: 'image/png' }));
    controller = {
      playing: false,
      position: {
        measureNumber: 1,
        pass: 1,
        beatIndex: 0,
        beatCount: 4,
        sectionId: 'slow',
        isCountIn: false,
      },
      frameSource: () => ({ beatIndex: 0, beatCount: 4, progress: 0, accent: 2 }),
      prepareAudio: vi.fn().mockResolvedValue(undefined),
      start: vi.fn().mockResolvedValue(undefined),
      startSynchronized: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn(),
      setVolume: vi.fn(),
    };
    useMetronome.mockReturnValue(controller);
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = vi.fn(() => 'blob:score');
        static override revokeObjectURL = vi.fn();
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each([
    {
      metadata: { instrument: 'Violin I', kind: 'full' },
      kind: 'full',
      instrument: 'Violin I',
      offset: 2,
    },
    { metadata: { instrument: '', kind: 'part' }, kind: 'part', instrument: '', offset: 0 },
    { metadata: {}, kind: '', instrument: '버전에 기록되지 않음', offset: 0 },
  ])(
    'shows the stored local score fields and restores editable source fields after leaving ($instrument)',
    async ({ metadata, kind, instrument, offset }) => {
      const sourceMap = { scoreId: 'score-1', measureNumberOffset: 8, regions: [] };
      database.getMeasureMap.mockResolvedValue(sourceMap);
      database.getPracticeVersion.mockResolvedValue({
        id: 'take',
        scoreId: 'score-1',
        name: '저장본',
        tempoMap: map,
        startMeasure: 1,
        selectedPartIds: [],
        ...metadata,
        ...(offset ? { measureMap: { ...sourceMap, measureNumberOffset: offset } } : {}),
      });
      render(scoreView({}, '/scores/score-1?practiceVersion=take'));
      await screen.findByText('연습 버전 · 저장본');
      const kindField = screen.getByLabelText('악보 종류');
      const instrumentField = screen.getByLabelText('악기', { exact: true });
      const offsetField = screen.getByLabelText(/공통 마디 번호 오프셋/);
      expect(kindField).toHaveValue(kind);
      expect(instrumentField).toHaveValue(instrument);
      expect(offsetField).toHaveValue(offset);
      expect(instrumentField).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: '원래 악보 설정으로' }));
      await waitFor(() => expect(instrumentField).toBeEnabled());
      expect(instrumentField).toHaveValue('score-1');
      expect(kindField).toHaveValue('part');
      expect(offsetField).toHaveValue(8);
    },
  );

  it.each([
    { metadata: {}, kind: '버전에 기록되지 않음', instrument: '버전에 기록되지 않음' },
    {
      metadata: { kind: 'full', instrument: 'Violin', concertAHz: 443 },
      kind: '총보',
      instrument: 'Violin',
    },
    { metadata: { kind: 'part', instrument: '' }, kind: '파트보', instrument: '' },
  ])(
    'restores the shared mapping and its recorded score metadata ($kind)',
    async ({ metadata, kind, instrument }) => {
      vi.stubGlobal('Blob', NodeBlob);
      vi.stubGlobal('localStorage', {
        getItem: (key: string) => (key === 'fmr.tuner.a4' ? '442' : null),
      });
      authState.user = { id: 'player' };
      const record = {
        id: 'score-1',
        repertoireId: 'song',
        kind: 'part',
        instrument: 'Cello',
        filename: 'photo.png',
        contentType: 'image/png',
        sizeBytes: 5,
        uploadStatus: 'ready',
        createdAt: 'now',
        updatedAt: 'now',
      };
      remoteScores.getScore.mockResolvedValue(record);
      remoteScores.listScores.mockResolvedValue([record]);
      const saved = {
        id: 'mapping',
        scoreId: record.id,
        revision: 1,
        measureNumberOffset: -2,
        regions: [],
        updatedAt: 'now',
      };
      remoteScores.getMeasureMap.mockResolvedValue({
        id: 'new-map',
        revision: 4,
        map: { ...saved, measureNumberOffset: 9 },
      });
      authState.client.get.mockImplementation(async (url: string) => {
        if (url.endsWith('/access')) return { role: 'member' };
        if (url.endsWith('/practice-versions/take'))
          return {
            id: 'take',
            scoreId: record.id,
            name: '합주',
            ...metadata,
            tempoMapRevision: 3,
            startMeasure: 1,
            withCountIn: true,
            approvedJobId: 'approved',
            selectedPartIds: ['P1'],
            accompaniment: {
              jobId: 'approved',
              sourceKind: 'file',
              fileName: 'part.xml',
              musicXml: violaA4,
            },
            measureMap: saved,
          };
        if (url.includes('/tempomap/')) return { data: map, revision: 3, repertoireId: 'song' };
        return null;
      });
      render(scoreView({ repertoireItemId: 'song' }, '/scores/score-1?sharedPractice=take'));
      await waitFor(() => expect(screen.getByLabelText(/공통 마디 번호 오프셋/)).toHaveValue(-2));
      expect(screen.getByLabelText('악기', { exact: true })).toHaveValue(instrument);
      expect(screen.getByLabelText('악보 종류')).toHaveDisplayValue(kind);
      expect(screen.getByLabelText('악보 종류')).toBeDisabled();
      expect(
        screen.getByText(`반주 기준음 · A4 ${metadata.concertAHz ?? 440} Hz`),
      ).toBeInTheDocument();
      expect(screen.queryByLabelText('반주 A4 기준음')).toBeNull();
    },
  );

  it('locks original notes before a successful retry and explicitly omits missing parts', async () => {
    database.getPracticeVersion
      .mockRejectedValueOnce(new Error('판본 읽기 실패'))
      .mockResolvedValue({
        id: 'take',
        scoreId: 'score-1',
        name: '옛 판본',
        tempoMap: map,
        startMeasure: 2,
        selectedPartIds: ['P9'],
      });
    render(scoreView({}, '/scores/score-1?practiceVersion=take'));
    await screen.findByText('판본 읽기 실패');
    expect(screen.getByRole('button', { name: '펜' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '버전 다시 열기' }));
    await screen.findByText(/P9 · 저장한 버전/);
    expect(screen.getByRole('button', { name: '펜' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '누락된 파트 없이 열기' }));
    await screen.findByText('연습 버전 · 옛 판본');
    expect(screen.getByRole('button', { name: '펜' })).toBeEnabled();
    fireEvent.click(screen.getByRole('tab'));
    expect(screen.getByLabelText('현재 경로')).toHaveTextContent('practiceVersion=take');
    expect(database.getPracticeVersion).toHaveBeenCalledTimes(2);
  });

  it('requires a choice before saving a version with pending metadata changes', async () => {
    render(scoreView());
    const instrument = await screen.findByLabelText('악기', { exact: true });
    fireEvent.change(instrument, { target: { value: '아직 저장하지 않은 악기' } });
    await screen.findByText('저장하지 않은 악보 정보가 있습니다.');
    fireEvent.click(screen.getByText('내 연습 라이브러리'));
    fireEvent.change(screen.getByLabelText('연습 버전 이름'), { target: { value: '저장본' } });
    const save = screen.getByRole('button', { name: '현재 설정을 버전으로 저장' });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '기존 악보 정보 사용' }));
    await waitFor(() => expect(save).toBeEnabled());
    expect(instrument).toHaveValue('score-1');
  });

  it('returns from a pinned group mapping through a new access and original settings check', async () => {
    authState.user = { id: 'player' };
    const record = {
      id: 'score-1',
      repertoireId: 'song',
      kind: 'part',
      instrument: 'Viola',
      filename: 'photo.png',
      contentType: 'image/png',
      sizeBytes: 5,
      uploadStatus: 'ready',
      createdAt: 'now',
      updatedAt: 'now',
    };
    const savedMap = {
      id: 'map',
      scoreId: 'score-1',
      revision: 1,
      measureNumberOffset: -2,
      regions: [],
      updatedAt: 'now',
    };
    remoteScores.getMeasureMap.mockResolvedValue({
      revision: 4,
      map: { ...savedMap, measureNumberOffset: 1 },
    });
    remoteScores.getScore.mockResolvedValue(record);
    remoteScores.listScores.mockResolvedValue([record]);
    authState.client.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/access')) return { role: 'leader', groupId: 'group' };
      if (url.endsWith('/practice-versions/take'))
        return {
          id: 'take',
          scoreId: 'score-1',
          name: '저장본',
          startMeasure: 1,
          selectedPartIds: [],
          tempoMapRevision: 3,
          measureMap: savedMap,
          kind: 'full',
          instrument: '악단',
        };
      if (url.includes('/tempomap')) return { data: map, revision: 3, repertoireId: 'song' };
      return null;
    });
    render(scoreView({}, '/repertoire/song/scores/score-1?sharedPractice=take'));
    await screen.findByText(/버전 r1/);
    expect(screen.queryByText(/매핑됨 · r4/)).toBeNull();
    remoteScores.getMeasureMap.mockResolvedValue({
      revision: 5,
      map: { ...savedMap, measureNumberOffset: 7 },
    });
    remoteScores.getScore.mockResolvedValue({ ...record, instrument: 'Cello' });
    fireEvent.click(screen.getByRole('button', { name: '현재 프로젝트 악보 설정으로' }));
    await waitFor(() =>
      expect(screen.getByLabelText('악기', { exact: true })).toHaveValue('Cello'),
    );
    expect(screen.getByLabelText(/공통 마디 번호 오프셋/)).toHaveValue(7);
    expect(remoteScores.getScoreSettings).toHaveBeenCalledTimes(2);
    expect(
      authState.client.get.mock.calls.filter(([path]) => path === '/repertoire/song/access'),
    ).toHaveLength(2);
  });

  it('offers only authorized destinations when a linked group original has disappeared', async () => {
    authState.user = { id: 'player' };
    authState.client.get.mockImplementation(async (url: string) =>
      url.endsWith('/access') ? { role: 'member', groupId: 'confirmed' } : null,
    );
    remoteScores.getScoreSettings.mockRejectedValueOnce(new ApiError(404, {}));
    render(scoreView({}, '/repertoire/song/scores/deleted?sharedPractice=take'));
    await screen.findByText(/이 그룹 버전의 원본 악보를 찾지 못했거나/);
    expect(await screen.findByRole('link', { name: '그룹 연습 버전 검색으로' })).toHaveAttribute(
      'href',
      '/dashboard/groups/confirmed/practice-versions',
    );
    expect(screen.getByRole('link', { name: '이 곡의 다른 악보 보기' })).toHaveAttribute(
      'href',
      '/repertoire/song/scores',
    );
  });

  it('does not label a temporary group score service failure as a missing original', async () => {
    authState.user = { id: 'player' };
    authState.client.get.mockImplementation(async (url: string) =>
      url.endsWith('/access') ? { role: 'member', groupId: 'confirmed' } : null,
    );
    remoteScores.getScoreSettings.mockRejectedValueOnce(new ApiError(503, {}));
    remoteScores.getScore.mockRejectedValueOnce(new ApiError(503, {}));
    render(scoreView({}, '/repertoire/song/scores/offline?sharedPractice=take'));
    await screen.findByText('원본 악보를 지금 불러올 수 없습니다. 잠시 후 다시 시도하세요.');
    expect(screen.queryByText(/이 그룹 버전의 원본 악보를 찾지 못했거나/)).toBeNull();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeEnabled();
  });

  it.each([403, 404])(
    'rechecks membership after a %i while resolving a group version',
    async (status) => {
      authState.user = { id: 'player' };
      const record = {
        id: 'score-1',
        repertoireId: 'song',
        kind: 'part',
        instrument: 'Viola',
        filename: 'photo.png',
        contentType: 'image/png',
        sizeBytes: 5,
        uploadStatus: 'ready',
        createdAt: 'now',
        updatedAt: 'now',
      };
      remoteScores.getScore.mockResolvedValue(record);
      remoteScores.listScores.mockResolvedValue([record]);
      let checks = 0;
      authState.client.get.mockImplementation(async (url: string) => {
        if (url.endsWith('/access')) {
          checks += 1;
          if (checks > 1 && status === 403) throw new ApiError(403, {});
          return { role: 'member', groupId: 'confirmed' };
        }
        if (url.endsWith('/practice-versions/take')) throw new ApiError(status, {});
        return null;
      });
      render(scoreView({}, '/repertoire/song/scores/score-1?sharedPractice=take'));
      if (status === 403) {
        await screen.findByText(/이 곡에 접근할 권한이 없거나/);
        expect(screen.queryByRole('link', { name: '그룹 연습 버전 검색으로' })).toBeNull();
        expect(screen.getByRole('link', { name: '그룹 목록' })).toHaveAttribute(
          'href',
          '/dashboard',
        );
      } else {
        await screen.findByText('이 연습 버전이 삭제되었거나 접근 권한이 없습니다.');
        expect(
          await screen.findByRole('link', { name: '그룹 연습 버전 검색으로' }),
        ).toHaveAttribute('href', '/dashboard/groups/confirmed/practice-versions');
        expect(screen.getByRole('button', { name: '버전 다시 열기' })).toBeEnabled();
      }
      expect(checks).toBe(2);
    },
  );

  it('posts the selected A4 into a shared version and reopens that frozen reference independently of the tuner', async () => {
    vi.stubGlobal('Blob', NodeBlob);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'fmr.tuner.a4' ? '442' : null),
    });
    authState.user = { id: 'player' };
    const record = {
      id: 'score-1',
      repertoireId: 'song',
      kind: 'part',
      instrument: 'Viola',
      filename: 'part.png',
      contentType: 'image/png',
      sizeBytes: 5,
      uploadStatus: 'ready',
      createdAt: 'now',
      updatedAt: 'now',
    };
    const notes = {
      jobId: 'approved',
      sourceKind: 'file',
      fileName: 'viola.musicxml',
      musicXml: violaA4,
    };
    remoteScores.getScore.mockResolvedValue(record);
    remoteScores.listScores.mockResolvedValue([record]);
    const version = {
      id: 'take',
      name: '비올라 판본',
      scoreId: record.id,
      kind: 'part',
      instrument: 'Viola',
      startMeasure: 1,
      withCountIn: true,
      selectedPartIds: ['P1'],
      tempoMapRevision: 3,
      approvedJobId: 'approved',
      practiceSpeedPercent: 100,
    };
    let savedA4: number | undefined;
    authState.client.post.mockImplementation(async (_url: string, data: { concertAHz: number }) => {
      savedA4 = data.concertAHz;
      return { ...version, concertAHz: savedA4 };
    });
    authState.client.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/access')) return { role: 'leader' };
      if (url.includes('/tempomap')) return { data: map, revision: 3, repertoireId: 'song' };
      if (url.endsWith('/accompaniment/status'))
        return { draftJobId: null, approvedJobId: 'approved' };
      if (url.endsWith('/accompaniment')) return notes;
      if (url.endsWith('/practice-versions/take'))
        return { ...version, concertAHz: savedA4, accompaniment: notes };
      if (url.endsWith('/practice-versions'))
        return savedA4 ? [{ ...version, concertAHz: savedA4 }] : [];
      return null;
    });
    render(scoreView({ repertoireItemId: 'song' }));
    fireEvent.click(await screen.findByText('그룹 반주', { exact: true }));
    await screen.findByText('공유 반주 파일 · viola.musicxml');
    fireEvent.click(screen.getByText('반주 파트 · 클릭만'));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Viola' }));
    fireEvent.click(await screen.findByText('반주 기준음 · A4 442 Hz'));
    const select = screen.getByLabelText('반주 A4 기준음');
    fireEvent.change(select, { target: { value: '430' } });
    let finish: (() => void) | undefined;
    vi.mocked(controller.start).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: '이 마디부터 재생' }));
    await waitFor(() => expect(select).toBeDisabled());
    expect(controller.start).toHaveBeenCalledWith(
      1,
      1,
      true,
      expect.objectContaining({ concertAHz: 430 }),
      100,
      undefined,
    );
    await act(async () => finish!());
    await waitFor(() => expect(select).toBeEnabled());
    fireEvent.click(screen.getByText('그룹 연습 버전', { exact: true }));
    fireEvent.change(screen.getByLabelText('그룹 연습 버전 이름'), {
      target: { value: version.name },
    });
    fireEvent.click(screen.getByRole('button', { name: '그룹에 버전 저장' }));
    await waitFor(() =>
      expect(authState.client.post).toHaveBeenCalledWith(
        '/scores/score-1/practice-versions',
        expect.objectContaining({
          concertAHz: 430,
          approvedJobId: 'approved',
          selectedPartIds: ['P1'],
        }),
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: version.name }));
    await screen.findByText('그룹 연습 버전 · ' + version.name);
    expect(await screen.findByText('반주 기준음 · A4 430 Hz')).toBeInTheDocument();
    expect(screen.queryByLabelText('반주 A4 기준음')).toBeNull();
    // The version label can render before the pinned tempo map is bound to the player.
    const play = screen.getByRole('button', { name: '이 마디부터 재생' });
    await waitFor(() => expect(play).toBeEnabled());
    fireEvent.click(play);
    await waitFor(() => expect(controller.start).toHaveBeenCalledTimes(2));
    expect(vi.mocked(controller.start).mock.lastCall?.[3]?.concertAHz).toBe(430);
  });

  // The first cello note exceeds the 4/4 bar. Both parts are playable from bar two.
  const duetWithLongOpening =
    '<score-partwise><part-list>' +
    '<score-part id="A"><part-name>Viola</part-name></score-part>' +
    '<score-part id="B"><part-name>Cello</part-name></score-part></part-list>' +
    ['A', 'B']
      .map(
        (part) =>
          '<part id="' +
          part +
          '"><measure number="1"><attributes><divisions>1</divisions></attributes>' +
          '<note><pitch><step>A</step><octave>4</octave></pitch><duration>' +
          (part === 'A' ? '1' : '5') +
          '</duration></note></measure>' +
          '<measure number="2"><note><pitch><step>B</step><octave>4</octave></pitch><duration>1</duration></note></measure></part>',
      )
      .join('') +
    '</score-partwise>';

  function mountGroupDuet(withCountIn: boolean, role: 'leader' | 'member') {
    vi.stubGlobal('Blob', NodeBlob);
    authState.user = { id: 'player' };
    const record = {
      id: 'score-1',
      repertoireId: 'song',
      kind: 'part',
      instrument: 'Viola',
      filename: 'study.png',
      contentType: 'image/png',
      sizeBytes: 5,
      uploadStatus: 'ready',
      createdAt: 'now',
      updatedAt: 'now',
    };
    const version = {
      id: 'take',
      name: '두 파트',
      scoreId: 'score-1',
      kind: 'part',
      instrument: 'Viola',
      withCountIn,
      withBeatClicks: false,
      startMeasure: 2,
      selectedPartIds: ['A', 'B'],
      tempoMapRevision: 3,
      approvedJobId: 'approved',
      practiceSpeedPercent: 100,
    };
    const notes = {
      jobId: 'approved',
      sourceKind: 'file',
      fileName: 'duet.musicxml',
      musicXml: duetWithLongOpening,
    };
    let withdrawn = false;
    remoteScores.getScore.mockResolvedValue(record);
    remoteScores.listScores.mockResolvedValue([record]);
    authState.client.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/access')) return { role };
      if (url.includes('/tempomap')) return { data: map, revision: 3, repertoireId: 'song' };
      if (url.endsWith('/accompaniment/status'))
        return { draftJobId: null, approvedJobId: withdrawn ? null : 'approved' };
      if (url.endsWith('/accompaniment')) return withdrawn ? null : notes;
      if (url.endsWith('/practice-versions/take'))
        return { ...version, accompaniment: withdrawn ? null : notes };
      if (url.endsWith('/practice-versions')) return [version];
      return null;
    });
    render(scoreView({ repertoireItemId: 'song' }));
    return {
      withdraw: () => {
        withdrawn = true;
      },
      open: async () => {
        const group = await screen.findByText('그룹 연습 버전', { exact: true });
        if (!group.closest('details')?.open) fireEvent.click(group);
        fireEvent.click(await screen.findByRole('button', { name: version.name }));
        await screen.findByText('그룹 연습 버전 · ' + version.name);
      },
    };
  }

  it.each([true, false])(
    'drops withdrawn audio and reapplies the saved count-in (%s) when reopening the same group version',
    async (withCountIn) => {
      const version = mountGroupDuet(withCountIn, 'member');
      await version.open();
      fireEvent.click(await screen.findByText('반주 파트 · 2개 선택'));
      fireEvent.click(await screen.findByRole('checkbox', { name: 'Cello' }));
      expect(screen.getByText('반주 파트 · 1개 선택')).toBeInTheDocument();
      fireEvent.click(screen.getByLabelText('시작 전 예비박'));
      fireEvent.click(screen.getByRole('button', { name: '이 마디부터 재생' }));
      await waitFor(() => expect(controller.start).toHaveBeenCalledOnce());
      expect(vi.mocked(controller.start).mock.lastCall?.[2]).toBe(!withCountIn);
      expect(vi.mocked(controller.start).mock.lastCall?.[3]?.parts.map((part) => part.id)).toEqual([
        'A',
      ]);
      const exit = screen.getByText('현재 프로젝트 악보 설정으로');
      await waitFor(() => expect(exit).toBeEnabled());
      fireEvent.click(exit);
      await waitFor(() => expect(screen.queryByText('그룹 연습 버전 · 두 파트')).toBeNull());
      version.withdraw();
      await version.open();
      await screen.findByText(/이 버전은 클릭만 재생합니다/);
      expect(screen.queryByText(/반주 파트 · \d개 선택/)).toBeNull();
      expect(screen.queryByLabelText('반주 중 메트로놈 클릭')).toBeNull();
      expect(screen.getByLabelText('시작 전 예비박')).toHaveProperty('checked', withCountIn);
      const start = screen.getByRole('button', { name: '이 마디부터 재생' });
      await waitFor(() => expect(start).toBeEnabled());
      fireEvent.click(start);
      await waitFor(() => expect(controller.start).toHaveBeenCalledTimes(2));
      expect(controller.start).toHaveBeenLastCalledWith(
        2,
        1,
        withCountIn,
        undefined,
        100,
        undefined,
      );
    },
  );

  it.each(['local', 'group'])(
    'uses the same accompaniment limits for a loop, playback and a %s version',
    async (target) => {
      const shared = target === 'group';
      if (shared) {
        mountGroupDuet(true, 'leader');
        fireEvent.click(await screen.findByText('그룹 반주'));
      } else {
        vi.stubGlobal('Blob', NodeBlob);
        database.getScore.mockResolvedValue({
          ...makeScore(),
          tempoMapId: map.id,
          accompaniment: { name: 'duet.musicxml', xml: new Blob([duetWithLongOpening]) },
        });
        render(scoreView());
      }
      const measure = await screen.findByLabelText('현재 마디');
      fireEvent.change(measure, { target: { value: '2' } });
      fireEvent.click(await screen.findByText('반주 파트 · 클릭만'));
      fireEvent.click(await screen.findByRole('checkbox', { name: 'Cello' }));
      await screen.findByText('반주 파트 · 1개 선택');
      fireEvent.click(
        screen.getByText(shared ? '그룹 연습 버전' : '내 연습 라이브러리', { exact: true }),
      );
      fireEvent.change(screen.getByLabelText(shared ? '그룹 연습 버전 이름' : '연습 버전 이름'), {
        target: { value: '파트 점검' },
      });
      const save = screen.getByText(shared ? '그룹에 버전 저장' : '현재 설정을 버전으로 저장');
      const play = screen.getByRole('button', { name: '이 마디부터 재생' });
      await waitFor(() => expect(save).toBeEnabled());
      expect(play).toBeEnabled();
      const panel = screen.getByText(/연습 구간 · 전체 악보/);
      fireEvent.click(panel);
      const loop = within(panel.closest('details')!);
      fireEvent.change(loop.getByLabelText('시작 마디'), { target: { value: '1' } });
      fireEvent.change(loop.getByLabelText('끝 마디'), { target: { value: '2' } });
      fireEvent.click(loop.getByText('구간 적용'));
      expect(loop.getByRole('alert')).toHaveTextContent('Cello의 1마디');
      expect(screen.getByText(/연습 구간 · 전체 악보/)).toBeInTheDocument();
      fireEvent.change(measure, { target: { value: '1' } });
      expect(await screen.findByText(/반주를 확인한 뒤 재생/)).toBeInTheDocument();
      expect(save).toBeDisabled();
      expect(play).toBeDisabled();
      fireEvent.click(save);
      fireEvent.click(play);
      expect(authState.client.post).not.toHaveBeenCalled();
      expect(database.createPracticeVersion).not.toHaveBeenCalled();
      expect(controller.start).not.toHaveBeenCalled();
      fireEvent.change(measure, { target: { value: '2' } });
      fireEvent.change(loop.getByLabelText('시작 마디'), { target: { value: '2' } });
      fireEvent.change(loop.getByLabelText('연주 횟수'), { target: { value: '2' } });
      fireEvent.click(loop.getByText('구간 적용'));
      expect(await screen.findByText(/연습 구간 · 2–2마디 · 2회/)).toBeInTheDocument();
      expect(save).toBeEnabled();
      fireEvent.click(screen.getByText('악보 정보 · 번호 보정'));
      fireEvent.change(screen.getByLabelText('악기'), { target: { value: 'Cello II' } });
      if (shared) {
        remoteScores.updateScoreSettings.mockResolvedValueOnce({
          score: { ...(await remoteScores.getScore()), instrument: 'Cello II' },
          measureMap: {
            revision: 1,
            map: { scoreId: 'score-1', measureNumberOffset: 0, regions: [] },
          },
        });
      }
      fireEvent.click(screen.getByText('정보 저장'));
      await waitFor(() =>
        expect(
          shared ? remoteScores.updateScoreSettings : database.putScoreSettings,
        ).toHaveBeenCalledOnce(),
      );
      await waitFor(() => expect(screen.getByLabelText('악기')).toBeEnabled());
      expect(screen.getByText(/연습 구간 · 2–2마디 · 2회/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '선택 구간 재생' }));
      await waitFor(() => expect(controller.start).toHaveBeenCalledOnce());
      const expectedLoop = { startMeasure: 2, endMeasure: 2, times: 2 };
      expect(vi.mocked(controller.start).mock.lastCall?.[5]).toEqual(expectedLoop);
      expect(vi.mocked(controller.start).mock.lastCall?.[3]?.parts.map((part) => part.id)).toEqual([
        'B',
      ]);
      const expected = expect.objectContaining({
        startMeasure: 2,
        practiceLoop: expectedLoop,
        selectedPartIds: ['B'],
      });
      await waitFor(() => expect(save).toBeEnabled());
      if (shared) authState.client.post.mockResolvedValueOnce({ id: 'saved' });
      fireEvent.click(save);
      if (shared) {
        await waitFor(() =>
          expect(authState.client.post).toHaveBeenCalledWith(
            '/scores/score-1/practice-versions',
            expected,
          ),
        );
      } else {
        await waitFor(() => expect(database.createPracticeVersion).toHaveBeenCalledWith(expected));
      }
    },
  );

  it.each(['list', 'index'])(
    'keeps downloaded scores when leaving the page during a pending %s read',
    async (stage) => {
      authState.user = { id: 'player' };
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      remoteScores.listScores.mockImplementationOnce(async () => {
        if (stage === 'list') await pending;
        return [];
      });
      database.listCachedScoreIds.mockImplementation(async () => {
        if (stage === 'index') await pending;
        return ['still-on-device'];
      });
      const view = render(
        <MemoryRouter initialEntries={['/repertoire/song/scores']}>
          <Routes>
            <Route path="/repertoire/:repertoireItemId/scores" element={<ScoresPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await waitFor(() =>
        expect(
          stage === 'list' ? remoteScores.listScores : database.listCachedScoreIds,
        ).toHaveBeenCalledOnce(),
      );
      const listSignal: unknown = remoteScores.listScores.mock.calls[0]?.[2];
      const accessSignal: unknown = authState.client.get.mock.calls.find(
        ([path]) => path === '/repertoire/song/access',
      )?.[1];
      view.unmount();
      await act(async () => release());
      expect(database.deleteScore).not.toHaveBeenCalled();
      if (stage === 'list') expect(database.listCachedScoreIds).not.toHaveBeenCalled();
      expect(listSignal).toMatchObject({ aborted: true });
      expect(accessSignal).toMatchObject({ aborted: true });
    },
  );

  it('keeps the session route, pinned revision, and audio owner while changing scores and following transport', async () => {
    authState.user = { id: 'player' };
    const records = ['score-1', 'score-2'].map((id): ScoreApi.ScoreRecord => ({
      id,
      repertoireId: 'shared-song',
      kind: 'part',
      instrument: id,
      filename: `${id}.png`,
      contentType: 'image/png',
      sizeBytes: 5,
      uploadStatus: 'ready',
      createdAt: '2026-09-28T00:00:00.000Z',
      updatedAt: '2026-09-28T00:00:00.000Z',
    }));
    database.listCachedScoreIds.mockResolvedValue(['score-1', 'stale-score']);
    remoteScores.listScores.mockResolvedValue(records);
    remoteScores.getScore.mockImplementation(async (_client, id: string) =>
      records.find((score) => score.id === id),
    );
    remoteScores.getMeasureMap.mockImplementation(async (_client, scoreId: string) => ({
      revision: 1,
      map: {
        scoreId,
        measureNumberOffset: 0,
        regions: [1, 3, 5].map((number) => ({
          id: String(number),
          page: 1,
          measureNumber: number,
          rect: { x: 0.1, y: number / 10, w: 0.6, h: 0.1 },
        })),
      },
    }));
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    remoteScores.listRepertoireAnnotations.mockResolvedValue([
      {
        id: 'from-first-part',
        authorId: 'player',
        scoreId: 'score-1',
        revision: 1,
        kind: 'text',
        page: 1,
        measureNumber: 3,
        scope: 'project',
        payload: { anchorType: 'measure', text: 'rejoin here', x: 0.3, y: 0.35 },
      },
    ]);
    const sessionActions = document.createElement('div');
    const synchronizedPlayback = { ...controller, tempoMap: { ...map, revision: 2 } };
    const view = render(
      scoreView(
        { repertoireItemId: 'shared-song', synchronizedPlayback, sessionActions },
        '/session/room',
      ),
    );
    expect(await screen.findByRole('tab', { name: 'score-1', selected: true })).toBeInTheDocument();
    expect(database.listCachedScoreIds).toHaveBeenCalledWith('shared-song', { userId: 'player' });
    expect(database.deleteScore).toHaveBeenCalledWith('stale-score', { userId: 'player' });
    expect(database.deleteScore).not.toHaveBeenCalledWith('score-1', { userId: 'player' });
    expect(database.listScoreSummaries).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: 'score-2' }));
    await screen.findByRole('tab', { name: 'score-2', selected: true });
    expect(screen.getByLabelText('현재 경로')).toHaveTextContent('/session/room');
    expect(screen.queryByRole('button', { name: '이 마디부터 재생' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '마디 구간 편집' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^3마디$/ }));
    expect(sessionActions.querySelector('button')).toHaveTextContent('재생 위치로 돌아가기');
    view.rerender(
      scoreView(
        {
          repertoireItemId: 'shared-song',
          sessionActions,
          synchronizedPlayback: {
            ...synchronizedPlayback,
            playing: true,
            position: { ...controller.position, measureNumber: 5, sectionId: 'fast', beatCount: 3 },
          },
        },
        '/session/room',
      ),
    );
    await waitFor(() => expect(screen.getByLabelText('현재 마디')).toHaveValue(5));
    expect(sessionActions).toBeEmptyDOMElement();
    expect(view.container.querySelector('[data-browsed="true"]')).toBeNull();
    expect(screen.getByLabelText('현재 마디')).toHaveAttribute('readonly');
    const otherBar = screen.getByRole('button', { name: /^3마디$/ });
    fireEvent.click(otherBar);
    expect(otherBar).toHaveAttribute('aria-current', 'true');
    expect(view.container.querySelector('[data-browsed="true"]')).toHaveAttribute(
      'data-score-measure',
      '3',
    );
    expect(view.container.querySelector('.measure-region--current')).toHaveAttribute(
      'data-score-measure',
      '5',
    );
    expect(screen.getByLabelText('현재 마디')).toHaveValue(5);
    const resume = sessionActions.querySelector('button');
    expect(resume).toHaveTextContent('재생 위치로 돌아가기');
    fireEvent.click(resume!);
    expect(sessionActions).toBeEmptyDOMElement();
    expect(view.container.querySelector('.score-page-surface')).toHaveFocus();
    expect(screen.getByRole('button', { name: /^5마디$/ })).toHaveAttribute('aria-current', 'true');
    expect(view.container.querySelector('[data-browsed="true"]')).toBeNull();
    expect(screen.getByText('세션 r2 · 5마디를 따라갑니다.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '텍스트' }));
    fireEvent.click(await screen.findByRole('button', { name: /score-1 원본 열기/ }));
    await screen.findByRole('tab', { name: 'score-1', selected: true });
    await waitFor(() =>
      expect(view.container.querySelector('[data-browsed="true"]')).toHaveAttribute(
        'data-score-measure',
        '3',
      ),
    );
    expect(screen.getByLabelText('현재 경로')).toHaveTextContent('/session/room');
    expect(screen.getByLabelText('현재 마디')).toHaveValue(5);
    expect(sessionActions.querySelector('button')).toHaveTextContent('재생 위치로 돌아가기');
    fireEvent.click(sessionActions.querySelector('button')!);
    expect(screen.getByRole('button', { name: /^5마디$/ })).toHaveAttribute('aria-current', 'true');
    expect(authState.client.get).not.toHaveBeenCalledWith(expect.stringContaining('/tempomap'));
    expect(useMetronome).not.toHaveBeenCalled();
    expect(controller.start).not.toHaveBeenCalled();
    expect(controller.stop).not.toHaveBeenCalled();
  });

  const sharedSong = 'shared-song';
  const emptyMessage = /아직 저장된 템포맵이 없습니다/;
  const tempoUrl = '/repertoire/' + sharedSong + '/tempomap';

  function openRemote(
    role: 'leader' | 'member',
    options: {
      latestError?: Error;
      readLatest?: () => unknown;
      candidate?: boolean;
      history?: unknown;
      readHistory?: () => unknown;
      historyError?: Error;
      scoreXml?: boolean;
      sibling?: boolean;
    } = {},
  ) {
    authState.user = { id: 'viewer' };
    const score: ScoreApi.ScoreRecord = {
      id: 'score-1',
      repertoireId: sharedSong,
      kind: 'full',
      instrument: '',
      filename: options.scoreXml ? '원본.musicxml' : '원본.png',
      contentType: options.scoreXml ? 'application/vnd.recordare.musicxml+xml' : 'image/png',
      sizeBytes: 5,
      uploadStatus: 'ready',
      createdAt: '2026-09-28T00:00:00Z',
      updatedAt: '2026-09-28T00:00:00Z',
    };
    remoteScores.listScores.mockResolvedValue(
      options.sibling ? [score, { ...score, id: 'score-2', filename: '이전 파트.png' }] : [score],
    );
    remoteScores.getScore.mockImplementation(async (_client: unknown, id: string) =>
      options.sibling && id === 'score-2' ? { ...score, id, filename: '이전 파트.png' } : score,
    );
    authState.client.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/access')) return { role };
      if (url === tempoUrl) {
        if (options.readLatest) return options.readLatest();
        throw options.latestError ?? new ApiError(404, { detail: 'Tempo map not found' });
      }
      if (url === tempoUrl + '/history') {
        if (options.historyError) throw options.historyError;
        return options.readHistory ? options.readHistory() : (options.history ?? []);
      }
      if (url.endsWith('/accompaniment/status'))
        return { draftJobId: options.candidate ? 'new-omr' : null, approvedJobId: 'approved-omr' };
      if (url.endsWith('/accompaniment?draftJobId=new-omr'))
        return {
          jobId: 'new-omr',
          musicXml:
            '<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note></measure></part></score-partwise>',
        };
      if (url.endsWith('/accompaniment'))
        return {
          jobId: 'approved-omr',
          musicXml: '<score-partwise><part id="P"><measure number="1"/></part></score-partwise>',
        };
      if (url.endsWith('/omr-drafts/latest')) return null;
      return [];
    });
    return render(scoreView({ repertoireItemId: sharedSong }));
  }

  it('draws each readable archived stroke and explains unavailable originals without editable blank text', async () => {
    const { annotationFromRecord } = await import('../lib/scoreApi');
    const old = {
      scoreId: 'score-1',
      authorId: 'viewer',
      authorName: '악장',
      scope: 'private' as const,
      revision: 1,
      createdAt: '2026-12-30',
      updatedAt: '2026-12-30',
    };
    remoteScores.listRepertoireAnnotations.mockResolvedValue([
      annotationFromRecord({
        ...old,
        id: 'recover',
        data: {
          page: 1,
          strokes: [
            [
              [0.2, 0.3],
              [0.4, 0.5],
            ],
            {
              points: [
                { x: 0.3, y: 0.5 },
                { x: 0.6, y: 0.7 },
              ],
            },
          ],
        },
      }),
      annotationFromRecord({ ...old, id: 'missing', data: { strokes: [] } }),
    ]);
    const view = openRemote('leader');
    const notice = await screen.findByText(/이전 펜 필기 2건.*복원하지 못한 획/);
    fireEvent.click(notice);
    expect(screen.getByText(/확인 가능한 획 없음/)).toHaveTextContent('악장 · 나만 보기');
    expect(screen.getByText(/2획 복원/)).toHaveTextContent('1쪽');
    await waitFor(() =>
      expect(view.container.querySelectorAll('.annotation-pen--private')).toHaveLength(2),
    );
    expect(view.container.querySelectorAll('.annotation-text')).toHaveLength(0);
    expect(screen.getByRole('button', { name: '이전 필기 원본 저장 · missing' })).toBeEnabled();
  });

  it('clears the selected score on delete 404 without reopening a sibling from the stale list', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      openRemote('leader', { sibling: true });
      await screen.findByText('악보 정보 · 번호 보정');
      remoteScores.listScores.mockResolvedValue([]);
      authState.client.delete.mockRejectedValueOnce(
        new ApiError(404, { detail: 'score not found' }),
      );
      fireEvent.click(screen.getByText('악보 정보 · 번호 보정'));
      fireEvent.click(screen.getByRole('button', { name: '이 악보 삭제' }));
      await waitFor(() =>
        expect(database.deleteScore).toHaveBeenCalledWith('score-1', { userId: 'viewer' }),
      );
      expect(authState.client.delete).toHaveBeenCalledWith('/scores/score-1');
      // The list and the router transition need not commit on the same frame.
      expect(await screen.findByText('악보를 추가하세요')).toBeInTheDocument();
      await waitFor(() => expect(screen.getByLabelText('현재 경로').textContent).toBe('/scores'));
      expect(remoteScores.listScores).toHaveBeenCalledTimes(2);
      expect(remoteScores.getScoreSettings.mock.calls.some(([, id]) => id === 'score-2')).toBe(
        false,
      );
      expect(screen.queryByText('이 악보 삭제')).toBeNull();
    } finally {
      confirm.mockRestore();
    }
  });

  it('keeps the draft source after closing a preview and separates it from a different file', async () => {
    vi.stubGlobal('File', NodeFile);
    vi.stubGlobal('Blob', NodeBlob);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      remoteScores.createMusicXmlDraft.mockResolvedValue({ ...map, warnings: [] });
      openRemote('leader');
      fireEvent.click(await screen.findByText('그룹 반주'));
      const select = await screen.findByLabelText('공유할 반주 파일');
      for (const name of ['A.musicxml', 'B.musicxml']) {
        fireEvent.change(select, { target: { files: [new File([violaA4], name)] } });
        fireEvent.click(
          await screen.findByRole('button', { name: '파일을 서버로 보내 박자와 마디 검토' }),
        );
        const title = await screen.findByText(name + ' 템포맵 초안');
        const review = title.closest('.score-draft-review')!;
        expect(review).toHaveTextContent('원본.png · 기기 파일 · ' + name);
        fireEvent.click(screen.getByRole('button', { name: '미리듣기 닫기' }));
        await waitFor(() => expect(review).toHaveTextContent('현재 반주와 다른 자료'));
        expect(review).toHaveTextContent(name);
      }
      expect(authState.client.put).not.toHaveBeenCalled();
      expect(remoteScores.createMusicXmlDraft).toHaveBeenCalledTimes(2);
    } finally {
      confirm.mockRestore();
    }
  });

  it('explains default tempo, aligned gaps and offset positions before approving a draft', async () => {
    const offset = 'measure 2: mid-measure tempo/navigation offset applied at boundary';
    remoteScores.createMusicXmlDraft.mockResolvedValueOnce({
      ...map,
      warnings: [
        'tempo not found; quarter=100 draft default applied',
        'parts contain missing measures; aligned by their written measure numbers',
        'B 파트의 누락 마디 1개(순서 2마디)는 해당 파트만 쉽니다.',
        offset,
      ],
    });
    openRemote('leader');
    fireEvent.click(await screen.findByText('그룹 반주'));
    fireEvent.click(await screen.findByText('인식한 악보를 서버로 보내 박자와 마디 검토'));
    await screen.findByText('인식한 구간과 이동 지시 검토');
    expect(screen.getByText(/템포 표시가 없어 4분음표 기준 100 BPM/)).toBeVisible();
    expect(screen.getByText(/악보 번호로 누락 마디의 위치를 맞췄습니다/)).toBeVisible();
    expect(screen.getByText(/B 파트의 누락 마디/)).toBeVisible();
    expect(screen.queryByText(/첫 파트의 누락/)).toBeNull();
    const raw = screen.getByText(offset);
    expect(raw).not.toHaveAttribute('open');
    fireEvent.click(within(raw).getByText('분석 원문'));
    expect(raw).toHaveAttribute('open');
    expect(screen.getByText(/악보 2마디 · 마디 안의 템포·이동 지시를 마디 경계에서/)).toBeVisible();
    expect(authState.client.put).not.toHaveBeenCalled();
  });

  it.each([
    {
      title: 'D.C. al Fine',
      totalMeasures: 6,
      jumps: [{ type: 'dc', atMeasure: 6, alFine: 3 }],
      details: ['6마디 D.C. · Fine 3마디'],
      meter: '4/4',
      beatUnit: 'quarter',
      label: '4분음표',
      route: [1, 2, 3, 4, 5, 6, 1, 2, 3],
      seconds: 18,
    },
    {
      title: 'D.S. al Coda',
      totalMeasures: 7,
      jumps: [
        { type: 'ds', atMeasure: 6, segnoMeasure: 2, alCoda: true },
        { type: 'coda', toCodaMeasure: 4, codaMeasure: 7 },
      ],
      details: ['6마디 D.S. → 2마디 · al Coda', 'To Coda 4 → 7마디'],
      meter: '4/4',
      beatUnit: 'half',
      label: '2분음표',
      route: [1, 2, 3, 4, 5, 6, 2, 3, 4, 7],
      seconds: 10,
    },
    {
      title: 'nested repeats',
      totalMeasures: 4,
      jumps: [
        { type: 'repeat', startMeasure: 1, endMeasure: 4, times: 2 },
        { type: 'repeat', startMeasure: 2, endMeasure: 3, times: 2 },
      ],
      details: ['도돌이 1–4마디 × 2', '도돌이 2–3마디 × 2'],
      meter: '6/8',
      beatUnit: 'eighth',
      label: '8분음표',
      route: [1, 2, 3, 2, 3, 4, 1, 2, 3, 2, 3, 4],
      seconds: 36,
    },
    {
      title: 'volta',
      totalMeasures: 4,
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
      ],
      details: ['1회차 3–3마디', '2회차 4–4마디'],
      meter: '6/8',
      beatUnit: 'dottedQuarter',
      label: '점4분음표',
      route: [1, 2, 3, 1, 2, 4],
      seconds: 6,
    },
  ])(
    'keeps the reviewed $title route and $label timing in the first project save',
    async ({ title, totalMeasures, jumps, details, meter, beatUnit, label, route, seconds }) => {
      const [num, denom] = meter.split('/').map(Number);
      remoteScores.createMusicXmlDraft.mockResolvedValueOnce({
        title,
        totalMeasures,
        jumps,
        sections: [
          {
            startMeasure: 1,
            endMeasure: totalMeasures,
            timeSignature: { num, denom },
            bpm: 120,
            beatUnit,
          },
        ],
        countIn: map.countIn,
        warnings: [],
      });
      let sent: TempoMap | undefined;
      authState.client.put.mockImplementationOnce(
        async (_url: string, request: { data: TempoMap }) => {
          sent = request.data;
          return { revision: 1, data: { ...request.data, revision: 1 } };
        },
      );
      openRemote('leader');
      const group = await screen.findByText('그룹 반주');
      fireEvent.click(group);
      fireEvent.click(await screen.findByText('인식한 악보를 서버로 보내 박자와 마디 검토'));
      const summary = await screen.findByText('인식한 구간과 이동 지시 검토');
      fireEvent.click(summary);
      const review = summary.closest('details')!;
      expect(review).toHaveTextContent(meter + '박자 · ' + label + ' 120 BPM');
      for (const description of details) expect(review).toHaveTextContent(description);
      fireEvent.click(within(review).getByText('실제 연주 마디 순서'));
      expect(within(review).getByText(route.join(' → '))).toBeVisible();
      fireEvent.click(screen.getByText('템포맵으로 저장'));
      await waitFor(() => expect(screen.queryByText('초안 버리기')).toBeNull());
      expect(sent).toBeDefined();
      const timeline = expandTimeline(sent!);
      expect(timeline.entries.map((entry) => entry.measureNumber)).toEqual(route);
      expect(timeline.totalDurationSec).toBeCloseTo(seconds);
    },
  );

  it('rebuilds a discarded or conflicting draft from the same project file and saves against the latest revision', async () => {
    vi.stubGlobal('Blob', NodeBlob);
    vi.stubGlobal('File', NodeFile);
    const engraving = vi
      .spyOn(await import('../lib/musicxml'), 'renderMusicXml')
      .mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    let revision = 3;
    try {
      remoteScores.downloadScore.mockResolvedValue(new Blob([violaA4]));
      remoteScores.createMusicXmlDraft.mockResolvedValue({
        title: '검토본',
        totalMeasures: map.totalMeasures,
        sections: map.sections,
        jumps: [],
        countIn: map.countIn,
        warnings: [],
      });
      authState.client.put
        .mockRejectedValueOnce(new ApiError(409, { detail: 'Conflict' }))
        .mockImplementation(async (_url: string, request: { data: TempoMap }) => ({
          revision: 5,
          data: { ...request.data, revision: 5 },
        }));
      openRemote('leader', {
        scoreXml: true,
        readLatest: () => ({ data: { ...map, repertoireItemId: sharedSong, revision }, revision }),
      });
      const analyze = await screen.findByText('이 파일로 템포맵 다시 분석');
      fireEvent.click(analyze);
      fireEvent.click(await screen.findByText('초안 버리기'));
      expect(authState.client.put).not.toHaveBeenCalled();
      fireEvent.click(analyze);
      expect(await screen.findByText(/검토를 시작한 버전 3/)).toBeInTheDocument();
      revision = 4;
      fireEvent.click(screen.getByText('템포맵으로 저장'));
      await waitFor(() =>
        expect(notify).toHaveBeenCalledWith(
          expect.objectContaining({
            description: expect.stringContaining('이 파일로 템포맵 다시 분석'),
          }),
        ),
      );
      expect(authState.client.put).toHaveBeenCalledWith(
        tempoUrl,
        expect.objectContaining({ expectedRevision: 3 }),
      );
      let rejectAnalysis: ((reason: Error) => void) | undefined;
      remoteScores.createMusicXmlDraft.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectAnalysis = reject;
          }),
      );
      fireEvent.click(analyze);
      await waitFor(() => expect(rejectAnalysis).toBeDefined());
      expect(screen.getByText('초안 버리기')).toBeDisabled();
      expect(screen.getByLabelText('가져올 악보 파일')).toBeDisabled();
      const locked = screen.getByText('템포맵으로 저장');
      expect(locked).toBeDisabled();
      fireEvent.click(locked);
      expect(authState.client.put).toHaveBeenCalledOnce();
      await act(async () => rejectAnalysis?.(new ApiError(503, {})));
      await waitFor(() => expect(locked).toBeEnabled());
      expect(screen.getByText(/검토를 시작한 버전 3/)).toBeInTheDocument();
      fireEvent.click(analyze);
      expect(await screen.findByText(/검토를 시작한 버전 4/)).toBeInTheDocument();
      expect(confirm).toHaveBeenCalledTimes(2);
      fireEvent.click(screen.getByText('템포맵으로 저장'));
      await waitFor(() => expect(screen.queryByText('초안 버리기')).not.toBeInTheDocument());
      expect(authState.client.put).toHaveBeenLastCalledWith(tempoUrl, {
        expectedRevision: 4,
        data: expect.objectContaining({ id: map.id, repertoireItemId: sharedSong }),
      });
      expect(remoteScores.downloadScore).toHaveBeenCalledOnce();
      expect(remoteScores.createMusicXmlDraft).toHaveBeenCalledTimes(4);
      const file = remoteScores.createMusicXmlDraft.mock.calls[3]![2] as File;
      expect(await file.text()).toBe(violaA4);
      expect(authState.client.post).not.toHaveBeenCalled();
    } finally {
      engraving.mockRestore();
      confirm.mockRestore();
    }
  });

  it('enables playback of the acknowledged first revision and clears its empty notice after saving an OMR MusicXML draft', async () => {
    remoteScores.createMusicXmlDraft.mockResolvedValue({
      title: '인식한 음악',
      totalMeasures: map.totalMeasures,
      sections: map.sections,
      jumps: [],
      countIn: map.countIn,
      warnings: [],
    });
    let acknowledge: (() => void) | undefined;
    authState.client.put.mockImplementation(
      (_url: string, request: { data: TempoMap }) =>
        new Promise((resolve) => {
          acknowledge = () => resolve({ revision: 1, data: { ...request.data, revision: 1 } });
        }),
    );
    let finishEarlierRead: (() => void) | undefined;
    let delayHistory = false;
    openRemote('leader', {
      readHistory: () =>
        delayHistory
          ? new Promise<unknown[]>((resolve) => {
              finishEarlierRead = () => resolve([]);
            })
          : [],
    });
    const initial = await screen.findByText(emptyMessage);
    expect(initial.closest('[role="alert"]')).toBeNull();
    const play = screen.getByRole('button', { name: '이 마디부터 재생' });
    expect(play).toBeDisabled();
    expect(screen.getByRole('button', { name: '마디 구간 편집' })).toBeEnabled();
    expect(authState.client.get).toHaveBeenCalledWith(tempoUrl + '/history');
    const groupPreview = screen.getByText('그룹 반주');
    fireEvent.click(groupPreview);
    const group = within(groupPreview.closest('details')!);
    fireEvent.click(
      await group.findByRole(
        'button',
        { name: '인식한 악보를 서버로 보내 박자와 마디 검토' },
        { timeout: 4000 },
      ),
    );
    const save = await screen.findByRole('button', { name: '템포맵으로 저장' });
    expect(remoteScores.createMusicXmlDraft).toHaveBeenCalledWith(
      authState.client,
      sharedSong,
      expect.any(File),
    );
    fireEvent.click(save);
    await waitFor(() =>
      expect(authState.client.put).toHaveBeenCalledWith(tempoUrl, {
        expectedRevision: 0,
        data: expect.objectContaining({ repertoireItemId: sharedSong, totalMeasures: 8 }),
      }),
    );
    expect(play).toBeDisabled();
    const upload = screen.getByLabelText('가져올 악보 파일');
    const analyze = group.getByText('인식한 악보를 서버로 보내 박자와 마디 검토');
    const discard = screen.getByText('초안 버리기');
    expect(discard).toBeDisabled();
    expect(upload).toBeDisabled();
    expect(analyze).toBeDisabled();
    fireEvent.click(discard);
    fireEvent.click(analyze);
    expect(remoteScores.createMusicXmlDraft).toHaveBeenCalledOnce();
    expect(authState.client.put).toHaveBeenCalledOnce();
    delayHistory = true;
    fireEvent.click(screen.getByRole('button', { name: '템포맵 다시 불러오기' }));
    await waitFor(() => expect(finishEarlierRead).toBeDefined());
    await act(async () => acknowledge?.());
    await waitFor(() => expect(play).toBeEnabled());
    expect(upload).toBeEnabled();
    expect(analyze).toBeEnabled();
    expect(screen.queryByText('초안 버리기')).toBeNull();
    await act(async () => finishEarlierRead?.());
    expect(play).toBeEnabled();
    expect(screen.queryByText(emptyMessage)).toBeNull();
    expect(screen.queryByText('Tempo map not found')).toBeNull();
    expect(useMetronome).toHaveBeenLastCalledWith(
      expect.objectContaining({
        revision: 1,
        repertoireItemId: sharedSong,
        sections: map.sections,
      }),
      'score',
    );
    fireEvent.click(play);
    expect(controller.start).toHaveBeenCalledTimes(1);
  });

  it('explains the confirmed empty project to a member without allowing playback or edits', async () => {
    openRemote('member');
    await screen.findByText(emptyMessage);
    expect(await screen.findByText(/프로젝트 리더에게/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '이 마디부터 재생' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '마디 구간 편집' })).toBeDisabled();
    expect(authState.client.put).not.toHaveBeenCalled();
  });

  it.each([
    ['forbidden latest', { latestError: new ApiError(403, { detail: '권한 없음' }) }, false],
    ['failed latest', { latestError: new ApiError(500, { detail: '서버 오류' }) }, false],
    ['forbidden history', { historyError: new ApiError(403, { detail: '목록 권한 없음' }) }, true],
    ['failed history', { historyError: new ApiError(500, { detail: '목록 서버 오류' }) }, true],
    [
      'history network failure',
      { historyError: connectionFailure(new TypeError('연결 불가')) },
      true,
    ],
    ['ill-formed history', { history: {} }, true],
    ['history contains a revision', { history: [{ revision: 1 }] }, true],
  ] as const)(
    'retains an error for %s without claiming an empty map or taking an offline fallback',
    async (_name, options, shouldReadHistory) => {
      openRemote('leader', options);
      const failure = await screen.findByText('재생 템포맵을 준비하지 못했습니다.');
      expect(failure.closest('[role="alert"]')).not.toBeNull();
      expect(screen.queryByText(emptyMessage)).toBeNull();
      expect(screen.getByRole('button', { name: '이 마디부터 재생' })).toBeDisabled();
      expect(authState.client.get.mock.calls.some(([url]) => url === tempoUrl + '/history')).toBe(
        shouldReadHistory,
      );
      expect(database.getTempoMapForRepertoire).not.toHaveBeenCalled();
    },
  );

  it('uses the signed-in viewer’s snapshot only when the tempo request fails on the network', async () => {
    const cached = { ...map, id: 'previous', repertoireItemId: sharedSong, revision: 7 };
    database.getTempoMapForRepertoire.mockResolvedValue(cached);
    openRemote('member', { latestError: connectionFailure(new TypeError('연결 불가')) });
    expect(await screen.findByText(/저장된 템포맵으로 재생합니다/)).toBeInTheDocument();
    expect(database.getTempoMapForRepertoire).toHaveBeenCalledWith(sharedSong, {
      userId: 'viewer',
    });
    expect(screen.queryByText(emptyMessage)).toBeNull();
    expect(screen.getByRole('button', { name: '이 마디부터 재생' })).toBeEnabled();
    expect(useMetronome).toHaveBeenLastCalledWith(cached, 'score');
  });

  it.each(['latest', 'empty'] as const)(
    'keeps cached practice and the original download while approval waits for a confirmed %s response',
    async (recovery) => {
      vi.stubGlobal('Blob', NodeBlob);
      const cached = { ...map, repertoireItemId: sharedSong, revision: 3 };
      database.getTempoMapForRepertoire.mockResolvedValue(cached);
      let online = false;
      openRemote('leader', {
        candidate: true,
        readLatest: () => {
          if (!online) throw connectionFailure(new TypeError('연결 불가'));
          if (recovery === 'empty') throw new ApiError(404, { detail: 'tempo map not found' });
          return { data: { ...cached, revision: 4 }, revision: 4 };
        },
      });
      expect(await screen.findByText('저장된 템포맵을 사용합니다.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '이 마디부터 재생' })).toBeEnabled();
      const groupPreview = screen.getByText('그룹 반주');
      fireEvent.click(groupPreview);
      const group = within(groupPreview.closest('details')!);
      fireEvent.click(
        await group.findByRole('button', { name: '인식한 반주 검토' }, { timeout: 4000 }),
      );
      expect(await group.findByRole('link', { name: '원본 MusicXML 다운로드' })).toHaveAttribute(
        'href',
      );
      fireEvent.click(group.getByText(/^반주 파트 ·/));
      fireEvent.click(await group.findByRole('checkbox', { name: 'Piano' }));
      const share = group.getByRole('button', { name: '검토한 반주 공유' });
      expect(share).toBeDisabled();
      fireEvent.click(share);
      expect(authState.client.put).not.toHaveBeenCalled();
      online = true;
      fireEvent.click(screen.getByRole('button', { name: '템포맵 다시 불러오기' }));
      await waitFor(() => expect(screen.queryByText('저장된 템포맵을 사용합니다.')).toBeNull());
      if (recovery === 'empty') await screen.findByText(emptyMessage);
      else
        await waitFor(() =>
          expect(useMetronome).toHaveBeenLastCalledWith({ ...cached, revision: 4 }, 'score'),
        );
      expect(await group.findByRole('checkbox', { name: 'Piano' })).toBeChecked();
      await waitFor(() =>
        expect(group.getByRole('button', { name: '검토한 반주 공유' })).toBeEnabled(),
      );
      expect(authState.client.put).not.toHaveBeenCalled();
    },
  );

  it('keeps the selected corrected file when only the tempo map is retried', async () => {
    vi.stubGlobal('Blob', NodeBlob);
    let online = false;
    const recovered = { ...map, repertoireItemId: sharedSong, revision: 4 };
    openRemote('leader', {
      candidate: true,
      readLatest: () => {
        if (!online) throw new ApiError(503, { detail: 'temporarily unavailable' });
        return { data: recovered, revision: 4 };
      },
    });
    await screen.findByText('재생 템포맵을 준비하지 못했습니다.');
    const panel = screen.getByText('그룹 반주');
    fireEvent.click(panel);
    const group = within(panel.closest('details')!);
    fireEvent.click(await group.findByRole('button', { name: '인식한 반주 검토' }));
    fireEvent.click(await group.findByText('한 음의 기보음 교정'));
    fireEvent.change(await group.findByLabelText('교정할 음표'), { target: { value: '0' } });
    fireEvent.change(group.getByLabelText('새 음이름'), { target: { value: 'D' } });
    fireEvent.click(group.getByRole('button', { name: '교정본 미리듣기 준비' }));
    const file = await group.findByRole('link', { name: '교정본 MusicXML 저장' });
    const href = file.getAttribute('href');
    expect(href).toBeTruthy();
    expect(group.getByRole('button', { name: '이 파일을 그룹에 공유' })).toBeDisabled();
    expect(group.getByText(/C4 → D4/)).toBeVisible();
    online = true;
    fireEvent.click(screen.getByRole('button', { name: '템포맵 다시 불러오기' }));
    await waitFor(() => expect(useMetronome).toHaveBeenLastCalledWith(recovered, 'score'));
    await waitFor(() =>
      expect(group.getByRole('button', { name: '이 파일을 그룹에 공유' })).toBeEnabled(),
    );
    expect(group.getByRole('link', { name: '교정본 MusicXML 저장' })).toHaveAttribute(
      'href',
      href!,
    );
    expect(group.getByText(/C4 → D4/)).toBeVisible();
    const summary = group.getByText('반주 파트 · 1개 선택');
    if (!summary.closest('details')?.open) fireEvent.click(summary);
    expect(await group.findByRole('checkbox', { name: 'Piano' })).toBeChecked();
    expect(authState.client.put).not.toHaveBeenCalled();
  });

  it('saves a new local map and its score connection before opening the editor', async () => {
    let finishSave: (() => void) | undefined;
    database.connectLocalScoreTempo.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishSave = resolve;
        }),
    );
    render(scoreView());
    const edit = await screen.findByRole('button', { name: '마디 구간 편집' });
    fireEvent.click(edit);
    await waitFor(() => expect(database.connectLocalScoreTempo).toHaveBeenCalledTimes(1));
    expect(database.putScore).not.toHaveBeenCalled();
    expect(screen.getByLabelText('현재 경로')).toHaveTextContent('/scores/score-1');
    await act(async () => {
      finishSave?.();
    });
    await screen.findByRole('heading', { name: '템포맵 편집' });
    const saved = database.connectLocalScoreTempo.mock.calls[0]?.[2] as TempoMap;
    expect(database.connectLocalScoreTempo).toHaveBeenCalledWith('score-1', undefined, saved);
    expect(database.putTempoMap).not.toHaveBeenCalled();
    expect(database.putScore).not.toHaveBeenCalled();
    expect(screen.getByLabelText('현재 경로')).toHaveTextContent(
      `/editor/${saved.id}?source=local&score=score-1`,
    );
  });

  it('locks playback settings until a pending start is explicitly cancelled', async () => {
    database.getScore.mockResolvedValue({ ...makeScore(), tempoMapId: map.id });
    let resolve!: () => void;
    vi.mocked(controller.start).mockImplementationOnce(
      () =>
        new Promise<void>((finish) => {
          resolve = finish;
        }),
    );
    render(scoreView());
    await waitFor(() => expect(useMetronome).toHaveBeenLastCalledWith(map, 'score'));
    vi.mocked(controller.stop).mockClear();
    fireEvent.click(screen.getByRole('button', { name: '이 마디부터 재생' }));
    const cancel = await screen.findByRole('button', { name: '악보 재생 준비 취소' });
    expect(screen.getByLabelText('현재 마디')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('연습 속도 (%)')).toBeDisabled();
    fireEvent.click(cancel);
    expect(controller.stop).toHaveBeenCalledOnce();
    expect(screen.getByLabelText('연습 속도 (%)')).toBeEnabled();
    await act(async () => resolve());
    expect(controller.start).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: '이 마디부터 재생' })).toBeEnabled();
  });

  it.each([1, 2, 4])(
    'matches the waiting beat to the first sounding beat and every reentry (%i beats)',
    async (beats) => {
      const source: TempoMap = { ...map, ...(beats < 4 ? { anacrusis: { beats } } : {}) };
      database.getScore.mockResolvedValue({ ...makeScore(), tempoMapId: source.id });
      database.getTempoMap.mockResolvedValue(source);
      render(scoreView());
      await waitFor(() => expect(useMetronome).toHaveBeenLastCalledWith(source, 'score'));
      const panel = screen.getByText(/연습 구간 · 전체 악보/);
      fireEvent.click(panel);
      const loop = within(panel.closest('details')!);
      fireEvent.change(loop.getByLabelText('끝 마디'), { target: { value: '2' } });
      fireEvent.change(screen.getByLabelText('연습 속도 (%)'), { target: { value: '50' } });
      const expectedSeconds = beats === 1 ? 12 : beats === 2 ? 14.4 : 19.2;
      expect(loop.getByText(/연습 속도 50%/)).toHaveTextContent(
        '전체 2회 약 ' + expectedSeconds + '초',
      );
      fireEvent.click(loop.getByRole('button', { name: '구간 적용' }));
      const measure = await screen.findByLabelText('현재 마디');
      fireEvent.change(measure, { target: { value: '5' } });
      expect(await screen.findByText(/다음 시작 1마디 · 보고 있는 5마디/)).toBeVisible();
      expect(measure).toHaveValue(5);
      expect(screen.getByLabelText('악보 재생')).toHaveTextContent(String(5 - beats) + ' / 4박');
      if (beats < 4)
        expect(screen.getByLabelText('악보 재생')).toHaveTextContent('못갖춘마디 ' + beats + '박');
      fireEvent.click(screen.getByRole('button', { name: '선택 구간 재생' }));
      const range = { startMeasure: 1, endMeasure: 2, times: 2 };
      expect(controller.start).toHaveBeenCalledWith(1, 1, true, undefined, 50, range);
      const timeline = expandTimeline(source, { practiceLoop: range });
      expect(buildCountIn(source, 0, timeline).map((beat) => beat.beatIndex)).toEqual([0, 1, 2, 3]);
      expect(
        timeline.entries
          .filter((entry) => entry.measureNumber === 1)
          .map((entry) => entry.beats[0]!.beatIndex),
      ).toEqual([4 - beats, 4 - beats]);
    },
  );

  it.each(['local', 'project'])(
    'clears a %s loop once when a shorter map replaces its range',
    async (mode) => {
      const long = {
        ...map,
        id: 'long',
        totalMeasures: 80,
        sections: [{ ...map.sections[0]!, endMeasure: 80 }],
      };
      if (mode === 'local') {
        database.getScore.mockResolvedValue({ ...makeScore(), tempoMapId: long.id });
        database.getTempoMap.mockImplementation(async (id: string) =>
          id === long.id ? long : map,
        );
        database.listTempoMaps.mockResolvedValue([long, map]);
        render(scoreView());
      } else {
        openRemote('leader', {
          readLatest: () => ({ revision: 3, data: { ...long, repertoireItemId: sharedSong } }),
        });
      }
      await screen.findByText(/원곡 100 BPM/);
      const panel = screen.getByText(/연습 구간 · 전체 악보/);
      fireEvent.click(panel);
      const loop = within(panel.closest('details')!);
      fireEvent.change(loop.getByLabelText('시작 마디'), { target: { value: '79' } });
      fireEvent.change(loop.getByLabelText('끝 마디'), { target: { value: '80' } });
      fireEvent.change(loop.getByLabelText('연주 횟수'), { target: { value: '3' } });
      fireEvent.change(screen.getByLabelText('연습 속도 (%)'), { target: { value: '75' } });
      fireEvent.click(loop.getByText('구간 적용'));
      await screen.findByText(/연습 구간 · 79–80마디 · 3회/);
      if (mode === 'local') {
        fireEvent.change(screen.getByLabelText('연결할 템포맵'), { target: { value: map.id } });
      } else {
        remoteScores.createMusicXmlDraft.mockResolvedValueOnce({ ...map, warnings: [] });
        authState.client.put.mockImplementationOnce(
          async (_path: string, request: { data: TempoMap }) => ({
            revision: 4,
            data: { ...request.data, revision: 4 },
          }),
        );
        fireEvent.click(screen.getByText('그룹 반주'));
        fireEvent.click(await screen.findByText('인식한 악보를 서버로 보내 박자와 마디 검토'));
        fireEvent.click(await screen.findByText('템포맵으로 저장'));
      }
      await screen.findByText(/기존 연습 구간을 해제했습니다/);
      expect(screen.getByText(/연습 구간 · 전체 악보/)).toBeInTheDocument();
      expect(screen.getByLabelText('연습 속도 (%)')).toHaveValue('75');
      expect(screen.getByRole('button', { name: '이 마디부터 재생' })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: '새 템포맵 첫 마디로 이동' }));
      expect(screen.getByLabelText('악보 재생')).toHaveTextContent('1 / 8마디');
      if (mode === 'local') {
        fireEvent.change(screen.getByLabelText('연결할 템포맵'), { target: { value: long.id } });
        await waitFor(() =>
          expect(screen.getByLabelText('악보 재생')).toHaveTextContent('1 / 80마디'),
        );
      }
      expect(screen.getByText(/연습 구간 · 전체 악보/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '이 마디부터 재생' }));
      await waitFor(() =>
        expect(controller.start).toHaveBeenCalledWith(1, 1, true, undefined, 75, undefined),
      );
    },
  );

  it('keeps the temporary label until a personal score has a verified map', async () => {
    render(scoreView());
    expect(await screen.findByText(/임시 연습 설정 100 BPM/)).toBeVisible();
    expect(screen.getByLabelText('악보 재생')).toHaveTextContent('1 / 64마디');
    expect(screen.queryByText(/원곡 100 BPM/)).toBeNull();
    const select = screen.getByLabelText('연결할 템포맵');
    await waitFor(() => expect(select).toBeEnabled());
    fireEvent.change(select, { target: { value: map.id } });
    expect(await screen.findByText(/원곡 100 BPM/)).toBeVisible();
    expect(screen.getByLabelText('악보 재생')).toHaveTextContent('1 / 8마디');
    expect(screen.queryByText(/임시 연습 설정/)).toBeNull();
  });

  it('never advertises a default timeline during a delayed project tempo request or after a failure', async () => {
    let reject!: (error: Error) => void;
    const waiting = new Promise<never>((_, fail) => {
      reject = fail;
    });
    openRemote('leader', { readLatest: () => waiting });
    const bar = await screen.findByLabelText('악보 재생');
    expect(bar).toHaveTextContent('이 악보의 템포맵을 확인하고 있습니다.');
    expect(bar).not.toHaveTextContent(/64마디|BPM/);
    expect(screen.queryByLabelText('악보 박자 시각화')).toBeNull();
    await act(async () => reject(new ApiError(503, { detail: 'temporarily unavailable' })));
    expect(await screen.findByText('재생할 템포맵이 없습니다.')).toBeVisible();
    expect(bar).not.toHaveTextContent(/64마디|BPM/);
    expect(screen.queryByLabelText('악보 박자 시각화')).toBeNull();
  });

  it('keeps the score and last valid measure while editing a blank or fractional measure', async () => {
    database.getScore.mockResolvedValue({ ...makeScore(), tempoMapId: map.id });
    render(scoreView());
    await waitFor(() => expect(useMetronome).toHaveBeenLastCalledWith(map, 'score'));
    const measure = screen.getByLabelText('현재 마디');
    fireEvent.change(measure, { target: { value: '5' } });
    for (const value of ['1.5', '', '0']) {
      fireEvent.change(measure, { target: { value } });
      expect(screen.getByText('마디는 1 이상의 정수로 입력해 주세요.')).toBeInTheDocument();
      expect(screen.getByText('원곡 150 BPM · 100% · 재생 150 BPM · 3/4')).toBeInTheDocument();
    }
    fireEvent.change(measure, { target: { value: '2' } });
    expect(screen.queryByText('마디는 1 이상의 정수로 입력해 주세요.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '이 마디부터 재생' }));
    expect(controller.start).toHaveBeenCalledWith(2, 1, true, undefined, 100, undefined);
  });

  it('connects a saved map to a local image and uses its section at the selected starting measure', async () => {
    render(scoreView());
    const select = await screen.findByLabelText('연결할 템포맵');
    await waitFor(() => expect(select).not.toBeDisabled());
    fireEvent.change(select, { target: { value: map.id } });
    await waitFor(() =>
      expect(database.connectLocalScoreTempo).toHaveBeenCalledWith('score-1', undefined, map.id),
    );
    await waitFor(() => expect(useMetronome).toHaveBeenLastCalledWith(map, 'score'));
    fireEvent.change(screen.getByLabelText('현재 마디'), { target: { value: '5' } });
    expect(screen.getByText('원곡 150 BPM · 100% · 재생 150 BPM · 3/4')).toBeInTheDocument();
    expect(screen.getByText('1 / 3박')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '이 마디부터 재생' }));
    expect(controller.start).toHaveBeenCalledWith(5, 1, true, undefined, 100, undefined);
  });

  it('requires a login for a project path and retains the requested location', () => {
    render(scoreView({}, '/repertoire/team/scores/first?measure=14'));
    expect(screen.getByRole('link', { name: '로그인 후 악보 열기' })).toHaveAttribute(
      'href',
      '/login',
    );
    expect(database.listScoreSummaries).not.toHaveBeenCalled();
    expect(database.getScore).not.toHaveBeenCalled();
  });

  it('starts from a transferred note on the original part without copying a draft or page coordinates', async () => {
    const scores = [
      makeScore(),
      { ...makeScore('cello'), repertoireItemId: 'local:score-1', tempoMapId: map.id },
    ];
    database.listScoreSummaries.mockResolvedValue(scores);
    database.getScore.mockImplementation(async (id: string) =>
      scores.find((score) => score.id === id),
    );
    database.getMeasureMap.mockImplementation(async (id: string) => ({
      scoreId: id,
      measureNumberOffset: id === 'cello' ? 2 : 0,
      regions: [
        {
          id: 'origin',
          page: 1,
          measureNumber: id === 'cello' ? 3 : 5,
          rect: { x: 0.1, y: 0.2, w: 0.4, h: 0.2 },
        },
      ],
    }));
    database.listAnnotations.mockImplementation(async (id: string) =>
      id === 'cello'
        ? [
            {
              id: 'cellist',
              scoreId: id,
              scope: 'private',
              kind: 'text',
              measureNumber: 5,
              page: 1,
              payload: { text: 'look here', anchorType: 'measure' },
            },
          ]
        : [],
    );
    render(scoreView({}, '/scores/score-1?measure=1&page=1&x=0.75&y=0.1'));
    fireEvent.load(await pendingImage('score-1.png'));
    fireEvent.click(screen.getByRole('button', { name: '텍스트' }));
    fireEvent.change(screen.getByLabelText('필기 내용'), { target: { value: 'unsaved' } });
    fireEvent.click(await screen.findByRole('button', { name: /cello 원본 열기/ }));
    fireEvent.load(await pendingImage('cello.png'));
    await waitFor(() => expect(screen.getByLabelText('현재 마디')).toHaveValue(5));
    expect(screen.getByLabelText('현재 경로')).toHaveTextContent(/^\/scores\/cello\?measure=5$/);
    expect(screen.queryByDisplayValue('unsaved')).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '이 마디부터 재생' })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: '이 마디부터 재생' }));
    expect(controller.start).toHaveBeenCalledWith(5, 1, true, undefined, 100, undefined);
  });

  it('keeps unrelated local works separate while projecting an explicitly grouped part', async () => {
    const base = makeScore();
    const sameSong = { ...makeScore('cello'), repertoireItemId: 'local:score-1' };
    const other = makeScore('other');
    database.listScoreSummaries.mockResolvedValue([base, sameSong, other]);
    database.getMeasureMap.mockResolvedValue({
      scoreId: base.id,
      measureNumberOffset: 0,
      regions: [{ id: 'a', page: 1, measureNumber: 1, rect: { x: 0.1, y: 0.1, w: 0.8, h: 0.1 } }],
    });
    database.listAnnotations.mockImplementation(async (id: string) => [
      {
        id,
        scoreId: id,
        scope: 'private',
        kind: 'text',
        measureNumber: 1,
        page: 1,
        payload: { text: 'for-' + id, anchorType: 'measure' },
      },
    ]);
    const view = render(scoreView());
    await screen.findByText('1마디 필기 2개');
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(database.listAnnotations).toHaveBeenCalledWith('cello');
    expect(database.listAnnotations).not.toHaveBeenCalledWith('other');
    expect(screen.getByText('for-cello')).toBeInTheDocument();
    expect(view.container.querySelectorAll('.annotation-transferred')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '텍스트' }));
    expect(screen.getByText('cello 원본 열기')).toBeInTheDocument();
    expect(screen.queryByLabelText('프로젝트 공유')).toBeNull();
    fireEvent.change(screen.getByLabelText('필기 내용'), { target: { value: 'private draft' } });
    fireEvent.click(screen.getByRole('button', { name: '기호' }));
    expect(screen.getByLabelText('기호')).toHaveValue('mf');
    fireEvent.click(screen.getByRole('button', { name: 'ff' }));
    expect(screen.getByLabelText('기호')).toHaveValue('ff');
    fireEvent.click(screen.getByRole('button', { name: '텍스트' }));
    expect(screen.getByLabelText('필기 내용')).toHaveValue('private draft');
  });

  it('locks metadata until acknowledgement, then preserves zoom, playback position and draft geometry', async () => {
    let release = () => undefined as void;
    database.putScoreSettings.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const view = render(scoreView({}, '/scores/score-1?measure=2'));
    const current = await screen.findByLabelText('현재 마디');
    fireEvent.change(current, { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: '악보 확대' }));
    fireEvent.click(screen.getByText('악보 정보 · 번호 보정'));
    const name = screen.getByLabelText('악기');
    fireEvent.change(name, { target: { value: 'Flute' } });
    const offset = screen.getByLabelText(/공통 마디 번호 오프셋/);
    for (const value of ['', '2.9']) {
      fireEvent.change(offset, { target: { value } });
      expect(screen.getByText('정보 저장')).toBeDisabled();
    }
    fireEvent.change(offset, { target: { value: '-2' } });
    fireEvent.click(screen.getByText('정보 저장'));
    expect(name).toBeDisabled();
    expect(offset).toBeDisabled();
    expect(database.putScoreSettings).toHaveBeenCalledWith(
      expect.objectContaining({ instrument: 'Flute' }),
      expect.objectContaining({ measureNumberOffset: -2 }),
    );
    await act(async () => release());
    await waitFor(() => expect(screen.getByLabelText('악기')).toBeEnabled());
    expect(screen.getByLabelText('현재 마디')).toHaveValue(4);
    expect(view.container.querySelector('.score-page-surface')).toHaveStyle({ width: '125%' });
    expect(database.getScoreSettings).toHaveBeenCalledOnce();
  });

  it('keeps keyboard navigation through a pending repaint without accepting new ink or shortcuts from a retry control', async () => {
    database.getMeasureMap.mockResolvedValue({
      scoreId: 'score-1',
      measureNumberOffset: 0,
      regions: [1, 2, 3].map((measureNumber) => ({
        id: String(measureNumber),
        page: 1,
        measureNumber,
        rect: { x: 0.1, y: 0.1 * measureNumber, w: 0.6, h: 0.09 },
      })),
    });
    const view = render(scoreView());
    const image = await pendingImage('score-1.png');
    const surface = view.container.querySelector<HTMLElement>('.score-page-surface')!;
    const cursor = screen.getByLabelText('현재 마디');
    await screen.findByRole('button', { name: '3마디' });
    // The map can become usable before the first bitmap is ready.
    fireEvent.keyDown(surface, { key: 'End' });
    expect(cursor).toHaveValue(3);
    fireEvent.load(image);
    expect(cursor).toHaveValue(3);
    image.setAttribute('data-render-pending', 'true');
    fireEvent.keyDown(surface, { key: 'Home' });
    expect(cursor).toHaveValue(1);
    fireEvent.keyDown(surface, { key: 'ArrowRight' });
    expect(cursor).toHaveValue(2);
    const retry = document.createElement('button');
    surface.appendChild(retry);
    fireEvent.keyDown(retry, { key: 'End' });
    expect(cursor).toHaveValue(2);
    retry.remove();
    fireEvent.click(screen.getByRole('button', { name: '텍스트' }));
    fireEvent.change(screen.getByLabelText('필기 내용'), { target: { value: 'wait for the PDF' } });
    fireEvent.keyDown(surface, { key: 'Enter' });
    expect(database.putAnnotation).not.toHaveBeenCalled();
    image.removeAttribute('data-render-pending');
    fireEvent.keyDown(surface, { key: 'Enter' });
    await waitFor(() => expect(database.putAnnotation).toHaveBeenCalledOnce());
  });

  it('replaces a mistaken mapping only on the active page and prevents duplicate requests', async () => {
    const rect = { x: 0.1, y: 0.3, w: 0.4, h: 0.1 };
    database.getMeasureMap.mockResolvedValue({
      scoreId: 'score-1',
      measureNumberOffset: 0,
      regions: [
        { id: 'old', page: 1, measureNumber: 2, rect },
        { id: 'next', page: 2, measureNumber: 2, rect },
      ],
    });
    let release = () => undefined as void;
    database.putMeasureMap.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    render(scoreView());
    fireEvent.click(await screen.findByRole('button', { name: '마디 매핑' }));
    fireEvent.click(screen.getByText('키보드로 마디 영역 추가'));
    const input = screen.getByLabelText('마디 번호');
    const save = screen.getByRole('button', { name: '영역 추가' });
    for (const value of ['', '-1', '0', '1.5']) {
      fireEvent.change(input, { target: { value } });
      expect(save).toBeDisabled();
    }
    fireEvent.change(input, { target: { value: '2' } });
    fireEvent.click(save);
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(database.putMeasureMap).toHaveBeenCalledOnce();
    expect(database.putMeasureMap).toHaveBeenCalledWith(
      expect.objectContaining({
        regions: [
          expect.objectContaining({ id: 'next', page: 2 }),
          expect.objectContaining({
            page: 1,
            measureNumber: 2,
            rect: { x: 0.1, y: 0.1, w: 0.8, h: 0.15 },
          }),
        ],
      }),
    );
    await act(async () => release());
    fireEvent.click(screen.getByText('마지막 마디 편집 되돌리기'));
    expect(database.putMeasureMap).toHaveBeenLastCalledWith(
      expect.objectContaining({
        regions: [expect.objectContaining({ id: 'old' }), expect.objectContaining({ id: 'next' })],
      }),
    );
  });

  it('reads a file once while the list settles and only caches a rendered original', async () => {
    let finish: () => Promise<void> = () => Promise.resolve();
    remoteScores.listScores.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = async () => resolve([await remoteScores.getScore()]);
        }),
    );
    openRemote('leader');
    await waitFor(() => expect(remoteScores.downloadScore).toHaveBeenCalledOnce());
    await act(async () => finish());
    const image = await pendingImage('원본.png');
    fireEvent.error(image);
    expect(database.putScoreSettings).not.toHaveBeenCalled();
    expect(screen.getByText('원본 다시 내려받기')).toBeInTheDocument();
    fireEvent.load(image);
    await waitFor(() => expect(database.putScoreSettings).toHaveBeenCalledOnce());
    expect(remoteScores.downloadScore).toHaveBeenCalledOnce();
  });

  it('keeps the draft and latest server value visible after a 409 and retries at the new revision', async () => {
    openRemote('leader');
    fireEvent.click(await screen.findByText('악보 정보 · 번호 보정'));
    const latest = { ...(await remoteScores.getScore()), instrument: 'Cello' };
    remoteScores.getScore.mockResolvedValue(latest);
    remoteScores.getMeasureMap.mockResolvedValue({
      revision: 3,
      map: { scoreId: 'score-1', regions: [], measureNumberOffset: 4 },
    });
    remoteScores.updateScoreSettings.mockRejectedValueOnce(
      new ApiError(409, { detail: 'conflict' }),
    );
    fireEvent.change(screen.getByLabelText('악기'), { target: { value: 'Viola' } });
    fireEvent.click(screen.getByText('정보 저장'));
    await screen.findByText('다른 사용자가 악보 정보를 변경했습니다.');
    expect(screen.getByLabelText('악기')).toHaveValue('Viola');
    expect(screen.getByLabelText(/공통 마디 번호 오프셋/)).toHaveValue(4);
    fireEvent.click(screen.getByText('악기 최신 값 사용'));
    expect(screen.getByLabelText('악기')).toHaveValue('Cello');
    fireEvent.click(screen.getByText('악기 내 입력 사용'));
    remoteScores.updateScoreSettings.mockResolvedValueOnce({
      score: { ...latest, instrument: 'Viola' },
      measureMap: { revision: 4, map: { scoreId: 'score-1', regions: [], measureNumberOffset: 4 } },
    });
    fireEvent.click(screen.getByText('정보 저장'));
    await waitFor(() => expect(screen.queryByText('내 변경 취소')).toBeNull());
    expect(remoteScores.updateScoreSettings).toHaveBeenLastCalledWith(
      authState.client,
      'score-1',
      expect.objectContaining({ instrument: 'Viola', expectedMeasureMapRevision: 3 }),
    );
    expect(remoteScores.downloadScore).toHaveBeenCalledOnce();
  });

  it('refuses an offline original belonging to another repertoire and keeps a reachable tab', async () => {
    remoteScores.getScoreSettings.mockRejectedValueOnce(
      connectionFailure(new TypeError('연결 불가')),
    );
    database.getScore.mockResolvedValue({ ...makeScore(), repertoireItemId: 'another-song' });
    openRemote('leader');
    await screen.findByText(/이 악보는 현재 곡에 속하지 않습니다/);
    expect(screen.queryByLabelText('현재 마디')).toBeNull();
    expect(screen.queryByRole('img', { name: 'score-1.png' })).toBeNull();
    expect(screen.getByRole('tab')).toHaveAttribute('tabindex', '0');
    expect(database.listAnnotations).not.toHaveBeenCalled();
  });

  it.each(['absent', 'empty', 'populated', 'legacy'] as const)(
    'describes %s map and note copies separately and clears both on reconnect',
    async (state) => {
      const savedAt = '2026-12-27T01:30:00Z';
      const withData = state === 'populated' || state === 'legacy';
      const timed = state === 'populated' || state === 'empty';
      const id = 'score-1';
      remoteScores.getScoreSettings.mockRejectedValueOnce(
        connectionFailure(new TypeError('연결 불가')),
      );
      database.getScoreSettings.mockResolvedValueOnce({
        score: { ...makeScore(), repertoireItemId: sharedSong },
        mapSavedAt: timed ? savedAt : undefined,
        map: withData
          ? {
              scoreId: id,
              measureNumberOffset: 0,
              regions: [
                { id: 'm1', page: 1, measureNumber: 1, rect: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 } },
              ],
              updatedAt: savedAt,
            }
          : undefined,
      });
      if (state !== 'absent') {
        localStorage.setItem(
          'fmr.score-notes.v1.' + JSON.stringify(['viewer', sharedSong]),
          JSON.stringify({
            state: 'ready',
            generation: 'a',
            ids: withData ? [id] : [],
            savedAt: timed ? savedAt : undefined,
          }),
        );
        if (withData)
          database.listAnnotations.mockResolvedValue([
            {
              id: 'mark',
              scoreId: id,
              kind: 'text',
              page: 1,
              scope: 'project',
              payload: { x: 0.2, y: 0.2, text: 'saved-note' },
              revision: 1,
              updatedAt: savedAt,
            },
          ]);
      }
      openRemote('leader');
      await screen.findByText('오프라인 읽기 전용', { selector: 'strong' });
      if (state === 'absent') {
        expect(screen.getByText('기기에 저장된 마디 맵이 없습니다.')).toBeVisible();
        expect(screen.getByText('사용할 수 있는 필기 사본이 없습니다.')).toBeVisible();
      } else {
        const description =
          (withData ? '1개' : '저장 당시 비어 있음') +
          ' · ' +
          (timed ? new Date(savedAt).toLocaleString('ko-KR') : '저장 시각 미상');
        for (const label of ['마디 위치', '곡 전체 필기'])
          expect(screen.getByText(label + ' 사본 · ' + description)).toBeVisible();
        expect(screen.queryByText(/사본이 없습니다/)).toBeNull();
      }
      fireEvent.click(screen.getByText('서버와 다시 동기화'));
      await pendingImage('원본.png');
      expect(
        screen.queryByText(/사본 · |저장된 마디 맵이 없습니다|필기 사본이 없습니다/),
      ).toBeNull();
    },
  );

  it('keeps page, shared measure and combined practice notes readable on their own part', async () => {
    const point = { scoreId: 'score-1', page: 1, x: 0, y: 0 };
    listPracticeLogs.mockResolvedValue([
      {
        id: 'log',
        authorName: '연주자',
        content: '마디 메모 본문',
        anchors: [
          { measureNumber: 1 },
          { ...point, note: '쪽 메모 본문' },
          { ...point, x: 0.5, measureNumber: 3, note: '복합 메모 본문' },
          { ...point, scoreId: 'score-2', note: '다른 파트 메모' },
        ],
      },
    ]);
    openRemote('member', { sibling: true });
    fireEvent.load(await pendingImage('원본.png'));
    await screen.findByText('마디 메모 본문');
    for (const [label, body] of [
      ['1번 위치 · 연주자', '쪽 메모 본문'],
      ['2번 위치 · 3마디 · 연주자', '복합 메모 본문'],
    ] as const) {
      fireEvent.click(screen.getByText(label));
      expect(screen.getByText(body)).toBeVisible();
    }
    expect(screen.queryByText('다른 파트 메모')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /이전 파트/ }));
    fireEvent.load(await pendingImage('이전 파트.png'));
    await screen.findByText('다른 파트 메모');
    expect(screen.getByText('마디 메모 본문')).toBeVisible();
    expect(screen.queryByText('복합 메모 본문')).toBeNull();
    expect(screen.queryByText('쪽 메모 본문')).toBeNull();
  });

  it.each([403, 404, 'offline'] as const)(
    'keeps the original %s error and recovery when local score cleanup or lookup fails',
    async (status) => {
      const failure = new DOMException('storage denied', 'SecurityError');
      if (status === 403) database.listCachedScoreIds.mockRejectedValue(failure);
      else if (status === 404) database.deleteScore.mockRejectedValue(failure);
      else database.getScoreSettings.mockRejectedValue(failure);
      remoteScores.getScoreSettings.mockRejectedValueOnce(
        status === 'offline'
          ? connectionFailure(new TypeError('offline during lookup'))
          : new ApiError(status, {}),
      );
      openRemote('leader');
      if (status === 403) {
        await screen.findByText('이 곡에 접근할 권한이 없거나 곡이 삭제되었습니다.');
        expect(screen.getByRole('button', { name: '권한 다시 확인' })).toBeEnabled();
      } else {
        await screen.findByText(
          status === 404
            ? '이 악보를 찾을 수 없습니다. 남아 있는 다른 파트를 선택해 주세요.'
            : 'offline during lookup',
        );
        expect(screen.getByRole('button', { name: '다시 시도' })).toBeEnabled();
      }
      await waitFor(() =>
        expect(notify).toHaveBeenCalledWith(
          expect.objectContaining({
            title:
              status === 403
                ? '이 곡의 오프라인 사본을 모두 지우지 못했습니다.'
                : '기기에 저장된 악보 사본을 확인하지 못했습니다.',
          }),
        ),
      );
      expect(screen.queryByRole('img', { name: '원본.png' })).toBeNull();
      expect(database.listAnnotations).not.toHaveBeenCalled();
      expect(remoteScores.downloadScore).not.toHaveBeenCalled();
    },
  );

  it.each([403, 404])(
    'withdraws the score when the practice log request reports lost repertoire access (%s)',
    async (status) => {
      database.listCachedScoreIds.mockResolvedValue(['score-1']);
      listPracticeLogs.mockRejectedValue(new ApiError(status, {}));
      openRemote('member');
      await waitFor(() => expect(listPracticeLogs).toHaveBeenCalled());
      await screen.findByText('이 곡에 접근할 권한이 없거나 곡이 삭제되었습니다.');
      expect(screen.queryByRole('img', { name: '원본.png' })).toBeNull();
      expect(database.getPracticeLogs).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(database.deleteScore).toHaveBeenCalledWith('score-1', { userId: 'viewer' }),
      );
    },
  );

  it.each(['cache', 'server'])(
    'distinguishes a practice log %s failure and preserves only confirmed markers',
    async (where) => {
      const logs = [
        {
          id: 'live',
          authorName: '연주자',
          content: '응답으로 받은 메모',
          anchors: [{ scoreId: 'score-1', page: 1, x: 0.25, y: 0.35, measureNumber: 1 }],
        },
      ];
      if (where === 'cache') {
        listPracticeLogs.mockResolvedValue(logs);
        database.putPracticeLogs.mockRejectedValue(
          new DOMException('disk full', 'QuotaExceededError'),
        );
      } else {
        listPracticeLogs.mockRejectedValue(new ApiError(500, {}));
        database.getPracticeLogs.mockResolvedValue(logs);
      }
      openRemote('member');
      fireEvent.load(await pendingImage('원본.png'));
      await waitFor(() =>
        expect(notify).toHaveBeenCalledWith(
          expect.objectContaining({
            title:
              where === 'cache'
                ? '연습 메모를 기기에 저장하지 못했습니다.'
                : '악보에 연결된 연습 메모를 불러오지 못했습니다.',
          }),
        ),
      );
      if (where === 'cache') {
        expect(await screen.findByText('응답으로 받은 메모')).toBeVisible();
        expect(document.querySelector('.practice-marker circle')).toHaveAttribute('cx', '0.25');
      } else {
        expect(screen.queryByText('응답으로 받은 메모')).toBeNull();
        expect(document.querySelector('.practice-marker')).toBeNull();
      }
      expect(database.getPracticeLogs).not.toHaveBeenCalled();
    },
  );

  it('shows cached data read-only, blocks uploads and reconnects explicitly', async () => {
    remoteScores.getScoreSettings.mockRejectedValueOnce(
      connectionFailure(new TypeError('연결 불가')),
    );
    database.getScore.mockResolvedValue({ ...makeScore(), repertoireItemId: sharedSong });
    openRemote('leader');
    await screen.findByText('오프라인 읽기 전용', { selector: 'strong' });
    expect(screen.getByLabelText('가져올 악보 파일')).toBeDisabled();
    expect(screen.getByText('정보 저장')).toBeDisabled();
    fireEvent.click(screen.getByText('서버와 다시 동기화'));
    await pendingImage('원본.png');
    expect(screen.getByLabelText('가져올 악보 파일')).toBeEnabled();
  });

  it('waits for a new part before accepting zoom steps when the previous one was magnified', async () => {
    openRemote('leader', { sibling: true });
    fireEvent.load(await pendingImage('원본.png'));
    const zoom = () => screen.getByRole('button', { name: '악보 확대' });
    fireEvent.click(zoom());
    const scale = () => document.querySelector('.score-view-controls .fmr-tabular');
    expect(scale()).toHaveTextContent('125%');
    let finish!: (file: Blob) => void;
    const pending = new Promise<Blob>((resolve) => {
      finish = resolve;
    });
    remoteScores.downloadScore.mockReturnValueOnce(pending);
    fireEvent.click(screen.getByRole('tab', { name: /이전 파트/ }));
    await waitFor(() => expect(remoteScores.downloadScore).toHaveBeenCalledTimes(2));
    expect(zoom()).toBeDisabled();
    expect(screen.getByRole('button', { name: '악보 축소' })).toBeDisabled();
    await act(async () => finish(new Blob(['image'], { type: 'image/png' })));
    await pendingImage('이전 파트.png');
    expect(zoom()).toBeEnabled();
    expect(scale()).toHaveTextContent('100%');
    fireEvent.click(zoom());
    fireEvent.click(zoom());
    expect(scale()).toHaveTextContent('150%');
  });

  it('discards a removed score after the last annotation reply, before display or storage', async () => {
    let release!: () => void;
    const delayedNotes = new Promise<void>((resolve) => {
      release = resolve;
    });
    remoteScores.listRepertoireAnnotations.mockImplementationOnce(async () => {
      await delayedNotes;
      return [];
    });
    openRemote('leader', { sibling: true });
    await waitFor(() => expect(remoteScores.downloadScore).toHaveBeenCalledOnce());
    const original = remoteScores.downloadScore.mock.calls[0]![1] as ScoreApi.ScoreRecord;
    remoteScores.listScores.mockResolvedValue([
      { ...original, id: 'score-2', filename: '이전 파트.png' },
    ]);
    remoteScores.getScore.mockRejectedValueOnce(new ApiError(404, {}));
    await act(async () => {
      release();
    });
    await screen.findByText('선택한 악보를 열지 못했습니다.');
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(1));
    expect(screen.getByRole('tab')).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tab')).toHaveAttribute('tabindex', '0');
    expect(screen.queryByRole('button', { name: '마디 매핑' })).toBeNull();
    expect(database.putScoreSettings).not.toHaveBeenCalled();
    expect(database.getScoreSettings).not.toHaveBeenCalled();
  });

  it('does not turn an unavailable settings service into an empty editable map', async () => {
    remoteScores.getScoreSettings.mockRejectedValueOnce(new ApiError(503, {}));
    openRemote('leader');
    await screen.findByText(/악보 설정을 불러오지 못해/);
    expect(screen.getByText('정보 저장')).toBeDisabled();
    expect(screen.getByRole('button', { name: '마디 매핑' })).toBeDisabled();
  });

  it.each([
    ['텍스트', '필기 내용'],
    ['기호', '기호'],
  ] as const)('explains blank %s and returns focus after a tap or Enter', async (tool, label) => {
    const view = render(scoreView());
    fireEvent.load(await pendingImage('score-1.png'));
    const surface = view.container.querySelector<HTMLElement>('.score-page-surface')!;
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 600));
    surface.setPointerCapture = vi.fn();
    surface.hasPointerCapture = () => true;
    surface.releasePointerCapture = vi.fn();
    fireEvent.click(screen.getByRole('button', { name: tool }));
    const field = screen.getByRole('textbox', { name: label });
    fireEvent.change(field, { target: { value: '  \t ' } });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: '현재 마디 중앙에 추가' })).toBeDisabled();
    fireEvent.pointerDown(surface, { pointerId: 1, clientX: 180, clientY: 210 });
    fireEvent.pointerUp(surface, { pointerId: 1, clientX: 180, clientY: 210 });
    await waitFor(() => expect(field).toHaveFocus());
    surface.focus();
    fireEvent.keyDown(surface, { key: 'Enter' });
    await waitFor(() => expect(field).toHaveFocus());
    expect(database.putAnnotation).not.toHaveBeenCalled();
  });

  it('distinguishes two nearby page marks and retains a pen stroke’s original measure', async () => {
    const view = render(scoreView());
    await screen.findByLabelText('현재 마디');
    fireEvent.load(await pendingImage('score-1.png'));
    const surface = view.container.querySelector<HTMLElement>('.score-page-surface')!;
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 6800));
    surface.setPointerCapture = vi.fn();
    surface.hasPointerCapture = () => true;
    surface.releasePointerCapture = vi.fn();
    fireEvent.click(screen.getByRole('button', { name: '텍스트' }));
    const field = screen.getByLabelText('필기 내용');
    for (const [text, y] of [
      ['a', 680],
      ['b', 884],
    ] as const) {
      fireEvent.change(field, { target: { value: text } });
      fireEvent.pointerDown(surface, { pointerId: 2, clientX: 200, clientY: y });
      fireEvent.pointerUp(surface, { pointerId: 2, clientX: 200, clientY: y });
      await screen.findByText(text, { selector: 'text' });
    }
    expect(view.container.querySelectorAll('.annotation-text')).toHaveLength(2);
    expect(database.putAnnotation.mock.calls[0]?.[0].id).not.toEqual(
      database.putAnnotation.mock.calls[1]?.[0].id,
    );
    fireEvent.click(screen.getByRole('button', { name: '펜' }));
    controller.playing = true;
    view.rerender(scoreView());
    fireEvent.pointerDown(surface, { pointerId: 8, clientX: 20, clientY: 100 });
    controller.position.measureNumber = 2;
    view.rerender(scoreView());
    await waitFor(() => expect(screen.getByLabelText('현재 마디')).toHaveValue(2));
    fireEvent.pointerUp(surface, { pointerId: 8, clientX: 40, clientY: 140 });
    await waitFor(() =>
      expect(database.putAnnotation).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'pen', page: 1, measureNumber: 1 }),
      ),
    );
  });

  it('rejects unrendered, unplaced and multi-touch marks and releases a lost pen capture', async () => {
    const view = render(scoreView());
    const image = await pendingImage('score-1.png');
    const surface = view.container.querySelector<HTMLElement>('.score-page-surface')!;
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 900, 6800));
    surface.setPointerCapture = vi.fn();
    surface.hasPointerCapture = () => true;
    surface.releasePointerCapture = vi.fn();
    fireEvent.click(screen.getByRole('button', { name: '텍스트' }));
    const point = (pointerId: number) => ({ pointerId, clientX: 100, clientY: 250 });
    fireEvent.pointerDown(surface, point(1));
    fireEvent.pointerUp(surface, point(1));
    fireEvent.load(image);
    expect(screen.getByRole('button', { name: '현재 마디 중앙에 추가' })).toBeDisabled();
    fireEvent.keyDown(surface, { key: 'Enter' });
    fireEvent.pointerDown(surface, point(2));
    fireEvent.pointerDown(surface, point(3));
    fireEvent.pointerUp(surface, point(2));
    fireEvent.pointerUp(surface, point(3));
    expect(database.putAnnotation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '펜' }));
    fireEvent.pointerDown(surface, point(4));
    fireEvent.lostPointerCapture(surface, point(4));
    fireEvent.click(screen.getByLabelText('펜으로만 쓰고 손가락으로 이동'));
    fireEvent.pointerDown(surface, { ...point(5), pointerType: 'touch', isPrimary: true });
    fireEvent.pointerDown(surface, { ...point(6), pointerType: 'pen' });
    fireEvent.pointerMove(surface, { ...point(6), pointerType: 'pen', clientY: 255 });
    fireEvent.pointerUp(surface, { ...point(6), pointerType: 'pen', clientY: 251 });
    fireEvent.pointerUp(surface, { ...point(5), pointerType: 'touch', isPrimary: true });
    await waitFor(() => expect(database.putAnnotation).toHaveBeenCalledOnce());
    expect(database.putAnnotation.mock.calls[0]?.[0].payload.points).toHaveLength(3);
  });

  it('only posts one mark while the first save waits and only a leader edits a peer’s text', async () => {
    let finish = () => undefined as void;
    const note = {
      id: 'peer',
      scoreId: 'score-1',
      page: 1,
      kind: 'text',
      authorId: 'peer',
      authorName: 'Violin II',
      revision: 2,
      scope: 'project',
      payload: { text: 'wait', x: 0.1, y: 0.2 },
    };
    remoteScores.listRepertoireAnnotations.mockResolvedValueOnce([note]);
    remoteScores.getMeasureMap.mockResolvedValueOnce({
      revision: 2,
      map: {
        scoreId: 'score-1',
        measureNumberOffset: 0,
        regions: [{ id: 'one', page: 1, measureNumber: 1, rect: { x: 0, y: 0, w: 0.5, h: 0.5 } }],
      },
    });
    remoteScores.createAnnotation.mockImplementationOnce(
      (_client, annotation) =>
        new Promise((resolve) => {
          finish = () => resolve({ ...annotation, id: 'saved', authorId: 'viewer', revision: 1 });
        }),
    );
    remoteScores.updateAnnotation.mockResolvedValueOnce({
      ...note,
      revision: 3,
      payload: { ...note.payload, text: 'go' },
    });
    openRemote('leader');
    fireEvent.load(await pendingImage('원본.png'));
    fireEvent.click(await screen.findByRole('button', { name: '텍스트' }));
    const add = screen.getByRole('button', { name: '현재 마디 중앙에 추가' });
    fireEvent.click(add);
    expect(add).toBeDisabled();
    fireEvent.click(add);
    expect(remoteScores.createAnnotation).toHaveBeenCalledOnce();
    await act(async () => finish());
    expect(screen.queryByRole('checkbox', { name: /프로젝트에 공유: wait/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /내용 수정 wait · Violin II/ }));
    fireEvent.change(screen.getByLabelText('수정할 필기 내용'), { target: { value: 'go' } });
    fireEvent.click(screen.getByRole('button', { name: '내용 저장' }));
    await screen.findByText('go', { selector: 'text' });
    expect(remoteScores.updateAnnotation).toHaveBeenCalledWith(
      authState.client,
      expect.objectContaining({ id: 'peer', scope: 'project', revision: 2 }),
    );
  });

  function stubAnnotationSockets() {
    const sockets: EventTarget[] = [];
    class Socket extends EventTarget {
      static OPEN = 1;
      readyState = 1;
      constructor() {
        super();
        sockets.push(this);
      }
      close() {
        this.readyState = 3;
      }
      send() {}
    }
    vi.stubGlobal('WebSocket', Socket);
    return sockets;
  }

  it('merges a delayed conflict list with live edits, deletions and scope withdrawals', async () => {
    const { annotationFromRecord } = await import('../lib/scoreApi');
    const sockets = stubAnnotationSockets();
    authState.tokens = { accessToken: 'active' };
    const note = (id: string, text: string, revision = 1): ScoreApi.AnnotationRecord => ({
      id,
      scoreId: 'score-1',
      authorId: 'peer',
      scope: 'project',
      revision,
      data: { page: 1, kind: 'text', payload: { text, x: 0.1, y: 0.2 } },
      createdAt: '2026-09-28T00:00:00Z',
      updatedAt: '2026-09-28T00:01:00Z',
    });
    const removed = note('removed', 'deleted');
    const hidden = note('hidden', 'withdrawn');
    const initial = [note('edited', 'before'), removed, hidden];
    const listOnly = note('other', 'list only');
    const stale = [note('edited', 'outdated', 2), removed, hidden, listOnly];
    const latest = note('edited', 'newest', 3);
    let releaseList = () => undefined as void;
    remoteScores.listRepertoireAnnotations
      .mockResolvedValueOnce(initial.map(annotationFromRecord))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseList = () => resolve(stale.map(annotationFromRecord));
          }),
      );
    remoteScores.updateAnnotation.mockRejectedValueOnce(new ApiError(409, { actualRevision: 2 }));
    openRemote('leader');
    fireEvent.load(await pendingImage('원본.png'));
    await waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0]!;
    const send = (type: string, fields: Record<string, unknown>) => {
      const data = JSON.stringify({ type, payload: { repertoireId: sharedSong, ...fields } });
      socket.dispatchEvent(new MessageEvent('message', { data }));
    };
    act(() => {
      socket.dispatchEvent(new Event('open'));
      send('ANNOTATION_JOINED', {});
      send('ANNOTATION_SNAPSHOT', { annotations: initial });
    });
    fireEvent.click(await screen.findByRole('button', { name: '텍스트' }));
    fireEvent.click(screen.getByRole('button', { name: /내용 수정 before/ }));
    fireEvent.change(screen.getByLabelText('수정할 필기 내용'), { target: { value: 'mine' } });
    fireEvent.click(screen.getByRole('button', { name: '내용 저장' }));
    await waitFor(() => expect(remoteScores.listRepertoireAnnotations).toHaveBeenCalledTimes(2));
    act(() => {
      for (const row of [latest, removed, { ...hidden, revision: 2 }]) {
        // A deleted row keeps its last revision. A withdrawal advances the revision.
        send('ANNOTATION_EVENT', {
          eventId: row.id,
          annotationId: row.id,
          authorId: row.authorId,
          scope: row.scope,
          revision: row.revision,
          ...(row === latest ? { operation: 'upsert', annotation: row } : { operation: 'delete' }),
        });
      }
    });
    await screen.findByText('newest', { selector: 'text' });
    await act(async () => releaseList());
    await screen.findByText('list only', { selector: 'text' });
    expect(screen.getByText('newest', { selector: 'text' })).toBeInTheDocument();
    for (const old of ['before', 'outdated', 'deleted', 'withdrawn']) {
      expect(screen.queryByText(old, { selector: 'text' })).toBeNull();
    }
    await waitFor(() =>
      expect(database.replaceAnnotations).toHaveBeenLastCalledWith(
        'score-1',
        [latest, listOnly].map(annotationFromRecord),
        expect.anything(),
        expect.anything(),
      ),
    );
  });

  it('keeps a single refresh budget across token rotation and hides the work on an access denial', async () => {
    const sockets = stubAnnotationSockets();
    authState.tokens = { accessToken: 'first' };
    authState.client.refreshAccessToken.mockResolvedValue({ accessToken: 'rotated' });
    const view = openRemote('leader');
    await waitFor(() => expect(sockets).toHaveLength(1));
    await act(async () => {
      sockets[0]!.dispatchEvent(new CloseEvent('close', { code: 4401 }));
    });
    await waitFor(() => expect(sockets).toHaveLength(2));
    authState.tokens = { accessToken: 'rotated' };
    view.rerender(scoreView({ repertoireItemId: sharedSong }));
    expect(sockets).toHaveLength(2);
    await act(async () => {
      sockets[1]!.dispatchEvent(new CloseEvent('close', { code: 4403 }));
    });
    await screen.findByText(/이 곡에 접근할 권한이 없거나/);
    expect(screen.queryByLabelText('현재 마디')).toBeNull();
    expect(screen.queryByRole('img', { name: '원본.png' })).toBeNull();
    expect(authState.client.refreshAccessToken).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(2);
  });

  it('warns only when the native player has fallen back to foreground audio', async () => {
    controller.foregroundAudioOnly = true;
    const view = render(scoreView());
    await screen.findByText(/화면을 잠그면 재생이 멈출 수 있습니다/);
    controller.foregroundAudioOnly = false;
    view.rerender(scoreView());
    expect(screen.queryByText(/화면을 잠그면 재생이 멈출 수 있습니다/)).toBeNull();
  });

  it('does not silently replace a missing connected map with a default when editing', async () => {
    database.getScore.mockResolvedValue({ ...makeScore(), tempoMapId: 'missing-map' });
    database.getTempoMap.mockResolvedValue(undefined);
    render(scoreView());
    fireEvent.click(await screen.findByRole('button', { name: '마디 구간 편집' }));
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ title: '템포맵 편집기를 열지 못했습니다.' }),
      ),
    );
    expect(database.putTempoMap).not.toHaveBeenCalled();
    expect(database.putScore).not.toHaveBeenCalled();
    expect(screen.getByLabelText('현재 경로')).toHaveTextContent('/scores/score-1');
  });

  it('sets the local instrument on the first import and keeps the current score independent', async () => {
    render(scoreView());
    const file = screen.getByLabelText('가져올 악보 파일');
    await waitFor(() => expect(file).toBeEnabled());
    const instrument = screen.getByLabelText('가져올 파일의 악기');
    fireEvent.change(screen.getByLabelText('가져올 파일의 종류'), { target: { value: 'part' } });
    fireEvent.change(instrument, { target: { value: '  비올라  ' } });
    expect(await screen.findByLabelText('악기')).toHaveValue('score-1');
    fireEvent.change(file, {
      target: { files: [new File(['%PDF-x'], 'viola.pdf', { type: 'application/pdf' })] },
    });
    await waitFor(() => expect(database.importLocalScore).toHaveBeenCalledOnce());
    expect(database.importLocalScore).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'part', instrument: '비올라', name: 'viola.pdf' }),
      undefined,
    );
    await waitFor(() => expect(instrument).toHaveValue(''));
    expect(remoteScores.uploadScore).not.toHaveBeenCalled();
  });

  it.each([undefined, 1024, 2500000])(
    'explains 413 with the supplied byte limit %s and never invents a limit',
    async (maxUploadBytes) => {
      openRemote('leader');
      await pendingImage('원본.png');
      const input = screen.getByLabelText('가져올 악보 파일');
      await waitFor(() => expect(input).toBeEnabled());
      const file = new File(['%PDF-x', new Uint8Array(2500000)], 'part.pdf', {
        type: 'application/pdf',
      });
      remoteScores.uploadScore.mockRejectedValueOnce(
        new ApiError(413, maxUploadBytes ? { detail: { maxUploadBytes } } : {}),
      );
      fireEvent.change(input, { target: { files: [file] } });
      await waitFor(() =>
        expect(notify).toHaveBeenCalledWith(
          expect.objectContaining({
            title: '악보를 가져오지 못했습니다.',
            description: maxUploadBytes
              ? `파일이 너무 큽니다. ${maxUploadBytes.toLocaleString('ko-KR')}바이트 이하로 줄여 주세요.`
              : '파일이 전송 한도를 넘었습니다. 정확한 한도를 확인할 수 없습니다. 파일 크기를 줄이거나 나눠서 다시 올려 주세요.',
          }),
        ),
      );
      expect(input).toBeEnabled();
    },
  );

  it('checks the initial project instrument, preserves it on failure and clears it after upload', async () => {
    openRemote('leader');
    const instrument = await screen.findByLabelText('가져올 파일의 악기');
    const input = screen.getByLabelText('가져올 악보 파일');
    await waitFor(() => expect(input).toBeEnabled());
    const file = new File(['%PDF-x'], 'part.pdf', { type: 'application/pdf' });
    const limit = '🎻'.repeat(120);
    fireEvent.change(screen.getByLabelText('가져올 파일의 종류'), { target: { value: 'part' } });
    fireEvent.change(instrument, { target: { value: limit + 'a' } });
    expect(input).toBeDisabled();
    expect(instrument).toBeEnabled();
    fireEvent.change(instrument, { target: { value: '  ' + limit + ' ' } });
    expect(input).toBeEnabled();
    remoteScores.uploadScore.mockRejectedValueOnce(new ApiError(503, {}));
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(remoteScores.uploadScore).toHaveBeenCalledOnce());
    await waitFor(() => expect(input).toBeEnabled());
    expect(instrument).toHaveValue('  ' + limit + ' ');
    remoteScores.uploadScore.mockResolvedValueOnce({ id: 'score-1' });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(instrument).toHaveValue(''));
    expect(remoteScores.uploadScore).toHaveBeenCalledTimes(2);
    expect(remoteScores.uploadScore).toHaveBeenLastCalledWith(
      authState.client,
      sharedSong,
      file,
      expect.objectContaining({ kind: 'part', instrument: limit }),
    );
    expect(database.importLocalScore).not.toHaveBeenCalled();
  });

  it('hides the initial project instrument from members', async () => {
    openRemote('member');
    await pendingImage('원본.png');
    expect(screen.queryByLabelText('가져올 파일의 악기')).toBeNull();
    expect(screen.getByLabelText('가져올 악보 파일')).toBeDisabled();
  });
});
