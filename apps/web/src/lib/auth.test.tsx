import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const secureStorage = vi.hoisted(() => {
  const values = new Map<string, string>();
  return {
    values,
    getItem: vi.fn(async (key: string) => values.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      values.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      values.delete(key);
    }),
  };
});

vi.mock('@feelmyrythm/mobile', () => ({
  platformStorage: {
    secure: true,
    getItem: secureStorage.getItem,
    setItem: secureStorage.setItem,
    removeItem: secureStorage.removeItem,
  },
}));

const remoteCache = vi.hoisted(() => ({
  deleteRemoteCache: vi.fn(async () => undefined),
}));

vi.mock('./localDb', () => ({
  localDb: remoteCache,
}));

import { AuthProvider, useAuth } from './auth';
import { RegistrationStorageError } from './emailActions';

const tokens = {
  accessToken: 'native-access',
  refreshToken: 'native-refresh',
  tokenType: 'bearer',
  expiresIn: 900,
};
const user = {
  id: 'user-1',
  email: 'player@example.test',
  displayName: 'Native Player',
  hasPassword: true,
};

function requestUrl(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof Request ? input.url : input.href;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, reject, resolve };
}

const legacyValues = new Map<string, string>();
const legacyStorage: Storage = {
  get length() {
    return legacyValues.size;
  },
  clear: () => legacyValues.clear(),
  getItem: (key) => legacyValues.get(key) ?? null,
  key: (index) => [...legacyValues.keys()][index] ?? null,
  removeItem: (key) => legacyValues.delete(key),
  setItem: (key, value) => legacyValues.set(key, value),
};

function AuthProbe() {
  const auth = useAuth();
  const [loginError, setLoginError] = useState('');
  const [registrationEmail, setRegistrationEmail] = useState('');
  const [accountDeletionResult, setAccountDeletionResult] = useState('');
  const [recoveryResult, setRecoveryResult] = useState('');
  const [protectedResult, setProtectedResult] = useState('');
  return (
    <div>
      <span>{auth.user?.displayName ?? 'anonymous'}</span>
      <span>{auth.tokens?.accessToken ?? 'no-token'}</span>
      <button type="button" onClick={auth.logout}>
        로그아웃
      </button>
      <button
        type="button"
        onClick={() => {
          void auth.client
            .get('/protected')
            .then(() => setProtectedResult('protected-success'))
            .catch(() => setProtectedResult('protected-error'));
        }}
      >
        보호 API 호출
      </button>
      <button
        type="button"
        onClick={() => {
          void auth.login('player@example.test', 'password-123').catch(() => {
            setLoginError('login-storage-failed');
          });
        }}
      >
        테스트 로그인
      </button>
      <span>{loginError}</span>
      <button
        type="button"
        onClick={() => {
          void auth
            .register('Native Player', 'player@example.test')
            .then((pending) => setRegistrationEmail(pending.email));
        }}
      >
        테스트 가입
      </button>
      <button
        type="button"
        onClick={() =>
          void auth
            .verifyEmail('verification-token', 'owner-password-123', 'owner-password-123')
            .catch((error: unknown) => {
              setLoginError(
                error instanceof RegistrationStorageError ? error.message : 'registration-failed',
              );
            })
        }
      >
        이메일 인증
      </button>
      <button
        type="button"
        onClick={() => {
          void auth
            .requestPasswordReset('player@example.test')
            .then(() => setRecoveryResult('reset-requested'));
        }}
      >
        재설정 요청
      </button>
      <button
        type="button"
        onClick={() => {
          void auth
            .resetPassword('reset-token', 'replacement-password', 'replacement-password')
            .then(() => setRecoveryResult('password-reset'));
        }}
      >
        재설정 완료
      </button>
      <button
        type="button"
        onClick={() => {
          void auth
            .requestAccountDeletionChallenge()
            .then(() => setRecoveryResult('delete-challenge-requested'));
        }}
      >
        탈퇴 확인 요청
      </button>
      <button
        type="button"
        onClick={() => {
          void auth
            .deleteAccount('player@example.test', { currentPassword: 'password-123' })
            .then((result) =>
              setAccountDeletionResult(result.localCacheCleared ? 'cleared' : 'retained'),
            );
        }}
      >
        계정 삭제
      </button>
      <span>{registrationEmail}</span>
      <span>{accountDeletionResult}</span>
      <span>{recoveryResult}</span>
      <span>{protectedResult}</span>
    </div>
  );
}

