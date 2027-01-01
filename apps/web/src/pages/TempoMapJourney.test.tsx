import { editorAction, observeEditorJourney } from '../test/editorJourney';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expandTimeline, type TempoMap } from '@feelmyrythm/core';
import type * as FeelMyRythmUi from '@feelmyrythm/ui';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';
import { localDb } from '../lib/localDb';

const authState = vi.hoisted(() => ({
  user: null as null | { id: string },
  client: {
    get: vi.fn<(path: string, signal?: AbortSignal) => Promise<unknown>>(),
    put: vi.fn(),
  },
}));
const playback = vi.hoisted(() => ({
  map: null as TempoMap | null,
  playing: false,
  position: {
    measureNumber: 1,
    pass: 1,
    beatIndex: 0,
    beatCount: 4,
    sectionId: '',
    isCountIn: false,
  },
  frameSource: vi.fn(),
  start: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn(),
  setVolume: vi.fn(),
}));
const notify = vi.hoisted(() => vi.fn());

vi.mock('../lib/auth', () => ({ useAuth: () => authState }));
vi.mock('../lib/useMetronome', () => ({
  useMetronome: (map: TempoMap) => {
    playback.map = map;
    return playback;
  },
}));
vi.mock('@feelmyrythm/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof FeelMyRythmUi>();
  return {
    ...actual,
    BeatVisualizer: () => <div aria-label="메트로놈 박" />,
    useToast: () => ({ notify }),
  };
});

import { EditorPage } from './EditorPage';
import { MetronomePage } from './MetronomePage';

function renderJourney(path = '/') {
  const router = createMemoryRouter(
    [
      { path: '/', element: <MetronomePage /> },
      { path: '/editor/:tempoMapId?', element: <EditorPage /> },
      { path: '/scores/:scoreId', element: <h1>연결된 악보</h1> },
    ],
    { initialEntries: [path] },
  );
  const phase = observeEditorJourney(router);
  const view = render(<RouterProvider router={router} />);
  phase('waiting for data');
  return { router, phase, ...view };
}

