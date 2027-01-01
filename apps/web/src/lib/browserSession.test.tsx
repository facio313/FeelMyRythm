import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from './auth';
import { clearJournalDrafts, getJournalDraft, saveJournalDraft } from './practiceJournal';
import { localDb } from './localDb';
import { LOGOUT_PENDING } from './sessionCleanup';

const key = 'fmr.auth.session.v1';
const tokenKey = 'fmr.auth.tokens.v1';
const oldUserKey = 'fmr.auth.user.v1';
const tokens = {
  accessToken: 'access-a',
  refreshToken: 'refresh-a',
  expiresIn: 900,
  tokenType: 'bearer',
};
const user = { id: 'a', displayName: '단원 A', hasPassword: true, email: 'a@example.test' };
const second = {
  tokens: { ...tokens, accessToken: 'access-b', refreshToken: 'refresh-b' },
  user: { ...user, id: 'b', displayName: '단원 B' },
};
const values = new Map<string, string>();
const server = vi.fn<typeof fetch>();
vi.mock('@feelmyrythm/mobile', () => ({
  nativeBridge: { native: false },
  platformStorage: {
    secure: false,
    getItem: async (id: string) => localStorage.getItem(id),
    setItem: async (id: string, data: string) => localStorage.setItem(id, data),
    removeItem: async (id: string) => localStorage.removeItem(id),
  },
}));
function Probe({ signal }: { signal?: AbortSignal | undefined }) {
  const auth = useAuth();
  return (
    <>
      <span>{auth.user?.displayName ?? '개인 연습'}</span>
      <span>{auth.tokens?.accessToken ?? '토큰 없음'}</span>
      <button onClick={() => void auth.client.get('/groups').catch(() => {})}>목록 열기</button>
      <button onClick={() => void auth.client.refreshAccessToken().catch(() => {})}>갱신</button>
      <button onClick={auth.logout}>세션 나가기</button>
      <button onClick={() => void auth.login('a@example.test', 'a', signal).catch(() => {})}>
        이메일 로그인
      </button>
      <button onClick={() => void auth.loginWithGoogle('credential', signal).catch(() => {})}>
        Google 로그인
      </button>
    </>
  );
}
function start(signal?: AbortSignal) {
  render(
    <AuthProvider>
      <Probe signal={signal} />
    </AuthProvider>,
  );
}
function FirstScreenRequest() {
  const { client } = useAuth();
  useLayoutEffect(() => {
    void client.get('/groups').catch(() => undefined);
  }, [client]);
  return null;
}
beforeEach(() => {
  values.clear();
  vi.stubEnv('VITE_FMR_SSO_ENABLED', 'false');
  vi.stubGlobal('localStorage', {
    getItem: (id: string) => values.get(id) ?? null,
    setItem: (id: string, value: string) => values.set(id, value),
    removeItem: (id: string) => values.delete(id),
  });
  vi.stubGlobal(
    'fetch',
    server.mockReset().mockRejectedValue(new TypeError('Network unavailable')),
  );
});
afterEach(() => {
  cleanup();
  clearJournalDrafts('a');
  clearJournalDrafts('b');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
describe('browser identity lifetime', () => {
  it('observes a reconnect as soon as the first authenticated screen appears', async () => {
    function ReconnectingScreen() {
      useEffect(() => {
        window.dispatchEvent(new Event('online'));
      }, []);
      return null;
    }
    values.set(key, JSON.stringify({ tokens, user }));
    server.mockResolvedValueOnce(Response.json(user));
    await act(async () => {
      render(
        <AuthProvider>
          <ReconnectingScreen />
        </AuthProvider>,
      );
    });
    expect(server).toHaveBeenCalledTimes(1);
    expect(server.mock.calls[0]?.[0]).toMatch(/\/users\/me$/);
  });

  it('checks the session after the first screen request fails without retrying that operation', async () => {
    values.set(key, JSON.stringify({ tokens, user }));
    vi.useFakeTimers();
    try {
      await act(async () => {
        render(
          <AuthProvider>
            <FirstScreenRequest />
          </AuthProvider>,
        );
      });
      await act(() => vi.advanceTimersByTimeAsync(1999));
      expect(server).toHaveBeenCalledTimes(1);
      expect(server.mock.calls[0]?.[0]).toMatch(/\/groups$/);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(server).toHaveBeenCalledTimes(2);
      expect(server.mock.calls[1]?.[0]).toMatch(/\/users\/me$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hides logged-out data on storage events and switches to the persisted user after page restoration', async () => {
    values.set(key, JSON.stringify({ tokens, user }));
    start();
    await screen.findByText('단원 A');
    values.delete(key);
    await act(() => window.dispatchEvent(new StorageEvent('storage', { key, newValue: null })));
    await screen.findByText('개인 연습');
    values.set(key, JSON.stringify(second));
    await act(() => window.dispatchEvent(new Event('pageshow')));
    await screen.findByText('단원 B');
    expect(JSON.parse(values.get(key)!)).toEqual(second);
  });
  it('rechecks a failed connection without an online event and stops after a confirmed rejection', async () => {
    const saved = JSON.stringify({ tokens, user });
    values.set(key, saved);
    start();
    await screen.findByText('단원 A');
    vi.useFakeTimers();
    try {
      const load = screen.getByRole('button', { name: '목록 열기' });
      await act(async () => {
        fireEvent.click(load);
        fireEvent.click(load);
        await vi.advanceTimersByTimeAsync(1999);
      });
      expect(server).toHaveBeenCalledTimes(2);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(server).toHaveBeenCalledTimes(3);
      expect(values.get(key)).toBe(saved);
      server.mockResolvedValueOnce(new Response(null, { status: 503 }));
      await act(() => vi.advanceTimersByTimeAsync(4000));
      expect(server).toHaveBeenCalledTimes(4);
      expect(values.get(key)).toBe(saved);
      server
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(new Response(null, { status: 401 }));
      await act(() => vi.advanceTimersByTimeAsync(8000));
      expect(screen.getByText('개인 연습')).toBeVisible();
      expect(values.has(key)).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(server).toHaveBeenCalledTimes(6);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not expose a legacy user without tokens', async () => {
    values.set(oldUserKey, JSON.stringify(user));
    start();
    await screen.findByText('개인 연습');
    expect(values.has(oldUserKey)).toBe(false);
  });
  it('keeps legacy tokens on a transient error and provides a retry', async () => {
    values.set(tokenKey, JSON.stringify(tokens));
    start();
    const retry = await screen.findByRole('button', { name: '로그인 상태 다시 확인' });
    expect(values.has(tokenKey)).toBe(true);
    server.mockResolvedValueOnce(Response.json(user));
    fireEvent.click(retry);
    await screen.findByText('단원 A');
  });
  it.each([true, false])(
    'keeps a verified tab usable offline, gates a cold SSO start and retries online (stored session: %s)',
    async (stored) => {
      vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
      const account = { ...user, hasPassword: false };
      const session = { tokens, user: account };
      const saved = JSON.stringify(session);
      if (stored) {
        values.set(key, saved);
        server.mockResolvedValueOnce(Response.json(account));
        start();
        await screen.findByText('단원 A');
        await act(() => window.dispatchEvent(new Event('offline')));
        await act(() => window.dispatchEvent(new Event('pageshow')));
        expect(screen.getByText('단원 A')).toBeVisible();
        expect(server).toHaveBeenCalledTimes(1);
        cleanup();
      }

      const endpoint = stored ? /\/users\/me$/ : /\/auth\/sso$/;
      server.mockClear();
      // Every fresh app mount, including a reload, must verify the central user again.
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        if (attempt > 1) cleanup();
        start();
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('새로고침');
        expect(alert).toHaveTextContent('인터넷');
        expect(alert).toHaveTextContent('중앙 세션 다시 확인');
        expect(screen.queryByText('단원 A')).toBeNull();
        expect(screen.queryByText('개인 연습')).toBeNull();
        expect(values.get(key)).toBe(stored ? saved : undefined);
        expect(server).toHaveBeenCalledTimes(attempt);
        expect(server.mock.calls.at(-1)?.[0]).toMatch(endpoint);
      }
      server.mockResolvedValueOnce(Response.json(stored ? account : { ...tokens, user: account }));
      await act(() => window.dispatchEvent(new Event('online')));
      fireEvent.click(screen.getByRole('button', { name: '중앙 세션 다시 확인' }));
      await screen.findByText('단원 A');
      expect(server).toHaveBeenCalledTimes(3);
      expect(server.mock.calls.at(-1)?.[0]).toMatch(endpoint);
      expect(JSON.parse(values.get(key)!)).toEqual(session);
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );
  it.each([true, false])(
    'ignores a timed-out central response during the next verification (stored session: %s)',
    async (stored) => {
      vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
      vi.useFakeTimers();
      try {
        const account = { ...user, hasPassword: false };
        const updated = { ...account, displayName: '변경된 이름', email: 'changed@example.test' };
        const prior = JSON.stringify({ tokens, user: account });
        if (stored) values.set(key, prior);
        let release!: (response: Response) => void;
        let retry!: (response: Response) => void;
        server
          .mockReturnValueOnce(
            new Promise<Response>((resolve) => {
              release = resolve;
            }),
          )
          .mockReturnValueOnce(
            new Promise<Response>((resolve) => {
              retry = resolve;
            }),
          );
        start();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(14_999);
        });
        expect(server).toHaveBeenCalledOnce();
        expect(screen.queryByText('단원 A')).toBeNull();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(screen.getByRole('alert')).toHaveTextContent('로그인 확인 시간이 길어지고 있습니다');
        expect(values.get(key)).toBe(stored ? prior : undefined);
        const action = screen.getByRole('button', { name: '중앙 세션 다시 확인' });
        await act(async () => {
          fireEvent.click(action);
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(server).toHaveBeenCalledTimes(2);
        await act(async () => {
          release(Response.json(stored ? account : { ...tokens, user: account }));
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(screen.queryByText('단원 A')).toBeNull();
        expect(values.get(key)).toBe(stored ? prior : undefined);
        await act(async () => {
          retry(Response.json(stored ? updated : { ...tokens, user: updated }));
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(screen.getByText('변경된 이름')).toBeVisible();
        expect(JSON.parse(values.get(key)!)).toEqual({ tokens, user: updated });
        expect(
          server.mock.calls.map(([url]) =>
            (url instanceof Request ? url.url : url.toString()).split('/').at(-1),
          ),
        ).toEqual(stored ? ['me', 'me'] : ['sso', 'sso']);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('distinguishes a refused central grant from a network outage', async () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    server.mockResolvedValueOnce(new Response(null, { status: 403 }));
    start();
    expect(await screen.findByRole('alert')).toHaveTextContent('권한');
    expect(screen.queryByText('개인 연습')).toBeNull();
  });
  it.each(['이메일 로그인', 'Google 로그인'])(
    'discards a %s response after leaving the page',
    async (label) => {
      const attempt = new AbortController();
      let finish!: (response: Response) => void;
      server.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      start(attempt.signal);
      await screen.findByText('개인 연습');
      fireEvent.click(screen.getByText(label));
      await waitFor(() => expect(server).toHaveBeenCalledOnce());
      attempt.abort();
      await act(async () => {
        finish(Response.json({ ...tokens, user }));
      });
      expect(values.has(key)).toBe(false);
      expect(screen.getByText('개인 연습')).toBeVisible();
    },
  );

  it.each([false, true])(
    'only undoes its own cancelled login during storage (replaced in another tab: %s)',
    async (replaced) => {
      const attempt = new AbortController();
      const initial = JSON.stringify({ tokens, user });
      values.set(key, initial);
      const replacement = JSON.stringify({ tokens: { ...tokens, accessToken: 'access-c' }, user });
      start(attempt.signal);
      await screen.findByText('단원 A');
      vi.spyOn(localStorage, 'setItem').mockImplementation((id, value) => {
        values.set(id, value);
        if (id === key && value.includes('access-b')) {
          attempt.abort();
          if (replaced) values.set(key, replacement);
        }
      });
      server.mockResolvedValueOnce(Response.json({ ...second.tokens, user: second.user }));
      await act(async () => {
        fireEvent.click(screen.getByText('Google 로그인'));
      });
      expect(values.get(key)).toBe(replaced ? replacement : initial);
      expect(screen.getByText('단원 A')).toBeVisible();
    },
  );

  it('discards a late sign-in after a different account has finished', async () => {
    let finish!: (response: Response) => void;
    server
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValueOnce(Response.json({ ...second.tokens, user: second.user }));
    start();
    await screen.findByText('개인 연습');
    fireEvent.click(screen.getByText('이메일 로그인'));
    fireEvent.click(screen.getByText('Google 로그인'));
    await screen.findByText('단원 B');
    await act(async () => {
      finish(Response.json({ ...tokens, user }));
    });
    await waitFor(() => expect(JSON.parse(values.get(key)!)).toEqual(second));
  });
});

const draftKey = JSON.stringify(['a', 'piece']);
const entry = {
  body: '합주의 두 번째 마디',
  measure: '2',
  todos: { previous: { content: '운지', assigneeId: '', dueDate: '' } },
};
async function beginDraft() {
  values.set(key, JSON.stringify({ user, tokens }));
  start();
  await screen.findByText('단원 A');
  saveJournalDraft(draftKey, entry);
}
it('keeps unsubmitted drafts in the same tab for the returning account, independently of downloaded data', async () => {
  const clear = vi.spyOn(localDb, 'deleteRemoteCache').mockResolvedValue(undefined);
  await beginDraft();
  server.mockResolvedValueOnce(new Response(null, { status: 401 }));
  fireEvent.click(screen.getByText('갱신'));
  await screen.findByText('개인 연습');
  await waitFor(() => expect(values.has(key)).toBe(false));
  expect(clear).toHaveBeenCalledWith({ userId: 'a' });
  expect(getJournalDraft(draftKey)).toEqual(entry);
  expect(getJournalDraft(JSON.stringify(['b', 'piece'])).body).toBe('');
  expect(Array.from(values.values()).join('')).not.toContain(entry.body);
  server.mockResolvedValueOnce(Response.json({ ...tokens, user }));
  fireEvent.click(screen.getByText('이메일 로그인'));
  await screen.findByText('단원 A');
  expect(getJournalDraft(draftKey)).toEqual(entry);
  server.mockResolvedValueOnce(new Response(null, { status: 204 }));
  fireEvent.click(screen.getByText('세션 나가기'));
  await screen.findByText('개인 연습');
  expect(getJournalDraft(draftKey).body).toBe('');
});

it('keeps a draft through transient failure, but clears the first account when another signs in', async () => {
  await beginDraft();
  server.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await act(async () => {
    fireEvent.click(screen.getByText('갱신'));
  });
  expect(screen.getByText('단원 A')).toBeVisible();
  expect(getJournalDraft(draftKey)).toEqual(entry);
  server.mockResolvedValueOnce(Response.json({ ...second.tokens, user: second.user }));
  fireEvent.click(screen.getByText('Google 로그인'));
  await screen.findByText('단원 B');
  expect(getJournalDraft(draftKey).body).toBe('');
});

it('also forgets a draft after an explicit logout from another tab', async () => {
  await beginDraft();
  values.delete(key);
  await act(() =>
    window.dispatchEvent(new StorageEvent('storage', { key: LOGOUT_PENDING, newValue: '1' })),
  );
  await screen.findByText('개인 연습');
  expect(getJournalDraft(draftKey).body).toBe('');
});

it('does not restore a stale stored token after a rotation could not be persisted', async () => {
  await beginDraft();
  const original = localStorage.setItem.bind(localStorage);
  const save = vi.spyOn(localStorage, 'setItem').mockImplementation((id, data) => {
    if (id === key) throw new DOMException('quota', 'QuotaExceededError');
    original(id, data);
  });
  server.mockResolvedValueOnce(
    Response.json({ ...tokens, accessToken: 'new-access', refreshToken: 'new-refresh' }),
  );
  fireEvent.click(screen.getByText('갱신'));
  await screen.findByText(/갱신된 로그인을 기기에 저장하지 못했습니다/);
  expect(save).toHaveBeenCalledTimes(2);
  await act(() => window.dispatchEvent(new Event('pageshow')));
  expect(screen.getByText('new-access')).toBeVisible();
  values.set(key, JSON.stringify(second));
  await act(() => window.dispatchEvent(new StorageEvent('storage', { key })));
  await screen.findByText('단원 B');
  expect(screen.getByText('access-b')).toBeVisible();
  expect(screen.queryByText(/갱신된 로그인을/)).toBeNull();
});
