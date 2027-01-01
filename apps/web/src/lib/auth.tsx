import { forgetRoom } from './recentRoom';
import { discardInterruptedSettings, suspendSettings } from './settingsRecovery';
import { nativeBridge, platformStorage } from '@feelmyrythm/mobile';
import type { components } from '@feelmyrythm/protocol';
import { Button } from '@feelmyrythm/ui';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ApiClient, ApiError, type TokenPair } from './api';
import { localDb } from './localDb';
import {
  MobileLoginRequired,
  mobileLoginMessage,
  signInOnDevice,
  verifyDeviceUser,
} from './mobileSso';
import { IS_MOBILE_BUILD } from './paths';
import { isNetworkFailure, ReadTimeoutError, withReadDeadline } from './requestTransport';
import { clearJournalDrafts, discardOtherJournalDrafts } from './practiceJournal';
import { RegistrationStorageError } from './emailActions';
import { forgetInvitation } from './registrationReturn';
import { portfolioSsoEnabled } from './runtimeMode';

import {
  SESSION_KEY,
  TOKEN_KEY,
  USER_KEY,
  WEB_AUTH_KEYS,
  LEGACY_AUTH_KEYS,
  LOGOUT_PENDING,
  PendingCleanupError,
  beginLogout,
  finishLogout,
  removePlatformAuth,
  storeDeletionAttempt,
  forgetDeletionAttempt,
  resolveDeletion,
  recoverPendingActions,
} from './sessionCleanup';
const SSO_LOGOUT_REVOKE_TIMEOUT_MS = 3_000;

export type AuthUser = components['schemas']['UserOut'];
export interface AccountDeletionProof {
  reviewId?: string;
  currentPassword?: string;
  googleIdToken?: string;
  accountDeleteToken?: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  tokens: TokenPair | null;
  client: ApiClient;
  login: (email: string, password: string, signal?: AbortSignal) => Promise<void>;
  register: (
    displayName: string,
    email: string,
    returnId?: string,
  ) => Promise<EmailVerificationPending>;
  previewEmailLink: (
    kind: 'registration' | 'password-reset',
    token: string,
    signal: AbortSignal,
  ) => Promise<EmailLinkPreview>;
  updateDisplayName: (displayName: string) => Promise<void>;
  verifyEmail: (
    token: string,
    password: string,
    passwordConfirmation: string,
    displayName?: string,
    signal?: AbortSignal,
  ) => Promise<void>;
  resendVerification: (email: string, returnId?: string) => Promise<number>;
  requestPasswordReset: (email: string) => Promise<number>;
  resetPassword: (token: string, password: string, passwordConfirmation: string) => Promise<void>;
  loginWithGoogle: (idToken: string, signal?: AbortSignal) => Promise<void>;
  requestAccountDeletionChallenge: () => Promise<void>;
  deleteAccount: (
    email: string,
    proof?: AccountDeletionProof,
  ) => Promise<{ localCacheCleared: boolean; superseded?: boolean }>;
  logout: () => void;
}

type AuthResponse = components['schemas']['TokenPairOut'];
export type EmailVerificationPending = components['schemas']['EmailVerificationPendingOut'] & {
  retryAfterSec: number;
};
export type EmailLinkPreview = components['schemas']['EmailLinkPreview'];

async function requestEmail<T>(client: ApiClient, path: string, body: Record<string, string>) {
  let retryAfterSec = 0;
  const payload = await client.request<T>(
    path,
    { method: 'POST', body: JSON.stringify(body) },
    {
      authenticated: false,
      onHeaders(headers) {
        const seconds = Number(headers.get('Retry-After'));
        if (Number.isSafeInteger(seconds) && seconds > 0) retryAfterSec = seconds;
      },
    },
  );
  return { payload, retryAfterSec };
}

interface StoredAuthSession {
  tokens: TokenPair;
  user: AuthUser;
}

const parseJson = <T,>(value: string | null): T | null => {
  try {
    return value ? (JSON.parse(value) as T) : null;
  } catch {
    return null;
  }
};

const OTHER_TAB_LOGOUT = '다른 탭에서 로그아웃했습니다. 계속하려면 중앙 계정을 다시 확인해 주세요.';
const ROTATION_WARNING =
  '갱신된 로그인을 기기에 저장하지 못했습니다. 앱을 닫으면 다시 로그인해야 할 수 있습니다.';
const AuthContext = createContext<AuthContextValue | null>(null);

function storedSession(tokens: TokenPair, user: AuthUser): string {
  return JSON.stringify({ tokens, user } satisfies StoredAuthSession);
}

function parseStoredSession(value: string | null): StoredAuthSession | null {
  const parsed = parseJson<Partial<StoredAuthSession>>(value);
  return parsed?.tokens && parsed.user ? { tokens: parsed.tokens, user: parsed.user } : null;
}

const CORRUPT_LOGIN_NOTICE = '저장된 로그인 정보가 손상되어 정리했습니다. 다시 로그인해 주세요.';
class SecureReadUnavailable extends Error {}

function confirmedStorageDamage(error: unknown) {
  return (
    platformStorage.secure &&
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'FMR_INVALID_SECURE_VALUE'
  );
}

function validStoredTokens(tokens: TokenPair): boolean {
  return (
    typeof tokens.accessToken === 'string' &&
    Boolean(tokens.accessToken.trim()) &&
    typeof tokens.refreshToken === 'string' &&
    Boolean(tokens.refreshToken.trim())
  );
}

async function readDeviceSession(): Promise<StoredAuthSession | 'damaged' | null> {
  try {
    const raw = await platformStorage.getItem(SESSION_KEY);
    if (raw === null) return null;
    const value = parseStoredSession(raw);
    return value && validStoredTokens(value.tokens) ? value : 'damaged';
  } catch (error) {
    if (confirmedStorageDamage(error)) return 'damaged';
    throw new SecureReadUnavailable();
  }
}

function hasCurrentUserEnvelope(user: AuthUser | null): user is AuthUser {
  return Boolean(user && typeof user.hasPassword === 'boolean');
}

function isAuthoritativeSsoRejection(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 401;
}

