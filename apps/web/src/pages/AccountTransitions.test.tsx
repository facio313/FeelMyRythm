import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '@feelmyrythm/ui';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { AuthProvider, useAuth } from '../lib/auth';
import { clearJournalDrafts, getJournalDraft } from '../lib/practiceJournal';
import { readPracticeDefaults } from '../lib/practiceDefaults';
import { LOGOUT_PENDING } from '../lib/sessionCleanup';
import { THEME_STORAGE_KEY } from '../lib/theme';
import { localDb } from '../lib/localDb';
import { LoginPage } from './LoginPage';
import { PracticePage } from './PracticePage';
import { SettingsPage } from './SettingsPage';
vi.mock('@feelmyrythm/mobile', () => ({
  nativeBridge: { native: false, setSystemBarsTheme: async () => undefined },
  platformStorage: {
    secure: false,
    getItem: async (id: string) => localStorage.getItem(id),
    setItem: async (id: string, value: string) => localStorage.setItem(id, value),
    removeItem: async (id: string) => localStorage.removeItem(id),
  },
}));

const key = 'fmr.auth.session.v1';
const project = '/practice/score-a';
const server = vi.fn<typeof fetch>();
function identity(id: string) {
  return {
    tokens: {
      accessToken: 'session-' + id,
      refreshToken: 'refresh-' + id,
      tokenType: 'bearer',
      expiresIn: 900,
    },
    user: { id, displayName: '단원 ' + id, email: id + '@example.test', hasPassword: true },
  };
}

