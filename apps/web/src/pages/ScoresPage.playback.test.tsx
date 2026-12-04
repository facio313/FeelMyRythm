import { Blob as NodeBlob } from 'node:buffer';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TempoMap } from '@feelmyrythm/core';
import type * as FeelMyRythmUi from '@feelmyrythm/ui';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../lib/api';
import type { LocalScore } from '../lib/localDb';
import type * as PracticeApi from '../lib/practiceApi';
import type * as ScoreApi from '../lib/scoreApi';
import type { MetronomeController } from '../lib/useMetronome';

const database = vi.hoisted(() => ({
  listScoreSummaries: vi.fn(),
  listCachedScoreIds: vi.fn(),
  getScore: vi.fn(),
  putScore: vi.fn(),
  deleteScore: vi.fn(),
  getMeasureMap: vi.fn(),
  putMeasureMap: vi.fn(),
  deleteMeasureMap: vi.fn(),
  listAnnotations: vi.fn(),
  replaceAnnotations: vi.fn(),
  listTempoMaps: vi.fn(),
  getTempoMap: vi.fn(),
  getPracticeVersion: vi.fn(),
  getTempoMapForRepertoire: vi.fn(),
  putTempoMap: vi.fn(),
}));
const remoteScores = vi.hoisted(() => ({
  listScores: vi.fn(),
  getScore: vi.fn(),
  getMeasureMap: vi.fn(),
  downloadScore: vi.fn(),
  listRepertoireAnnotations: vi.fn(),
  createMusicXmlDraft: vi.fn(),
}));
const authState = vi.hoisted(() => ({
  user: null as { id: string } | null,
  client: { get: vi.fn(), put: vi.fn(), post: vi.fn() },
}));
const notify = vi.hoisted(() => vi.fn());
const useMetronome = vi.hoisted(() => vi.fn());

vi.mock('../lib/auth', () => ({ useAuth: () => authState }));
vi.mock('../lib/localDb', () => ({ localDb: database }));
vi.mock('../lib/useMetronome', () => ({ useMetronome }));
vi.mock('../lib/practiceApi', async (importOriginal) => {
  const actual = await importOriginal<typeof PracticeApi>();
  return { ...actual, listPracticeLogs: async () => [] };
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

function scoreView(props: ScoresPageProps = {}, path = '/scores/score-1') {
  return (
    <MemoryRouter initialEntries={[path]}>
      <Location />
      <Routes>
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

  beforeEach(() => {
    vi.clearAllMocks();
    authState.user = null;
    authState.client.get.mockResolvedValue({ role: 'owner' });
    for (const method of Object.values(database)) method.mockResolvedValue(undefined);
    database.listScoreSummaries.mockResolvedValue([makeScore()]);
    database.listCachedScoreIds.mockResolvedValue([]);
    database.getScore.mockImplementation(async (id: string) => makeScore(id));
    database.listAnnotations.mockResolvedValue([]);
    database.listTempoMaps.mockResolvedValue([map]);
    database.getTempoMap.mockResolvedValue(map);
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
    fireEvent.click(screen.getByRole('button', { name: '이 마디부터 재생' }));
    await waitFor(() => expect(controller.start).toHaveBeenCalledTimes(2));
    expect(vi.mocked(controller.start).mock.lastCall?.[3]?.concertAHz).toBe(430);
  });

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
    } = {},
  ) {
    authState.user = { id: 'viewer' };
    const score: ScoreApi.ScoreRecord = {
      id: 'score-1',
      repertoireId: sharedSong,
      kind: 'full',
      instrument: '',
      filename: '원본.png',
      contentType: 'image/png',
      sizeBytes: 5,
      uploadStatus: 'ready',
      createdAt: '2026-09-28T00:00:00Z',
      updatedAt: '2026-09-28T00:00:00Z',
    };
    remoteScores.listScores.mockResolvedValue([score]);
    remoteScores.getScore.mockResolvedValue(score);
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
    render(scoreView({ repertoireItemId: sharedSong }));
  }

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
    fireEvent.click(screen.getByText('그룹 반주'));
    fireEvent.click(await screen.findByRole('button', { name: '인식한 박자와 마디 검토' }));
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
    delayHistory = true;
    fireEvent.click(screen.getByRole('button', { name: '템포맵 다시 불러오기' }));
    await waitFor(() => expect(finishEarlierRead).toBeDefined());
    await act(async () => acknowledge?.());
    await waitFor(() => expect(play).toBeEnabled());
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
    ['history network failure', { historyError: new TypeError('Failed to fetch') }, true],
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
    openRemote('member', { latestError: new TypeError('Failed to fetch') });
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
          if (!online) throw new TypeError('Failed to fetch');
          if (recovery === 'empty') throw new ApiError(404, { detail: 'tempo map not found' });
          return { data: { ...cached, revision: 4 }, revision: 4 };
        },
      });
      expect(await screen.findByText('저장된 템포맵을 사용합니다.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '이 마디부터 재생' })).toBeEnabled();
      fireEvent.click(screen.getByText('그룹 반주'));
      fireEvent.click(await screen.findByRole('button', { name: '인식한 반주 검토' }));
      expect(await screen.findByRole('link', { name: '원본 MusicXML 다운로드' })).toHaveAttribute(
        'href',
      );
      fireEvent.click(screen.getByText(/^반주 파트 ·/));
      fireEvent.click(await screen.findByRole('checkbox', { name: 'Piano' }));
      const share = screen.getByRole('button', { name: '검토한 반주 공유' });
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
      const piano = await screen.findByRole('checkbox', { name: 'Piano' });
      if (!(piano as HTMLInputElement).checked) fireEvent.click(piano);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: '검토한 반주 공유' })).toBeEnabled(),
      );
      expect(authState.client.put).not.toHaveBeenCalled();
    },
  );

  it('saves a new local map and its score connection before opening the editor', async () => {
    let finishSave: (() => void) | undefined;
    database.putTempoMap.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishSave = resolve;
        }),
    );
    render(scoreView());
    const edit = await screen.findByRole('button', { name: '마디 구간 편집' });
    fireEvent.click(edit);
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledTimes(1));
    expect(database.putScore).not.toHaveBeenCalled();
    expect(screen.getByLabelText('현재 경로')).toHaveTextContent('/scores/score-1');
    await act(async () => {
      finishSave?.();
    });
    await screen.findByRole('heading', { name: '템포맵 편집' });
    const saved = database.putTempoMap.mock.calls[0]?.[0] as TempoMap;
    expect(database.putScore).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'score-1', tempoMapId: saved.id }),
    );
    expect(screen.getByLabelText('현재 경로')).toHaveTextContent(
      `/editor/${saved.id}?source=local&score=score-1`,
    );
  });

  it('connects a saved map to a local image and uses its section at the selected starting measure', async () => {
    render(scoreView());
    const select = await screen.findByLabelText('연결할 템포맵');
    await waitFor(() => expect(select).not.toBeDisabled());
    fireEvent.change(select, { target: { value: map.id } });
    await waitFor(() =>
      expect(database.putScore).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'score-1', tempoMapId: map.id }),
      ),
    );
    await waitFor(() => expect(useMetronome).toHaveBeenLastCalledWith(map, 'score'));
    fireEvent.change(screen.getByLabelText('현재 마디'), { target: { value: '5' } });
    expect(screen.getByText('원곡 150 BPM · 100% · 재생 150 BPM · 3/4')).toBeInTheDocument();
    expect(screen.getByText('1 / 3박')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '이 마디부터 재생' }));
    expect(controller.start).toHaveBeenCalledWith(5, 1, true, undefined, 100, undefined);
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
});