function ssoBootstrapErrorMessage(error: unknown): string {
  if (!IS_MOBILE_BUILD && isNetworkFailure(error)) {
    return '설치한 앱도 새로 열거나 새로고침할 때는 인터넷으로 중앙 계정을 확인해야 합니다. 네트워크 상태를 확인한 뒤 ‘중앙 세션 다시 확인’을 눌러 주세요.';
  }
  if (error instanceof SecureReadUnavailable) {
    return '기기의 로그인 정보를 읽지 못했습니다. 기기 잠금을 해제하고 저장소를 확인한 뒤 다시 시도해 주세요.';
  }
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return '중앙 로그인 세션을 확인할 수 없습니다. 중앙 로그인을 확인한 뒤 다시 시도해 주세요.';
    }
    if (error.status === 403) {
      return '현재 중앙 계정에 앱 사용 권한이 없습니다. 계정 상태와 이용 권한을 관리자에게 확인해 주세요.';
    }
    if (error.status === 409) {
      return '중앙 계정과 FeelMyRythm 계정 정보가 충돌합니다. 관리자에게 계정 연결 상태를 확인해 주세요.';
    }
    if (error.status >= 500) {
      return '중앙 로그인 확인 서비스가 일시적으로 응답하지 않습니다. 잠시 후 다시 시도해 주세요.';
    }
  }
  return '중앙 로그인 세션을 확인하지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.';
}

function tokenPairFromResponse(payload: AuthResponse): TokenPair {
  return {
    accessToken: payload.accessToken,
    refreshToken: payload.refreshToken,
    tokenType: payload.tokenType,
    expiresIn: payload.expiresIn,
  };
}

class AuthRuntime {
  unpersistedRotation: { before: TokenPair; after: TokenPair } | null = null;
  private tokens: TokenPair | null = null;
  private user: AuthUser | null = null;
  private storageQueue = Promise.resolve();

  readonly readTokens = (): TokenPair | null => this.tokens;
  readonly readUser = (): AuthUser | null => this.user;

  setTokens(tokens: TokenPair | null): void {
    if (this.unpersistedRotation?.after !== tokens) this.unpersistedRotation = null;
    this.tokens = tokens;
  }

  setUser(user: AuthUser | null): void {
    if (user && user.id !== this.user?.id) discardOtherJournalDrafts(user.id);
    this.user = user;
  }

  enqueueStorage(operation: () => Promise<void>): Promise<void> {
    const pending = this.storageQueue.then(operation, operation);
    this.storageQueue = pending.catch(() => {
      console.error('Authentication storage operation failed');
    });
    return pending;
  }

  waitForStorage(): Promise<void> {
    return this.storageQueue;
  }
}

const authRuntime = new AuthRuntime();

interface AuthBootstrapResult {
  tokens: TokenPair | null;
  user: AuthUser | null;
  notice?: string;
}

interface SharedSsoBootstrap {
  generation: number;
  promise: Promise<AuthBootstrapResult>;
}

class SupersededSsoBootstrapError extends Error {
  constructor() {
    super('The SSO bootstrap was superseded by a newer authentication generation.');
    this.name = 'SupersededSsoBootstrapError';
  }
}

let ssoBootstrapGeneration = 0;
let sharedSsoBootstrap: SharedSsoBootstrap | null = null;
let ssoRebootstrapPending = false;

function assertCurrentSsoBootstrap(generation: number): void {
  if (generation !== ssoBootstrapGeneration) throw new SupersededSsoBootstrapError();
}

function invalidateSsoBootstrap(): void {
  ssoBootstrapGeneration += 1;
  sharedSsoBootstrap = null;
}

async function initializeSsoSession(generation: number): Promise<AuthBootstrapResult> {
  await authRuntime.waitForStorage();
  assertCurrentSsoBootstrap(generation);
  if (IS_MOBILE_BUILD && (!nativeBridge.native || !platformStorage.secure)) {
    throw new MobileLoginRequired(
      '기기의 보안 저장소를 확인할 수 없습니다. 앱 업데이트를 확인해 주세요.',
    );
  }
  const atomicSession =
    IS_MOBILE_BUILD && platformStorage.secure
      ? await readDeviceSession()
      : parseStoredSession(await platformStorage.getItem(SESSION_KEY));
  assertCurrentSsoBootstrap(generation);
  if (atomicSession === 'damaged') {
    authRuntime.setTokens(null);
    authRuntime.setUser(null);
    await authRuntime.enqueueStorage(async () => {
      assertCurrentSsoBootstrap(generation);
      await removePlatformAuth();
    });
    assertCurrentSsoBootstrap(generation);
    throw new MobileLoginRequired(CORRUPT_LOGIN_NOTICE);
  }
  let nextTokens = atomicSession?.tokens ?? null;
  let nextUser = atomicSession?.user ?? null;

  try {
    let exchangeRequired = atomicSession === null;
    if (atomicSession) {
      authRuntime.setTokens(nextTokens);
      const verificationClient = new ApiClient(authRuntime.readTokens, (verifiedTokens) => {
        assertCurrentSsoBootstrap(generation);
        authRuntime.setTokens(verifiedTokens);
        nextTokens = verifiedTokens;
      });
      try {
        nextUser = await verificationClient.get<AuthUser>('/users/me');
        assertCurrentSsoBootstrap(generation);
        if (IS_MOBILE_BUILD) verifyDeviceUser(nextUser, atomicSession.user.id);
        nextTokens = authRuntime.readTokens();
        if (!nextTokens) {
          throw new Error('The verified SSO application session did not retain its tokens.');
        }
      } catch (error: unknown) {
        assertCurrentSsoBootstrap(generation);
        authRuntime.setTokens(null);
        nextTokens = null;
        nextUser = null;
        if (!isAuthoritativeSsoRejection(error)) throw error;
        await authRuntime.enqueueStorage(async () => {
          assertCurrentSsoBootstrap(generation);
          await removePlatformAuth();
        });
        exchangeRequired = true;
      }
    }

    if (exchangeRequired) {
      if (IS_MOBILE_BUILD) throw new MobileLoginRequired();
      const ssoClient = new ApiClient(
        () => null,
        () => undefined,
      );
      const payload = await ssoClient.request<AuthResponse>(
        '/auth/sso',
        { method: 'POST' },
        { authenticated: false, retryAuth: false },
      );
      assertCurrentSsoBootstrap(generation);
      nextTokens = tokenPairFromResponse(payload);
      nextUser = payload.user;
    }

    if (!nextTokens || !nextUser) {
      throw new Error('The SSO bootstrap did not produce an application session.');
    }
    const bootstrapTokens = nextTokens;
    const bootstrapUser = nextUser;
    await authRuntime.enqueueStorage(async () => {
      assertCurrentSsoBootstrap(generation);
      await platformStorage.setItem(SESSION_KEY, storedSession(bootstrapTokens, bootstrapUser));
      await Promise.all(LEGACY_AUTH_KEYS.map((key) => platformStorage.removeItem(key)));
    });
    assertCurrentSsoBootstrap(generation);
    authRuntime.setTokens(bootstrapTokens);
    authRuntime.setUser(bootstrapUser);
    return { tokens: bootstrapTokens, user: bootstrapUser };
  } catch (error: unknown) {
    if (generation === ssoBootstrapGeneration) {
      authRuntime.setTokens(null);
      authRuntime.setUser(null);
    }
    throw error;
  }
}

