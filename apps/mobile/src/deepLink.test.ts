import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveMobileTarget } from './buildTarget';
import {
  createDeepLinkInbox,
  parseDeepLink,
  subscribeToDeepLinks,
  type DeepLinkSource,
} from './deepLink';

afterEach(() => {
  vi.useRealTimers();
});

describe('parseDeepLink', () => {
  it.each([
    ['feelmyrythm://session/room-1', '/session/room-1'],
    ['https://bonifacio.work/feelmyrythm/session/room-2', '/session/room-2'],
    ['feelmyrythm://session/room-3?invite=member#ready', '/session/room-3?invite=member#ready'],
    ['feelmyrythm://login#verificationToken=signed', '/login#verificationToken=signed'],
    ['feelmyrythm://settings', '/settings'],
    ['https://bonifacio.work/feelmyrythm/settings', '/settings'],
    [
      'https://bonifacio.work/feelmyrythm/login#passwordResetToken=signed',
      '/login#passwordResetToken=signed',
    ],
    [
      'https://bonifacio.work/feelmyrythm/settings#accountDeleteToken=delete-signed',
      '/settings#accountDeleteToken=delete-signed',
    ],
    [
      'feelmyrythm://settings#accountDeleteToken=delete-signed',
      '/settings#accountDeleteToken=delete-signed',
    ],
  ])('maps an app link %s to %s', (url, expected) => {
    expect(parseDeepLink(url)).toBe(expected);
  });

  it.each([
    'not a URL',
    'feelmyrythm://sso/callback#code=ignored&state=ignored',
    'work.bonifacio.feelmyrythm:/sso/callback#code=ignored&state=ignored',
    'feelmyrythm://session/a/b',
    'feelmyrythm://session/older/../current',
    'feelmyrythm://session/room#code=ignored&state=ignored',
    'feelmyrythm://session/room?verificationToken=wrong-route',
    'https://bonifacio.work/feelmyrythm/session/room#accountDeleteToken=wrong-route',
    'https://bonifacio.work/feelmyrythm/session/room?accessToken=wrong-route',
    'https://bonifacio.work/feelmyrythm/session/older/%2e%2e/current',
    'https://bonifacio.work/feelmyrythm/login/../settings#accountDeleteToken=wrong-route',
    'feelmyrythm://session/a%2Fb',
    'https://user@bonifacio.work/feelmyrythm/session/room-1',
    'https://bonifacio.work/feelmyrythm/session/a/b',
    'https://bonifacio.work/feelmyrythm/session/room%2F2',
    'http://bonifacio.work/feelmyrythm/session/room-1',
    'https://example.com/feelmyrythm/session/room-1',
    'https://bonifacio.work/another-app/session/room-1',
    'https://bonifacio.work/other/feelmyrythm/session/room-1',
    'feelmyrythm://settings#accountDeleteToken=',
    'feelmyrythm://session/',
    'https://bonifacio.work/feelmyrythm/login/extra#verificationToken=signed',
    'https://bonifacio.work/feelmyrythm/login?token=leak#verificationToken=signed',
    'https://bonifacio.work/feelmyrythm/login#verificationToken=one&passwordResetToken=two',
    'https://bonifacio.work/feelmyrythm/login#unexpectedToken=signed',
    'https://bonifacio.work/feelmyrythm/settings#verificationToken=signed',
    'https://bonifacio.work/feelmyrythm/settings#accountDeleteToken=a&accountDeleteToken=b',
  ])('rejects an untrusted or malformed URL %s', (url) => {
    expect(parseDeepLink(url)).toBeNull();
  });
});

