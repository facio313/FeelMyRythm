import { nativeBridge, platformStorage } from '@feelmyrythm/mobile';
import type { components } from '@feelmyrythm/protocol';
import { ApiClient, ApiError } from './api';
import { API_BASE, IS_MOBILE_BUILD } from './paths';
import { ReadTimeoutError, sendRequest, withReadDeadline } from './requestTransport';
import { portfolioSsoEnabled } from './runtimeMode';

type Login = components['schemas']['TokenPairOut'];

export class MobileLoginRequired extends Error {}

export function verifyDeviceUser(user: Login['user'], expectedId: string): void {
  if (
    !expectedId ||
    user?.id !== expectedId ||
    user.hasPassword !== false ||
    typeof user.displayName !== 'string' ||
    typeof user.email !== 'string'
  ) {
    throw new MobileLoginRequired(
      '이 기기의 중앙 로그인 계정을 확인하지 못했습니다. 다시 로그인해 주세요.',
    );
  }
}

export function mobileLoginMessage(error: unknown): string {
  if (error instanceof ReadTimeoutError)
    return '중앙 로그인 확인이 지연되고 있습니다. 연결을 확인한 뒤 다시 로그인해 주세요.';
  if (error instanceof MobileLoginRequired && error.message) return error.message;
  if (error && typeof error === 'object' && 'code' in error) {
    switch (error.code) {
      case 'CANCELED':
        return '중앙 로그인을 취소했습니다.';
      case 'EXPIRED':
        return '로그인 시간이 지났습니다. 다시 시작해 주세요.';
      case 'INVALID_CALLBACK':
        return '중앙 로그인 응답을 확인할 수 없습니다. 로그인 창에서 다시 시작해 주세요.';
      case 'UNAVAILABLE':
        return '시스템 브라우저를 열 수 없습니다. 브라우저 설정을 확인해 주세요.';
      case 'BUSY':
        return '이미 진행 중인 중앙 로그인을 먼저 마쳐 주세요.';
    }
  }
  if (error instanceof ApiError && error.status === 401) {
    return '중앙 로그인 확인이 만료되었거나 계정이 일치하지 않습니다. 다시 로그인해 주세요.';
  }
  return '이 기기의 중앙 로그인을 확인하지 못했습니다. 연결을 확인하고 다시 시도해 주세요.';
}

// The central service must bind the device session to the exact edge subject
// used for the upstream /auth/sso exchange. Never transfer a browser cookie or
// put the application access or refresh token in a callback URL.
export async function signInOnDevice(signal: AbortSignal): Promise<Login> {
  signal.throwIfAborted();
  if (
    !IS_MOBILE_BUILD ||
    !portfolioSsoEnabled() ||
    !nativeBridge.native ||
    !platformStorage.secure
  ) {
    throw new MobileLoginRequired();
  }
  const { code, codeVerifier } = await nativeBridge.startCentralLogin();
  signal.throwIfAborted();
  const endpoint = new URL('/sso/mobile/exchange', API_BASE);
  if (endpoint.origin !== 'https://bonifacio.work') throw new MobileLoginRequired();
  // Start the network deadline after the system browser has returned. A
  // timed-out single-use code must never be replayed on an automatic retry.
  const payload = await withReadDeadline(signal, async (exchangeSignal) => {
    const response = await sendRequest(endpoint.href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'include',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      body: JSON.stringify({ client_id: 'feelmyrythm', code, code_verifier: codeVerifier }),
      signal: exchangeSignal,
    });
    if (!response.ok) throw new ApiError(response.status, {});
    return (await response.json()) as Login;
  });
  signal.throwIfAborted();
  if (
    !payload?.user?.id ||
    typeof payload.user.id !== 'string' ||
    typeof payload.accessToken !== 'string' ||
    !payload.accessToken ||
    typeof payload.refreshToken !== 'string' ||
    !payload.refreshToken ||
    payload.tokenType !== 'bearer' ||
    !Number.isFinite(payload.expiresIn) ||
    payload.expiresIn <= 0
  )
    throw new MobileLoginRequired();

  // A WebView that declined the credential must remain on the sign-in screen.
  const client = new ApiClient(
    () => payload,
    () => undefined,
  );
  const user = await client.request<Login['user']>('/users/me', { signal }, { retryAuth: false });
  signal.throwIfAborted();
  verifyDeviceUser(user, payload.user.id);
  return { ...payload, user };
}