beforeEach(() => {
  secureStorage.values.clear();
  secureStorage.getItem
    .mockReset()
    .mockImplementation(async (key: string) => secureStorage.values.get(key) ?? null);
  secureStorage.setItem.mockReset().mockImplementation(async (key: string, value: string) => {
    secureStorage.values.set(key, value);
  });
  secureStorage.removeItem.mockReset().mockImplementation(async (key: string) => {
    secureStorage.values.delete(key);
  });
  remoteCache.deleteRemoteCache.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: legacyStorage,
  });
  window.localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 })),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('AuthProvider native storage', () => {
  it('exchanges the trusted portfolio identity before exposing the SSO session', async () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    const ssoUser = { ...user, displayName: 'Portfolio Owner' };
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href;
      if (url.endsWith('/auth/sso')) {
        return new Response(JSON.stringify({ ...tokens, user: ssoUser }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('Portfolio Owner')).toBeInTheDocument();
    expect(screen.getByText(tokens.accessToken)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/auth\/sso$/),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(JSON.parse(secureStorage.values.get('fmr.auth.session.v1') ?? '')).toEqual({
      tokens,
      user: ssoUser,
    });
  });

  it('shares one SSO exchange across StrictMode provider remounts', async () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    const ssoUser = { ...user, displayName: 'Strict Portfolio Owner', hasPassword: false };
    const exchangeResponse = deferred<Response>();
    const fetchMock = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (!url.endsWith('/auth/sso')) {
        return Promise.reject(new Error(`Unexpected request: ${url}`));
      }
      return exchangeResponse.promise;
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <StrictMode>
        <AuthProvider>
          <AuthProbe />
        </AuthProvider>
      </StrictMode>,
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    exchangeResponse.resolve(
      new Response(JSON.stringify({ ...tokens, user: ssoUser }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    expect(await screen.findByText('Strict Portfolio Owner')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(secureStorage.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(secureStorage.values.get('fmr.auth.session.v1') ?? '')).toEqual({
      tokens,
      user: ssoUser,
    });
  });

  it('reuses an atomic SSO session after users/me confirms the current edge identity', async () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    const ssoUser = { ...user, displayName: 'Current Portfolio Owner', hasPassword: false };
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href;
      expect(url).toMatch(/\/users\/me$/);
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer native-access');
      return new Response(JSON.stringify(ssoUser), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('Current Portfolio Owner')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls.some(([input]) => requestUrl(input).endsWith('/auth/sso'))).toBe(
      false,
    );
    expect(JSON.parse(secureStorage.values.get('fmr.auth.session.v1') ?? '')).toEqual({
      tokens,
      user: ssoUser,
    });
  });

  it('rotates an expired SSO access token and reuses the existing application session', async () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
    const refreshedTokens = {
      ...tokens,
      accessToken: 'refreshed-access',
      refreshToken: 'refreshed-refresh',
    };
    let usersMeAttempts = 0;
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href;
      if (url.endsWith('/users/me')) {
        usersMeAttempts += 1;
        const expectedAccess = usersMeAttempts === 1 ? 'native-access' : 'refreshed-access';
        expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${expectedAccess}`);
        if (usersMeAttempts === 1) {
          return new Response(JSON.stringify({ detail: 'expired' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ ...user, hasPassword: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/auth/refresh')) {
        expect(init?.body).toBe(JSON.stringify({ refreshToken: 'native-refresh' }));
        return new Response(JSON.stringify(refreshedTokens), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText(user.displayName)).toBeInTheDocument();
    expect(screen.getByText('refreshed-access')).toBeInTheDocument();
    expect(usersMeAttempts).toBe(2);
    expect(fetchMock.mock.calls.some(([input]) => requestUrl(input).endsWith('/auth/sso'))).toBe(
      false,
    );
    expect(JSON.parse(secureStorage.values.get('fmr.auth.session.v1') ?? '')).toEqual({
      tokens: refreshedTokens,
      user: { ...user, hasPassword: false },
    });
  });

  it('exchanges a new SSO identity only after the stored session is authoritatively rejected', async () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
    const switchedUser = {
      ...user,
      id: 'user-2',
      email: 'switched@example.test',
      displayName: 'Switched Portfolio Owner',
      hasPassword: false,
    };
    const switchedTokens = {
      ...tokens,
      accessToken: 'switched-access',
      refreshToken: 'switched-refresh',
    };
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href;
      if (url.endsWith('/users/me') || url.endsWith('/auth/refresh')) {
        return new Response(JSON.stringify({ detail: 'identity mismatch' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/auth/sso')) {
        return new Response(JSON.stringify({ ...switchedTokens, user: switchedUser }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('Switched Portfolio Owner')).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([input]) => requestUrl(input))).toEqual([
      expect.stringMatching(/\/users\/me$/),
      expect.stringMatching(/\/auth\/refresh$/),
      expect.stringMatching(/\/auth\/sso$/),
    ]);
    expect(JSON.parse(secureStorage.values.get('fmr.auth.session.v1') ?? '')).toEqual({
      tokens: switchedTokens,
      user: switchedUser,
    });
  });

  it('rebootstraps from the current edge identity after an ordinary API refresh is rejected', async () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    const currentUser = { ...user, displayName: 'Original Portfolio Owner', hasPassword: false };
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user: currentUser }));
    const switchedUser = {
      ...user,
      id: 'user-2',
      email: 'switched@example.test',
      displayName: 'Rebootstrapped Portfolio Owner',
      hasPassword: false,
    };
    const switchedTokens = {
      ...tokens,
      accessToken: 'rebootstrapped-access',
      refreshToken: 'rebootstrapped-refresh',
    };
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = requestUrl(input);
      if (url.endsWith('/users/me')) {
        return new Response(JSON.stringify(currentUser), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/protected') || url.endsWith('/auth/refresh')) {
        return new Response(JSON.stringify({ detail: 'identity changed' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/auth/sso')) {
        return new Response(JSON.stringify({ ...switchedTokens, user: switchedUser }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('Original Portfolio Owner')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '보호 API 호출' }));

    expect(await screen.findByText('Rebootstrapped Portfolio Owner')).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([input]) => requestUrl(input))).toEqual([
      expect.stringMatching(/\/users\/me$/),
      expect.stringMatching(/\/protected$/),
      expect.stringMatching(/\/auth\/refresh$/),
      expect.stringMatching(/\/auth\/sso$/),
    ]);
    expect(screen.queryByText('anonymous')).not.toBeInTheDocument();
    expect(JSON.parse(secureStorage.values.get('fmr.auth.session.v1') ?? '')).toEqual({
      tokens: switchedTokens,
      user: switchedUser,
    });
  });

  it('preserves the current SSO session when an ordinary API refresh fails transiently', async () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    const ssoUser = { ...user, displayName: 'Resilient Portfolio Owner', hasPassword: false };
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user: ssoUser }));
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = requestUrl(input);
      if (url.endsWith('/users/me')) {
        return new Response(JSON.stringify(ssoUser), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/protected')) {
        return new Response(JSON.stringify({ detail: 'expired access' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/auth/refresh')) {
        return new Response(JSON.stringify({ detail: 'temporarily unavailable' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('Resilient Portfolio Owner')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '보호 API 호출' }));

    expect(await screen.findByText('protected-error')).toBeInTheDocument();
    expect(screen.getByText('Resilient Portfolio Owner')).toBeInTheDocument();
    expect(screen.getByText(tokens.accessToken)).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => requestUrl(input).endsWith('/auth/sso'))).toBe(
      false,
    );
    expect(JSON.parse(secureStorage.values.get('fmr.auth.session.v1') ?? '')).toEqual({
      tokens,
      user: ssoUser,
    });
  });

  it('blocks the app on a transient SSO verification failure and retries without exchanging', async () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let usersMeAttempts = 0;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href;
      if (!url.endsWith('/users/me')) throw new Error(`Unexpected request: ${url}`);
      usersMeAttempts += 1;
      if (usersMeAttempts === 1) {
        return new Response(JSON.stringify({ detail: 'temporarily unavailable' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ...user, hasPassword: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(
      await screen.findByRole('heading', { name: '중앙 세션을 확인하지 못했습니다' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('일시적으로 응답하지 않습니다');
    expect(screen.queryByText('anonymous')).not.toBeInTheDocument();
    expect(secureStorage.values.has('fmr.auth.session.v1')).toBe(true);
    expect(fetchMock.mock.calls.some(([input]) => requestUrl(input).endsWith('/auth/sso'))).toBe(
      false,
    );

    fireEvent.click(screen.getByRole('button', { name: '중앙 세션 다시 확인' }));

    expect(await screen.findByText(user.displayName)).toBeInTheDocument();
    expect(usersMeAttempts).toBe(2);
    expect(fetchMock.mock.calls.some(([input]) => requestUrl(input).endsWith('/auth/sso'))).toBe(
      false,
    );
  });

  it('keeps a network verification failure fail-closed until the user retries', async () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('network unavailable'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ...user, hasPassword: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('네트워크 상태를 확인');
    expect(screen.queryByText('anonymous')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '중앙 세션 다시 확인' }));
    expect(await screen.findByText(user.displayName)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('removes a stale SSO session before showing an exchange conflict and can retry safely', async () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let exchangeAttempts = 0;
    const replacementUser = { ...user, displayName: 'Replacement Owner', hasPassword: false };
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href;
      if (url.endsWith('/users/me') || url.endsWith('/auth/refresh')) {
        return new Response(JSON.stringify({ detail: 'identity mismatch' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/auth/sso')) {
        exchangeAttempts += 1;
        if (exchangeAttempts === 1) {
          return new Response(JSON.stringify({ detail: 'identity conflict' }), {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ ...tokens, user: replacementUser }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('계정 정보가 충돌합니다');
    expect(screen.queryByText('anonymous')).not.toBeInTheDocument();
    expect(secureStorage.values.has('fmr.auth.session.v1')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '중앙 세션 다시 확인' }));

    expect(await screen.findByText('Replacement Owner')).toBeInTheDocument();
    expect(exchangeAttempts).toBe(2);
    expect(JSON.parse(secureStorage.values.get('fmr.auth.session.v1') ?? '')).toEqual({
      tokens,
      user: replacementUser,
    });
  });

  it('waits for the application refresh-session revoke before navigating to central logout', async () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    const ssoUser = { ...user, displayName: 'Logging Out Owner', hasPassword: false };
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user: ssoUser }));
    const revokeResponse = deferred<Response>();
    const navigateToCentralLogout = vi.fn<(url: string) => void>();
    const fetchMock = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/users/me')) {
        return Promise.resolve(
          new Response(JSON.stringify(ssoUser), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.endsWith('/auth/logout')) return revokeResponse.promise;
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider navigateToCentralLogout={navigateToCentralLogout}>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('Logging Out Owner')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '로그아웃' }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) => requestUrl(input).endsWith('/auth/logout')),
      ).toBe(true);
    });
    expect(navigateToCentralLogout).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('로그인 상태를 불러오는 중');

    const logoutCall = fetchMock.mock.calls.find(([input]) =>
      requestUrl(input).endsWith('/auth/logout'),
    );
    expect(logoutCall?.[1]?.body).toBe(JSON.stringify({ refreshToken: tokens.refreshToken }));
    expect(logoutCall?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(logoutCall?.[1]?.signal?.aborted).toBe(false);

    revokeResponse.resolve(new Response(null, { status: 204 }));

    await waitFor(() => {
      expect(navigateToCentralLogout).toHaveBeenCalledWith(
        `/sso/logout?rd=${encodeURIComponent(`${window.location.origin}/feelmyrythm/`)}`,
      );
    });
    expect(secureStorage.values.has('fmr.auth.session.v1')).toBe(false);
  });

  it('uses the bounded abort condition when an SSO application logout does not settle', async () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    const ssoUser = { ...user, displayName: 'Timeout Logout Owner', hasPassword: false };
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user: ssoUser }));
    const navigateToCentralLogout = vi.fn<(url: string) => void>();
    const logoutRequest: { signal: AbortSignal | null } = { signal: null };
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      const url = requestUrl(input);
      if (url.endsWith('/users/me')) {
        return Promise.resolve(
          new Response(JSON.stringify(ssoUser), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.endsWith('/auth/logout')) {
        logoutRequest.signal = init?.signal ?? null;
        return new Promise<Response>((_resolve, reject) => {
          logoutRequest.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('The logout request was aborted.', 'AbortError')),
            { once: true },
          );
        });
      }
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider navigateToCentralLogout={navigateToCentralLogout}>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('Timeout Logout Owner')).toBeInTheDocument();
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: '로그아웃' }));
    expect(navigateToCentralLogout).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(3_000);

    expect(logoutRequest.signal?.aborted).toBe(true);
    expect(navigateToCentralLogout).toHaveBeenCalledWith(
      `/sso/logout?rd=${encodeURIComponent(`${window.location.origin}/feelmyrythm/`)}`,
    );
  });

  it('opens a current session without decrypting obsolete values', async () => {
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
    secureStorage.getItem.mockImplementation(async (key) => {
      if (key === 'fmr.auth.tokens.v1' || key === 'fmr.auth.user.v1')
        throw new Error('bad old entry');
      return secureStorage.values.get(key) ?? null;
    });
    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    expect(await screen.findByText(user.displayName)).toBeVisible();
    expect(secureStorage.getItem).not.toHaveBeenCalledWith('fmr.auth.tokens.v1');
    expect(secureStorage.getItem).not.toHaveBeenCalledWith('fmr.auth.user.v1');
    expect(secureStorage.removeItem).not.toHaveBeenCalledWith('fmr.auth.session.v1');
  });

  it.each(['WebView', 'secure store'])(
    'preserves a valid session through a temporary %s read error',
    async (storage) => {
      const session = JSON.stringify({ tokens, user });
      secureStorage.values.set('fmr.auth.session.v1', session);
      if (storage === 'WebView') {
        Object.defineProperty(window, 'localStorage', {
          configurable: true,
          get() {
            throw new DOMException('locked', 'SecurityError');
          },
        });
      } else {
        let failOnce = true;
        secureStorage.getItem.mockImplementation(async (key) => {
          if (key === 'fmr.auth.session.v1' && failOnce) {
            failOnce = false;
            throw new Error('secure storage temporarily unavailable');
          }
          return secureStorage.values.get(key) ?? null;
        });
      }
      render(
        <AuthProvider>
          <AuthProbe />
        </AuthProvider>,
      );
      const retry = await screen.findByRole('button', { name: '로그인 상태 다시 확인' });
      expect(screen.queryByText(user.displayName)).toBeNull();
      expect(secureStorage.values.get('fmr.auth.session.v1')).toBe(session);
      expect(secureStorage.removeItem).not.toHaveBeenCalled();
      Object.defineProperty(window, 'localStorage', { configurable: true, value: legacyStorage });
      fireEvent.click(retry);
      expect(await screen.findByText(user.displayName)).toBeVisible();
    },
  );

  it.each(['{bad', '{"tokens":{},"user":{}}', 'invalid-native-value'])(
    'does not revive a retired account from a malformed current session %s',
    async (raw) => {
      if (raw === 'invalid-native-value') {
        secureStorage.getItem.mockImplementation(async (key) => {
          if (secureStorage.values.get(key) === raw)
            throw Object.assign(new Error('invalid encoding'), {
              code: 'FMR_INVALID_SECURE_VALUE',
            });
          return secureStorage.values.get(key) ?? null;
        });
      }
      secureStorage.values.set('fmr.auth.session.v1', raw);
      secureStorage.values.set('fmr.auth.tokens.v1', JSON.stringify(tokens));
      secureStorage.values.set('fmr.auth.user.v1', JSON.stringify(user));
      render(
        <AuthProvider>
          <AuthProbe />
        </AuthProvider>,
      );
      expect(await screen.findByText(/저장된 로그인 정보가 손상/)).toBeVisible();
      expect(screen.getByText('anonymous')).toBeVisible();
      expect(screen.queryByText(user.displayName)).toBeNull();
      expect(secureStorage.values.has('fmr.auth.session.v1')).toBe(false);
      expect(secureStorage.values.has('fmr.auth.tokens.v1')).toBe(false);
      expect(secureStorage.values.has('fmr.auth.user.v1')).toBe(false);
      expect(remoteCache.deleteRemoteCache).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('migrates a complete legacy pair into one atomic envelope and removes it on logout', async () => {
    secureStorage.values.set('fmr.auth.tokens.v1', JSON.stringify(tokens));
    secureStorage.values.set('fmr.auth.user.v1', JSON.stringify(user));
    window.localStorage.setItem('fmr.auth.tokens.v1', 'legacy-token');
    window.localStorage.setItem('fmr.auth.user.v1', 'legacy-user');
    window.localStorage.setItem('fmr-auth', 'legacy-zustand-session');

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(screen.getByRole('status')).toHaveTextContent('로그인 상태를 불러오는 중');
    expect(await screen.findByText(user.displayName)).toBeInTheDocument();
    expect(screen.getByText(tokens.accessToken)).toBeInTheDocument();
    expect(window.localStorage.getItem('fmr.auth.tokens.v1')).toBeNull();
    expect(window.localStorage.getItem('fmr.auth.user.v1')).toBeNull();
    expect(window.localStorage.getItem('fmr-auth')).toBeNull();
    expect(JSON.parse(secureStorage.values.get('fmr.auth.session.v1') ?? '')).toEqual({
      tokens,
      user,
    });

    fireEvent.click(screen.getByRole('button', { name: '로그아웃' }));

    await waitFor(() => {
      expect(secureStorage.removeItem).toHaveBeenCalledWith('fmr.auth.session.v1');
    });
    expect(screen.getByText('anonymous')).toBeInTheDocument();
    expect(screen.getByText('no-token')).toBeInTheDocument();
  });

  it('recovers a legacy tokens-only session through users/me and stores an atomic envelope', async () => {
    secureStorage.values.set('fmr.auth.tokens.v1', JSON.stringify(tokens));
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href;
      if (url.endsWith('/users/me')) {
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer native-access');
        return new Response(JSON.stringify(user), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText(user.displayName)).toBeInTheDocument();
    expect(JSON.parse(secureStorage.values.get('fmr.auth.session.v1') ?? '')).toEqual({
      tokens,
      user,
    });
    expect(secureStorage.values.has('fmr.auth.tokens.v1')).toBe(false);
  });

  it('keeps an offline device through a server failure and clears its downloads only on confirmed rejection', async () => {
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 503 }))
      .mockResolvedValueOnce(new Response('{}', { status: 401 }))
      .mockResolvedValueOnce(new Response('{}', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    expect(await screen.findByText(user.displayName)).toBeVisible();
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(remoteCache.deleteRemoteCache).not.toHaveBeenCalled();
    expect(screen.getByText(user.displayName)).toBeVisible();
    fireEvent(window, new Event('online'));
    expect(await screen.findByText('anonymous')).toBeVisible();
    expect(fetchMock.mock.calls.map(([url]) => requestUrl(url).split('/api/').at(-1))).toEqual([
      'users/me',
      'users/me',
      'auth/refresh',
    ]);
    expect(remoteCache.deleteRemoteCache).toHaveBeenCalledExactlyOnceWith({ userId: user.id });
    await waitFor(() => expect(secureStorage.values.has('fmr.auth.session.v1')).toBe(false));
  });

  it('refreshes an old atomic user envelope that predates hasPassword', async () => {
    const oldUser = {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
    };
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user: oldUser }));
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href;
      if (url.endsWith('/users/me')) {
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer native-access');
        return new Response(JSON.stringify(user), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText(user.displayName)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(secureStorage.values.get('fmr.auth.session.v1') ?? '')).toEqual({
      tokens,
      user,
    });
  });

  it('clears a legacy tokens-only session when users/me and refresh both reject it', async () => {
    secureStorage.values.set('fmr.auth.tokens.v1', JSON.stringify(tokens));
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ detail: 'expired' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('anonymous')).toBeInTheDocument();
    expect(screen.getByText('no-token')).toBeInTheDocument();
    expect(secureStorage.values.has('fmr.auth.tokens.v1')).toBe(false);
    expect(secureStorage.values.has('fmr.auth.session.v1')).toBe(false);
  });

  it.each(['recovers', 'fails twice', 'logout', 'switches account'])(
    'binds refreshed credentials to the current native session when storage %s',
    async (outcome) => {
      const key = 'fmr.auth.session.v1';
      const saved = JSON.stringify({ tokens, user });
      const fresh = { ...tokens, accessToken: 'rotated-access', refreshToken: 'rotated-refresh' };
      const replacement = {
        ...tokens,
        accessToken: 'alternate-access',
        refreshToken: 'alternate-refresh',
      };
      const different = { ...user, id: 'other', displayName: '다른 단원' };
      secureStorage.values.set(key, saved);
      const server = vi.fn<typeof fetch>(async (input, init) => {
        const url = requestUrl(input);
        if (url.endsWith('/protected'))
          return Response.json(
            {},
            {
              status:
                new Headers(init?.headers).get('Authorization') === 'Bearer rotated-access'
                  ? 200
                  : 401,
            },
          );
        if (url.endsWith('/auth/refresh')) return Response.json(fresh);
        if (url.endsWith('/auth/logout')) return Response.json({});
        if (url.endsWith('/auth/login')) return Response.json({ ...replacement, user: different });
        throw new Error('unexpected endpoint');
      });
      vi.stubGlobal('fetch', server);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const second = deferred<void>();
      secureStorage.setItem.mockRejectedValueOnce(new Error('temporary write failure'));
      if (outcome === 'fails twice')
        secureStorage.setItem.mockRejectedValueOnce(new Error('still unavailable'));
      if (outcome === 'logout' || outcome === 'switches account') {
        secureStorage.setItem.mockImplementationOnce(async (id, data) => {
          await second.promise;
          secureStorage.values.set(id, data);
        });
      }
      render(
        <AuthProvider>
          <AuthProbe />
        </AuthProvider>,
      );
      await screen.findByText(user.displayName);
      fireEvent.click(screen.getByRole('button', { name: '보호 API 호출' }));
      expect(await screen.findByText('protected-success')).toBeVisible();
      await waitFor(() => expect(secureStorage.setItem).toHaveBeenCalledTimes(2));
      const warning = /갱신된 로그인을 기기에 저장하지 못했습니다/;
      if (outcome === 'fails twice') {
        expect(await screen.findByText(warning)).toBeVisible();
        expect(secureStorage.values.get(key)).toBe(saved);
        expect(screen.getByText(fresh.accessToken)).toBeVisible();
        return;
      }
      if (outcome === 'logout') {
        fireEvent.click(screen.getByRole('button', { name: '로그아웃' }));
        second.resolve();
        await screen.findByText('anonymous');
        expect(secureStorage.values.has(key)).toBe(false);
      } else if (outcome === 'switches account') {
        fireEvent.click(screen.getByRole('button', { name: '테스트 로그인' }));
        await waitFor(() =>
          expect(
            server.mock.calls.some(([input]) => requestUrl(input).endsWith('/auth/login')),
          ).toBe(true),
        );
        second.resolve();
        expect(await screen.findByText(different.displayName)).toBeVisible();
        expect(secureStorage.values.get(key)).toBe(
          JSON.stringify({ tokens: replacement, user: different }),
        );
      } else {
        expect(secureStorage.values.get(key)).toBe(JSON.stringify({ tokens: fresh, user }));
        expect(screen.getByText(fresh.accessToken)).toBeVisible();
      }
      expect(screen.queryByText(warning)).toBeNull();
    },
  );

  it('does not expose a logged-in in-memory session when atomic persistence fails', async () => {
    const payload = { ...tokens, user };
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    secureStorage.setItem.mockRejectedValueOnce(new Error('secure storage unavailable'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    await screen.findByText('anonymous');
    fireEvent.click(screen.getByRole('button', { name: '테스트 로그인' }));

    expect(await screen.findByText('login-storage-failed')).toBeInTheDocument();
    expect(screen.getByText('anonymous')).toBeInTheDocument();
    expect(screen.getByText('no-token')).toBeInTheDocument();
  });

  it.each([false, true])(
    'distinguishes a successful verification from failed local storage (old account: %s)',
    async (previous) => {
      const session = 'fmr.auth.session.v1';
      const oldUser = { ...user, id: 'different', displayName: '기존 단원' };
      const old = JSON.stringify({ tokens: { ...tokens, accessToken: 'previous' }, user: oldUser });
      if (previous) secureStorage.values.set(session, old);
      const retryTokens = { ...tokens, accessToken: 'login-after-verification' };
      const server = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ ...tokens, user }))
        .mockResolvedValueOnce(Response.json({ ...retryTokens, user }));
      vi.stubGlobal('fetch', server);
      secureStorage.setItem.mockRejectedValueOnce(new Error('secure storage unavailable'));
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      render(
        <AuthProvider>
          <AuthProbe />
        </AuthProvider>,
      );
      await screen.findByText(previous ? oldUser.displayName : 'anonymous');
      fireEvent.click(screen.getByRole('button', { name: '이메일 인증' }));
      expect(await screen.findByText(/가입은 완료됐지만/)).toHaveTextContent(
        '새 비밀번호로 로그인',
      );
      expect(screen.queryByText('registration-failed')).toBeNull();
      expect(screen.queryByText(user.displayName)).toBeNull();
      expect(screen.getByText(previous ? oldUser.displayName : 'anonymous')).toBeVisible();
      expect(secureStorage.values.get(session)).toBe(previous ? old : undefined);
      expect(secureStorage.setItem).toHaveBeenCalledWith(session, JSON.stringify({ tokens, user }));
      fireEvent.click(screen.getByRole('button', { name: '테스트 로그인' }));
      expect(await screen.findByText(retryTokens.accessToken)).toBeVisible();
      expect(server.mock.calls.map(([input]) => requestUrl(input).split('/api/').at(-1))).toEqual([
        'auth/verify-email',
        'auth/login',
      ]);
      expect(secureStorage.values.get(session)).toBe(JSON.stringify({ tokens: retryTokens, user }));
    },
  );

  it('does not persist a registration session before verification succeeds', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href;
      if (url.endsWith('/auth/register')) {
        return new Response(
          JSON.stringify({
            email: 'player@example.test',
            expiresIn: 1800,
            message: 'Check your email.',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/auth/verify-email')) {
        return new Response(JSON.stringify({ ...tokens, user }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    await screen.findByText('anonymous');
    fireEvent.click(screen.getByRole('button', { name: '테스트 가입' }));

    expect(await screen.findByText('player@example.test')).toBeInTheDocument();
    expect(screen.getByText('anonymous')).toBeInTheDocument();
    expect(screen.getByText('no-token')).toBeInTheDocument();
    expect(secureStorage.values.has('fmr.auth.session.v1')).toBe(false);
    const registrationCall = fetchMock.mock.calls.find(([input]) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href;
      return url.endsWith('/auth/register');
    });
    expect(registrationCall?.[1]?.body).toBe(
      JSON.stringify({ displayName: 'Native Player', email: 'player@example.test' }),
    );

    fireEvent.click(screen.getByRole('button', { name: '이메일 인증' }));
    expect(await screen.findByText(user.displayName)).toBeInTheDocument();
    const verificationCall = fetchMock.mock.calls.find(([input]) => {
      const url =
        typeof input === 'string' ? input : input instanceof Request ? input.url : input.href;
      return url.endsWith('/auth/verify-email');
    });
    expect(verificationCall?.[1]?.body).toBe(
      JSON.stringify({
        token: 'verification-token',
        password: 'owner-password-123',
        passwordConfirmation: 'owner-password-123',
      }),
    );
    expect(JSON.parse(secureStorage.values.get('fmr.auth.session.v1') ?? '')).toEqual({
      tokens,
      user,
    });
  });

  it('uses the recovery and account-deletion challenge API contracts', async () => {
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(JSON.stringify({ message: 'accepted' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    expect(await screen.findByText(user.displayName)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '재설정 요청' }));
    expect(await screen.findByText('reset-requested')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/auth\/request-password-reset$/),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ email: 'player@example.test' }),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: '재설정 완료' }));
    expect(await screen.findByText('password-reset')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/auth\/reset-password$/),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          token: 'reset-token',
          password: 'replacement-password',
          passwordConfirmation: 'replacement-password',
        }),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: '탈퇴 확인 요청' }));
    expect(await screen.findByText('delete-challenge-requested')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/users\/me\/delete-challenge$/),
      expect.objectContaining({ method: 'POST' }),
    );
    const lastCall = fetchMock.mock.calls.at(-1);
    expect(new Headers(lastCall?.[1]?.headers).get('Authorization')).toBe('Bearer native-access');
  });

  it('deletes the server account, its scoped remote cache, and secure session together', async () => {
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText(user.displayName)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '계정 삭제' }));

    expect(await screen.findByText('cleared')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/users\/me$/),
      expect.objectContaining({
        method: 'DELETE',
        body: JSON.stringify({
          email: user.email,
          currentPassword: 'password-123',
        }),
      }),
    );
    expect(remoteCache.deleteRemoteCache).toHaveBeenCalledWith({ userId: user.id });
    expect(secureStorage.values.has('fmr.auth.session.v1')).toBe(false);
    expect(screen.getByText('anonymous')).toBeInTheDocument();
    expect(screen.getByText('no-token')).toBeInTheDocument();
  });

  it('still clears credentials and reports manual cleanup when remote cache removal fails', async () => {
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
    remoteCache.deleteRemoteCache.mockRejectedValueOnce(new Error('IndexedDB unavailable'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText(user.displayName)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '계정 삭제' }));

    expect(await screen.findByText('retained')).toBeInTheDocument();
    expect(screen.getByText('anonymous')).toBeInTheDocument();
    expect(screen.getByText('no-token')).toBeInTheDocument();
    expect(secureStorage.values.has('fmr.auth.session.v1')).toBe(false);
  });

  it('ends the in-memory session when secure storage removal fails after server deletion', async () => {
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText(user.displayName)).toBeInTheDocument();
    secureStorage.removeItem.mockRejectedValueOnce(new Error('Keychain unavailable'));
    fireEvent.click(screen.getByRole('button', { name: '계정 삭제' }));

    expect(await screen.findByText('retained')).toBeInTheDocument();
    expect(screen.getByText('anonymous')).toBeInTheDocument();
    expect(screen.getByText('no-token')).toBeInTheDocument();
  });

  it('locks a failed logout and clears residual device credentials before a restart can restore them', async () => {
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const first = render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    await screen.findByText(user.displayName);
    secureStorage.removeItem.mockImplementationOnce(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: '로그아웃' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('로그인 정보를 지우지 못했습니다');
    expect(screen.queryByText(user.displayName)).toBeNull();
    expect(secureStorage.values.has('fmr.auth.session.v1')).toBe(true);
    first.unmount();
    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    expect(await screen.findByText('anonymous')).toBeVisible();
    expect(secureStorage.values.has('fmr.auth.session.v1')).toBe(false);
    expect(screen.queryByText(user.displayName)).toBeNull();
  });

  it('clears residual device data before restoring an identity when both logout paths failed', async () => {
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
    const revoke = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline'));
    vi.stubGlobal('fetch', revoke);
    const first = render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    await screen.findByText(user.displayName);
    secureStorage.removeItem.mockRejectedValueOnce(new Error('device locked'));
    fireEvent.click(screen.getByRole('button', { name: '로그아웃' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('로그인 정보를 지우지 못했습니다');
    expect(screen.queryByText(user.displayName)).toBeNull();
    expect(secureStorage.values.has('fmr.auth.session.v1')).toBe(true);
    expect(secureStorage.values.get('fmr.auth.logout-pending.v1')).toBe('1');
    expect(revoke).toHaveBeenCalledOnce();
    first.unmount();
    // Recover even if the web view was recreated without its local storage.
    window.localStorage.clear();
    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    expect(await screen.findByText('anonymous')).toBeVisible();
    expect(screen.queryByText(user.displayName)).toBeNull();
    expect(secureStorage.values.has('fmr.auth.session.v1')).toBe(false);
    expect(secureStorage.values.has('fmr.auth.logout-pending.v1')).toBe(false);
    expect(revoke).toHaveBeenCalledOnce();
  });

  it('distinguishes offline revocation from device logout', async () => {
    secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    await screen.findByText(user.displayName);
    fireEvent.click(screen.getByRole('button', { name: '로그아웃' }));
    expect(await screen.findByText(/서버 세션 해제 여부/)).toBeVisible();
    expect(secureStorage.values.has('fmr.auth.session.v1')).toBe(false);
  });

  it.each(['deleted', 'cancelled'] as const)(
    'resolves a lost deletion response (%s) on restart without repeating DELETE',
    async (state) => {
      secureStorage.values.set('fmr.auth.session.v1', JSON.stringify({ tokens, user }));
      secureStorage.values.set(
        'fmr.auth.deletion-pending.v1',
        JSON.stringify({ userId: user.id, reviewId: 'a'.repeat(64) }),
      );
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(JSON.stringify({ state })));
      vi.stubGlobal('fetch', fetchMock);
      render(
        <AuthProvider>
          <AuthProbe />
        </AuthProvider>,
      );
      await screen.findByText(state === 'deleted' ? 'anonymous' : user.displayName);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');
      expect(secureStorage.values.has('fmr.auth.session.v1')).toBe(state === 'cancelled');
      expect(secureStorage.values.has('fmr.auth.deletion-pending.v1')).toBe(false);
      expect(remoteCache.deleteRemoteCache).toHaveBeenCalledTimes(state === 'deleted' ? 1 : 0);
    },
  );
});