function RecheckSession() {
  const { client } = useAuth();
  return (
    <button onClick={() => void client.get('/groups').catch(() => undefined)}>세션 확인</button>
  );
}
function start(path: string) {
  const router = createMemoryRouter(
    [
      {
        element: (
          <AuthProvider>
            <ToastProvider>
              <RecheckSession />
              <Outlet />
            </ToastProvider>
          </AuthProvider>
        ),
        children: [
          { path: '/practice/:repertoireItemId', element: <PracticePage /> },
          { path: '/login', element: <LoginPage /> },
          { path: '/settings', element: <SettingsPage /> },
          { path: '/dashboard', element: <div>작업 공간</div> },
        ],
      },
    ],
    { initialEntries: ['/dashboard', path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}
function pathname(url: RequestInfo | URL) {
  return new URL(url instanceof Request ? url.url : url, 'http://localhost').pathname;
}
function apiFor(beforeDeleted?: () => Promise<void>) {
  let current = identity('a');
  const writes: Array<{ path: string; user: string; body: unknown }> = [];
  const reviews: string[] = [];
  let failure: number | undefined;
  let ssoFailure = false;
  server.mockImplementation(async (url, options) => {
    const path = pathname(url);
    const method = options?.method ?? 'GET';
    const body =
      typeof options?.body === 'string'
        ? (JSON.parse(options.body) as Record<string, unknown>)
        : {};
    if (path.endsWith('/auth/login') || path.endsWith('/auth/sso')) {
      if (ssoFailure) {
        ssoFailure = false;
        return Response.json({ detail: 'retry' }, { status: 503 });
      }
      return Response.json({ ...current.tokens, user: current.user });
    }
    if (path.endsWith('/auth/refresh') || path.endsWith('/groups'))
      return Response.json({ detail: 'expired' }, { status: 401 });
    if (path.endsWith('/auth/logout')) return new Response(null, { status: 204 });
    if (path.endsWith('/users/deletion-resolution')) return Response.json({ state: 'deleted' });
    if (path.endsWith('/users/me') && method === 'DELETE') {
      await beforeDeleted?.();
      return new Response(null, { status: 204 });
    }
    if (path.endsWith('/users/me')) return Response.json(current.user);
    if (path.endsWith('/users/me/deletion-review')) {
      reviews.push(current.user.id);
      return Response.json({ reviewId: 'a'.repeat(64), groups: [] });
    }
    if (path.endsWith('/logs') && method === 'POST') {
      const account = ['a', 'b'].find(
        (id) =>
          new Headers(options?.headers).get('Authorization') ===
          'Bearer ' + identity(id).tokens.accessToken,
      );
      writes.push({ path, user: account ?? 'none', body });
      if (failure) {
        const status = failure;
        failure = undefined;
        return Response.json({ detail: 'save failed' }, { status });
      }
      return Response.json({ id: 'new-note' }, { status: 201 });
    }
    if (path.endsWith('/repertoire/score-a'))
      return Response.json({ id: 'score-a', projectId: 'project', title: '연습곡' });
    if (path.endsWith('/projects/project'))
      return Response.json({ id: 'project', groupId: 'group' });
    if (path.endsWith('/access')) return Response.json({ role: 'member', groupId: 'group' });
    if (path.endsWith('/members') || path.endsWith('/logs') || path.endsWith('/todos'))
      return Response.json([]);
    throw new Error('Unexpected local fixture route ' + path);
  });
  return {
    writes,
    reviews,
    setUser: (id: string) => {
      current = identity(id);
    },
    rejectNext: (status: number) => {
      failure = status;
    },
    retrySso: () => {
      ssoFailure = true;
    },
  };
}

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (id: string) => values.get(id) ?? null,
    setItem: (id: string, data: string) => values.set(id, data),
    removeItem: (id: string) => values.delete(id),
  });
  vi.stubGlobal('fetch', server.mockReset());
  vi.stubEnv('VITE_FMR_SSO_ENABLED', 'false');
  sessionStorage.clear();
  localStorage.setItem(key, JSON.stringify(identity('a')));
});
afterEach(() => {
  cleanup();
  clearJournalDrafts('a');
  clearJournalDrafts('b');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function replaceAccount(user: string | null) {
  const value = user ? JSON.stringify(identity(user)) : null;
  if (value) localStorage.setItem(key, value);
  else localStorage.removeItem(key);
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
  });
}
async function editJournal() {
  const submit = await screen.findByRole('button', { name: '일지 저장' });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.change(screen.getByLabelText(/오늘의 메모/), { target: { value: '이어 쓸 일지' } });
  fireEvent.change(screen.getByLabelText(/연결할 마디/), { target: { value: '17' } });
  return submit;
}
async function login(user = 'a') {
  fireEvent.click(await screen.findByRole('link', { name: '로그인 후 팀 일지 열기' }));
  fireEvent.change(await screen.findByLabelText('이메일', { exact: true }), {
    target: { value: user + '@example.test' },
  });
  fireEvent.change(screen.getByLabelText('비밀번호', { exact: true }), {
    target: { value: 'test-fixture' },
  });
  fireEvent.click(screen.getByRole('button', { name: '로그인' }));
}
it.each([
  'retry',
  'discard',
  'other',
  'busy',
  'logout',
  'central-retry',
  'central-other',
  'central-explicit',
])('retains only the original account journal input after %s', async (scenario) => {
  const central = scenario.startsWith('central');
  if (central) vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
  const api = apiFor();
  const router = start(project);
  const submit = await editJournal();
  const scope = JSON.stringify(['a', 'score-a']);
  if (scenario === 'logout') {
    await act(async () => {
      await router.navigate('/settings');
    });
    fireEvent.click(await screen.findByRole('button', { name: '로그아웃' }));
    await screen.findByLabelText('이메일', { exact: true });
    expect(getJournalDraft(scope).body).toBe('');
    await act(async () => {
      await router.navigate(project);
    });
    await login();
  } else {
    if (scenario.endsWith('other')) api.setUser('b');
    if (scenario === 'central-retry' || scenario === 'central-explicit') api.retrySso();
    api.rejectNext(scenario === 'busy' ? 503 : 401);
    fireEvent.click(submit);
    await waitFor(() => expect(api.writes).toHaveLength(1));
    if (scenario === 'busy') {
      await waitFor(() => expect(screen.getByRole('button', { name: '일지 저장' })).toBeEnabled());
    } else if (scenario === 'central-retry' || scenario === 'central-explicit') {
      await screen.findByRole('button', { name: '중앙 세션 다시 확인' });
      expect(screen.queryByDisplayValue('이어 쓸 일지')).toBeNull();
      if (scenario === 'central-explicit') {
        await act(async () => {
          window.dispatchEvent(new StorageEvent('storage', { key: LOGOUT_PENDING, newValue: '1' }));
        });
        await screen.findByText(/다른 탭에서 로그아웃/);
      }
      fireEvent.click(screen.getByRole('button', { name: '중앙 세션 다시 확인' }));
    } else if (!central) {
      await screen.findByText(/로그인이 만료되었습니다/);
      expect(screen.queryByDisplayValue('이어 쓸 일지')).toBeNull();
      await login(scenario === 'other' ? 'b' : 'a');
    } else {
      await waitFor(() =>
        expect(server.mock.calls.some(([u]) => pathname(u).endsWith('/auth/sso'))).toBe(true),
      );
    }
  }
  const restored = await screen.findByRole('button', { name: '일지 저장' });
  await waitFor(() => expect(restored).toBeEnabled());
  expect(router.state.location.pathname).toBe(project);
  const keep =
    !scenario.endsWith('other') && scenario !== 'logout' && scenario !== 'central-explicit';
  expect(screen.getByLabelText(/오늘의 메모/)).toHaveValue(keep ? '이어 쓸 일지' : '');
  expect(screen.getByLabelText(/연결할 마디/)).toHaveValue(keep ? 17 : null);
  expect(api.writes).toHaveLength(scenario === 'logout' ? 0 : 1);
  if (!keep) {
    expect(getJournalDraft(scope).body).toBe('');
    return;
  }
  if (scenario !== 'busy') expect(screen.getByText(/이 탭에 남은 일지 초안/)).toBeVisible();
  if (scenario === 'discard') {
    fireEvent.click(screen.getByRole('button', { name: '불러온 초안 지우기' }));
    expect(screen.getByLabelText(/오늘의 메모/)).toHaveValue('');
    expect(screen.getByLabelText(/연결할 마디/)).toHaveValue(null);
    expect(api.writes).toHaveLength(1);
  } else {
    fireEvent.click(restored);
    await waitFor(() => expect(screen.getByLabelText(/오늘의 메모/)).toHaveValue(''));
    expect(api.writes).toHaveLength(2);
    expect(api.writes[1]).toEqual({
      path: '/feelmyrythm/api/repertoire/score-a/logs',
      user: 'a',
      body: { content: '이어 쓸 일지', anchors: [{ measureNumber: 17 }] },
    });
  }
});
it.each(['leave', 'replace', 'finish'])(
  'accepts a delayed registration response only for the submitted mail page (%s)',
  async (step) => {
    let complete!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      complete = resolve;
    });
    let submitted: AbortSignal | undefined;
    server.mockImplementation(async (url, options) => {
      const path = pathname(url);
      if (path.endsWith('/auth/email-link'))
        return Response.json({
          userId: 'b',
          maskedEmail: 'b***@example.test',
          displayName: '단원 b',
        });
      if (path.endsWith('/auth/verify-email')) {
        submitted = options?.signal ?? undefined;
        // Simulate a response already in transit even after navigation.
        return pending;
      }
      if (path.endsWith('/users/me')) return Response.json(identity('a').user);
      throw new Error('Unexpected route ' + path);
    });
    const router = start('/login#verificationToken=initial');
    const accept = await screen.findByRole('button', { name: '새 계정 가입과 전환 계속' });
    expect(screen.queryByLabelText('새 비밀번호')).toBeNull();
    fireEvent.click(accept);
    for (const label of ['새 비밀번호', '새 비밀번호 확인'])
      fireEvent.change(screen.getByLabelText(label), { target: { value: '테스트 입력값 🎻' } });
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 설정하고 계정 만들기' }));
    await waitFor(() => expect(submitted).toBeDefined());
    if (step !== 'finish') {
      await act(async () => {
        await router.navigate(step === 'leave' ? '/dashboard' : '/login#passwordResetToken=next');
      });
      if (step === 'replace') await screen.findByRole('button', { name: '비밀번호 재설정 계속' });
      expect(submitted?.aborted).toBe(true);
    }
    const user = identity('b');
    await act(async () => {
      complete(Response.json({ ...user.tokens, user: user.user }));
      await pending;
    });
    if (step === 'replace') {
      expect(screen.getByRole('button', { name: '비밀번호 재설정 계속' })).toBeVisible();
      expect(router.state.location.hash).toBe('');
    } else await screen.findByText('작업 공간');
    const stored = JSON.parse(localStorage.getItem(key) ?? '{}') as { user?: { id: string } };
    expect(stored.user?.id).toBe(step === 'finish' ? 'b' : 'a');
    expect(
      server.mock.calls.filter(([url]) => pathname(url).endsWith('/auth/verify-email')),
    ).toHaveLength(1);
  },
);

