import { connectionFailure } from '../lib/requestTransport';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { assertValidTempoMap, expandTimeline } from '@feelmyrythm/core';
import type * as FeelMyRythmUi from '@feelmyrythm/ui';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../lib/api';
import type { MetronomePosition } from '../lib/useMetronome';
import type { localDb } from '../lib/localDb';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';

const authState = vi.hoisted(() => ({
  user: null as null | { id: string },
  client: { get: vi.fn() },
}));
const database = vi.hoisted(() => ({
  listTempoMaps: vi.fn(),
  getTempoMapForRepertoire: vi.fn(),
  putTempoMap: vi.fn<typeof localDb.putTempoMap>(),
}));
const metronome = vi.hoisted(() => ({
  playing: false,
  completed: false,
  visualPosition: undefined as MetronomePosition | undefined,
  changeNotice: '',
  position: {
    measureNumber: 1,
    pass: 1,
    beatIndex: 0,
    beatCount: 4,
    sectionId: 'section-1',
    isCountIn: false,
  },
  frameSource: vi.fn(() => ({ beatIndex: 0, beatCount: 4, progress: 0, accent: 2 })),
  start: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn(),
  setVolume: vi.fn(),
}));
const notify = vi.hoisted(() => vi.fn());

vi.mock('../lib/auth', () => ({
  useAuth: () => authState,
}));

vi.mock('../lib/localDb', () => ({
  localDb: database,
}));

vi.mock('../lib/useMetronome', () => ({
  useMetronome: () => metronome,
}));

vi.mock('@feelmyrythm/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof FeelMyRythmUi>();
  return {
    ...actual,
    BeatVisualizer: ({
      className,
      label,
      showProgress,
      meterLabel,
      progressStyle,
      variant,
      numberScale,
      countInDisplay,
      frameSource,
    }: FeelMyRythmUi.BeatVisualizerProps) => (
      <div
        className={className}
        aria-label={label}
        data-beats={frameSource().beatCount}
        data-progress={showProgress}
        data-meter={meterLabel}
        data-progress-style={progressStyle}
        data-variant={variant}
        data-number-scale={numberScale}
        data-count-in-display={countInDisplay}
      />
    ),
    useToast: () => ({ notify }),
  };
});

import { MetronomePage, normalizeBpm } from './MetronomePage';

function renderPage(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <MetronomePage />
    </MemoryRouter>,
  );
}

function LocationProbe() {
  const { pathname, search } = useLocation();
  return <output data-testid="location">{pathname + search}</output>;
}

function splitMap() {
  const map = createDefaultTempoMap('local', 7);
  const first = map.sections[0]!;
  first.endMeasure = 8;
  map.sections.push({
    ...first,
    id: 'second',
    label: 'B',
    startMeasure: 9,
    endMeasure: 64,
    bpm: 130,
  });
  return map;
}

function NavigableMetronomePage() {
  const navigate = useNavigate();
  return (
    <>
      <button
        type="button"
        onClick={() => {
          void navigate('/');
        }}
      >
        로컬 경로로 이동
      </button>
      <button
        type="button"
        onClick={() => {
          void navigate('/?measure=12');
        }}
      >
        12마디로 이동
      </button>
      <MetronomePage />
    </>
  );
}

function renderNavigablePage(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <NavigableMetronomePage />
    </MemoryRouter>,
  );
}

