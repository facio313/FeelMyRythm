import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import type { NativeBridge } from '@feelmyrythm/mobile';
import { ToastProvider } from '@feelmyrythm/ui';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeepLinkInbox } from '../../../mobile/src/deepLink';
import { AuthProvider, useAuth } from './auth';
import type * as Paths from './paths';

const device = vi.hoisted(() => ({
  native: true,
  platform: 'android',
  onDeepLink: vi.fn<NativeBridge['onDeepLink']>(),
  onBackButton: vi.fn<
    (close: () => boolean, back: (() => void) | undefined, signal: AbortSignal) => Promise<void>
  >(async () => {}),
  startCentralLogin: vi.fn<() => Promise<{ code: string; codeVerifier: string }>>(),
  cancelCentralLogin: vi.fn(async () => {}),
  openCentralLogout: vi.fn(async () => {}),
}));
const secure = vi.hoisted(() => new Map<string, string>());
const readSecure = vi.hoisted(() => vi.fn<(key: string) => Promise<string | null>>());
vi.mock('./paths', async (importOriginal) => ({
  ...(await importOriginal<typeof Paths>()),
  IS_MOBILE_BUILD: true,
  API_BASE: 'https://bonifacio.work/feelmyrythm/api',
}));
vi.mock('@feelmyrythm/mobile', () => ({
  nativeBridge: device,
  platformStorage: {
    secure: true,
    getItem: readSecure,
    setItem: async (key: string, value: string) => {
      secure.set(key, value);
    },
    removeItem: async (key: string) => {
      secure.delete(key);
    },
  },
}));

