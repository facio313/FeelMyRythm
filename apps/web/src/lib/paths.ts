declare const __FMR_MOBILE_SERVER_ORIGIN__: string;

export const APP_BASE = '/feelmyrythm';
export const IS_MOBILE_BUILD = import.meta.env.MODE === 'mobile';
export const ROUTER_BASENAME = IS_MOBILE_BUILD ? '/' : `${APP_BASE}/`;

const serverOrigin = IS_MOBILE_BUILD ? __FMR_MOBILE_SERVER_ORIGIN__ : '';
if (
  IS_MOBILE_BUILD &&
  (!serverOrigin.startsWith('https://') || new URL(serverOrigin).origin !== serverOrigin)
) {
  throw new Error('설치 앱의 서버 주소를 확인할 수 없습니다. 올바른 앱 버전인지 확인해 주세요.');
}
export const API_BASE = `${serverOrigin}${APP_BASE}/api`;
const WS_PATH = `${APP_BASE}/ws`;

export function sessionInviteUrl(roomId: string): string {
  return new URL(
    `${APP_BASE}/session/${encodeURIComponent(roomId)}`,
    serverOrigin || window.location.origin,
  ).toString();
}

export function websocketUrl(path: string): string {
  const origin = serverOrigin || window.location.origin;
  const url = new URL(`${WS_PATH}${path.startsWith('/') ? path : `/${path}`}`, origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}
