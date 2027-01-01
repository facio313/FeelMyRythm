export interface DeepLinkSource {
  addListener(
    eventName: 'appUrlOpen',
    listener: (event: { url: string }) => void,
  ): Promise<{ remove(): Promise<void> }>;
  getLaunchUrl(): Promise<{ url: string } | undefined>;
}

function parseCredentialRoute(
  parsed: URL,
  route: '/login' | '/settings',
  allowedFragmentKeys: readonly string[],
): string | null {
  if (parsed.search) return null;
  const fragment = new URLSearchParams(parsed.hash.replace(/^#/, ''));
  const entries = [...fragment.entries()];
  if (entries.length === 0) return parsed.hash ? null : route;
  if (entries.length !== 1) return null;
  const [key, value] = entries[0] ?? [];
  if (!key || !value || !allowedFragmentKeys.includes(key)) return null;
  return `${route}#${new URLSearchParams([[key, value]]).toString()}`;
}

function invitation(parsed: URL, room: string): string | null {
  // Authentication responses belong only to their dedicated callback,
  // account or verification route. Never copy them into invitation history.
  for (const fields of [parsed.searchParams, new URLSearchParams(parsed.hash.slice(1))]) {
    if (
      fields.has('verificationToken') ||
      fields.has('passwordResetToken') ||
      fields.has('accountDeleteToken') ||
      fields.has('accessToken') ||
      fields.has('refreshToken') ||
      (fields.has('code') && fields.has('state'))
    )
      return null;
  }
  return /^[A-Za-z0-9_-]+$/.test(room) ? `/session/${room}${parsed.search}${parsed.hash}` : null;
}

export function parseDeepLink(url: string): string | null {
  try {
    const parsed = new URL(url);
    const target = linkTarget();
    if (parsed.username || parsed.password) return null;
    // URL normalizes dot segments before validating a route. Require the
    // original path to match so one handoff cannot turn into another.
    const rawPath = /^[a-z][a-z0-9+.-]*:\/\/[^/?#\\]+([^?#]*)/i.exec(url)?.[1];
    if (rawPath !== parsed.pathname) return null;
    if (parsed.protocol === target.scheme + ':') {
      if (parsed.host === 'login' && (parsed.pathname === '' || parsed.pathname === '/')) {
        return parseCredentialRoute(parsed, '/login', ['verificationToken', 'passwordResetToken']);
      }
      if (parsed.host === 'settings' && (parsed.pathname === '' || parsed.pathname === '/')) {
        return parseCredentialRoute(parsed, '/settings', ['accountDeleteToken']);
      }
      if (parsed.host !== 'session') return null;
      return invitation(parsed, parsed.pathname.slice(1));
    }
    if (parsed.protocol !== 'https:' || parsed.origin !== target.origin) return null;

    if (parsed.pathname === '/feelmyrythm/login') {
      return parseCredentialRoute(parsed, '/login', ['verificationToken', 'passwordResetToken']);
    }
    if (parsed.pathname === '/feelmyrythm/settings') {
      return parseCredentialRoute(parsed, '/settings', ['accountDeleteToken']);
    }

    const marker = '/feelmyrythm/session/';
    if (!parsed.pathname.startsWith(marker) || parsed.pathname === marker) return null;
    return invitation(parsed, parsed.pathname.slice(marker.length));
  } catch {
    return null;
  }
}

// Keep the Capacitor listener alive while authentication temporarily owns the UI.
// Only the latest requested destination is meaningful. Never write links to storage.
export function createDeepLinkInbox(source: DeepLinkSource) {
  let registration: Promise<() => void> | undefined;
  let destination: string | undefined;
  let active: ((path: string) => void) | undefined;
  let invalid = false;
  let report: (() => void) | undefined;

  function prepare() {
    registration ??= subscribeToDeepLinks(
      source,
      (path) => {
        invalid = false;
        if (active) active(path);
        else destination = path;
      },
      () => {
        destination = undefined;
        if (report) report();
        else invalid = true;
      },
    ).catch((error: unknown) => {
      registration = undefined;
      throw error;
    });
    return registration;
  }

  async function subscribe(
    listener: (path: string) => void,
    signal?: AbortSignal,
    onInvalid?: () => void,
  ) {
    await prepare();
    if (signal?.aborted) return () => undefined;
    active = listener;
    report = onInvalid;
    const unsubscribe = () => {
      if (active === listener) {
        active = undefined;
        report = undefined;
      }
      signal?.removeEventListener('abort', unsubscribe);
    };
    signal?.addEventListener('abort', unsubscribe, { once: true });
    if (destination !== undefined) {
      const path = destination;
      destination = undefined;
      listener(path);
    }
    if (invalid && report) {
      invalid = false;
      report();
    }
    return unsubscribe;
  }

  return { prepare, subscribe };
}

export async function subscribeToDeepLinks(
  source: DeepLinkSource,
  listener: (path: string) => void,
  onInvalid?: () => void,
): Promise<() => void> {
  let active = true;
  let receivedOpenEvent = false;
  let lastDispatch: { path: string; time: number } | null = null;
  const dispatch = (url: unknown): boolean => {
    if (!active || typeof url !== 'string') return false;
    const path = parseDeepLink(url);
    if (path) {
      const time = Date.now();
      if (
        lastDispatch?.path === path &&
        time >= lastDispatch.time &&
        time - lastDispatch.time < 1_000
      )
        return true;
      lastDispatch = { path, time };
      // A verification fragment is only needed for immediate native duplicate suppression.
      if (path.includes('#'))
        setTimeout(() => {
          if (lastDispatch?.time === time) lastDispatch = null;
        }, 1_000);
      listener(path);
      return true;
    }
    const target = linkTarget();
    const prefix = [target.scheme + '://', target.origin + '/feelmyrythm/'].find((base) =>
      url.startsWith(base),
    );
    if (prefix && /^(?:session|login|settings)(?:[/?#]|$)/.test(url.slice(prefix.length))) {
      // A malformed app link is a newer user action, so it supersedes an
      // older launch or credential destination. Unrelated origins do not.
      lastDispatch = null;
      onInvalid?.();
      return true;
    }
    return false;
  };
  const registration = await source.addListener('appUrlOpen', (event) => {
    if (dispatch(event.url)) receivedOpenEvent = true;
  });

  // Never hold the live listener behind a launch lookup. It may still be
  // pending when the user returns from the browser with a newer invitation.
  void (async () => {
    let launch: { url: string } | undefined;
    try {
      launch = await source.getLaunchUrl();
    } catch {
      return;
    }
    if (!receivedOpenEvent && launch?.url) dispatch(launch.url);
  })();

  return () => {
    active = false;
    void registration.remove().catch(() => undefined);
  };
}
declare const __FMR_MOBILE_SERVER_ORIGIN__: string;
declare const __FMR_MOBILE_LINK_SCHEME__: string;

function linkTarget() {
  return {
    origin:
      typeof __FMR_MOBILE_SERVER_ORIGIN__ === 'string'
        ? __FMR_MOBILE_SERVER_ORIGIN__
        : 'https://bonifacio.work',
    scheme:
      typeof __FMR_MOBILE_LINK_SCHEME__ === 'string' ? __FMR_MOBILE_LINK_SCHEME__ : 'feelmyrythm',
  };
}