const tokens = {
  accessToken: 'access',
  refreshToken: 'refresh',
  expiresIn: 900,
  tokenType: 'bearer',
};
const user = { id: '1', displayName: '연주자', email: 'test@example.test', hasPassword: false };
const proof = { code: 'a'.repeat(43), codeVerifier: 'b'.repeat(43) };
const sessionKey = 'fmr.auth.session.v1';
const exchange = 'https://bonifacio.work/sso/mobile/exchange';
const mockFetch = vi.fn<typeof fetch>();
function Session() {
  const auth = useAuth();
  return <button onClick={auth.logout}>{auth.user?.displayName ?? '익명'}</button>;
}
function start() {
  render(
    <StrictMode>
      <AuthProvider>
        <Session />
      </AuthProvider>
    </StrictMode>,
  );
}
beforeEach(() => {
  window.localStorage.clear();
  secure.clear();
  readSecure.mockReset().mockImplementation(async (key) => secure.get(key) ?? null);
  vi.clearAllMocks();
  device.startCentralLogin.mockReset().mockResolvedValue(proof);
  vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
  vi.stubGlobal(
    'fetch',
    mockFetch.mockReset().mockImplementation(async (url) => {
      if (url === exchange) return Response.json({ ...tokens, user });
      if (
        (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).endsWith(
          '/users/me',
        )
      )
        return Response.json(user);
      if (
        (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).endsWith(
          '/auth/logout',
        )
      )
        return Response.json({ message: 'ok' });
      throw new Error('unexpected URL');
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
describe('mobile-only SSO', () => {
  it('keeps a locked secure session intact and verifies it when the device can be read again', async () => {
    const value = JSON.stringify({ tokens, user });
    secure.set(sessionKey, value);
    let locked = true;
    readSecure.mockImplementation(async (key) => {
      if (locked && key === sessionKey) throw new Error('temporarily unavailable');
      return secure.get(key) ?? null;
    });
    start();
    expect(await screen.findByRole('alert')).toHaveTextContent('기기 잠금을 해제');
    expect(secure.get(sessionKey)).toBe(value);
    expect(mockFetch).not.toHaveBeenCalled();
    locked = false;
    fireEvent.click(screen.getByRole('button', { name: '중앙 세션 다시 확인' }));
    expect(await screen.findByText('연주자')).toBeVisible();
    expect(mockFetch).toHaveBeenCalledOnce();
    expect(device.startCentralLogin).not.toHaveBeenCalled();
  });
  it('requires a fresh user action after a confirmed unreadable credential and keeps unrelated storage', async () => {
    secure.set(sessionKey, 'broken');
    secure.set('unrelated', 'unchanged');
    readSecure.mockImplementation(async (key) => {
      if (secure.get(key) === 'broken')
        throw Object.assign(new Error('invalid'), { code: 'FMR_INVALID_SECURE_VALUE' });
      return secure.get(key) ?? null;
    });
    start();
    expect(await screen.findByRole('alert')).toHaveTextContent('다시 로그인해 주세요');
    expect(screen.queryByText('익명')).toBeNull();
    expect(secure.get('unrelated')).toBe('unchanged');
    expect(secure.has(sessionKey)).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(device.startCentralLogin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '브라우저에서 중앙 로그인' }));
    expect(await screen.findByText('연주자')).toBeVisible();
    expect(device.startCentralLogin).toHaveBeenCalledOnce();
    expect(JSON.parse(secure.get(sessionKey)!)).toEqual({ user, tokens });
  });
  it('requires an explicit action, exchanges once and confirms the protected identity before storing', async () => {
    start();
    const open = await screen.findByRole('button', { name: '브라우저에서 중앙 로그인' });
    expect(mockFetch).not.toHaveBeenCalled();
    fireEvent.click(open);
    await screen.findByText('연주자');
    expect(device.startCentralLogin).toHaveBeenCalledOnce();
    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      exchange,
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        redirect: 'error',
        cache: 'no-store',
        body: JSON.stringify({
          client_id: 'feelmyrythm',
          code: proof.code,
          code_verifier: proof.codeVerifier,
        }),
      }),
    );
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      expect.stringMatching(/\/users\/me$/),
      expect.objectContaining({ credentials: 'include' }),
    );
    expect(JSON.parse(secure.get(sessionKey)!)).toEqual({ tokens, user });
    fireEvent.click(screen.getByText('연주자'));
    await waitFor(() => expect(device.openCentralLogout).toHaveBeenCalledOnce());
    await screen.findByRole('button', { name: '브라우저에서 중앙 로그인' });
    expect(device.startCentralLogin).toHaveBeenCalledOnce();
    expect(secure.size).toBe(0);
  });
  it('reuses a verified session without reopening the browser', async () => {
    secure.set(sessionKey, JSON.stringify({ user, tokens }));
    start();
    await screen.findByText('연주자');
    expect(mockFetch).toHaveBeenCalledOnce();
    expect(device.startCentralLogin).not.toHaveBeenCalled();
  });
  it('keeps a cold invitation across cancellation and retry, then opens it once in history', async () => {
    const { NativeLifecycle } = await import('../App');
    let opened!: (event: { url: string }) => void;
    const inbox = createDeepLinkInbox({
      async addListener(_name, listener) {
        opened = listener;
        return { remove: async () => undefined };
      },
      getLaunchUrl: async () => ({ url: 'https://bonifacio.work/feelmyrythm/session/first-room' }),
    });
    await inbox.prepare();
    device.onDeepLink.mockImplementation(inbox.subscribe);
    device.startCentralLogin.mockRejectedValueOnce({ code: 'CANCELED' });
    const router = createMemoryRouter([
      {
        path: '*',
        element: (
          <AuthProvider>
            <ToastProvider>
              <NativeLifecycle />
              <Session />
            </ToastProvider>
          </AuthProvider>
        ),
      },
    ]);
    const view = render(
      <StrictMode>
        <RouterProvider router={router} />
      </StrictMode>,
    );
    try {
      fireEvent.click(await screen.findByRole('button', { name: '브라우저에서 중앙 로그인' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('취소');
      expect(router.state.location.pathname).toBe('/');
      expect(device.onDeepLink).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '브라우저에서 중앙 로그인' }));
      await waitFor(() => expect(router.state.location.pathname).toBe('/session/first-room'));
      const key = router.state.location.key;
      const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2000);
      try {
        await act(async () => {
          opened({ url: 'feelmyrythm://session/first-room' });
        });
        expect(router.state.location.key).toBe(key);
      } finally {
        later.mockRestore();
      }
      await act(async () => router.navigate(-1));
      expect(router.state.location.pathname).toBe('/');
      expect(device.startCentralLogin).toHaveBeenCalledTimes(2);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    } finally {
      view.unmount();
      router.dispose();
    }
  });

  it('keeps the logout result after a cancelled sign-in and recovers from a late browser handoff', async () => {
    let opened!: () => void;
    device.openCentralLogout.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        opened = resolve;
      }),
    );
    secure.set(sessionKey, JSON.stringify({ tokens, user }));
    start();
    const logout = await screen.findByText('연주자');
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(logout);
    });
    expect(screen.getByRole('button', { name: '브라우저에서 중앙 로그인' })).toBeDisabled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_001);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('창이 열렸는지 확인하지 못했습니다');
    vi.useRealTimers();
    fireEvent.click(screen.getByRole('button', { name: '중앙 로그아웃 다시 열기' }));
    await screen.findByText(/시스템 브라우저를 열었습니다/);
    device.startCentralLogin.mockRejectedValueOnce({ code: 'CANCELED' });
    fireEvent.click(screen.getByRole('button', { name: '브라우저에서 중앙 로그인' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('취소');
    await act(async () => opened());
    expect(screen.getByRole('button', { name: '중앙 로그아웃 다시 열기' })).toBeEnabled();
    expect(secure.size).toBe(0);
  });
  it.each([
    { ...user, id: 'other' },
    { ...user, hasPassword: true },
  ])(
    'blocks an incompatible account on resume until a deliberate new sign-in (%s)',
    async (unexpected) => {
      secure.set(sessionKey, JSON.stringify({ user, tokens }));
      mockFetch.mockResolvedValueOnce(Response.json(unexpected));
      start();
      expect(await screen.findByRole('alert')).toHaveTextContent('계정');
      expect(screen.queryByText('연주자')).toBeNull();
      expect(device.startCentralLogin).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '브라우저에서 중앙 로그인' }));
      await screen.findByText('연주자');
      expect(JSON.parse(secure.get(sessionKey)!)).toEqual({ tokens, user });
    },
  );

  it('lets Android back cancel a pending exchange without reviving an older login', async () => {
    let release!: (value: Response) => void;
    mockFetch.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    start();
    fireEvent.click(await screen.findByRole('button', { name: '브라우저에서 중앙 로그인' }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledOnce());
    const [back, goBack] = device.onBackButton.mock.lastCall!;
    expect(goBack).toBeUndefined();
    act(() => {
      expect(back()).toBe(true);
    });
    expect(device.cancelCentralLogin).toHaveBeenCalledOnce();
    fireEvent.click(await screen.findByRole('button', { name: '브라우저에서 중앙 로그인' }));
    await screen.findByText('연주자');
    await act(async () => release(Response.json({ ...tokens, user: { ...user, id: 'stale' } })));
    expect(JSON.parse(secure.get(sessionKey)!)).toEqual({ tokens, user });
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('bounds a stalled exchange and retries with a fresh authorization', async () => {
    mockFetch.mockImplementationOnce(() => new Promise(() => {}));
    start();
    const login = await screen.findByRole('button', { name: '브라우저에서 중앙 로그인' });
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(login);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_001);
    });
    expect(mockFetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(screen.getByRole('alert')).toHaveTextContent('지연');
    vi.useRealTimers();
    expect(secure.size).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: '브라우저에서 중앙 로그인' }));
    await screen.findByText('연주자');
    expect(device.startCentralLogin).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['EXPIRED', '로그인 시간이 지났습니다'],
    ['INVALID_CALLBACK', '중앙 로그인 응답을 확인할 수 없습니다'],
  ])(
    'rejects an unusable native return (%s) before exchange without showing private input',
    async (code, expected) => {
      device.startCentralLogin.mockRejectedValueOnce({ code, message: 'private-return-data' });
      start();
      fireEvent.click(await screen.findByRole('button', { name: '브라우저에서 중앙 로그인' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(expected);
      expect(document.body).not.toHaveTextContent('private-return-data');
      expect(mockFetch).not.toHaveBeenCalled();
      expect(secure.size).toBe(0);
      fireEvent.click(screen.getByRole('button', { name: '브라우저에서 중앙 로그인' }));
      await screen.findByText('연주자');
    },
  );

  it('does not reuse the web session fallback when the device bridge is absent', async () => {
    secure.set(sessionKey, JSON.stringify({ user, tokens }));
    device.native = false;
    try {
      start();
      expect(await screen.findByRole('alert')).toHaveTextContent('보안 저장소');
      expect(screen.queryByText('연주자')).toBeNull();
      expect(mockFetch).not.toHaveBeenCalled();
      expect(device.startCentralLogin).not.toHaveBeenCalled();
    } finally {
      device.native = true;
    }
  });

  it('bounds a stalled revoke before opening logout and never logs in automatically on return', async () => {
    secure.set(sessionKey, JSON.stringify({ user, tokens }));
    start();
    const logout = await screen.findByText('연주자');
    mockFetch.mockImplementationOnce(() => new Promise(() => {}));
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(logout);
    });
    expect(secure.size).toBe(0);
    expect(device.openCentralLogout).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_001);
    });
    expect(mockFetch.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
    expect(device.openCentralLogout).toHaveBeenCalledOnce();
    expect(screen.getByText(/시스템 브라우저를 열었습니다/)).toBeVisible();
    expect(screen.getByRole('button', { name: '브라우저에서 중앙 로그인' })).toBeEnabled();
    expect(device.startCentralLogin).not.toHaveBeenCalled();
  });

  it('shows a failed browser logout separately, retries it and waits for a new account choice', async () => {
    device.openCentralLogout.mockRejectedValueOnce(new Error('unavailable'));
    secure.set(sessionKey, JSON.stringify({ user, tokens }));
    start();
    fireEvent.click(await screen.findByText('연주자'));
    expect(await screen.findByRole('alert')).toHaveTextContent('중앙 로그아웃');
    expect(screen.getByText(/기기의 로그인 정보를 지웠습니다/)).toBeVisible();
    expect(secure.size).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: '중앙 로그아웃 다시 열기' }));
    expect(await screen.findByText(/시스템 브라우저를 열었습니다/)).toBeVisible();
    expect(device.openCentralLogout).toHaveBeenCalledTimes(2);
    expect(device.startCentralLogin).not.toHaveBeenCalled();
    const other = { ...user, id: 'other', displayName: '다른 연주자' };
    const newTokens = { ...tokens, accessToken: 'other-access', refreshToken: 'other-refresh' };
    mockFetch
      .mockResolvedValueOnce(Response.json({ ...newTokens, user: other }))
      .mockResolvedValueOnce(Response.json(other));
    fireEvent.click(screen.getByRole('button', { name: '브라우저에서 중앙 로그인' }));
    await screen.findByText('다른 연주자');
    expect(JSON.parse(secure.get(sessionKey)!)).toEqual({ user: other, tokens: newTokens });
  });
  it('rejects wrong account proof, then lets the user retry without exposing an anonymous app', async () => {
    mockFetch
      .mockResolvedValueOnce(Response.json({ ...tokens, user }))
      .mockResolvedValueOnce(Response.json({ ...user, id: 'different' }));
    start();
    fireEvent.click(await screen.findByRole('button', { name: '브라우저에서 중앙 로그인' }));
    await screen.findByRole('alert');
    expect(screen.queryByText('익명')).toBeNull();
    expect(secure.size).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: '브라우저에서 중앙 로그인' }));
    await screen.findByText('연주자');
  });
  it('rejects a cancelled or expired authorization and ignores late callbacks', async () => {
    let complete!: (value: typeof proof) => void;
    device.startCentralLogin.mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    start();
    fireEvent.click(await screen.findByRole('button', { name: '브라우저에서 중앙 로그인' }));
    fireEvent.click(await screen.findByRole('button', { name: '로그인 취소' }));
    complete(proof);
    await screen.findByRole('button', { name: '브라우저에서 중앙 로그인' });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(device.cancelCentralLogin).toHaveBeenCalledOnce();
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
    fireEvent.click(screen.getByRole('button', { name: '브라우저에서 중앙 로그인' }));
    await screen.findByRole('alert');
    expect(secure.size).toBe(0);
  });
});