describe('MetronomePage contracts', () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
      clear: () => values.clear(),
    });
    authState.user = null;
    authState.client.get.mockReset();
    database.listTempoMaps.mockReset().mockResolvedValue([]);
    database.getTempoMapForRepertoire.mockReset().mockResolvedValue(undefined);
    database.putTempoMap.mockReset().mockResolvedValue(undefined);
    metronome.start.mockClear();
    metronome.stop.mockClear();
    metronome.playing = false;
    metronome.completed = false;
    metronome.visualPosition = undefined;
    metronome.changeNotice = '';
    notify.mockClear();
    document.title = 'FeelMyRythm';
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      value: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen;
    delete (document as { exitFullscreen?: unknown }).exitFullscreen;
  });

  it.each([
    { width: 599, height: 900, workspace: false },
    { width: 768, height: 599, workspace: false },
    { width: 600, height: 600, workspace: true },
    { width: 768, height: 1024, workspace: true },
    { width: 840, height: 390, workspace: true },
    { width: 1440, height: 900, workspace: true },
  ])('uses the appropriate controls at $width × $height', async ({ width, height, workspace }) => {
    vi.stubGlobal('innerWidth', width);
    vi.stubGlobal('innerHeight', height);
    renderPage();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeEnabled(),
    );
    expect(screen.queryByRole('button', { name: '집중 화면' }) !== null).toBe(!workspace);
    expect(screen.queryByRole('heading', { name: '재생 설정' }) !== null).toBe(workspace);
    expect(screen.queryByRole('button', { name: 'BPM 1 높이기' }) !== null).toBe(workspace);
  });

  it('accepts only finite BPM values in the 20–400 contract', () => {
    expect(normalizeBpm(20)).toBe(20);
    expect(normalizeBpm(120.6)).toBe(121);
    expect(normalizeBpm(400)).toBe(400);
    expect(normalizeBpm(19)).toBeNull();
    expect(normalizeBpm(401)).toBeNull();
    expect(normalizeBpm(Number.NaN)).toBeNull();
    expect(normalizeBpm(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('keeps mobile progress inside the app layout while keeping count-in in settings', async () => {
    vi.stubGlobal('innerWidth', 390);
    const { container, unmount } = renderPage();
    const play = await screen.findByRole('button', { name: '메트로놈 재생' });
    await waitFor(() => expect(play).toBeEnabled());

    expect(container.querySelector('.metronome-heading .performance-context')).toHaveTextContent(
      '마디 1 / 64',
    );
    expect(container.querySelector('.metronome-stage .performance-context')).toBeNull();
    const tempo = container.querySelector('.metronome-stage .bpm-display--mobile');
    expect(tempo).toHaveTextContent('4분음표1004/4');
    expect(tempo).not.toHaveTextContent('BPM');
    const number = container.querySelector('.metronome-number__visualizer');
    expect(number).not.toHaveAttribute('data-meter');
    expect(number).toHaveAttribute('data-number-scale', '0.8');
    expect(number).toHaveAttribute('data-count-in-display', 'overlay');
    expect(container.querySelector('.metronome-visualizer')).toHaveAttribute(
      'data-count-in-display',
      'hidden',
    );
    expect(number).toHaveAttribute('data-progress-style', 'background');
    expect(container.querySelector('.metronome-controls .count-in-button')).toBeNull();
    expect(number).toHaveAttribute('data-progress', 'false');
    const progress = document.body.querySelector('.metronome-screen-progress');
    expect(progress?.parentElement).toBe(container.querySelector('.metronome-page'));
    expect(progress).toHaveAttribute('data-variant', 'progress');
    expect(progress).toHaveAttribute('data-progress', 'true');
    expect(progress).toHaveAttribute('data-count-in-display', 'hidden');
    expect(container.querySelector('.metronome-screen-progress')).toBe(progress);
    expect(container.querySelector('.metronome-visualizer')).toHaveAttribute(
      'data-progress',
      'false',
    );

    const tempoTrigger = screen.getByRole('button', {
      name: '현재 BPM 100, 눌러서 직접 입력 · 4분음표 기준',
    });
    expect(tempoTrigger.closest('.bpm-display--mobile')).toBe(tempo);
    fireEvent.click(tempoTrigger);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'BPM' }), { target: { value: '132' } });
    fireEvent.click(screen.getByRole('button', { name: '적용' }));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '현재 BPM 132, 눌러서 직접 입력 · 4분음표 기준' }),
      ).toHaveFocus(),
    );
    fireEvent.click(screen.getByRole('button', { name: '세부 설정' }));
    const countIn = screen.getByRole('button', { name: '예비박' });
    expect(countIn.closest('[role="dialog"]')).toHaveAccessibleName('메트로놈 세부 설정');
    fireEvent.click(countIn);
    expect(countIn).toHaveAttribute('aria-pressed', 'false');
    expect(localStorage.getItem('fmr.countInEnabled')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    fireEvent.click(play);
    expect(metronome.start).toHaveBeenCalledWith(1, 1, false);

    vi.stubGlobal('innerWidth', 840);
    fireEvent(window, new Event('resize'));
    expect(container.querySelector('.metronome-visualizer')).toHaveAttribute(
      'data-count-in-display',
      'overlay',
    );
    expect(container.querySelector('.metronome-heading .performance-context')).toBeNull();
    expect(container.querySelector('.metronome-stage .performance-context')).toHaveTextContent(
      '마디 1',
    );
    expect(container.querySelector('.metronome-number')).toBeNull();
    expect(document.body.querySelector('.metronome-screen-progress')).toBeNull();
    expect(container.querySelector('.metronome-visualizer')).toHaveAttribute(
      'data-progress',
      'true',
    );
    vi.stubGlobal('innerWidth', 390);
    fireEvent(window, new Event('resize'));
    expect(document.body.querySelector('.metronome-screen-progress')).not.toBeNull();
    unmount();
    expect(document.body.querySelector('.metronome-screen-progress')).toBeNull();
  });

  it('does not repeat a committed write after a recent-map storage error', async () => {
    vi.stubGlobal('innerWidth', 390);
    renderPage();
    const trigger = screen.getByRole('button', { name: '현재 4/4박자, 눌러서 선택' });
    await waitFor(() => expect(trigger).toBeEnabled());
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    fireEvent.click(trigger);
    fireEvent.click(
      within(screen.getByRole('dialog', { name: '박자 선택' })).getByRole('button', {
        name: '12/8박자',
      }),
    );
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          title: expect.stringContaining('템포맵은 저장했지만 최근 사용 기록'),
        }),
      ),
    );
    expect(database.putTempoMap).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: '현재 12/8박자, 눌러서 선택' })).toBeEnabled();
  });

  it('selects a meter from the tempo row and restores focus with a valid accent pattern', async () => {
    vi.stubGlobal('innerWidth', 390);
    renderPage();
    const trigger = screen.getByRole('button', { name: '현재 4/4박자, 눌러서 선택' });
    await waitFor(() => expect(trigger).toBeEnabled());
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: '박자 선택' });
    expect(within(dialog).getByRole('button', { name: '4/4박자' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: '12/8박자' }));
    expect(screen.queryByRole('dialog', { name: '박자 선택' })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '현재 12/8박자, 눌러서 선택' })).toHaveFocus(),
    );
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalled());
    const saved: unknown = database.putTempoMap.mock.lastCall?.[0];
    assertValidTempoMap(saved);
    expect(saved.sections[0]).toMatchObject({
      timeSignature: { num: 12, denom: 8 },
      beatUnit: 'dottedQuarter',
      accentPattern: [2, 1, 1, 1],
    });
  });

  it('toggles mobile focus from the beat number without restarting playback and restores the shell', async () => {
    vi.stubGlobal('innerWidth', 390);
    metronome.playing = true;
    const { container } = render(
      <MemoryRouter>
        <div className="app-shell">
          <header className="topbar">
            <button>계정</button>
          </header>
          <main>
            <MetronomePage />
          </main>
          <nav className="bottom-nav">
            <button>더보기</button>
          </nav>
        </div>
      </MemoryRouter>,
    );
    const number = screen.getByRole('button', { name: '집중 화면' });
    await waitFor(() => expect(number).toBeEnabled());
    metronome.stop.mockClear();
    expect(screen.queryByRole('button', { name: '보면대 모드' })).not.toBeInTheDocument();
    fireEvent.click(number);
    expect(container.querySelector('.metronome-page')).toHaveClass('metronome-page--focused');
    expect(number).toHaveAccessibleName('집중 화면 나가기');
    expect(number).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '메트로놈 정지' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: '탭 템포' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'BPM 5 낮추기' })).not.toBeInTheDocument();
    for (const selector of [
      '.topbar',
      '.bottom-nav',
      '.metronome-heading',
      '.metronome-settings',
    ]) {
      expect(container.querySelector(selector)).toHaveAttribute('aria-hidden', 'true');
    }
    expect(metronome.stop).not.toHaveBeenCalled();
    expect(metronome.start).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole('button', { name: '현재 BPM 100, 눌러서 직접 입력 · 4분음표 기준' }),
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(container.querySelector('.metronome-page')).toHaveClass('metronome-page--focused');
    expect(screen.queryByRole('dialog', { name: 'BPM 직접 입력' })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '현재 BPM 100, 눌러서 직접 입력 · 4분음표 기준' }),
      ).toHaveFocus(),
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(container.querySelector('.metronome-page')).not.toHaveClass('metronome-page--focused');
    expect(number).toHaveFocus();
    expect(container.querySelector('.bottom-nav')).not.toHaveAttribute('aria-hidden');
    expect(screen.getByRole('button', { name: '탭 템포' })).toBeInTheDocument();

    fireEvent.click(number);
    fireEvent.click(number);
    expect(container.querySelector('.metronome-page')).not.toHaveClass('metronome-page--focused');
    fireEvent.click(number);
    vi.stubGlobal('innerWidth', 840);
    fireEvent(window, new Event('resize'));
    expect(container.querySelector('.metronome-page')).not.toHaveClass('metronome-page--focused');
    expect(container.querySelector('.bottom-nav')).not.toHaveAttribute('aria-hidden');
    expect(metronome.stop).not.toHaveBeenCalled();
  });

  it('keeps playback and exit errors in the fullscreen surface and clears them on retry', async () => {
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
      configurable: true,
      value: vi.fn(async () => {
        Object.defineProperty(document, 'fullscreenElement', {
          configurable: true,
          value: document.querySelector('.metronome-page'),
        });
        document.dispatchEvent(new Event('fullscreenchange'));
      }),
    });
    Object.defineProperty(document, 'exitFullscreen', {
      configurable: true,
      value: vi.fn().mockRejectedValue(new Error('denied')),
    });
    metronome.start.mockRejectedValueOnce(new Error('연결 끊김'));
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '보면대 모드' }));
    const exit = await screen.findByRole('button', { name: '나가기' });
    const play = screen.getByRole('button', { name: '메트로놈 재생' });
    await waitFor(() => expect(play).toBeEnabled());
    fireEvent.click(play);
    expect(document.fullscreenElement).toContainElement(await screen.findByRole('alert'));
    expect(play).toHaveAccessibleDescription(/연결 끊김.*재생을 다시/);
    fireEvent.click(play);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    fireEvent.click(exit);
    expect(await screen.findByRole('alert')).toHaveTextContent('전체 화면 닫기');
    fireEvent.click(screen.getByRole('button', { name: '재생 안내 닫기' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('uses a section landmark, sets the title, and makes hidden fullscreen controls inert', async () => {
    let fullscreenElement: Element | null = null;
    const exitFullscreen = vi.fn(() => {
      fullscreenElement = null;
      document.dispatchEvent(new Event('fullscreenchange'));
      return Promise.resolve();
    });
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
      configurable: true,
      value: vi.fn(() => {
        fullscreenElement = document.querySelector('.metronome-page');
        Object.defineProperty(document, 'fullscreenElement', {
          configurable: true,
          get: () => fullscreenElement,
        });
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      }),
    });
    Object.defineProperty(document, 'exitFullscreen', {
      configurable: true,
      value: exitFullscreen,
    });

    const { container } = renderPage();
    expect(document.title).toBe('메트로놈 · FeelMyRythm');
    expect(container.querySelector('.metronome-stage')?.tagName).toBe('SECTION');

    fireEvent.click(screen.getByRole('button', { name: '보면대 모드' }));
    await screen.findByRole('button', { name: '나가기' });
    for (const selector of [
      '.metronome-heading__editor',
      '.bpm-steppers',
      '.quick-settings',
      '.metronome-settings',
    ]) {
      expect(container.querySelector(selector)).toHaveAttribute('inert');
      expect(container.querySelector(selector)).toHaveAttribute('aria-hidden', 'true');
    }
    expect(container.querySelector('.metronome-heading__context')).toHaveAttribute(
      'aria-hidden',
      'true',
    );

    const stage = container.querySelector('.metronome-stage');
    if (!stage) throw new Error('Metronome stage was not rendered');
    const touch = (id: number, x: number) => ({
      pointerType: 'touch',
      isPrimary: true,
      pointerId: id,
      clientX: x,
      clientY: 100,
    });
    fireEvent.pointerDown(stage, touch(1, 200));
    fireEvent.pointerUp(stage, touch(1, 200));
    fireEvent.pointerDown(stage, touch(2, 960));
    fireEvent.pointerUp(stage, touch(2, 960));
    fireEvent.pointerDown(stage, touch(3, 960));
    fireEvent.pointerMove(stage, touch(3, 920));
    fireEvent.pointerUp(stage, touch(3, 960));
    fireEvent.pointerDown(stage, touch(4, 200));
    fireEvent.pointerDown(stage, { ...touch(5, 201), isPrimary: false });
    fireEvent.pointerUp(stage, touch(4, 200));
    fireEvent.pointerUp(stage, { ...touch(5, 201), isPrimary: false });
    fireEvent.pointerDown(stage, touch(6, 200));
    fireEvent.pointerUp(stage, touch(6, 200));
    expect(exitFullscreen).not.toHaveBeenCalled();
    fireEvent.pointerDown(stage, touch(7, 205));
    fireEvent.pointerUp(stage, touch(7, 205));
    await waitFor(() => expect(exitFullscreen).toHaveBeenCalledOnce());
  });

  it.each(['missing', 'rejected'])(
    'keeps stand controls usable with %s fullscreen API',
    async (mode) => {
      Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
        configurable: true,
        value: mode === 'missing' ? undefined : vi.fn().mockRejectedValue(new Error('denied')),
      });
      metronome.playing = true;
      const { container } = renderPage();
      await waitFor(() =>
        expect(screen.getByRole('button', { name: '메트로놈 정지' })).toBeEnabled(),
      );
      // Map initialization stops any prior session. Changing the display must not call stop.
      metronome.stop.mockClear();
      fireEvent.click(screen.getByRole('button', { name: '보면대 모드' }));
      const leave = await screen.findByRole('button', { name: '나가기' });
      expect(container.querySelector('.metronome-page')).toHaveClass('metronome-page--fullscreen');
      fireEvent.click(leave);
      expect(screen.getByRole('button', { name: '보면대 모드' })).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: '보면대 모드' }));
      await screen.findByRole('button', { name: '나가기' });
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(container.querySelector('.metronome-page')).not.toHaveClass(
        'metronome-page--fullscreen',
      );
      expect(metronome.stop).not.toHaveBeenCalled();
    },
  );

  it('blocks playback while a remote map loads and after an uncached failure, then retries', async () => {
    authState.user = { id: 'user-1' };
    authState.client.get.mockRejectedValue(new Error('network unavailable'));

    renderPage('/?repertoire=repertoire-1');
    const play = screen.getByRole('button', { name: '메트로놈 재생' });
    expect(play).toBeDisabled();
    expect(screen.getByText(/레퍼토리 템포맵을 불러오는 중/)).toBeInTheDocument();

    expect(await screen.findByRole('alert')).toHaveTextContent('network unavailable');
    expect(play).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(authState.client.get).toHaveBeenCalledTimes(2));
    expect(metronome.start).not.toHaveBeenCalled();
  });

  it('caches a validated server map and enables playback only after it arrives', async () => {
    authState.user = { id: 'user-1' };
    const map = {
      ...createDefaultTempoMap(),
      repertoireItemId: 'repertoire-1',
      revision: 8,
    };
    authState.client.get.mockResolvedValue({ data: map, revision: 8 });

    renderPage('/?repertoire=repertoire-1');
    const play = screen.getByRole('button', { name: '메트로놈 재생' });
    expect(play).toBeDisabled();
    await waitFor(() =>
      expect(database.putTempoMap).toHaveBeenCalledWith(map, { userId: 'user-1' }),
    );
    expect(play).toBeEnabled();
  });

  it('uses a validated cache only for a network failure, never for an HTTP error', async () => {
    authState.user = { id: 'user-1' };
    const cachedMap = {
      ...createDefaultTempoMap(),
      repertoireItemId: 'repertoire-1',
      revision: 7,
    };
    database.getTempoMapForRepertoire.mockResolvedValue(cachedMap);
    authState.client.get.mockRejectedValue(new ApiError(403, { detail: 'forbidden' }));

    const { unmount } = renderPage('/?repertoire=repertoire-1');
    expect(await screen.findByRole('alert')).toHaveTextContent('forbidden');
    expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeDisabled();
    expect(screen.queryByText(/오프라인 캐시를 사용/)).not.toBeInTheDocument();

    unmount();
    authState.client.get
      .mockReset()
      .mockRejectedValue(connectionFailure(new TypeError('연결 불가')));
    renderPage('/?repertoire=repertoire-1');
    expect(await screen.findByText(/검증된 오프라인 캐시를 사용/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeEnabled();
  });

  it('surfaces local storage failures, keeps the safe default playable, and retries', async () => {
    database.listTempoMaps
      .mockRejectedValueOnce(new Error('IndexedDB unavailable'))
      .mockResolvedValueOnce([]);

    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('IndexedDB unavailable');
    expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(database.listTempoMaps).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('replaces a remote map when navigating back to an empty local library', async () => {
    authState.user = { id: 'user-1' };
    const remoteMap = {
      ...createDefaultTempoMap(),
      repertoireItemId: 'repertoire-1',
      revision: 8,
      sections: [
        {
          ...createDefaultTempoMap().sections[0]!,
          bpm: 222,
        },
      ],
    };
    authState.client.get.mockResolvedValue({ data: remoteMap, revision: 8 });

    renderNavigablePage('/?repertoire=repertoire-1');
    expect(
      await screen.findByRole('button', { name: '현재 BPM 222, 눌러서 직접 입력 · 4분음표 기준' }),
    ).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '로컬 경로로 이동' }));
    expect(
      await screen.findByRole('button', { name: '현재 BPM 100, 눌러서 직접 입력 · 4분음표 기준' }),
    ).toBeEnabled();
  });

  it('synchronizes the requested start measure after a search-param change', async () => {
    renderNavigablePage('/?measure=3');
    const startMeasure = await screen.findByRole('spinbutton', { name: '시작 마디' });
    expect(startMeasure).toHaveValue(3);

    fireEvent.click(screen.getByRole('button', { name: '12마디로 이동' }));
    await waitFor(() => expect(startMeasure).toHaveValue(12));
  });

  it('keeps detailed settings reachable through the short-screen dialog', async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeEnabled(),
    );

    fireEvent.click(screen.getByRole('button', { name: '세부 설정' }));

    const dialog = screen.getByRole('dialog', { name: '메트로놈 세부 설정' });
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveTextContent('강세 패턴');
    expect(dialog.querySelector('input[type="range"]')).toBeEnabled();
    expect(dialog.querySelector('select')).toHaveValue('4/4');
    const startMeasure = dialog.querySelector<HTMLInputElement>('input[type="number"]');
    expect(startMeasure).toHaveAccessibleName('시작 마디');
    expect(startMeasure).toHaveAttribute('min', '1');
    fireEvent.change(startMeasure!, { target: { value: '4' } });
    expect(startMeasure).toHaveValue(4);

    expect(dialog.querySelector('button[aria-label^="1박, 강박"]')).toHaveAccessibleName(
      '1박, 강박. 누르면 무음으로 변경',
    );
  });

  it('keeps the saved map valid when meter changes resize an existing accent pattern', async () => {
    const map = createDefaultTempoMap();
    map.sections[0]!.accentPattern = [0, 2, 1, 2];
    database.listTempoMaps.mockResolvedValue([map]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeEnabled(),
    );
    const meter = screen.getByRole('combobox', { name: '박자' });

    for (const [signature, accents] of [
      ['3/4', [0, 2, 1]],
      ['6/8', [0, 2]],
      ['5/4', [0, 2, 1, 1, 1]],
    ] as const) {
      database.putTempoMap.mockClear();
      fireEvent.change(meter, { target: { value: signature } });
      await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledTimes(1));
      const savedMap: unknown = database.putTempoMap.mock.lastCall?.[0];
      assertValidTempoMap(savedMap);
      expect(savedMap.sections[0]?.accentPattern).toEqual(accents);
    }
  });

  it('rejects meter edits that would remove a marked fermata beat without changing the map', async () => {
    const map = createDefaultTempoMap();
    map.measureExpressions = [{ measure: 1, fermata: { beat: 4, extraBeats: 1 } }];
    database.listTempoMaps.mockResolvedValue([map]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeEnabled(),
    );
    database.putTempoMap.mockClear();
    const meter = screen.getByRole('combobox', { name: '박자' });
    fireEvent.change(meter, { target: { value: '3/4' } });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: '템포맵 표현을 확인해 주세요.', tone: 'danger' }),
    );
    expect(meter).toHaveValue('4/4');
    expect(database.putTempoMap).not.toHaveBeenCalled();
    expect(map.measureExpressions[0]!.fermata?.beat).toBe(4);
  });

  it('edits BPM in an accessible bounded number dialog', async () => {
    renderPage();
    const trigger = await screen.findByRole('button', {
      name: '현재 BPM 100, 눌러서 직접 입력 · 4분음표 기준',
    });
    await waitFor(() => expect(trigger).toBeEnabled());

    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'BPM 직접 입력' });
    const input = screen.getByRole('spinbutton', { name: 'BPM' });
    expect(dialog).toBeInTheDocument();
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(input).toHaveAttribute('min', '20');
    expect(input).toHaveAttribute('max', '400');

    fireEvent.change(input, { target: { value: '19' } });
    fireEvent.click(screen.getByRole('button', { name: '적용' }));
    expect(input).toHaveAccessibleDescription('20에서 400 사이의 정수를 입력해 주세요.');
    expect(input).toHaveAttribute('aria-invalid', 'true');

    fireEvent.change(input, { target: { value: '20.5' } });
    fireEvent.click(screen.getByRole('button', { name: '적용' }));
    expect(input).toHaveAccessibleDescription('20에서 400 사이의 정수를 입력해 주세요.');
    expect(screen.getByRole('dialog', { name: 'BPM 직접 입력' })).toBeInTheDocument();

    fireEvent.change(input, { target: { value: '132' } });
    fireEvent.click(screen.getByRole('button', { name: '적용' }));
    expect(screen.queryByRole('dialog', { name: 'BPM 직접 입력' })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '현재 BPM 132, 눌러서 직접 입력 · 4분음표 기준' }),
      ).toHaveFocus(),
    );

    const updatedTrigger = screen.getByRole('button', {
      name: '현재 BPM 132, 눌러서 직접 입력 · 4분음표 기준',
    });
    fireEvent.click(updatedTrigger);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(updatedTrigger).toHaveFocus());

    fireEvent.click(updatedTrigger);
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(updatedTrigger).toHaveFocus());
  });

  it('uses explicit tempo-step labels and keeps the meter chevron inside its select control', async () => {
    const { container } = renderPage();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeEnabled(),
    );

    for (const name of ['BPM 5 낮추기', 'BPM 1 낮추기', 'BPM 1 높이기', 'BPM 5 높이기']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'BPM 5 낮추기' })).toHaveTextContent('−5');
    expect(screen.getByRole('button', { name: 'BPM 5 높이기' })).toHaveTextContent('+5');

    const controlOrder = [
      ...container.querySelectorAll<HTMLButtonElement>('.metronome-controls button'),
    ].map((button) => button.getAttribute('aria-label') ?? button.textContent?.trim());
    expect(controlOrder[0]).toBe('메트로놈 재생');

    const meterControl = container.querySelector('.meter-select__control');
    expect(meterControl?.querySelector('select')).toHaveAccessibleName('박자');
    expect(meterControl?.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('clamps tempo steps at the supported range and exposes non-color setting states', async () => {
    renderPage();
    const bpmTrigger = await screen.findByRole('button', {
      name: '현재 BPM 100, 눌러서 직접 입력 · 4분음표 기준',
    });
    await waitFor(() => expect(bpmTrigger).toBeEnabled());

    fireEvent.click(bpmTrigger);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'BPM' }), {
      target: { value: '398' },
    });
    fireEvent.click(screen.getByRole('button', { name: '적용' }));
    fireEvent.click(screen.getByRole('button', { name: 'BPM 5 높이기' }));
    expect(
      screen.getByRole('button', { name: '현재 BPM 400, 눌러서 직접 입력 · 4분음표 기준' }),
    ).toBeEnabled();
    expect(screen.getByRole('button', { name: 'BPM 1 높이기' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'BPM 5 높이기' })).toBeDisabled();

    fireEvent.click(
      screen.getByRole('button', { name: '현재 BPM 400, 눌러서 직접 입력 · 4분음표 기준' }),
    );
    fireEvent.change(screen.getByRole('spinbutton', { name: 'BPM' }), {
      target: { value: '21' },
    });
    fireEvent.click(screen.getByRole('button', { name: '적용' }));
    fireEvent.click(screen.getByRole('button', { name: 'BPM 5 낮추기' }));
    expect(
      screen.getByRole('button', { name: '현재 BPM 20, 눌러서 직접 입력 · 4분음표 기준' }),
    ).toBeEnabled();
    expect(screen.getByRole('button', { name: 'BPM 1 낮추기' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'BPM 5 낮추기' })).toBeDisabled();

    const countIn = screen.getByRole('button', { name: '예비박' });
    expect(countIn).toHaveTextContent('켬');
    expect(countIn).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(countIn);
    expect(countIn).toHaveTextContent('끔');
    expect(countIn).toHaveAttribute('aria-pressed', 'false');

    const firstBeat = screen.getByRole('button', {
      name: '1박, 강박. 누르면 무음으로 변경',
    });
    fireEvent.click(firstBeat);
    expect(
      screen.getByRole('button', { name: '1박, 무음. 누르면 보통으로 변경' }),
    ).toBeInTheDocument();
  });

  it('opens a mobile tap pad without counting the launcher and restores controls after closing', async () => {
    vi.stubGlobal('innerWidth', 390);
    let now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn(() => 1),
    );
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const { container } = renderPage();
    const launcher = await screen.findByRole('button', { name: '탭 템포' });
    await waitFor(() => expect(launcher).toBeEnabled());

    expect(
      [...container.querySelectorAll('.metronome-controls button')].map((button) =>
        button.getAttribute('aria-label'),
      ),
    ).toEqual(['BPM 5 낮추기', '메트로놈 재생', 'BPM 5 높이기', '탭 템포']);
    fireEvent.click(launcher);
    const pad = screen.getByRole('button', { name: '박자에 맞춰 탭' });
    expect(container.querySelector('.metronome-mobile-controls')).toHaveAttribute('inert');
    expect(container.querySelector('.metronome-mobile-controls')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
    expect(container.querySelector('.quick-settings')).not.toHaveAttribute('hidden');
    expect(container.querySelector('.quick-settings')).toHaveAttribute('inert');
    await waitFor(() => expect(pad).toHaveFocus());
    expect(screen.queryByRole('button', { name: '메트로놈 재생' })).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '현재 BPM 100, 눌러서 직접 입력 · 4분음표 기준' }),
    ).toBeEnabled();

    now = 1_250;
    fireEvent.click(pad);
    expect(pad).toHaveAttribute('data-feedback', '다시 탭');
    expect(
      screen.getByRole('button', { name: '현재 BPM 100, 눌러서 직접 입력 · 4분음표 기준' }),
    ).toBeEnabled();
    now = 1_750;
    fireEvent.click(pad);
    expect(pad).toHaveAttribute('data-feedback', '2회');
    expect(
      screen.getByRole('button', { name: '현재 BPM 120, 눌러서 직접 입력 · 4분음표 기준' }),
    ).toBeEnabled();

    now = 1_800;
    fireEvent.click(screen.getByRole('button', { name: '탭 템포 닫기' }));
    expect(screen.queryByRole('button', { name: '박자에 맞춰 탭' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '탭 템포' })).toHaveFocus());
    expect(
      screen.getByRole('button', { name: '현재 BPM 120, 눌러서 직접 입력 · 4분음표 기준' }),
    ).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '탭 템포' }));
    now = 1_950;
    const reopenedPad = screen.getByRole('button', { name: '박자에 맞춰 탭' });
    fireEvent.click(reopenedPad);
    expect(reopenedPad).toHaveAttribute('data-feedback', '다시 탭');
    expect(
      screen.getByRole('button', { name: '현재 BPM 120, 눌러서 직접 입력 · 4분음표 기준' }),
    ).toBeEnabled();
    fireEvent.keyDown(reopenedPad, { key: 'Escape' });
    await waitFor(() => expect(screen.getByRole('button', { name: '탭 템포' })).toHaveFocus());
  });

  it('shows immediate tap-tempo progress before calculating the next BPM', async () => {
    let now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn(() => 1),
    );
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    renderPage();
    const tapTempo = await screen.findByRole('button', { name: '탭 템포' });
    await waitFor(() => expect(tapTempo).toBeEnabled());

    fireEvent.click(tapTempo);
    expect(tapTempo).toHaveAttribute('data-feedback', '다시 탭');
    expect(tapTempo).toHaveTextContent('다시 탭');
    const feedbackStatus = document.querySelector('.tap-tempo-feedback');
    expect(feedbackStatus).toHaveAttribute('role', 'status');
    expect(feedbackStatus).toHaveAttribute('aria-live', 'polite');
    expect(feedbackStatus).toHaveTextContent('첫 탭을 인식했습니다. 다시 탭하세요.');

    now = 1_500;
    fireEvent.click(tapTempo);
    expect(tapTempo).toHaveAttribute('data-feedback', '2회');
    expect(tapTempo).toHaveTextContent('2회');
    expect(feedbackStatus).toHaveTextContent('탭 템포 2회 입력했습니다.');
    for (let count = 3; count <= 12; count++) {
      now += 500;
      fireEvent.click(tapTempo);
    }
    expect(tapTempo).toHaveAttribute('data-feedback', '12회');
    expect(
      screen.getByRole('button', { name: '현재 BPM 120, 눌러서 직접 입력 · 4분음표 기준' }),
    ).toBeEnabled();
  });
  it.each([
    ['classic', 86],
    ['full-range', 100],
  ] as const)(
    'applies the %s estimator and explains rapid invalid taps',
    async (mode, expected) => {
      localStorage.setItem('fmr.tapTempoMode', mode);
      let now = 1000;
      vi.spyOn(performance, 'now').mockImplementation(() => now);
      vi.stubGlobal(
        'requestAnimationFrame',
        vi.fn(() => 1),
      );
      vi.stubGlobal('cancelAnimationFrame', vi.fn());
      renderPage();
      const tap = await screen.findByRole('button', { name: '탭 템포' });
      await waitFor(() => expect(tap).toBeEnabled());
      for (const diff of [0, 500, 700]) {
        now += diff;
        fireEvent.click(tap);
      }
      const display = screen.getByRole('button', {
        name: new RegExp('현재 BPM ' + expected + ','),
      });
      now += 4000;
      fireEvent.click(tap);
      now += 100;
      fireEvent.click(tap);
      expect(tap).toHaveAttribute('data-feedback', '범위 밖');
      expect(document.querySelector('.tap-tempo-feedback')).toHaveTextContent('20–400 BPM');
      expect(display).toHaveAccessibleName(new RegExp('현재 BPM ' + expected + ','));
      await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledTimes(2));
    },
  );

  it.each(['BPM', 'meter', 'tap', 'step'])(
    'edits the visible section across a compensated boundary via %s',
    async (method) => {
      vi.stubGlobal('innerWidth', 390);
      let now = 1000;
      vi.spyOn(performance, 'now').mockImplementation(() => now);
      const original = splitMap();
      database.listTempoMaps.mockResolvedValue([original]);
      metronome.playing = true;
      metronome.visualPosition = {
        ...metronome.position,
        measureNumber: 9,
        sectionId: 'second',
        bpm: 125,
      };
      const view = () => (
        <MemoryRouter initialEntries={['/?tempoMap=' + original.id]}>
          <MetronomePage />
        </MemoryRouter>
      );
      const page = render(view());
      const tempo = await screen.findByRole('button', { name: /현재 BPM 125/ });
      await waitFor(() => expect(tempo).toBeEnabled());
      if (method === 'BPM') {
        fireEvent.click(tempo);
        expect(screen.getByRole('spinbutton', { name: 'BPM' })).toHaveValue(130);
      } else if (method === 'meter') {
        fireEvent.click(screen.getByRole('button', { name: '현재 4/4박자, 눌러서 선택' }));
      } else if (method === 'tap') {
        fireEvent.click(screen.getByRole('button', { name: '탭 템포' }));
        fireEvent.click(screen.getByRole('button', { name: '박자에 맞춰 탭' }));
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'BPM 5 낮추기' }));
      }
      metronome.visualPosition = undefined;
      page.rerender(view());
      if (method === 'BPM') {
        fireEvent.change(screen.getByRole('spinbutton', { name: 'BPM' }), {
          target: { value: '132' },
        });
        fireEvent.click(screen.getByRole('button', { name: '적용' }));
      } else if (method === 'meter') {
        fireEvent.click(screen.getByRole('button', { name: '3/4박자' }));
      } else if (method === 'tap') {
        const tap = screen.getByRole('button', { name: '박자에 맞춰 탭' });
        expect(tap).toHaveAccessibleDescription(/B · 9–64마디/);
        now += 500;
        fireEvent.click(tap);
        metronome.stop.mockClear();
        const panel = screen.getByRole('group', { name: '탭 템포 입력' });
        fireEvent.click(within(panel).getByRole('button', { name: '메트로놈 정지' }));
        expect(metronome.stop).toHaveBeenCalledOnce();
      }
      await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
      const [copy] = database.putTempoMap.mock.calls[0]!;
      expect(copy.sections[0]).toEqual(original.sections[0]);
      const second = copy.sections[1]!;
      if (method === 'meter') expect(second.timeSignature).toEqual({ num: 3, denom: 4 });
      else expect(second.bpm).toBe(method === 'BPM' ? 132 : method === 'step' ? 125 : 120);
      expect(original.sections[1]?.bpm).toBe(130);
    },
  );

  it('keeps the target and user input when the proposed BPM conflicts with a ritardando', async () => {
    const map = createDefaultTempoMap();
    map.sections[0]!.tempoChange = { type: 'rit', targetBpm: 90 };
    database.listTempoMaps.mockResolvedValue([map]);
    renderPage('/?tempoMap=' + map.id);
    const trigger = screen.getByRole('button', { name: /현재 BPM/ });
    await waitFor(() => expect(trigger).toBeEnabled());
    fireEvent.click(trigger);
    const input = screen.getByRole('spinbutton', { name: 'BPM' });
    fireEvent.change(input, { target: { value: '80' } });
    fireEvent.click(screen.getByRole('button', { name: '적용' }));
    expect(input).toHaveValue(80);
    expect(screen.getByRole('dialog')).toHaveTextContent('감속·가속 목표');
    expect(database.putTempoMap).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '108' } });
    fireEvent.click(screen.getByRole('button', { name: '적용' }));
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each(['local', 'project'])(
    'opens the requested %s map from compact settings',
    async (source) => {
      vi.stubGlobal('innerWidth', 390);
      const local = source === 'local';
      const map = createDefaultTempoMap(local ? 'local' : 'item', 8);
      if (local) database.listTempoMaps.mockResolvedValue([map]);
      else {
        authState.user = { id: 'user-1' };
        authState.client.get.mockResolvedValue({ data: map, revision: 8 });
      }
      render(
        <MemoryRouter initialEntries={[local ? '/?tempoMap=' + map.id : '/?repertoire=item']}>
          <MetronomePage />
          <LocationProbe />
        </MemoryRouter>,
      );
      const step = screen.getByRole('button', { name: 'BPM 5 낮추기' });
      await waitFor(() => expect(step).toBeEnabled());
      if (!local) {
        fireEvent.click(step);
        expect(screen.getByRole('button', { name: /현재 BPM 95/ })).toBeEnabled();
      }
      fireEvent.click(screen.getByRole('button', { name: '세부 설정' }));
      const dialog = within(screen.getByRole('dialog'));
      if (!local) {
        expect(dialog.getByText(/이번 연습에만 적용/)).toBeInTheDocument();
        expect(dialog.getByRole('button', { name: '개인 사본 저장' })).toBeEnabled();
        expect(dialog.getByRole('button', { name: '원본으로 돌아가기' })).toBeEnabled();
        expect(map.sections[0]?.bpm).toBe(100);
        expect(database.putTempoMap).toHaveBeenCalledOnce();
        expect(database.putTempoMap.mock.calls[0]?.[0].sections[0]?.bpm).toBe(100);
      }
      fireEvent.click(
        dialog.getByRole('button', { name: local ? '현재 맵 편집' : '프로젝트 원본 편집' }),
      );
      await waitFor(() =>
        expect(screen.getByTestId('location').textContent).toBe(
          local ? '/editor/' + map.id + '?source=local' : '/editor/item',
        ),
      );
    },
  );

  it.each([
    { num: 4, denom: 4, beatUnit: 'quarter', label: '4분음표', beats: 4 },
    { num: 4, denom: 4, beatUnit: 'half', label: '2분음표', beats: 2 },
    { num: 4, denom: 4, beatUnit: 'sixteenth', label: '16분음표', beats: 16 },
    { num: 6, denom: 8, beatUnit: 'dottedQuarter', label: '점4분음표', beats: 2 },
    { num: 6, denom: 8, beatUnit: 'eighth', label: '8분음표', beats: 6 },
  ] as const)(
    'uses $label throughout the idle frame and keyboard order for $num/$denom',
    async ({ num, denom, beatUnit, label, beats }) => {
      vi.stubGlobal('innerWidth', 1024);
      const map = createDefaultTempoMap();
      const section = map.sections[0]!;
      section.timeSignature = { num, denom };
      section.beatUnit = beatUnit;
      delete section.accentPattern;
      database.listTempoMaps.mockResolvedValue([map]);
      const { container } = renderPage('/?tempoMap=' + map.id);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeEnabled(),
      );
      const tempo = screen.getByRole('button', {
        name: '현재 BPM 100, 눌러서 직접 입력 · ' + label + ' 기준',
      });
      expect(tempo.closest('.bpm-display')).toHaveTextContent(label + ' BPM');
      expect(container.querySelector('.metronome-visualizer')).toHaveAttribute(
        'data-beats',
        String(beats),
      );
      const panel = screen
        .getByRole('heading', { name: '재생 설정' })
        .closest('.metronome-settings')!;
      const controls = Array.from(panel.querySelectorAll('input,select,button'));
      expect(controls[0]).toHaveAccessibleName('박자');
      expect(controls[1]).toHaveAccessibleName('시작 마디');
      for (let i = 0; i < beats; i++)
        expect(controls[2 + i]?.getAttribute('aria-label')).toMatch(
          new RegExp('^' + (i + 1) + '박,'),
        );
      expect(controls[2 + beats]).toHaveAttribute('type', 'range');
      expect(controls[3 + beats]).toHaveAccessibleName('예비박');
      expect(controls[4 + beats]).toHaveAccessibleName('예비박 길이');
      expect(controls.every((el) => (el as HTMLElement).tabIndex === 0)).toBe(true);
      fireEvent.change(controls[0]!, { target: { value: '3/4' } });
      expect(container.querySelector('.metronome-visualizer')).toHaveAttribute('data-beats', '3');
      await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
    },
  );

  it('uses the corrected count-in measure and separates manual stop from natural completion', async () => {
    vi.stubGlobal('innerWidth', 390);
    const view = () => (
      <MemoryRouter initialEntries={['/?measure=61']}>
        <MetronomePage />
      </MemoryRouter>
    );
    const { container, rerender } = render(view());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeEnabled(),
    );
    const heading = container.querySelector('.performance-context strong');
    expect(heading).toHaveTextContent('마디 61 / 64');
    metronome.playing = true;
    metronome.visualPosition = {
      ...metronome.position,
      measureNumber: 61,
      isCountIn: true,
      countdown: 1,
      countInMeasure: 1,
      countInMeasures: 2,
    };
    rerender(view());
    expect(heading).toHaveTextContent('마디 61 · 예비박 1/2마디 · 0');
    metronome.visualPosition.countInMeasure = 2;
    rerender(view());
    expect(heading).toHaveTextContent('마디 61 · 예비박 마지막 마디 · 0');
    metronome.visualPosition = undefined;
    metronome.playing = false;
    rerender(view());
    expect(heading).toHaveTextContent('마디 61 / 64');
    metronome.completed = true;
    rerender(view());
    expect(heading).toHaveTextContent('연주 완료 · 총 64마디');
  });

  it('keeps a linked original immutable, targets the selected section and saves past unmount', async () => {
    const original = splitMap();
    database.listTempoMaps.mockResolvedValue([original]);
    let complete!: () => void;
    database.putTempoMap.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
    );
    const page = renderPage('/?tempoMap=' + original.id + '&measure=9');
    await screen.findByRole('button', { name: /현재 BPM 130/ });
    fireEvent.click(screen.getByRole('button', { name: 'BPM 5 낮추기' }));
    page.unmount();
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledTimes(1));
    const [copy, , expected] = database.putTempoMap.mock.calls[0]!;
    expect(expected).toBeNull();
    expect(copy.id).not.toBe(original.id);
    expect(copy.revision).toBe(1);
    expect(copy.sourceId).toBe(original.id);
    expect(copy.sections.map(({ bpm }: { bpm: number }) => bpm)).toEqual([100, 125]);
    expect(original.sections.map(({ bpm }) => bpm)).toEqual([100, 130]);
    expect(localStorage.getItem('fmr.activeTempoMap')).toBe(original.id);
    complete();
    await waitFor(() => expect(localStorage.getItem('fmr.activeTempoMap')).toBe(copy.id));
  });

  it.each([249, 251])(
    'commits ordered BPM and accent edits across unmount at %i ms',
    async (delay) => {
      const original = splitMap();
      database.listTempoMaps.mockResolvedValue([original]);
      let finish!: () => void;
      database.putTempoMap.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      );
      const view = renderPage('/?tempoMap=' + original.id);
      const step = screen.getByRole('button', { name: 'BPM 5 낮추기' });
      await waitFor(() => expect(step).toBeEnabled());
      vi.useFakeTimers();
      try {
        const accent = view.container.querySelectorAll('.accent-dot')[1]!;
        fireEvent.click(step);
        fireEvent.click(accent);
        await act(async () => vi.advanceTimersByTimeAsync(delay));
        view.unmount();
        expect(database.putTempoMap).toHaveBeenCalledTimes(1);
        expect(localStorage.getItem('fmr.activeTempoMap')).toBe(original.id);
        await act(async () => finish());
        expect(database.putTempoMap).toHaveBeenCalledTimes(2);
        const [saved, , expected] = database.putTempoMap.mock.calls[1]!;
        expect(expected).toBe(1);
        expect(saved.revision).toBe(2);
        expect(saved.sections[0]?.bpm).toBe(95);
        expect(saved.sections[0]?.accentPattern).toEqual([2, 2, 1, 1]);
        expect(localStorage.getItem('fmr.activeTempoMap')).toBe(saved.id);
      } finally {
        finish();
        vi.useRealTimers();
      }
    },
  );

  it('leaves a failed rehearsal editable without activating a missing copy', async () => {
    const original = createDefaultTempoMap();
    database.listTempoMaps.mockResolvedValue([original]);
    database.putTempoMap.mockRejectedValueOnce(new Error('용량 초과'));
    renderPage('/?tempoMap=' + original.id);
    const step = screen.getByRole('button', { name: 'BPM 5 낮추기' });
    await waitFor(() => expect(step).toBeEnabled());
    fireEvent.click(step);
    await screen.findByText(/용량 초과/);
    expect(localStorage.getItem('fmr.activeTempoMap')).toBe(original.id);
    fireEvent.click(screen.getByRole('button', { name: '원본으로 돌아가기' }));
    expect(await screen.findByRole('button', { name: /현재 BPM 100/ })).toBeEnabled();
  });

  it.each(['removed', 'read error', 'broken'])(
    'keeps the active rehearsal when the saved original is unavailable (%s)',
    async (failure) => {
      const original = createDefaultTempoMap();
      database.listTempoMaps.mockResolvedValueOnce([original]);
      if (failure === 'read error')
        database.listTempoMaps.mockRejectedValueOnce(new Error('IndexedDB unavailable'));
      else
        database.listTempoMaps.mockResolvedValueOnce(
          failure === 'removed' ? [] : [{ ...original, sections: [] }],
        );
      renderPage('/?tempoMap=' + original.id);
      const step = screen.getByRole('button', { name: 'BPM 5 낮추기' });
      await waitFor(() => expect(step).toBeEnabled());
      fireEvent.click(step);
      await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
      const copy = database.putTempoMap.mock.calls[0]![0];
      fireEvent.click(screen.getByRole('button', { name: '원본으로 돌아가기' }));
      expect(
        await screen.findByText(/최신 원본을 열지 못해 현재 연습 설정을 유지합니다/),
      ).toBeVisible();
      expect(screen.getByRole('button', { name: /현재 BPM 95/ })).toBeEnabled();
      expect(localStorage.getItem('fmr.activeTempoMap')).toBe(copy.id);
      expect(database.putTempoMap).toHaveBeenCalledOnce();
    },
  );

  it('locks the rehearsal until the latest saved original is known and ignores a late response on exit', async () => {
    const original = createDefaultTempoMap();
    let complete!: () => void;
    database.listTempoMaps.mockResolvedValueOnce([original]).mockImplementationOnce(() =>
      new Promise<void>((resolve) => {
        complete = resolve;
      }).then(() => [original]),
    );
    const view = renderPage('/?tempoMap=' + original.id);
    const step = screen.getByRole('button', { name: 'BPM 5 낮추기' });
    await waitFor(() => expect(step).toBeEnabled());
    fireEvent.click(step);
    const back = screen.getByRole('button', { name: '원본으로 돌아가기' });
    fireEvent.click(back);
    await waitFor(() => expect(database.listTempoMaps).toHaveBeenCalledTimes(2));
    expect(back).toBeDisabled();
    expect(step).toBeDisabled();
    expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeDisabled();
    view.unmount();
    localStorage.setItem('fmr.activeTempoMap', 'new-selection');
    await act(async () => complete());
    expect(localStorage.getItem('fmr.activeTempoMap')).toBe('new-selection');
  });
  it.each([
    [4, 4, 'half', 2],
    [4, 4, 'eighth', 8],
    [2, 2, 'half', 2],
    [6, 8, 'dottedQuarter', 2],
    [6, 8, 'eighth', 6],
    [7, 8, 'eighth', 7],
  ] as const)(
    'preserves %i/%i with a %s pulse when reselected and saves exactly %i accents',
    async (num, denom, beatUnit, count) => {
      const map = createDefaultTempoMap();
      const pattern = Array.from({ length: count }, (_, index) => (index ? 1 : 2));
      Object.assign(map.sections[0]!, {
        timeSignature: { num, denom },
        beatUnit,
        accentPattern: pattern,
      });
      database.listTempoMaps.mockResolvedValue([map]);
      const signature = num + '/' + denom;
      vi.stubGlobal('innerWidth', 390);
      const phone = renderPage('/?tempoMap=' + map.id);
      const meter = await screen.findByRole('button', {
        name: '현재 ' + signature + '박자, 눌러서 선택',
      });
      await waitFor(() => expect(meter).toBeEnabled());
      fireEvent.click(meter);
      const same = screen.getByRole('button', { name: signature + '박자' });
      expect(same).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(same);
      expect(database.putTempoMap).not.toHaveBeenCalled();
      phone.unmount();

      vi.stubGlobal('innerWidth', 1024);
      const { container } = renderPage('/?tempoMap=' + map.id);
      const selection = await screen.findByRole('combobox', { name: '박자' });
      await waitFor(() => expect(selection).toBeEnabled());
      expect(selection).toHaveValue(signature);
      fireEvent.change(selection, { target: { value: signature } });
      const accents = container.querySelectorAll('.accent-dot');
      expect(accents).toHaveLength(count);
      fireEvent.click(accents[count - 1]!);
      await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
      const saved = database.putTempoMap.mock.calls[0]![0];
      expect(saved.sections[0]).toMatchObject({
        beatUnit,
        timeSignature: { num, denom },
        accentPattern: [...pattern.slice(0, -1), 2],
      });
      expect(expandTimeline(saved).entries[0]!.beats.map((beat) => beat.accent)).toEqual(
        saved.sections[0]!.accentPattern,
      );
    },
  );

  it('uses the stored beat unit and custom meter, and locks edits while audio starts', async () => {
    const map = createDefaultTempoMap();
    map.countIn.measures = 2;
    Object.assign(map.sections[0]!, {
      timeSignature: { num: 7, denom: 8 },
      beatUnit: 'eighth',
      accentPattern: [2, 1, 1, 2, 1, 2, 1],
    });
    database.listTempoMaps.mockResolvedValue([map]);
    let finish!: () => void;
    metronome.start.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    renderPage();
    await screen.findByRole('button', { name: /7박,/ });
    expect(screen.getByRole('combobox', { name: '박자' })).toHaveValue('7/8');
    expect(screen.getByRole('combobox', { name: '예비박 길이' })).toHaveValue('score');
    expect(screen.getByRole('option', { name: '곡 설정 따르기 · 2마디' })).toBeInTheDocument();
    const step = screen.getByRole('button', { name: 'BPM 5 높이기' });
    fireEvent.click(screen.getByRole('button', { name: '메트로놈 재생' }));
    expect(step).toBeDisabled();
    expect(screen.getByRole('combobox', { name: '박자' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '탭 템포' })).toBeDisabled();
    expect(metronome.start).toHaveBeenCalledOnce();
    metronome.stop.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '재생 준비 취소' }));
    expect(metronome.stop).toHaveBeenCalledOnce();
    finish();
    expect(step).toBeEnabled();
  });
  it('does not send invalid start measures to the audio layer', async () => {
    renderPage('/?measure=1.5');
    await screen.findByRole('alert');
    const play = screen.getByRole('button', { name: '메트로놈 재생' });
    expect(play).toBeDisabled();
    const input = screen.getByRole('spinbutton', { name: '시작 마디' });
    fireEvent.change(input, { target: { value: '' } });
    expect(play).toBeDisabled();
    expect(metronome.start).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '3' } });
    expect(play).toBeEnabled();
  });
  it('rejects bars after Fine and out-of-range inputs but permits the first pass of a return', async () => {
    const map = createDefaultTempoMap();
    map.jumps = [{ type: 'dc', atMeasure: 12, alFine: 6 }];
    database.listTempoMaps.mockResolvedValue([map]);
    renderPage('/?tempoMap=' + map.id + '&measure=13');
    expect(await screen.findByText(/연주 순서에 없는 마디/)).toBeVisible();
    const input = screen.getByRole('spinbutton', { name: '시작 마디' });
    const play = screen.getByRole('button', { name: '메트로놈 재생' });
    for (const value of ['13', '0', '65', '1.5', '']) {
      fireEvent.change(input, { target: { value } });
      expect(play).toBeDisabled();
      fireEvent.click(play);
    }
    expect(metronome.start).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '3' } });
    fireEvent.click(play);
    await waitFor(() => expect(metronome.start).toHaveBeenCalledWith(3, 1, true));
  });

  it('does not activate the first song when the recent selection cannot be read', async () => {
    const map = createDefaultTempoMap();
    map.sections[0]!.bpm = 199;
    database.listTempoMaps.mockResolvedValue([map]);
    vi.spyOn(localStorage, 'getItem').mockImplementation((key) => {
      if (key === 'fmr.activeTempoMap') throw new DOMException('denied', 'SecurityError');
      return null;
    });
    renderPage();
    await waitFor(() => expect(notify).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /현재 BPM 199/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '저장한 맵 선택' })).toBeEnabled();
    expect(database.putTempoMap).not.toHaveBeenCalled();
  });

  it.each(['204', 'incomplete', '500'])(
    'rejects a %s server response without falling back to the cached map',
    async (reply) => {
      authState.user = { id: 'owner' };
      const cached = createDefaultTempoMap('project');
      database.getTempoMapForRepertoire.mockResolvedValue(cached);
      if (reply === '500')
        authState.client.get.mockRejectedValue(new ApiError(500, { detail: '서버 오류' }));
      else authState.client.get.mockResolvedValue(reply === '204' ? undefined : { revision: 2 });
      renderPage('/?repertoire=project');
      expect(await screen.findByRole('alert')).toHaveTextContent(
        reply === '500' ? '서버 오류' : '서버 응답에 템포맵이 없습니다.',
      );
      expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeDisabled();
      expect(screen.queryByText(/검증된 오프라인 캐시/)).toBeNull();
      expect(database.putTempoMap).not.toHaveBeenCalled();
    },
  );

  it('never opens an arbitrary local map on a project link logged out or missing active id', async () => {
    const map = createDefaultTempoMap();
    map.sections[0]!.bpm = 199;
    database.listTempoMaps.mockResolvedValue([map]);
    const page = renderPage('/?repertoire=remote');
    await screen.findByText(/프로젝트의 템포맵을 열려면 로그인/);
    expect(database.listTempoMaps).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '메트로놈 재생' })).toBeDisabled();
    page.unmount();
    localStorage.setItem('fmr.activeTempoMap', 'missing');
    renderPage();
    await screen.findByText(/최근 사용한 템포맵/);
    expect(screen.queryByRole('button', { name: /현재 BPM 199/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '저장한 맵 선택' })).toBeEnabled();
  });
});