it.each(['switch', 'logout'])(
  'closes the previous deletion review on a real session transition after %s',
  async (scenario) => {
    const api = apiFor();
    start('/settings');
    fireEvent.click(await screen.findByRole('button', { name: '계정 삭제' }));
    await screen.findByText(/함께 삭제할 소유 그룹 0개/);
    fireEvent.change(screen.getByRole('textbox', { name: /^계정 이메일 확인/ }), {
      target: { value: 'a@example.test' },
    });
    fireEvent.change(screen.getByLabelText(/^현재 비밀번호/), {
      target: { value: 'fixture-value' },
    });
    if (scenario === 'switch') {
      api.setUser('b');
      await replaceAccount('b');
    } else await replaceAccount(null);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.reviews).toEqual(['a']);
  },
);
it.each(['logout', 'switch'])(
  'clears pending account operations when settings remain open during %s',
  async (scenario) => {
    const api = apiFor();
    start('/settings');
    const offset = await screen.findByRole('spinbutton', { name: /시각 오프셋/ });
    fireEvent.change(offset, { target: { value: '12.5' } });
    fireEvent.click(screen.getByRole('button', { name: '로그아웃' }));
    await screen.findByRole('button', { name: '저장하고 계속' });
    if (scenario === 'switch') {
      api.setUser('b');
      await replaceAccount('b');
    } else await replaceAccount(null);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('spinbutton', { name: /시각 오프셋/ })).toHaveValue(0);
    expect(readPracticeDefaults().visualOffsetMs).toBe(0);
  },
);