function acquireSsoBootstrap(): SharedSsoBootstrap {
  if (sharedSsoBootstrap) return sharedSsoBootstrap;

  const generation = ++ssoBootstrapGeneration;
  const promise = initializeSsoSession(generation).finally(() => {
    if (sharedSsoBootstrap?.generation === generation) sharedSsoBootstrap = null;
  });
  sharedSsoBootstrap = { generation, promise };
  return sharedSsoBootstrap;
}

async function initializeLocalSession(active: () => boolean): Promise<AuthBootstrapResult> {
  await authRuntime.waitForStorage();
  let nextTokens: TokenPair | null = null;
  let nextUser: AuthUser | null = null;
  let sessionNeedsUpgrade = false;
  // A present envelope supersedes every legacy account, even if damaged.
  const current = await readDeviceSession();
  let corrupted = current === 'damaged';
  if (current === null) {
    sessionNeedsUpgrade = true;
    try {
      const legacy = await platformStorage.getItem(TOKEN_KEY);
      nextTokens = parseJson<TokenPair>(legacy);
      corrupted = legacy !== null && (!nextTokens || !validStoredTokens(nextTokens));
      if (nextTokens && !corrupted)
        nextUser = parseJson<AuthUser>(await platformStorage.getItem(USER_KEY));
    } catch (error) {
      if (!confirmedStorageDamage(error)) throw error;
      corrupted = true;
    }
  } else if (current !== 'damaged') {
    nextTokens = current.tokens;
    nextUser = current.user;
  }
  if (corrupted) nextTokens = null;
  if (
    nextUser &&
    (typeof nextUser.id !== 'string' ||
      !nextUser.id ||
      typeof nextUser.email !== 'string' ||
      typeof nextUser.displayName !== 'string')
  )
    nextUser = null;
  if (!active()) throw new DOMException('Login superseded', 'AbortError');

  if (nextTokens && !hasCurrentUserEnvelope(nextUser)) {
    sessionNeedsUpgrade = true;
    const recoveryClient = new ApiClient(
      () => nextTokens,
      (recoveredTokens) => {
        nextTokens = recoveredTokens;
      },
    );
    try {
      nextUser = await recoveryClient.get<AuthUser>('/users/me');
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) throw error;
      nextTokens = null;
      nextUser = null;
    }
  }

  if (!active()) throw new DOMException('Login superseded', 'AbortError');
  if (!nextTokens) nextUser = null;
  if (nextTokens && nextUser) {
    if (sessionNeedsUpgrade) {
      await platformStorage.setItem(SESSION_KEY, storedSession(nextTokens, nextUser));
    }
    await Promise.all(LEGACY_AUTH_KEYS.map((key) => platformStorage.removeItem(key)));
  } else {
    await removePlatformAuth();
  }

  if (!active()) throw new DOMException('Login superseded', 'AbortError');
  authRuntime.setTokens(nextTokens);
  authRuntime.setUser(nextUser);
  return {
    tokens: nextTokens,
    user: nextUser,
    ...(corrupted ? { notice: CORRUPT_LOGIN_NOTICE } : {}),
  };
}

interface AuthProviderProps {
  children: ReactNode;
  navigateToCentralLogout?: (url: string) => void;
}

function navigateBrowserToCentralLogout(url: string): void {
  window.location.assign(url);
}

