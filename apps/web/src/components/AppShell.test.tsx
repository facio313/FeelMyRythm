import { lazy, StrictMode, type ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  createMemoryRouter,
  MemoryRouter,
  Route,
  RouterProvider,
  Routes,
  useBlocker,
  useNavigate,
} from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from './AppShell';
import { PageHeader } from './PageHeader';
import { THEME_COLORS, THEME_STORAGE_KEY } from '../lib/theme';

const authState = vi.hoisted(() => ({ user: null as null | { displayName: string } }));
const nativeState = vi.hoisted(() => ({ native: false }));

function BackButton() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate(-1)}>
      이전 화면
    </button>
  );
}

vi.mock('../lib/auth', () => ({
  useAuth: () => authState,
}));

vi.mock('@feelmyrythm/mobile', () => ({
  nativeBridge: nativeState,
}));

describe('AppShell', () => {
  beforeEach(() => {
    authState.user = null;
    nativeState.native = false;
    localStorage.removeItem(THEME_STORAGE_KEY);
    document.documentElement.dataset.theme = 'dark';
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('keeps five primary mobile destinations and exposes the rest in a focus-trapped dialog', () => {
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route
              path="settings"
              element={<PageHeader title="설정" description="테스트 설정" />}
            />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: '본문으로 건너뛰기' })).toHaveAttribute(
      'href',
      '#main-content',
    );
    expect(screen.getByRole('link', { name: '← Bonifacio' })).toHaveAttribute(
      'href',
      'https://bonifacio.work/',
    );
    expect(screen.getByRole('link', { name: '← Bonifacio' })).not.toHaveAttribute('target');

    const mobileNavigation = screen.getByRole('navigation', { name: '모바일 주요 메뉴' });
    expect(
      within(mobileNavigation)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['메트로놈', '악보', '앙상블', '연습']);
    expect(within(mobileNavigation).getByRole('link', { name: '메트로놈' })).toBeInTheDocument();
    expect(within(mobileNavigation).getByRole('link', { name: '악보' })).toBeInTheDocument();
    expect(within(mobileNavigation).getByRole('link', { name: '앙상블' })).toBeInTheDocument();
    expect(within(mobileNavigation).getByRole('link', { name: '연습' })).toBeInTheDocument();

    const moreButton = within(mobileNavigation).getByRole('button', { name: '더보기' });
    expect(moreButton).toHaveAttribute('aria-expanded', 'false');
    expect(moreButton).toHaveAttribute('aria-current', 'page');
    fireEvent.click(moreButton);

    const dialog = screen.getByRole('dialog', { name: '더보기' });
    expect(moreButton).toHaveAttribute('aria-expanded', 'true');
    expect(within(dialog).getByRole('link', { name: '템포맵' })).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: '튜너' })).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: '프로젝트' })).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: '출력 보정' })).toBeInTheDocument();
    expect(within(dialog).getAllByRole('link', { name: '설정' })).toHaveLength(1);
    expect(within(dialog).getAllByRole('link', { name: '로그인' })).toHaveLength(1);
    const portfolioExit = within(dialog).getByRole('link', { name: '← Bonifacio' });
    expect(portfolioExit).toHaveAttribute('href', 'https://bonifacio.work/');
    expect(portfolioExit).not.toHaveAttribute('target');
    expect(within(dialog).getByRole('button', { name: '라이트 테마로 전환' })).toBeInTheDocument();
    expect(
      within(dialog).queryByRole('button', { name: '현재 운영 구성 보기' }),
    ).not.toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: '개인정보 처리 안내' })).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: '계정 삭제' })).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '더보기' })).not.toBeInTheDocument();
  });

  it('closes More on committed app links and POP, retaining it when changes are blocked', async () => {
    let block = true;
    function Draft() {
      useBlocker(() => block);
      return <PageHeader title="연습 편집" />;
    }
    const router = createMemoryRouter([
      {
        element: <AppShell />,
        children: [
          { path: '/', element: <Draft /> },
          { path: '/session/:roomId', element: <PageHeader title="초대받은 합주" /> },
        ],
      },
    ]);
    render(<RouterProvider router={router} />);
    const openMore = () => fireEvent.click(screen.getByRole('button', { name: '더보기' }));
    openMore();
    await act(async () => router.navigate('/session/room'));
    expect(screen.getByRole('dialog', { name: '더보기' })).toBeVisible();
    block = false;
    await act(async () => router.navigate('/session/room'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { name: '초대받은 합주' })).toBeVisible();
    openMore();
    await act(async () => router.navigate(-1));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { name: '연습 편집' })).toBeVisible();
    router.dispose();
  });

  it('keeps the browser-only portfolio exit out of the native app shell', () => {
    nativeState.native = true;
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<PageHeader title="메트로놈" description="테스트" />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.queryByRole('link', { name: '← Bonifacio' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '더보기' }));
    expect(
      within(screen.getByRole('dialog', { name: '더보기' })).queryByRole('link', {
        name: '← Bonifacio',
      }),
    ).not.toBeInTheDocument();
  });

  it('exposes a persistent theme toggle that updates browser chrome and storage', () => {
    const themeColorMeta = document.createElement('meta');
    themeColorMeta.name = 'theme-color';
    themeColorMeta.content = THEME_COLORS.dark;
    document.head.append(themeColorMeta);
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<PageHeader title="메트로놈" description="테스트" />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: '라이트 테마로 전환' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(themeColorMeta.content).toBe(THEME_COLORS.light);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(screen.getByRole('button', { name: '다크 테마로 전환' })).toBeInTheDocument();
    themeColorMeta.remove();
  });

  it('keeps the more-menu theme action in sync with the desktop top bar', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<PageHeader title="메트로놈" description="테스트" />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    const desktopActions = screen.getByRole('navigation', { name: '계정과 화면 설정' });
    expect(within(desktopActions).getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '더보기' }));
    const more = screen.getByRole('dialog', { name: '더보기' });
    fireEvent.click(within(more).getByRole('button', { name: '라이트 테마로 전환' }));

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(within(more).getAllByRole('button', { name: '다크 테마로 전환' })).toHaveLength(1);
    fireEvent.click(within(more).getByRole('button', { name: '닫기' }));

    expect(
      within(desktopActions).getByRole('button', { name: '다크 테마로 전환' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: '← Bonifacio' })).toHaveLength(1);
  });

  it('opens managed operations information from more and returns to the same menu', async () => {
    vi.stubEnv('VITE_FMR_MANAGED_LOCAL_SSO', 'true');
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<PageHeader title="메트로놈" description="테스트" />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    const desktopActions = screen.getByRole('navigation', { name: '계정과 화면 설정' });
    expect(
      within(desktopActions).getAllByRole('button', { name: '현재 운영 구성 보기' }),
    ).toHaveLength(1);
    const opener = screen.getByRole('button', { name: '더보기' });
    fireEvent.click(opener);
    const more = screen.getByRole('dialog', { name: '더보기' });
    const operations = within(more).getByRole('button', { name: '현재 운영 구성 보기' });
    fireEvent.click(operations);

    const notice = screen.getByRole('dialog', { name: '현재 운영 구성' });
    expect(within(notice).getByText('중앙 통합 로그인 계정을 자동 연결')).toBeInTheDocument();
    fireEvent.click(within(notice).getByRole('button', { name: '확인' }));
    expect(screen.getByRole('dialog', { name: '더보기' })).toBeInTheDocument();
    expect(operations).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(operations).toHaveFocus());
    fireEvent.click(within(more).getByRole('button', { name: '닫기' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(opener).toHaveFocus());
    expect(
      within(desktopActions).getAllByRole('button', { name: '현재 운영 구성 보기' }),
    ).toHaveLength(1);
  });

  it('shows the signed-in account once in more and closes the menu when selected', async () => {
    authState.user = { displayName: 'Player' };
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<PageHeader title="메트로놈" description="테스트" />} />
            <Route
              path="settings"
              element={
                <>
                  <PageHeader title="설정" />
                  <h2 id="account" tabIndex={-1}>
                    계정
                  </h2>
                </>
              }
            />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: '더보기' }));
    const more = screen.getByRole('dialog', { name: '더보기' });
    const account = within(more).getByRole('link', { name: 'Player 계정' });
    expect(within(more).getAllByRole('link', { name: 'Player 계정' })).toHaveLength(1);
    expect(within(more).queryByRole('link', { name: '로그인' })).not.toBeInTheDocument();
    expect(account).toHaveAttribute('href', '/settings#account');
    fireEvent.click(account);

    expect(screen.queryByRole('dialog', { name: '더보기' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('heading', { name: '계정' })).toHaveFocus());
    const desktop = screen.getByRole('navigation', { name: '계정과 화면 설정' });
    expect(within(desktop).getByRole('link', { name: 'Player 계정' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(desktop).getByRole('link', { name: '설정' })).not.toHaveAttribute('aria-current');
  });

  it.each([
    { focusDuringLoad: false, result: 'focuses its heading when ready' },
    { focusDuringLoad: true, result: 'retains a navigation control focused while loading' },
  ])(
    'keeps the shell visible while a lazy route loads and $result',
    async ({ focusDuringLoad }) => {
      let resolveRoute: (() => void) | undefined;
      const LazyRoute = lazy(
        () =>
          new Promise<{ default: ComponentType }>((resolve) => {
            resolveRoute = () =>
              resolve({
                default: () => <PageHeader title="지연 화면" description="준비 완료" />,
              });
          }),
      );

      render(
        <MemoryRouter initialEntries={['/lazy']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="lazy" element={<LazyRoute />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );

      expect(screen.getByRole('link', { name: '← Bonifacio' })).toHaveAttribute(
        'href',
        'https://bonifacio.work/',
      );
      expect(screen.getByRole('status')).toHaveTextContent('화면을 준비하는 중');
      const more = screen.getByRole('button', { name: '더보기' });
      if (focusDuringLoad) more.focus();

      await act(async () => {
        resolveRoute?.();
      });

      await waitFor(() => {
        const heading = screen.getByRole('heading', { name: '지연 화면' });
        expect(focusDuringLoad ? more : heading).toHaveFocus();
      });
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
      expect(screen.getByRole('main')).toHaveAttribute('aria-busy', 'false');
    },
  );

  it('moves default focus from main to a heading that arrives after the first route frame', async () => {
    const route = (ready: boolean) => (
      <MemoryRouter>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={ready ? <PageHeader title="곡 정보" /> : <p>불러오는 중</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    );
    const { rerender } = render(route(false));
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(screen.getByRole('main')).toHaveFocus();
    rerender(route(true));
    expect(screen.getByRole('heading', { name: '곡 정보' })).toHaveFocus();
  });

  it('keeps a ready route action focused when the initial animation frame arrives late', () => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => frames.push(callback));
    try {
      render(
        <MemoryRouter>
          <Routes>
            <Route element={<AppShell />}>
              <Route
                index
                element={
                  <>
                    <h1>메트로놈</h1>
                    <button>재생</button>
                  </>
                }
              />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
      const start = screen.getByRole('button', { name: '재생' });
      start.focus();
      expect(start).toHaveFocus();
      act(() => frames.forEach((frame) => frame(16)));
      expect(start).toHaveFocus();
    } finally {
      raf.mockRestore();
    }
  });

  it('marks the score destination current on repertoire-scoped score routes', () => {
    render(
      <MemoryRouter initialEntries={['/repertoire/repertoire-1/scores/score-1']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route
              path="repertoire/:repertoireItemId/scores/:scoreId"
              element={<PageHeader title="악보" description="원격 악보" />}
            />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    const scoreLinks = screen.getAllByRole('link', { name: '악보' });
    expect(scoreLinks).toHaveLength(2);
    for (const link of scoreLinks) {
      expect(link).toHaveAttribute('aria-current', 'page');
    }
    expect(screen.getByRole('button', { name: '더보기' })).not.toHaveAttribute('aria-current');
  });

  it('removes app-local account deletion navigation in portfolio SSO mode', () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="settings" element={<PageHeader title="설정" description="테스트" />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.queryByRole('link', { name: '계정 삭제' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '더보기' }));
    expect(
      within(screen.getByRole('dialog', { name: '더보기' })).queryByRole('link', {
        name: '계정 삭제',
      }),
    ).not.toBeInTheDocument();
  });

  it('keeps signed-in users in practice when choosing journals', () => {
    authState.user = { displayName: 'Player' };
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<PageHeader title="메트로놈" description="테스트" />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    for (const link of screen.getAllByRole('link', { name: '연습' })) {
      expect(link).toHaveAttribute('href', '/practice');
    }
  });

  it('returns the persistent content scroller to the top when the route changes', async () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<PageHeader title="메트로놈" description="첫 화면" />} />
            <Route
              path="editor"
              element={
                <>
                  <PageHeader title="템포맵 편집기" description="다음 화면" />
                  <BackButton />
                </>
              }
            />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    const content = document.getElementById('main-content');
    expect(content).not.toBeNull();
    if (!content) return;
    content.scrollTop = 640;
    content.scrollLeft = 80;

    fireEvent.click(screen.getAllByRole('link', { name: '템포맵' })[0]!);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '템포맵 편집기' })).toHaveFocus();
      expect(content.scrollTop).toBe(0);
      expect(content.scrollLeft).toBe(0);
    });

    content.scrollTop = 240;
    fireEvent.click(screen.getByRole('button', { name: '이전 화면' }));

    await waitFor(() => {
      expect(content).toHaveFocus();
      expect(content.scrollTop).toBe(640);
      expect(content.scrollLeft).toBe(80);
    });
  });

  it('closes top-bar operations on committed history navigation, leaving the restored page in control', async () => {
    vi.stubEnv('VITE_FMR_MANAGED_LOCAL_SSO', 'true');
    const router = createMemoryRouter([
      {
        element: <AppShell />,
        children: [
          { path: '/', element: <PageHeader title="처음" /> },
          { path: '/settings', element: <PageHeader title="설정" /> },
        ],
      },
    ]);
    render(<RouterProvider router={router} />);
    await act(async () => router.navigate('/settings'));
    fireEvent.click(screen.getByRole('button', { name: '현재 운영 구성 보기' }));
    expect(screen.getByRole('dialog')).toBeVisible();
    await act(async () => router.navigate(-1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('main')).toHaveFocus();
    router.dispose();
  });

  it('moves focus from More to the matching desktop link after a layout change', async () => {
    const media = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal('matchMedia', () => media);
    render(
      <MemoryRouter>
        <AppShell />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: '더보기' }));
    within(screen.getByRole('dialog')).getByRole('link', { name: '튜너' }).focus();
    media.matches = true;
    act(() => {
      media.dispatchEvent(new Event('change'));
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.getByRole('link', { name: '튜너' })).toHaveFocus());
  });

  it('tracks actual keyboard occlusion and never hides navigation for a focused select', () => {
    const viewport = Object.assign(new EventTarget(), { height: 520, scale: 1 });
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('innerHeight', 520);
    render(
      <MemoryRouter>
        <AppShell />
        <input aria-label="입력" />
        <select aria-label="선택" />
      </MemoryRouter>,
    );
    const root = document.documentElement;
    screen.getByRole('combobox').focus();
    expect(root).not.toHaveAttribute('data-fmr-keyboard');
    screen.getByRole('textbox').focus();
    expect(root).not.toHaveAttribute('data-fmr-keyboard');
    viewport.height = 300;
    viewport.dispatchEvent(new Event('resize'));
    expect(root).toHaveAttribute('data-fmr-keyboard');
    screen.getByRole('combobox').focus();
    expect(root).not.toHaveAttribute('data-fmr-keyboard');
  });

  it('navigates shell controls by direction without intercepting form controls or a fullscreen stage', async () => {
    vi.stubGlobal('innerWidth', 1600);
    render(
      <MemoryRouter>
        <Routes>
          <Route element={<AppShell />}>
            <Route
              index
              element={
                <>
                  <PageHeader title="홈" />
                  <input aria-label="편집" />
                </>
              }
            />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    const heading = screen.getByRole('heading');
    await waitFor(() => expect(heading).toHaveFocus());
    fireEvent.keyDown(heading, { key: 'ArrowLeft' });
    expect(document.activeElement).toHaveTextContent('메트로놈');
    fireEvent.keyDown(document, { key: 'ArrowDown' });
    expect(document.activeElement).toHaveTextContent('템포맵');
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(screen.getByRole('button', { name: '라이트 테마로 전환' })).toHaveFocus();
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(screen.getByRole('link', { name: '설정' })).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(heading).toHaveFocus();
    document.querySelector('.sidebar')!.setAttribute('inert', '');
    fireEvent.keyDown(heading, { key: 'ArrowLeft' });
    expect(heading).toHaveFocus();
    document.querySelector('.sidebar')!.removeAttribute('inert');
    const input = screen.getByRole('textbox');
    input.focus();
    fireEvent.keyDown(input, { key: 'ArrowLeft' });
    expect(input).toHaveFocus();
  });

  it.each([false, true])(
    'waits for a delayed list before restoring where the reader stopped (interrupted=%s)',
    async (interrupted) => {
      const router = createMemoryRouter([
        {
          element: <AppShell />,
          children: [
            { path: '/', element: <PageHeader title="곡 목록" /> },
            { path: '/settings', element: <PageHeader title="설정" /> },
          ],
        },
      ]);
      render(<RouterProvider router={router} />);
      const main = screen.getByRole('main');
      let max = 1200;
      let offset = 0;
      Object.defineProperty(main, 'scrollTop', {
        configurable: true,
        get: () => offset,
        set: (next: number) => {
          offset = Math.min(next, max);
        },
      });
      main.scrollTop = 920;
      fireEvent.scroll(main);
      await act(async () => router.navigate('/settings'));
      max = 48;
      await act(async () => router.navigate(-1));
      expect(main.scrollTop).toBe(48);
      if (interrupted) fireEvent.wheel(main);
      max = 1200;
      main.append(document.createElement('p'));
      await waitFor(() => expect(main.scrollTop).toBe(interrupted ? 48 : 920));
      expect(main).toHaveFocus();
      router.dispose();
    },
  );

  it('does not mistake the initial StrictMode effect replay for a restored POP entry', async () => {
    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<PageHeader title="메트로놈" description="첫 화면" />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '메트로놈' })).toHaveFocus();
    });
  });
});