it.each(['same', 'retry', 'another', 'away', 'explicit'])(
  'restores only device controls on the same settings entry after a central recheck (%s)',
  async (scenario) => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    const api = apiFor();
    const router = start('/settings');
    const offset = await screen.findByRole('spinbutton', { name: /시각 오프셋/ });
    fireEvent.change(offset, { target: { value: '12.5' } });
    fireEvent.change(screen.getByRole('combobox', { name: '예비박 마디' }), {
      target: { value: '2' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: '탭 템포 입력 방식' }), {
      target: { value: 'classic' },
    });
    fireEvent.change(screen.getByRole('slider', { name: /볼륨/ }), { target: { value: '0.33' } });
    if (scenario === 'another') api.setUser('b');
    if (['retry', 'away', 'explicit'].includes(scenario)) api.retrySso();
    fireEvent.click(screen.getByRole('button', { name: '세션 확인' }));
    if (['retry', 'away', 'explicit'].includes(scenario)) {
      const retry = await screen.findByRole('button', { name: '중앙 세션 다시 확인' });
      expect(screen.queryByRole('spinbutton', { name: /시각 오프셋/ })).toBeNull();
      if (scenario === 'away')
        await act(async () => {
          await router.navigate('/dashboard');
        });
      if (scenario === 'explicit') {
        localStorage.setItem(LOGOUT_PENDING, '1');
        await act(async () => {
          window.dispatchEvent(new StorageEvent('storage', { key: LOGOUT_PENDING, newValue: '1' }));
        });
        expect(await screen.findByText(/다른 탭에서 로그아웃/)).toBeVisible();
        expect(server.mock.calls.filter(([u]) => pathname(u).endsWith('/auth/sso'))).toHaveLength(
          1,
        );
        localStorage.removeItem(LOGOUT_PENDING);
        fireEvent.click(screen.getByRole('button', { name: '중앙 세션 다시 확인' }));
      } else fireEvent.click(retry);
      if (scenario === 'away') {
        await screen.findByText('작업 공간');
        await act(async () => {
          await router.navigate(-1);
        });
      }
    }
    await waitFor(() =>
      expect(server.mock.calls.some(([url]) => pathname(url).endsWith('/auth/sso'))).toBe(true),
    );
    await waitFor(() => expect(offset).not.toBeInTheDocument());
    const next = await screen.findByRole('spinbutton', { name: /시각 오프셋/ });
    const same = scenario === 'same' || scenario === 'retry';
    expect(next).toHaveValue(same ? 12.5 : 0);
    expect(screen.getByRole('combobox', { name: '예비박 마디' })).toHaveValue(same ? '2' : '1');
    expect(screen.getByRole('combobox', { name: '탭 템포 입력 방식' })).toHaveValue(
      same ? 'classic' : 'full-range',
    );
    expect(screen.getByRole('slider', { name: /볼륨/ })).toHaveValue(same ? '0.33' : '0.75');
    expect(readPracticeDefaults().visualOffsetMs).toBe(0);
    expect(screen.queryByRole('dialog')).toBeNull();
    if (same) {
      fireEvent.click(screen.getByRole('button', { name: '저장' }));
      expect(readPracticeDefaults().visualOffsetMs).toBe(12.5);
    }
  },
);