export function AuthProvider({
  children,
  navigateToCentralLogout = navigateBrowserToCentralLogout,
}: AuthProviderProps) {
  const [tokens, setTokensState] = useState<TokenPair | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [ready, setReady] = useState(false);
  const [cleanupError, setCleanupError] = useState<string | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const deletionPending = useRef(false);
  const [ssoBootstrapError, setSsoBootstrapError] = useState<string | null>(null);
  const [ssoBootstrapAttempt, setSsoBootstrapAttempt] = useState(0);
  const [devicePrompt, setDevicePrompt] = useState(false);
  const [deviceLoginPending, setDeviceLoginPending] = useState(false);
  const [deviceLogout, setDeviceLogout] = useState<
    'opening' | 'opened' | 'failed' | 'unknown' | null
  >(null);
  // The first unblocked render can restore a matching settings entry. No later
  // navigation, logout, or account switch may reuse it.
  useEffect(() => {
    if (ready && !ssoBootstrapError && !cleanupError) discardInterruptedSettings();
  }, [ready, ssoBootstrapError, cleanupError]);
  useEffect(() => discardInterruptedSettings, []);
  const loginRevision = useRef(0);
  const deviceAttempt = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      if (!deviceAttempt.current) return;
      deviceAttempt.current.abort();
      deviceAttempt.current = null;
      void nativeBridge.cancelCentralLogin().catch(() => undefined);
    },
    [],
  );

  const enqueueStorage = useCallback((operation: () => Promise<void>): Promise<void> => {
    return authRuntime.enqueueStorage(operation);
  }, []);

  useEffect(() => {
    let active = true;
    const ssoEnabled = portfolioSsoEnabled();
    if (platformStorage.secure) {
      try {
        for (const key of WEB_AUTH_KEYS) window.localStorage.removeItem(key);
      } catch (error: unknown) {
        console.error('Legacy web authentication storage could not be cleared', error);
      }
    }

    const startRevision = loginRevision.current;
    const isCurrent = () => active && startRevision === loginRevision.current;
    const bootstrap = (async () => {
      await authRuntime.waitForStorage();
      if (!isCurrent()) throw new DOMException('Login superseded', 'AbortError');
      const notice = await recoverPendingActions(isCurrent);
      if (!isCurrent()) throw new DOMException('Login superseded', 'AbortError');
      if (notice) setSessionNotice(notice);
      return ssoEnabled ? acquireSsoBootstrap().promise : initializeLocalSession(isCurrent);
    })();
    const timeout = window.setTimeout(() => {
      if (!isCurrent()) return;
      active = false;
      if (ssoEnabled) invalidateSsoBootstrap();
      setReady(true);
      setSsoBootstrapError(
        '로그인 확인 시간이 길어지고 있습니다. 연결을 확인한 뒤 다시 시도해 주세요.',
      );
    }, 15_000);
    void bootstrap
      .then(({ tokens: nextTokens, user: nextUser, notice }) => {
        if (!isCurrent()) return;
        if (notice) setSessionNotice(notice);
        setTokensState(nextTokens);
        setUser(nextUser);
      })
      .catch((error: unknown) => {
        if (isCurrent()) {
          if (!ssoEnabled) {
            authRuntime.setTokens(null);
            authRuntime.setUser(null);
          }
          setTokensState(null);
          setUser(null);
          if (error instanceof PendingCleanupError) {
            setCleanupError(error.message);
            return;
          }
          if (error instanceof MobileLoginRequired) {
            setSsoBootstrapError(error.message || null);
            setDevicePrompt(true);
            return;
          }
          setSsoBootstrapError(
            ssoEnabled
              ? ssoBootstrapErrorMessage(error)
              : '저장된 로그인 상태를 확인하지 못했습니다. 연결과 기기 저장 공간을 확인한 뒤 다시 시도해 주세요.',
          );
          console.error('Authentication storage could not be loaded');
        }
      })
      .finally(() => {
        window.clearTimeout(timeout);
        if (isCurrent()) {
          ssoRebootstrapPending = false;
          setReady(true);
        }
      });

    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [ssoBootstrapAttempt]);

  useEffect(() => {
    if (platformStorage.secure) return;
    function syncTab(event: Event) {
      if (event instanceof StorageEvent && event.key === LOGOUT_PENDING) {
        if (event.newValue !== '1') return;
        discardInterruptedSettings();
        discardOtherJournalDrafts(null);
        authRuntime.unpersistedRotation = null;
        setSessionNotice(null);
        forgetRoom();
        loginRevision.current += 1;
        invalidateSsoBootstrap();
        authRuntime.setTokens(null);
        authRuntime.setUser(null);
        setTokensState(null);
        setUser(null);
        if (portfolioSsoEnabled()) {
          // The initiating tab may still be leaving the central session. Do
          // not exchange it again before the user requests a fresh check.
          ssoRebootstrapPending = false;
          setSsoBootstrapError(OTHER_TAB_LOGOUT);
          setReady(true);
          return;
        }
        setReady(false);
        setSsoBootstrapAttempt((attempt) => attempt + 1);
        return;
      }
      if (event instanceof StorageEvent && event.key != null && event.key !== SESSION_KEY) return;
      if (event.type === 'visibilitychange' && document.visibilityState !== 'visible') return;
      if (event.type !== 'storage' && !ready) return;
      if (cleanupError) return;
      const current = authRuntime.readTokens();
      const currentUser = authRuntime.readUser();
      let persisted: StoredAuthSession | null;
      try {
        if (portfolioSsoEnabled() && window.localStorage.getItem(LOGOUT_PENDING) === '1') return;
        persisted = parseStoredSession(window.localStorage.getItem(SESSION_KEY));
      } catch {
        persisted = null;
      }
      const rotation = authRuntime.unpersistedRotation;
      if (
        persisted &&
        rotation &&
        rotation.after === current &&
        currentUser?.id === persisted.user.id &&
        rotation.before.refreshToken === persisted.tokens.refreshToken &&
        rotation.before.accessToken === persisted.tokens.accessToken
      ) {
        // The previous envelope is still on disk. It cannot replace the newer in-memory session.
        return;
      }
      if (rotation && rotation.after === current) {
        authRuntime.unpersistedRotation = null;
        setSessionNotice(null);
      }
      if (
        persisted &&
        currentUser?.id === persisted.user.id &&
        hasCurrentUserEnvelope(persisted.user)
      ) {
        if (
          current?.accessToken !== persisted.tokens.accessToken ||
          current?.refreshToken !== persisted.tokens.refreshToken
        ) {
          authRuntime.setTokens(persisted.tokens);
          setTokensState(persisted.tokens);
        }
        authRuntime.setUser(persisted.user);
        setUser(persisted.user);
        return;
      }
      if (!persisted && !current && !currentUser && ready && event.type !== 'storage') return;
      discardInterruptedSettings();
      loginRevision.current += 1;
      invalidateSsoBootstrap();
      authRuntime.setTokens(null);
      authRuntime.setUser(null);
      setTokensState(null);
      setUser(null);
      forgetRoom();
      if (currentUser && (persisted || (event instanceof StorageEvent && event.key === null)))
        clearJournalDrafts(currentUser.id);
      if (persisted) {
        setReady(false);
        setSsoBootstrapError(null);
        setSsoBootstrapAttempt((attempt) => attempt + 1);
      } else {
        setReady(true);
        setSsoBootstrapError(portfolioSsoEnabled() ? OTHER_TAB_LOGOUT : null);
      }
    }
    window.addEventListener('storage', syncTab);
    window.addEventListener('pageshow', syncTab);
    document.addEventListener('visibilitychange', syncTab);
    return () => {
      window.removeEventListener('storage', syncTab);
      window.removeEventListener('pageshow', syncTab);
      document.removeEventListener('visibilitychange', syncTab);
    };
  }, [ready, cleanupError]);

  const writeTokens = useCallback(
    (next: TokenPair | null) => {
      const previous = authRuntime.readTokens();
      const pendingRotation = authRuntime.unpersistedRotation;
      const before =
        pendingRotation && pendingRotation.after === previous ? pendingRotation.before : previous;
      authRuntime.unpersistedRotation = before && next ? { before, after: next } : null;
      authRuntime.setTokens(next);
      setTokensState(next);
      if (next) {
        const currentUser = authRuntime.readUser();
        if (currentUser) {
          // Each refresh has its own token pair, including consecutive logins as the same user.
          const ownsRefresh = () =>
            authRuntime.readTokens() === next && authRuntime.readUser()?.id === currentUser.id;
          const persist = () =>
            enqueueStorage(async () => {
              const owner = authRuntime.readUser();
              if (owner && ownsRefresh()) {
                await platformStorage.setItem(SESSION_KEY, storedSession(next, owner));
                if (ownsRefresh()) {
                  authRuntime.unpersistedRotation = null;
                  setSessionNotice((current) => (current === ROTATION_WARNING ? null : current));
                }
              }
            });
          void persist().catch(async () => {
            if (!ownsRefresh()) return;
            try {
              await persist();
            } catch {
              if (ownsRefresh()) setSessionNotice(ROTATION_WARNING);
            }
          });
        }
        return;
      }
      const rejected = authRuntime.readUser();
      authRuntime.setUser(null);
      setUser(null);
      if (!portfolioSsoEnabled()) {
        // An authoritative refresh rejection ends access to downloaded copies,
        // including on a second device that was offline during account deletion.
        if (rejected) {
          forgetRoom();
          // Keep the unsent text in this tab only. Explicit logout, deletion
          // and a different authenticated identity clear it.
          setSessionNotice(
            '로그인이 만료되었습니다. 같은 계정으로 다시 로그인하면 이 탭의 일지 초안을 이어서 작성할 수 있습니다.',
          );
          void localDb.deleteRemoteCache({ userId: rejected.id }).catch(() => {
            setSessionNotice(
              '이 기기의 로그인 전용 사본을 모두 정리하지 못했습니다. 계정을 다시 확인한 뒤 설정에서 정리하세요.',
            );
          });
        }
        void enqueueStorage(removePlatformAuth).catch(() => {
          setCleanupError(
            '로그인 정보를 정리하지 못했습니다. 기기 저장 공간을 확인한 뒤 다시 시도해 주세요.',
          );
        });
        return;
      }
      if (ssoRebootstrapPending) return;

      suspendSettings(rejected?.id);
      ssoRebootstrapPending = true;
      invalidateSsoBootstrap();
      setReady(false);
      setSsoBootstrapError(null);
      void enqueueStorage(removePlatformAuth)
        .then(() => {
          setSsoBootstrapAttempt((attempt) => attempt + 1);
        })
        .catch((error: unknown) => {
          ssoRebootstrapPending = false;
          setSsoBootstrapError(ssoBootstrapErrorMessage(error));
          setReady(true);
          console.error('Rejected SSO authentication storage could not be cleared', error);
        });
    },
    [enqueueStorage],
  );

  const client = useMemo(() => new ApiClient(authRuntime.readTokens, writeTokens), [writeTokens]);

  // Subscribe before the first screen becomes interactive. A request from that
  // screen can already fail before a passive effect runs.
  useLayoutEffect(() => {
    const owner = user?.id;
    if (!ready || !owner || portfolioSsoEnabled()) return;
    const controller = new AbortController();
    let checking = false;
    let pending = false;
    let delay = 2000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const active = () => !controller.signal.aborted && authRuntime.readUser()?.id === owner;
    // A failed request can recover without an online event, including after an
    // offline reload. Probe only the session, never repeat the failed operation.
    function schedule() {
      if (!active() || timer !== undefined) return;
      pending = true;
      if (document.hidden || !navigator.onLine) return;
      timer = setTimeout(revalidate, delay);
      delay = Math.min(delay * 2, 60_000);
    }
    function resume() {
      if (pending && !document.hidden && navigator.onLine) revalidate();
    }
    function revalidate() {
      if (checking || !active()) return;
      clearTimeout(timer);
      timer = undefined;
      if (document.hidden) {
        pending = true;
        return;
      }
      pending = false;
      checking = true;
      // Only ApiClient's confirmed refresh rejection can discard this session.
      void client
        .get<AuthUser>('/users/me', controller.signal)
        .catch((error: unknown) => {
          if (
            isNetworkFailure(error) ||
            error instanceof ReadTimeoutError ||
            (error instanceof ApiError && error.status >= 500)
          )
            schedule();
        })
        .finally(() => {
          checking = false;
          if (!pending) delay = 2000;
        });
    }
    const unsubscribe = client.onConnectionFailure(() => {
      if (!checking) schedule();
    });
    window.addEventListener('online', revalidate);
    window.addEventListener('pageshow', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      unsubscribe();
      clearTimeout(timer);
      controller.abort();
      window.removeEventListener('online', revalidate);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [client, ready, user?.id]);

  const finishLogin = useCallback(
    async (payload: AuthResponse, revision: number, signal?: AbortSignal) => {
      const cancelled = () => signal?.aborted || loginRevision.current !== revision;
      const superseded = () => new DOMException('Login superseded', 'AbortError');
      if (cancelled()) throw superseded();
      const nextTokens = tokenPairFromResponse(payload);
      const nextSession = storedSession(nextTokens, payload.user);
      await enqueueStorage(async () => {
        if (cancelled()) throw superseded();
        const previous = await platformStorage.getItem(SESSION_KEY);
        if (cancelled()) throw superseded();
        await platformStorage.setItem(SESSION_KEY, nextSession);
        if (cancelled()) {
          // A native write can finish after navigation. Leave a newer tab's value alone.
          if ((await platformStorage.getItem(SESSION_KEY)) === nextSession) {
            if (previous === null) await platformStorage.removeItem(SESSION_KEY);
            else await platformStorage.setItem(SESSION_KEY, previous);
          }
          throw superseded();
        }
        authRuntime.unpersistedRotation = null;
        setSessionNotice(null);
        authRuntime.setTokens(nextTokens);
        authRuntime.setUser(payload.user);
        setTokensState(nextTokens);
        setUser(payload.user);
      });
      void enqueueStorage(async () => {
        await Promise.all(LEGACY_AUTH_KEYS.map((key) => platformStorage.removeItem(key)));
      }).catch(() => undefined);
    },
    [enqueueStorage],
  );

  async function loginOnDevice() {
    if (deviceAttempt.current || deviceLogout === 'opening') return;
    loginRevision.current += 1;
    const attempt = new AbortController();
    deviceAttempt.current = attempt;
    setDeviceLoginPending(true);
    setSsoBootstrapError(null);
    try {
      const payload = await signInOnDevice(attempt.signal);
      attempt.signal.throwIfAborted();
      const next = tokenPairFromResponse(payload);
      await enqueueStorage(async () => {
        attempt.signal.throwIfAborted();
        await platformStorage.setItem(SESSION_KEY, storedSession(next, payload.user));
        if (attempt.signal.aborted) await platformStorage.removeItem(SESSION_KEY);
      });
      attempt.signal.throwIfAborted();
      authRuntime.setTokens(next);
      authRuntime.setUser(payload.user);
      setTokensState(next);
      setUser(payload.user);
      setSessionNotice(null);
      setDeviceLogout(null);
      setDevicePrompt(false);
    } catch (error) {
      if (!attempt.signal.aborted) setSsoBootstrapError(mobileLoginMessage(error));
    } finally {
      if (deviceAttempt.current === attempt) {
        deviceAttempt.current = null;
        setDeviceLoginPending(false);
      }
    }
  }

  const cancelDeviceLogin = useCallback(() => {
    deviceAttempt.current?.abort();
    deviceAttempt.current = null;
    setDeviceLoginPending(false);
    void nativeBridge.cancelCentralLogin().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (
      !devicePrompt ||
      !ready ||
      !IS_MOBILE_BUILD ||
      !nativeBridge.native ||
      nativeBridge.platform !== 'android'
    )
      return;
    // The authenticated router and its back handler are not mounted here.
    // Never navigate into a prior account's history from the sign-in prompt.
    const controller = new AbortController();
    void nativeBridge
      .onBackButton(
        () => {
          if (!deviceAttempt.current) return false;
          cancelDeviceLogin();
          return true;
        },
        undefined,
        controller.signal,
      )
      .catch(() => {
        if (!controller.signal.aborted) console.warn('Sign-in back handler is unavailable.');
      });
    return () => controller.abort();
  }, [cancelDeviceLogin, devicePrompt, ready]);

  const login = useCallback(
    async (email: string, password: string, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      const revision = ++loginRevision.current;
      const payload = await client.request<AuthResponse>(
        '/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ email, password }),
          ...(signal ? { signal } : {}),
        },
        { authenticated: false },
      );
      await finishLogin(payload, revision, signal);
    },
    [client, finishLogin],
  );

  const register = useCallback(
    async (displayName: string, email: string, returnId?: string) => {
      const { payload, retryAfterSec } = await requestEmail<
        components['schemas']['EmailVerificationPendingOut']
      >(client, '/auth/register', { displayName, email, ...(returnId ? { returnId } : {}) });
      return { ...payload, retryAfterSec };
    },
    [client],
  );

  const previewEmailLink = useCallback(
    async (kind: 'registration' | 'password-reset', token: string, signal: AbortSignal) =>
      client.request<EmailLinkPreview>(
        '/auth/email-link',
        { method: 'POST', body: JSON.stringify({ kind, token }), signal, cache: 'no-store' },
        { authenticated: false },
      ),
    [client],
  );

  const updateDisplayName = useCallback(
    async (displayName: string) => {
      const original = authRuntime.readUser();
      if (!original || portfolioSsoEnabled())
        throw new Error('이 계정의 표시 이름은 중앙에서 관리합니다.');
      const revision = loginRevision.current;
      const updated = await client.patch<AuthUser>('/users/me', { displayName });
      await enqueueStorage(async () => {
        const currentTokens = authRuntime.readTokens();
        if (
          !currentTokens ||
          revision !== loginRevision.current ||
          updated.id !== original.id ||
          authRuntime.readUser()?.id !== original.id
        )
          throw new DOMException('Account changed', 'AbortError');
        await platformStorage.setItem(SESSION_KEY, storedSession(currentTokens, updated));
        if (revision !== loginRevision.current || authRuntime.readUser()?.id !== updated.id)
          throw new DOMException('Account changed', 'AbortError');
        authRuntime.setUser(updated);
        setUser(updated);
      });
    },
    [client, enqueueStorage],
  );

  const verifyEmail = useCallback(
    async (
      token: string,
      password: string,
      passwordConfirmation: string,
      displayName?: string,
      signal?: AbortSignal,
    ) => {
      signal?.throwIfAborted();
      const revision = ++loginRevision.current;
      const payload = await client.request<AuthResponse>(
        '/auth/verify-email',
        {
          method: 'POST',
          body: JSON.stringify({ token, password, passwordConfirmation, displayName }),
          ...(signal ? { signal } : {}),
        },
        { authenticated: false },
      );
      try {
        await finishLogin(payload, revision, signal);
      } catch (cause) {
        if (signal?.aborted || revision !== loginRevision.current) throw cause;
        throw new RegistrationStorageError(
          '가입은 완료됐지만 이 기기에 로그인을 저장하지 못했습니다. 새 비밀번호로 로그인해 주세요.',
          { cause },
        );
      }
    },
    [client, finishLogin],
  );

  const resendVerification = useCallback(
    async (email: string, returnId?: string) =>
      (
        await requestEmail(client, '/auth/resend-verification', {
          email,
          ...(returnId ? { returnId } : {}),
        })
      ).retryAfterSec,
    [client],
  );

  const requestPasswordReset = useCallback(
    async (email: string) =>
      (await requestEmail(client, '/auth/request-password-reset', { email })).retryAfterSec,
    [client],
  );

  const resetPassword = useCallback(
    async (token: string, password: string, passwordConfirmation: string) => {
      await client.request<components['schemas']['MessageOut']>(
        '/auth/reset-password',
        {
          method: 'POST',
          body: JSON.stringify({ token, password, passwordConfirmation }),
        },
        { authenticated: false },
      );
    },
    [client],
  );

  const loginWithGoogle = useCallback(
    async (idToken: string, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      const revision = ++loginRevision.current;
      const payload = await client.request<AuthResponse>(
        '/auth/google',
        { method: 'POST', body: JSON.stringify({ idToken }), ...(signal ? { signal } : {}) },
        { authenticated: false },
      );
      await finishLogin(payload, revision, signal);
    },
    [client, finishLogin],
  );

  const deleteAccount = useCallback(
    async (email: string, proof?: AccountDeletionProof) => {
      const currentUser = authRuntime.readUser();
      if (!currentUser) throw new Error('로그인이 필요합니다.');
      if (deletionPending.current) throw new Error('앞선 삭제 요청의 결과를 확인하고 있습니다.');
      const revision = loginRevision.current;
      const affectsCurrent = () =>
        revision === loginRevision.current && authRuntime.readUser()?.id === currentUser.id;
      const reviewId = proof?.reviewId;
      deletionPending.current = true;
      try {
        if (reviewId) await storeDeletionAttempt({ userId: currentUser.id, reviewId });
        if (!affectsCurrent()) throw new DOMException('Session changed', 'AbortError');
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 20_000);
        try {
          await client.request<void>('/users/me', {
            method: 'DELETE',
            signal: controller.signal,
            body: JSON.stringify({ email, ...proof }),
          });
        } catch (error) {
          if (!reviewId) throw error;
          if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
            await forgetDeletionAttempt(reviewId);
            throw error;
          }
          const status = await resolveDeletion(reviewId);
          if (status !== 'deleted') {
            if (status === 'unknown')
              throw new PendingCleanupError(
                '이전 삭제 요청의 결과를 확인할 수 없습니다. 삭제 요청 확인을 다시 진행해 주세요.',
              );
            await forgetDeletionAttempt(reviewId);
            throw new Error(
              '서버에서 삭제가 완료되지 않아 앞선 요청을 취소했습니다. 삭제 범위를 다시 확인하세요.',
              { cause: error },
            );
          }
        } finally {
          clearTimeout(timeout);
        }
      } catch (error) {
        deletionPending.current = false;
        if (error instanceof PendingCleanupError && affectsCurrent()) {
          authRuntime.setTokens(null);
          authRuntime.setUser(null);
          setTokensState(null);
          setUser(null);
          setCleanupError(error.message);
        }
        throw error;
      }
      forgetRoom();
      clearJournalDrafts(currentUser.id);
      let localCacheCleared = true;
      try {
        await localDb.deleteRemoteCache({ userId: currentUser.id });
      } catch (error) {
        localCacheCleared = false;
        console.error('Deleted account remote cache could not be cleared', error);
      }
      try {
        await enqueueStorage(async () => {
          if (revision === loginRevision.current && authRuntime.readUser()?.id === currentUser.id) {
            await removePlatformAuth();
          }
        });
      } catch (error) {
        localCacheCleared = false;
        console.error('Deleted account authentication storage could not be cleared', error);
      } finally {
        if (revision === loginRevision.current && authRuntime.readUser()?.id === currentUser.id) {
          authRuntime.setTokens(null);
          authRuntime.setUser(null);
          setTokensState(null);
          setUser(null);
        }
      }
      if (reviewId && localCacheCleared) {
        try {
          await forgetDeletionAttempt(reviewId);
        } catch {
          localCacheCleared = false;
        }
      }
      deletionPending.current = false;
      return { localCacheCleared, superseded: revision !== loginRevision.current };
    },
    [client, enqueueStorage],
  );

  const requestAccountDeletionChallenge = useCallback(async () => {
    await client.request<components['schemas']['MessageOut']>('/users/me/delete-challenge', {
      method: 'POST',
    });
  }, [client]);

  const openDeviceLogout = useCallback(async () => {
    const revision = loginRevision.current;
    setSsoBootstrapError(null);
    setDeviceLogout('opening');
    try {
      await withReadDeadline(undefined, () => nativeBridge.openCentralLogout());
      if (revision === loginRevision.current) setDeviceLogout('opened');
    } catch (error) {
      if (revision === loginRevision.current)
        setDeviceLogout(error instanceof ReadTimeoutError ? 'unknown' : 'failed');
    }
  }, []);

  const logout = useCallback(() => {
    discardInterruptedSettings();
    forgetInvitation();
    loginRevision.current += 1;
    authRuntime.unpersistedRotation = null;
    forgetRoom();
    discardOtherJournalDrafts(null);
    const current = authRuntime.readTokens();
    const ssoEnabled = portfolioSsoEnabled();
    if (ssoEnabled) {
      ssoRebootstrapPending = true;
      invalidateSsoBootstrap();
      setReady(false);
      setSsoBootstrapError(null);
    }
    authRuntime.setTokens(null);
    authRuntime.setUser(null);
    setTokensState(null);
    setUser(null);
    beginLogout();
    const revision = loginRevision.current;
    const storageCleanup = enqueueStorage(finishLogout);
    if (!ssoEnabled) {
      setReady(false);
      const controller = new AbortController();
      let timer: number | undefined;
      const deadline = new Promise<boolean>((resolve) => {
        timer = window.setTimeout(() => {
          controller.abort();
          resolve(false);
        }, SSO_LOGOUT_REVOKE_TIMEOUT_MS);
      });
      const revoke = current
        ? client
            .request(
              '/auth/logout',
              {
                method: 'POST',
                body: JSON.stringify({ refreshToken: current.refreshToken }),
                signal: controller.signal,
              },
              { authenticated: false, retryAuth: false },
            )
            .then(
              () => true,
              () => false,
            )
        : Promise.resolve(true);
      void storageCleanup
        .then(
          async () => {
            const revoked = await Promise.race([revoke, deadline]);
            if (revision !== loginRevision.current) return;
            setSessionNotice(
              revoked
                ? '이 기기에서 로그아웃했습니다.'
                : '이 기기의 로그인 정보를 지웠습니다. 네트워크 문제로 서버 세션 해제 여부는 확인하지 못했습니다.',
            );
          },
          () => {
            if (revision !== loginRevision.current) return;
            setCleanupError(
              '이 기기의 로그인 정보를 지우지 못했습니다. 기기 잠금과 저장 공간을 확인해 주세요.',
            );
          },
        )
        .finally(() => {
          clearTimeout(timer);
          if (revision === loginRevision.current) setReady(true);
        });
      return;
    }

    void (async () => {
      const abortController = new AbortController();
      let timeoutId: number | undefined;
      const revokeSettled = current
        ? client
            .request(
              '/auth/logout',
              {
                method: 'POST',
                body: JSON.stringify({ refreshToken: current.refreshToken }),
                signal: abortController.signal,
              },
              { authenticated: false, retryAuth: false },
            )
            .then(() => undefined)
            .catch(() => undefined)
        : Promise.resolve();
      const timeout = new Promise<void>((resolve) => {
        timeoutId = window.setTimeout(() => {
          abortController.abort();
          resolve();
        }, SSO_LOGOUT_REVOKE_TIMEOUT_MS);
      });
      let cleaned = false;
      const localLogoutSettled = Promise.allSettled([
        revokeSettled,
        storageCleanup.then(() => {
          cleaned = true;
        }),
      ]).then(() => undefined);

      await Promise.race([localLogoutSettled, timeout]);
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
      if (IS_MOBILE_BUILD) {
        ssoRebootstrapPending = false;
        if (!cleaned)
          setCleanupError('이 기기의 로그인 정보 삭제를 확인하지 못했습니다. 다시 시도해 주세요.');
        setDevicePrompt(true);
        setReady(true);
        await openDeviceLogout();
        return;
      }
      const returnUrl = `${window.location.origin}/feelmyrythm/`;
      navigateToCentralLogout(`/sso/logout?rd=${encodeURIComponent(returnUrl)}`);
    })();
  }, [client, enqueueStorage, navigateToCentralLogout, openDeviceLogout]);

  const value = useMemo(
    () => ({
      user,
      tokens,
      client,
      login,
      register,
      previewEmailLink,
      updateDisplayName,
      verifyEmail,
      resendVerification,
      requestPasswordReset,
      resetPassword,
      loginWithGoogle,
      requestAccountDeletionChallenge,
      deleteAccount,
      logout,
    }),
    [
      user,
      tokens,
      client,
      login,
      register,
      previewEmailLink,
      updateDisplayName,
      verifyEmail,
      resendVerification,
      requestPasswordReset,
      resetPassword,
      loginWithGoogle,
      requestAccountDeletionChallenge,
      deleteAccount,
      logout,
    ],
  );

  const logoutStatus = deviceLogout && !deviceLoginPending && (
    <>
      {!cleanupError && <p>이 기기의 로그인 정보를 지웠습니다.</p>}
      <p role={deviceLogout === 'failed' || deviceLogout === 'unknown' ? 'alert' : 'status'}>
        {deviceLogout === 'opening'
          ? '중앙 로그아웃을 위해 시스템 브라우저를 여는 중입니다.'
          : deviceLogout === 'opened'
            ? '중앙 로그아웃을 위해 시스템 브라우저를 열었습니다. 브라우저에서 로그아웃을 마치지 않으면 이전 계정이 유지될 수 있습니다.'
            : deviceLogout === 'unknown'
              ? '중앙 로그아웃 창이 열렸는지 확인하지 못했습니다. 시스템 브라우저에서 로그아웃 상태를 확인해 주세요.'
              : '중앙 로그아웃 창을 열 수 없습니다. 시스템 브라우저 설정을 확인하고 다시 시도해 주세요.'}
      </p>
      {deviceLogout !== 'opening' && (
        <Button onClick={() => void openDeviceLogout()}>중앙 로그아웃 다시 열기</Button>
      )}
    </>
  );

  if (cleanupError) {
    return (
      <main className="loading-panel">
        <h1>기기 로그인 정보 정리</h1>
        <p role="alert">{cleanupError}</p>
        {logoutStatus}
        <Button
          onClick={() => {
            setCleanupError(null);
            setReady(false);
            setDevicePrompt(false);
            setSsoBootstrapError(null);
            setSsoBootstrapAttempt((attempt) => attempt + 1);
          }}
        >
          처리 결과 다시 확인
        </Button>
      </main>
    );
  }

  if (!ready) {
    return (
      <div className="loading-panel" role="status">
        로그인 상태를 불러오는 중…
      </div>
    );
  }

  if (devicePrompt) {
    return (
      <section className="loading-panel" aria-labelledby="central-login-title">
        <h1 id="central-login-title">중앙 로그인</h1>
        {logoutStatus}
        <p role="status">
          {deviceLoginPending
            ? '브라우저에서 로그인을 마치면 앱으로 돌아옵니다.'
            : 'FeelMyRythm을 사용하려면 시스템 브라우저에서 계정을 확인해 주세요.'}
        </p>
        {ssoBootstrapError && <p role="alert">{ssoBootstrapError}</p>}
        {deviceLoginPending ? (
          <Button onClick={cancelDeviceLogin}>로그인 취소</Button>
        ) : (
          <Button
            variant="primary"
            disabled={deviceLogout === 'opening'}
            onClick={() => void loginOnDevice()}
          >
            브라우저에서 중앙 로그인
          </Button>
        )}
      </section>
    );
  }

  if (ssoBootstrapError) {
    return (
      <div className="loading-panel" aria-live="polite">
        <h1>
          {portfolioSsoEnabled()
            ? '중앙 세션을 확인하지 못했습니다'
            : '로그인 상태를 확인하지 못했습니다'}
        </h1>
        <p role="alert">{ssoBootstrapError}</p>
        <Button
          variant="primary"
          onClick={() => {
            setReady(false);
            setSsoBootstrapError(null);
            setSsoBootstrapAttempt((attempt) => attempt + 1);
          }}
        >
          {portfolioSsoEnabled() ? '중앙 세션 다시 확인' : '로그인 상태 다시 확인'}
        </Button>
      </div>
    );
  }

  return (
    <AuthContext.Provider value={value}>
      {sessionNotice ? (
        <div className="connection-alert" role="status">
          {sessionNotice}
          <Button size="compact" onClick={() => setSessionNotice(null)}>
            닫기
          </Button>
        </div>
      ) : null}
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