describe('subscribeToDeepLinks', () => {
  it('only accepts the active build’s HTTPS origin and custom scheme', () => {
    vi.stubGlobal('__FMR_MOBILE_SERVER_ORIGIN__', 'https://stage.example.test:9443');
    vi.stubGlobal('__FMR_MOBILE_LINK_SCHEME__', 'feelmyrythm-dev');
    try {
      expect(parseDeepLink('https://stage.example.test:9443/feelmyrythm/session/s')).toBe(
        '/session/s',
      );
      expect(parseDeepLink('feelmyrythm-dev://session/s')).toBe('/session/s');
      expect(parseDeepLink('https://stage.example.test/feelmyrythm/session/s')).toBeNull();
      expect(parseDeepLink('https://bonifacio.work/feelmyrythm/session/s')).toBeNull();
      expect(parseDeepLink('feelmyrythm://session/s')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reports a broken account link once without sending credentials to the UI', async () => {
    const inbox = createDeepLinkInbox({
      async addListener() {
        return { remove: async () => undefined };
      },
      async getLaunchUrl() {
        return { url: 'feelmyrythm://settings#unexpectedToken=secret' };
      },
    });
    const listener = vi.fn();
    const invalid = vi.fn();
    await inbox.prepare();
    const unsubscribe = await inbox.subscribe(listener, undefined, invalid);
    unsubscribe();
    await inbox.subscribe(listener, undefined, invalid);
    expect(invalid.mock.calls).toEqual([[]]);
    expect(listener).not.toHaveBeenCalled();
  });
  it('registers the live listener before dispatching the cold-launch URL', async () => {
    const events: string[] = [];
    let onOpen: ((event: { url: string }) => void) | undefined;
    const remove = vi.fn(async () => undefined);
    const source: DeepLinkSource = {
      async addListener(_eventName, listener) {
        events.push('listener');
        onOpen = listener;
        return { remove };
      },
      async getLaunchUrl() {
        events.push('launch');
        return { url: 'feelmyrythm://session/cold-room' };
      },
    };
    const paths: string[] = [];

    const unsubscribe = await subscribeToDeepLinks(source, (path) => paths.push(path));
    onOpen?.({ url: 'feelmyrythm://session/live-room' });

    expect(events).toEqual(['listener', 'launch']);
    expect(paths).toEqual(['/session/cold-room', '/session/live-room']);
    unsubscribe();
    expect(remove).toHaveBeenCalledOnce();
  });

  it('keeps the live listener when launch URL lookup fails', async () => {
    let onOpen: ((event: { url: string }) => void) | undefined;
    const source: DeepLinkSource = {
      async addListener(_eventName, listener) {
        onOpen = listener;
        return { remove: async () => undefined };
      },
      async getLaunchUrl() {
        throw new Error('launch lookup unavailable');
      },
    };
    const listener = vi.fn();

    await expect(subscribeToDeepLinks(source, listener)).resolves.toBeTypeOf('function');
    onOpen?.({ url: 'feelmyrythm://session/recovered-room' });

    expect(listener).toHaveBeenCalledWith('/session/recovered-room');
  });

  it('does not let an untrusted open event suppress a valid cold-launch URL', async () => {
    const source: DeepLinkSource = {
      async addListener(_eventName, listener) {
        listener({ url: 'https://example.com/feelmyrythm/session/untrusted' });
        return { remove: async () => undefined };
      },
      async getLaunchUrl() {
        return { url: 'feelmyrythm://session/trusted-room' };
      },
    };
    const listener = vi.fn();

    await subscribeToDeepLinks(source, listener);

    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledWith('/session/trusted-room');
  });

  it('does not dispatch the same cold-launch URL twice when native also emits appUrlOpen', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-14T12:00:00Z'));
    let onOpen: ((event: { url: string }) => void) | undefined;
    const launchUrl = 'feelmyrythm://session/cold-room';
    const source: DeepLinkSource = {
      async addListener(_eventName, listener) {
        onOpen = listener;
        return { remove: async () => undefined };
      },
      async getLaunchUrl() {
        return { url: launchUrl };
      },
    };
    const listener = vi.fn();

    await subscribeToDeepLinks(source, listener);
    onOpen?.({ url: launchUrl });

    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledWith('/session/cold-room');
    vi.advanceTimersByTime(1_001);
    onOpen?.({ url: launchUrl });
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe('native invitation handoff', () => {
  it('allows reopening the same invite when the device clock has moved backwards', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    let open!: (event: { url: string }) => void;
    const inbox = createDeepLinkInbox({
      async addListener(_event, listener) {
        open = listener;
        return { remove: async () => undefined };
      },
      getLaunchUrl: async () => undefined,
    });
    const navigate = vi.fn();
    await inbox.subscribe(navigate);
    open({ url: 'feelmyrythm://session/again' });
    vi.setSystemTime(1_000);
    open({ url: 'feelmyrythm://session/again' });
    expect(navigate).toHaveBeenCalledTimes(2);
  });

  it('forgets a queued route when a newer trusted link is invalid during authentication', async () => {
    let open!: (event: { url: string }) => void;
    const inbox = createDeepLinkInbox({
      async addListener(_event, listener) {
        open = listener;
        return { remove: async () => undefined };
      },
      getLaunchUrl: async () => undefined,
    });
    await inbox.prepare();
    open({ url: 'feelmyrythm://session/first' });
    open({ url: 'feelmyrythm://session/' });
    const navigate = vi.fn();
    const invalid = vi.fn();
    await inbox.subscribe(navigate, undefined, invalid);
    expect(invalid).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
    open({ url: 'feelmyrythm://session/first' });
    expect(navigate).toHaveBeenCalledWith('/session/first');
  });

  it('does not revive a delayed launch after a newer malformed app link', async () => {
    let finish!: (event: { url: string }) => void;
    const navigate = vi.fn();
    const invalid = vi.fn();
    const unsubscribe = await subscribeToDeepLinks(
      {
        async addListener(_event, listener) {
          listener({ url: 'feelmyrythm://session/extra/path' });
          return { remove: async () => undefined };
        },
        getLaunchUrl: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      },
      navigate,
      invalid,
    );
    finish({ url: 'feelmyrythm://session/stale' });
    await Promise.resolve();
    expect(navigate).not.toHaveBeenCalled();
    expect(invalid).toHaveBeenCalledOnce();
    unsubscribe();
  });

  it('keeps live links responsive when the initial URL is delayed and ignores its stale result', async () => {
    let open!: (event: { url: string }) => void;
    let resolveLaunch!: (launch: { url: string }) => void;
    const inbox = createDeepLinkInbox({
      async addListener(_name, listener) {
        open = listener;
        return { remove: async () => undefined };
      },
      getLaunchUrl: () =>
        new Promise((resolve) => {
          resolveLaunch = resolve;
        }),
    });
    const listener = vi.fn();
    const subscription = inbox.subscribe(listener);
    await vi.waitFor(() => expect(resolveLaunch).toBeDefined());
    open({ url: 'feelmyrythm://session/fresh' });
    expect(listener).toHaveBeenCalledWith('/session/fresh');
    resolveLaunch({ url: 'feelmyrythm://session/stale' });
    await subscription;
    expect(listener).toHaveBeenCalledOnce();
  });

  it('delivers one destination for a simultaneous app link and custom scheme', async () => {
    let open!: (event: { url: string }) => void;
    const inbox = createDeepLinkInbox({
      async addListener(_name, listener) {
        open = listener;
        return { remove: async () => undefined };
      },
      getLaunchUrl: async () => ({ url: 'https://bonifacio.work/feelmyrythm/session/same' }),
    });
    const listener = vi.fn();
    await inbox.subscribe(listener);
    open({ url: 'feelmyrythm://session/same' });
    expect(listener.mock.calls).toEqual([['/session/same']]);
    open({ url: 'feelmyrythm://session/other' });
    open({ url: 'feelmyrythm://session/same' });
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('processes the launch URL once across auth retries, then delivers only the latest queued invite', async () => {
    let open!: (event: { url: string }) => void;
    const getLaunchUrl = vi.fn(async () => ({ url: 'feelmyrythm://session/original' }));
    const inbox = createDeepLinkInbox({
      async addListener(_name, listener) {
        open = listener;
        return { remove: async () => undefined };
      },
      getLaunchUrl,
    });
    await inbox.prepare();
    const first = vi.fn();
    const stop = await inbox.subscribe(first);
    expect(first.mock.calls).toEqual([['/session/original']]);
    stop();
    const second = vi.fn();
    const stopAgain = await inbox.subscribe(second);
    expect(second).not.toHaveBeenCalled();
    stopAgain();
    open({ url: 'feelmyrythm://session/earlier' });
    open({ url: 'feelmyrythm://session/latest' });
    open({ url: 'feelmyrythm://sso/callback#code=ignored&state=ignored' });
    const aborted = new AbortController();
    const pending = inbox.subscribe(first, aborted.signal);
    aborted.abort();
    await pending;
    expect(first).toHaveBeenCalledOnce();
    await inbox.subscribe(second);
    expect(second.mock.calls).toEqual([['/session/latest']]);
    open({ url: 'feelmyrythm://session/active' });
    expect(second).toHaveBeenLastCalledWith('/session/active');
    expect(getLaunchUrl).toHaveBeenCalledOnce();
  });

  it('can retry a failed native registration without losing the cold launch', async () => {
    const addListener = vi
      .fn<DeepLinkSource['addListener']>()
      .mockRejectedValueOnce(new Error('bridge not ready'))
      .mockResolvedValue({ remove: async () => undefined });
    const inbox = createDeepLinkInbox({
      addListener,
      async getLaunchUrl() {
        return { url: 'feelmyrythm://session/ready' };
      },
    });
    await expect(inbox.prepare()).rejects.toThrow('bridge not ready');
    const listener = vi.fn();
    await inbox.subscribe(listener);
    expect(listener).toHaveBeenCalledWith('/session/ready');
  });
});

describe('native deep-link declarations', () => {
  it('declares exact Android login and settings credential routes', () => {
    const target = resolveMobileTarget({ PORTFOLIO_BRANCH: 'main', PORTFOLIO_AUTH_MODE: 'sso' });
    const manifest = readFileSync(
      new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url),
      'utf8',
    )
      .replaceAll('${mobileLinkHost}', target.host)
      .replaceAll('${mobileLinkScheme}', target.scheme);

    expect(manifest).toMatch(/android:host="settings"\s+android:scheme="feelmyrythm"/);
    expect(manifest).toMatch(
      /android:host="bonifacio\.work"\s+android:path="\/feelmyrythm\/login"\s+android:scheme="https"/,
    );
    expect(manifest).toMatch(
      /android:host="bonifacio\.work"\s+android:path="\/feelmyrythm\/settings"\s+android:scheme="https"/,
    );
    expect(manifest).not.toContain('android:pathPrefix="/feelmyrythm/settings/"');
  });
});
