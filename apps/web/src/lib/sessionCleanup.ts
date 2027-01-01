import { platformStorage } from '@feelmyrythm/mobile';
import { ApiClient, ApiError, type TokenPair } from './api';
import { localDb } from './localDb';

export const SESSION_KEY = 'fmr.auth.session.v1';
export const TOKEN_KEY = 'fmr.auth.tokens.v1';
export const USER_KEY = 'fmr.auth.user.v1';
export const LEGACY_AUTH_KEYS = [TOKEN_KEY, USER_KEY, 'fmr-auth'] as const;
export const WEB_AUTH_KEYS = [SESSION_KEY, ...LEGACY_AUTH_KEYS] as const;
export const LOGOUT_PENDING = 'fmr.auth.logout-pending.v1';
const PENDING_DELETION = 'fmr.auth.deletion-pending.v1';

interface PendingDeletion {
  userId: string;
  reviewId: string;
}
export class PendingCleanupError extends Error {}

export function beginLogout(): void {
  // No identity or credential is written to WebView storage.
  try {
    window.localStorage.setItem(LOGOUT_PENDING, '1');
  } catch {
    // The verified platform cleanup below is still required if storage is unavailable.
  }
}

export async function removePlatformAuth(): Promise<void> {
  await Promise.all(WEB_AUTH_KEYS.map((key) => platformStorage.removeItem(key)));
  const saved = await Promise.all(WEB_AUTH_KEYS.map((key) => platformStorage.getItem(key)));
  if (saved.some((value) => value !== null))
    throw new PendingCleanupError('이 기기에 로그인 정보가 남아 있습니다.');
}

export async function finishLogout(): Promise<void> {
  try {
    if (platformStorage.secure) {
      try {
        await platformStorage.setItem(LOGOUT_PENDING, '1');
      } catch {
        // Keep the independent WebView marker and still try to remove credentials.
      }
    }
    await removePlatformAuth();
    if (platformStorage.secure) await platformStorage.removeItem(LOGOUT_PENDING);
    window.localStorage.removeItem(LOGOUT_PENDING);
  } catch {
    throw new PendingCleanupError(
      '이 기기의 로그인 정보를 지우지 못했습니다. 기기 잠금과 저장 공간을 확인한 뒤 다시 지워 주세요.',
    );
  }
}

export async function checkDeletionAvailable(): Promise<void> {
  if (await readPendingDeletion())
    throw new PendingCleanupError(
      '앞선 삭제 요청의 처리 결과를 먼저 확인해 주세요. 요청한 창으로 돌아가거나 이 화면을 새로고침하세요.',
    );
}

export async function storeDeletionAttempt(attempt: PendingDeletion): Promise<void> {
  await checkDeletionAvailable();
  await platformStorage.setItem(PENDING_DELETION, JSON.stringify(attempt));
}

export async function forgetDeletionAttempt(reviewId: string): Promise<void> {
  const stored = await readPendingDeletion();
  if (stored?.reviewId === reviewId) await platformStorage.removeItem(PENDING_DELETION);
}

async function readPendingDeletion(): Promise<PendingDeletion | null> {
  const raw = await platformStorage.getItem(PENDING_DELETION);
  if (!raw) return null;
  const attempt = JSON.parse(raw) as Partial<PendingDeletion>;
  if (!attempt.userId || !attempt.reviewId || !/^[a-f0-9]{64}$/.test(attempt.reviewId))
    throw new PendingCleanupError(
      '기기에 보관한 삭제 요청 확인 정보를 읽을 수 없습니다. 계정 삭제 문의처에 처리 여부를 확인해 주세요.',
    );
  return { userId: attempt.userId, reviewId: attempt.reviewId };
}