describe('tempo map playback journeys with persisted local data', () => {
  beforeEach(async () => {
    const values = new Map<string, string>();
    window.sessionStorage.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    for (const map of await localDb.listTempoMaps()) await localDb.deleteTempoMap(map.id);
    authState.user = null;
    authState.client.get.mockReset();
    authState.client.put.mockReset();
    playback.map = null;
    playback.start.mockClear();
    notify.mockClear();
  });

  afterEach(() => {
    cleanup();
    playback.playing = false;
    vi.unstubAllGlobals();
  });

  it('plays a saved song directly and returns to the filtered list without selecting a different map', async () => {
    const original = { ...createDefaultTempoMap(), name: '첫 번째 곡' };
    const song = { ...createDefaultTempoMap(), name: '다음 곡' };
    song.sections[0]!.bpm = 120;
    await localDb.putTempoMap(original);
    await localDb.putTempoMap(song);
    localStorage.setItem('fmr.activeTempoMap', original.id);
    localStorage.setItem('fmr.countInEnabled', 'false');
    renderJourney('/editor?library=1');
    const filter = await screen.findByLabelText('이름 또는 연결 악보 찾기');
    fireEvent.change(filter, { target: { value: '다음' } });
    const play = await screen.findByRole('button', { name: '재생' });
    playback.playing = true;
    fireEvent.click(play);
    const stage = await screen.findByRole('dialog', { name: song.name });
    expect(playback.start).toHaveBeenCalledExactlyOnceWith(1, 1, false);
    expect(playback.map?.id).toBe(song.id);
    expect(stage).toHaveTextContent('120 BPM 4/4');
    playback.playing = false;
    fireEvent.click(within(stage).getByRole('button', { name: '메트로놈 정지' }));
    expect(await screen.findByLabelText('이름 또는 연결 악보 찾기')).toHaveValue('다음');
    expect(localStorage.getItem('fmr.activeTempoMap')).toBe(original.id);
    playback.start.mockRejectedValueOnce(new Error('오디오 연결 실패'));
    fireEvent.click(play);
    expect(await screen.findByRole('alert')).toHaveTextContent('오디오 연결 실패');
    expect(screen.queryByRole('dialog', { name: song.name })).toBeNull();
  });

  it('uses the new-map editor for independent sections, retains the song and recalls the exercise after switching to basic', async () => {
    const song = createDefaultTempoMap();
    song.sections[0]!.bpm = 120;
    await localDb.putTempoMap(song);
    localStorage.setItem('fmr.activeTempoMap', song.id);
    authState.user = { id: 'local-player' };
    const view = renderJourney();
    const settings = () => screen.getByRole('button', { name: '현재 4/4박자, 눌러서 선택' });
    await waitFor(() => expect(settings()).toBeEnabled());
    fireEvent.click(settings());
    fireEvent.keyDown(screen.getByRole('tab', { name: '기본' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: '구간별' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '구간 설정' }));
    expect(await screen.findByLabelText('BPM')).toHaveValue(120);
    const length = screen.getByLabelText('총 마디 수');
    fireEvent.change(length, { target: { value: '16' } });
    fireEvent.blur(length);
    fireEvent.click(screen.getByRole('button', { name: '구간 나누기' }));
    const split = screen.getByRole('dialog', { name: '구간 나누기' });
    fireEvent.change(within(split).getByRole('spinbutton'), { target: { value: '9' } });
    fireEvent.click(within(split).getByRole('button', { name: '나누기' }));
    fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '60' } });
    fireEvent.change(screen.getByLabelText('박자 분자'), { target: { value: '3' } });
    fireEvent.click(editorAction('적용'));
    await waitFor(() => expect(settings()).toBeEnabled());
    const practice = playback.map!;
    expect(practice.id).not.toBe(song.id);
    const timeline = expandTimeline(practice);
    expect(timeline.entries[7]?.beats).toHaveLength(4);
    expect(timeline.entries[8]?.beats).toHaveLength(3);
    expect(timeline.entries[8]?.beats[0]?.bpm).toBe(60);
    expect(timeline.entries[8]?.startTimeSec).toBe(16);
    expect(await localDb.listTempoMaps()).toHaveLength(1);
    expect((await localDb.getTempoMap(song.id))?.sections).toEqual(song.sections);
    expect(localStorage.getItem('fmr.activeTempoMap')).toBe(song.id);
    view.unmount();
    renderJourney('/');
    await waitFor(() => expect(settings()).toBeEnabled());
    expect(playback.map).toEqual(practice);
    fireEvent.click(settings());
    fireEvent.click(screen.getByRole('tab', { name: '기본' }));
    fireEvent.click(screen.getByRole('button', { name: '기본으로 돌아가기' }));
    await waitFor(() => expect(playback.map?.id).toBe(song.id));
    fireEvent.click(settings());
    fireEvent.click(screen.getByRole('tab', { name: '구간별' }));
    fireEvent.click(screen.getByRole('button', { name: '구간 설정' }));
    expect(await screen.findByLabelText('총 마디 수')).toHaveValue(16);
    expect(screen.getByRole('button', { name: /9–16마디/ })).toBeEnabled();
    expect(authState.client.put).not.toHaveBeenCalled();
  });

  it('renames, duplicates and opens an unlinked personal map by title', async () => {
    const original = { ...createDefaultTempoMap(), name: '연습 1' };
    await localDb.putTempoMap(original);
    const view = renderJourney('/editor?library=1');
    const library = await screen.findByRole('dialog', { name: '기기에 저장한 템포맵' });
    fireEvent.click(await within(library).findByRole('button', { name: '이름 변경' }));
    fireEvent.change(within(library).getByLabelText('새 이름'), { target: { value: '연습 2' } });
    fireEvent.click(within(library).getByRole('button', { name: '이름 저장' }));
    await within(library).findByRole('heading', { name: '연습 2' });
    expect((await localDb.getTempoMap(original.id))?.revision).toBe(2);
    fireEvent.click(within(library).getByRole('button', { name: '저장본 복제' }));
    const copy = await within(library).findByRole('region', { name: /연습 2 · 연습 사본/ });
    fireEvent.change(within(library).getByLabelText('이름 또는 연결 악보 찾기'), {
      target: { value: '사본' },
    });
    expect(within(library).queryByRole('heading', { name: '연습 2' })).toBeNull();
    fireEvent.click(within(copy).getByRole('button', { name: '편집' }));
    await waitFor(() => expect(view.router.state.location.search).toBe('?source=local'));
    expect(view.router.state.location.pathname).not.toContain(original.id);
    expect(await screen.findByLabelText('BPM')).toHaveValue(100);
  });

  it.each([false, true])(
    'keeps 4/4 at 100 BPM and 3/4 at 150 BPM after editing, saving and reopening (signed in: %s)',
    async (signedIn) => {
      authState.user = signedIn ? { id: 'local-player' } : null;
      const view = renderJourney();
      view.phase('home ready');
      const edit = screen.getByRole('button', { name: '템포맵' });
      await waitFor(() => expect(edit).toBeEnabled());
      view.phase('opening editor');
      fireEvent.click(edit);
      await waitFor(() => expect(view.router.state.location.pathname).toMatch(/^\/editor\//));
      view.phase('waiting for persisted map');
      const length = await screen.findByLabelText('총 마디 수');
      expect(length).toBeEnabled();
      expect(view.router.state.location.search).toBe('?source=local');
      const initialMap = (await localDb.listTempoMaps())[0]!;
      expect(view.router.state.location.pathname).toBe(`/editor/${initialMap.id}`);
      view.phase('editing section boundaries');
      fireEvent.change(length, { target: { value: '4' } });
      fireEvent.blur(length);
      fireEvent.click(screen.getByRole('button', { name: '구간 나누기' }));
      const splitDialog = screen.getByRole('dialog', { name: '구간 나누기' });
      fireEvent.change(within(splitDialog).getByRole('spinbutton'), { target: { value: '3' } });
      fireEvent.click(within(splitDialog).getByRole('button', { name: '나누기' }));
      fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '150' } });
      fireEvent.change(screen.getByLabelText('박자 분자'), { target: { value: '3' } });
      view.phase('saving revised local map');
      fireEvent.click(editorAction('저장'));
      await screen.findByText('저장됨', { exact: true });
      view.phase('switching to playback');
      fireEvent.click(editorAction('메트로놈에서 열기'));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeEnabled(),
      );

      expect(view.router.state.location.search).toBe(`?tempoMap=${initialMap.id}`);
      expect(localStorage.getItem('fmr.activeTempoMap')).toBe(initialMap.id);
      expect(playback.map).toMatchObject({
        id: initialMap.id,
        repertoireItemId: 'local',
        totalMeasures: 4,
        sections: [
          { startMeasure: 1, endMeasure: 2, bpm: 100, timeSignature: { num: 4, denom: 4 } },
          { startMeasure: 3, endMeasure: 4, bpm: 150, timeSignature: { num: 3, denom: 4 } },
        ],
      });
      const timeline = expandTimeline(playback.map!);
      expect(timeline.entries.map((entry) => entry.beats.length)).toEqual([4, 4, 3, 3]);
      expect(timeline.entries[2]?.startTimeSec).toBeCloseTo(4.8);
      expect(timeline.totalDurationSec).toBeCloseTo(7.2);
      fireEvent.click(screen.getByRole('button', { name: '메트로놈 재생' }));
      expect(playback.start).toHaveBeenCalledWith(1, 1, true);
      view.phase('checking on-disk result');
      const saved = await localDb.getTempoMap(initialMap.id);
      expect(saved?.sections).toEqual(playback.map?.sections);

      view.phase('reopening from a clean mount');
      view.unmount();
      renderJourney('/');
      await waitFor(() =>
        expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeEnabled(),
      );
      expect(playback.map?.id).toBe(initialMap.id);
      expect(playback.map?.sections).toEqual(saved?.sections);
      expect(authState.client.get).not.toHaveBeenCalled();
      expect(authState.client.put).not.toHaveBeenCalled();
    },
  );

  it('opens remote editing by repertoire identity when the map has a different id', async () => {
    authState.user = { id: 'remote-player' };
    const map = { ...createDefaultTempoMap('repertoire-1'), id: 'different-map-id' };
    authState.client.get.mockImplementation((path: string) =>
      Promise.resolve(
        path.endsWith('/access') ? { role: 'leader' } : { data: map, revision: map.revision },
      ),
    );
    const view = renderJourney('/?repertoire=repertoire-1');
    const edit = screen.getByRole('button', { name: '템포맵' });
    await waitFor(() => expect(edit).toBeEnabled());
    view.phase('opening remote editor');
    fireEvent.click(edit);
    await waitFor(() => expect(view.router.state.location.pathname).toBe('/editor/repertoire-1'));
    view.phase('waiting for remote access and map');
    expect(await screen.findByLabelText('BPM')).toHaveValue(100);
    view.phase('checking requested repertoire identity');
    expect(authState.client.get).toHaveBeenCalledWith(
      '/repertoire/repertoire-1/access',
      expect.any(AbortSignal),
    );
    const requestedPaths = authState.client.get.mock.calls.map(([path]) => path);
    expect(requestedPaths).toContain('/repertoire/repertoire-1/tempomap');
    expect(requestedPaths).not.toContain('/repertoire/different-map-id/tempomap');
  });

  it('returns to the attached score only after saving the edited local map', async () => {
    const map = createDefaultTempoMap();
    await localDb.putTempoMap(map);
    const view = renderJourney(`/editor/${map.id}?source=local&score=score-1`);
    const bpm = await screen.findByLabelText('BPM');
    view.phase('editing the attached map');
    fireEvent.change(bpm, { target: { value: '150' } });
    view.phase('waiting for unsaved navigation prompt');
    fireEvent.click(screen.getByRole('button', { name: '악보로 돌아가기' }));
    const dialog = await screen.findByRole('dialog', { name: '저장하지 않은 변경이 있습니다' });
    view.phase('saving before returning to the score');
    fireEvent.click(within(dialog).getByRole('button', { name: '저장 후 이동' }));

    expect(await screen.findByRole('heading', { name: '연결된 악보' })).toBeVisible();
    expect(view.router.state.location.pathname).toBe('/scores/score-1');
    expect((await localDb.getTempoMap(map.id))?.sections[0]?.bpm).toBe(150);
  });

  it('imports section data into the current score map without replacing its identity', async () => {
    const map = { ...createDefaultTempoMap(), revision: 3 };
    await localDb.putTempoMap(map);
    const imported = { ...createDefaultTempoMap('different-repertoire'), revision: 17 };
    imported.sections[0]!.bpm = 150;
    const view = renderJourney(`/editor/${map.id}?source=local&score=score-1`);
    await screen.findByLabelText('BPM');
    const input = view.container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error('Tempo map import control is missing');
    fireEvent.change(input, {
      target: { files: [{ text: () => Promise.resolve(JSON.stringify(imported)) }] },
    });
    await waitFor(() => expect(screen.getByLabelText('BPM')).toHaveValue(150));
    fireEvent.click(editorAction('저장'));
    await screen.findByText('저장됨', { exact: true });

    expect(await localDb.getTempoMap(map.id)).toMatchObject({
      id: map.id,
      repertoireItemId: 'local',
      revision: 4,
      sections: [expect.objectContaining({ bpm: 150 })],
    });
    expect(await localDb.getTempoMap(imported.id)).toBeUndefined();
  });

  it('does not substitute an unrelated map when an explicitly requested local map is missing', async () => {
    await localDb.putTempoMap(createDefaultTempoMap());
    renderJourney('/?tempoMap=missing-map');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '선택한 템포맵을 불러오지 못했습니다',
    );
    expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeDisabled();
    expect(playback.start).not.toHaveBeenCalled();
  });
});