it.each(['저장하고 계속', '변경 버리고 계속'])(
  'keeps the theme and distinguishes saving or discarding volume on Back (%s)',
  async (decision) => {
    apiFor();
    const router = start('/settings');
    fireEvent.click(await screen.findByRole('radio', { name: '라이트' }));
    fireEvent.change(screen.getByRole('slider', { name: /볼륨/ }), { target: { value: '0.32' } });
    await act(async () => {
      await router.navigate(-1);
    });
    fireEvent.click(await screen.findByRole('button', { name: '계속 편집' }));
    expect(router.state.location.pathname).toBe('/settings');
    expect(screen.getByRole('slider', { name: /볼륨/ })).toHaveValue('0.32');
    await act(async () => {
      await router.navigate(-1);
    });
    fireEvent.click(await screen.findByRole('button', { name: decision }));
    await screen.findByText('작업 공간');
    await act(async () => {
      await router.navigate(1);
    });
    expect(await screen.findByRole('slider', { name: /볼륨/ })).toHaveValue(
      decision === '저장하고 계속' ? '0.32' : '0.75',
    );
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  },
);

it.each(['confirmed', 'response', 'cleanup'])(
  'keeps account deletion bound to the initiating session through %s',
  async (scenario) => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let blocked = false;
    const block = async () => {
      blocked = true;
      await held;
    };
    const api = apiFor(scenario === 'response' ? block : undefined);
    if (scenario === 'cleanup')
      vi.spyOn(localDb, 'deleteRemoteCache').mockImplementationOnce(block);
    const router = start('/settings');
    fireEvent.click(await screen.findByRole('button', { name: '계정 삭제' }));
    await screen.findByText(/함께 삭제할 소유 그룹 0개/);
    fireEvent.change(screen.getByRole('textbox', { name: /^계정 이메일 확인/ }), {
      target: { value: 'a@example.test' },
    });
    fireEvent.change(screen.getByLabelText(/^현재 비밀번호/), {
      target: { value: 'fixture-value' },
    });
    fireEvent.click(screen.getByRole('button', { name: '계정 영구 삭제' }));
    if (scenario === 'confirmed') {
      await screen.findByLabelText('이메일', { exact: true });
      expect(router.state.location.pathname).toBe('/login');
      expect(localStorage.getItem(key)).toBeNull();
    } else {
      try {
        await waitFor(() => expect(blocked).toBe(true));
        api.setUser('b');
        await replaceAccount('b');
        await screen.findByText(/단원 b · b@example.test/);
      } finally {
        await act(async () => {
          release();
          await held;
        });
      }
      expect(router.state.location.pathname).toBe('/settings');
      expect(screen.getByText(/단원 b · b@example.test/)).toBeVisible();
      expect(JSON.parse(localStorage.getItem(key) ?? '{}')).toMatchObject({ user: { id: 'b' } });
      expect(screen.queryByRole('dialog')).toBeNull();
    }
    expect(
      server.mock.calls.filter(
        ([url, init]) => pathname(url).endsWith('/users/me') && init?.method === 'DELETE',
      ),
    ).toHaveLength(1);
  },
);

it('stays signed out when another tab leaves during a pending central check', async () => {
  vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
  let release: (response: Response) => void = () => undefined;
  const held = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const exchange = vi.fn();
  server.mockImplementation(async (url) => {
    if (pathname(url).endsWith('/users/me')) return held;
    exchange();
    const next = identity('a');
    return Response.json({ ...next.tokens, user: next.user });
  });
  start('/settings');
  await waitFor(() => expect(server).toHaveBeenCalledOnce());
  localStorage.setItem(LOGOUT_PENDING, '1');
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: LOGOUT_PENDING, newValue: '1' }));
  });
  await act(async () => {
    window.dispatchEvent(new Event('pageshow'));
    release(Response.json(identity('a').user));
    await held;
  });
  expect(exchange).not.toHaveBeenCalled();
  expect(await screen.findByText(/다른 탭에서 로그아웃/)).toBeVisible();
  expect(screen.queryByRole('spinbutton', { name: /시각 오프셋/ })).toBeNull();
});