export async function resolveDeletion(
  reviewId: string,
): Promise<'cancelled' | 'deleted' | 'unknown'> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), 10_000);
  try {
    const client = new ApiClient(
      () => null,
      () => undefined,
    );
    const result = await client.request<{ state: string }>(
      '/users/deletion-resolution',
      { method: 'POST', body: JSON.stringify({ reviewId }), signal: deadline.signal },
      { authenticated: false, retryAuth: false },
    );
    if (result.state === 'deleted' || result.state === 'cancelled' || result.state === 'unknown')
      return result.state;
    throw new Error('Invalid deletion status');
  } catch {
    throw new PendingCleanupError(
      '계정 삭제 요청의 처리 결과를 아직 확인하지 못했습니다. 연결을 복구한 뒤 결과를 확인하세요. 삭제 요청을 다시 보내지 않습니다.',
    );
  } finally {
    clearTimeout(timer);
  }
}

interface SavedSession {
  user?: { id?: string };
  tokens?: TokenPair;
}

// A second device can replace the review before the first DELETE arrives.
// An unknown receipt alone says nothing about whether the account still exists.
async function confirmPendingOwner(
  pending: PendingDeletion,
  session: SavedSession,
  stored: string | null,
  active: () => boolean,
): Promise<boolean> {
  if (!session.tokens?.accessToken || !session.tokens.refreshToken) return false;
  const failure = new PendingCleanupError(
    '삭제 확인 번호가 바뀌어 계정 상태를 확인하지 못했습니다. 연결을 확인한 뒤 처리 결과를 다시 확인하세요. 삭제 요청을 다시 보내지 않습니다.',
  );
  let tokens: TokenPair | null = session.tokens;
  const client = new ApiClient(
    () => tokens,
    (updated) => {
      tokens = updated;
    },
  );
  let owner: string | undefined;
  let rejected = false;
  try {
    owner = (await client.get<{ id: string }>('/users/me'))?.id;
  } catch (error) {
    // Only a rejected refresh invalidates the saved credential. Other failures
    // still need to persist any successful token rotation before another lookup.
    rejected = error instanceof ApiError && error.status === 401 && tokens === null;
  }
  if (
    (await platformStorage.getItem(SESSION_KEY)) !== stored ||
    (await readPendingDeletion())?.reviewId !== pending.reviewId ||
    !active()
  )
    throw failure;
  if (rejected) return false;
  if (!tokens || (owner !== undefined && owner !== pending.userId)) throw failure;
  if (tokens !== session.tokens)
    await platformStorage.setItem(SESSION_KEY, JSON.stringify({ ...session, tokens }));
  if (owner !== pending.userId || !active()) throw failure;
  return true;
}

export async function recoverPendingActions(active: () => boolean): Promise<string | null> {
  let notice: string | null = null;
  if (
    window.localStorage.getItem(LOGOUT_PENDING) === '1' ||
    (platformStorage.secure && (await platformStorage.getItem(LOGOUT_PENDING)) === '1')
  ) {
    await finishLogout();
    notice = '이 기기의 로그인 정보를 지웠습니다.';
  }
  const pending = await readPendingDeletion();
  if (!pending) return notice;
  const status = await resolveDeletion(pending.reviewId);
  const stored = await platformStorage.getItem(SESSION_KEY);
  const session = JSON.parse(stored ?? 'null') as SavedSession | null;
  if (!active()) throw new DOMException('Login superseded', 'AbortError');
  if (
    status === 'unknown' &&
    session?.user?.id === pending.userId &&
    (await confirmPendingOwner(pending, session, stored, active))
  ) {
    await forgetDeletionAttempt(pending.reviewId);
    return '다른 창이나 기기에서 삭제 확인 번호가 바뀌었습니다. 현재 계정은 유지되고 있으며 이 기기의 사본도 그대로입니다.';
  }
  if (status !== 'cancelled') {
    await localDb.deleteRemoteCache({ userId: pending.userId });
    if (
      session?.user?.id === pending.userId &&
      (await platformStorage.getItem(SESSION_KEY)) === stored &&
      active()
    )
      await removePlatformAuth();
  }
  await forgetDeletionAttempt(pending.reviewId);
  return status === 'deleted'
    ? '계정 삭제가 완료되어 이 기기의 해당 계정 사본을 정리했습니다.'
    : status === 'cancelled'
      ? '서버에서 삭제를 완료하지 않아 이전 요청이 취소됐습니다.'
      : '다른 삭제 확인 절차가 시작되어 이전 결과를 확인할 수 없습니다. 계정 삭제 문의처에 확인해 주세요.';
}
