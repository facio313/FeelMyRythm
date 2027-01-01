import { beforeEach, describe, expect, it, vi } from 'vitest';

const capacitorState = vi.hoisted(() => ({
  isNativePlatform: vi.fn(() => false),
  getPlatform: vi.fn(() => 'android'),
  addListener:
    vi.fn<
      (
        name: string,
        action: (event: { canGoBack: boolean }) => void,
      ) => Promise<{ remove(): Promise<void> }>
    >(),
  minimizeApp: vi.fn(async () => undefined),
  isPluginAvailable: vi.fn(() => false),
  setStyle: vi.fn(async (_options: { style: string }) => undefined),
  centralAuth: {
    start: vi.fn<() => Promise<{ code: string; codeVerifier: string }>>(),
    cancel: vi.fn(async () => undefined),
    logout: vi.fn(async () => undefined),
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: capacitorState.isNativePlatform,
    getPlatform: capacitorState.getPlatform,
    isPluginAvailable: capacitorState.isPluginAvailable,
  },
  SystemBars: { setStyle: capacitorState.setStyle },
  SystemBarsStyle: {
    Dark: 'DARK',
    Light: 'LIGHT',
  },
  registerPlugin: vi.fn((name: string) =>
    name === 'CentralAuth' ? capacitorState.centralAuth : {},
  ),
}));

vi.mock('@capacitor-community/keep-awake', () => ({
  KeepAwake: { keepAwake: vi.fn(), allowSleep: vi.fn() },
}));
vi.mock('@capacitor/app', () => ({ App: capacitorState }));
vi.mock('@capacitor/haptics', () => ({
  Haptics: { impact: vi.fn() },
  ImpactStyle: { Heavy: 'HEAVY', Medium: 'MEDIUM', Light: 'LIGHT' },
}));

import { nativeBridge } from './nativeBridge';

describe('iOS document replacement', () => {
  it('delivers the retained app event and never reopens the previous user’s launch URL', async () => {
    let open!: (event: { url: string }) => void;
    let retained = 'feelmyrythm://session/invited';
    const app = {
      getLaunchUrl: vi.fn(async () => ({ url: 'feelmyrythm://session/old' })),
      async addListener(name: string, listener: typeof open) {
        if (name === 'appUrlOpen') {
          open = listener;
          if (retained) listener({ url: retained });
          retained = '';
        }
        return { remove: async () => undefined };
      },
    };
    capacitorState.isNativePlatform.mockReturnValue(true);
    capacitorState.getPlatform.mockReturnValue('ios');
    vi.doMock('@capacitor/app', () => ({ App: app }));
    try {
      vi.resetModules();
      const first = (await import('./nativeBridge')).nativeBridge;
      const original = vi.fn();
      const unsubscribe = await first.onDeepLink(original);
      expect(original.mock.calls).toEqual([['/session/invited']]);
      unsubscribe();
      vi.resetModules();
      const replacement = (await import('./nativeBridge')).nativeBridge;
      const next = vi.fn();
      await replacement.onDeepLink(next);
      expect(next).not.toHaveBeenCalled();
      open({ url: 'https://bonifacio.work/feelmyrythm/session/new' });
      expect(next.mock.calls).toEqual([['/session/new']]);
      expect(app.getLaunchUrl).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock('@capacitor/app');
      capacitorState.getPlatform.mockReturnValue('android');
      capacitorState.isNativePlatform.mockReturnValue(false);
      vi.resetModules();
    }
  });
});

describe('Android back navigation', () => {
  beforeEach(() => {
    capacitorState.minimizeApp.mockClear();
  });

  it('gives layers priority over history and keeps a root activity in the background', async () => {
    capacitorState.isNativePlatform.mockReturnValue(true);
    const remove = vi.fn(async () => undefined);
    capacitorState.addListener.mockResolvedValueOnce({ remove });
    const controller = new AbortController();
    const close = vi.fn(() => false).mockReturnValueOnce(true);
    const goBack = vi.fn();
    await nativeBridge.onBackButton(close, goBack, controller.signal);
    const [name, back] = capacitorState.addListener.mock.lastCall!;
    expect(name).toBe('backButton');
    back({ canGoBack: true });
    expect(goBack).not.toHaveBeenCalled();
    back({ canGoBack: true });
    expect(goBack).toHaveBeenCalledOnce();
    expect(capacitorState.minimizeApp).not.toHaveBeenCalled();
    back({ canGoBack: false });
    expect(capacitorState.minimizeApp).toHaveBeenCalledOnce();
    controller.abort();
    back({ canGoBack: true });
    expect(goBack).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledOnce();
  });

  it('minimizes on the signed-out prompt even with previous authenticated browser history', async () => {
    capacitorState.isNativePlatform.mockReturnValue(true);
    capacitorState.addListener.mockResolvedValueOnce({ remove: async () => undefined });
    const controller = new AbortController();
    await nativeBridge.onBackButton(() => false, undefined, controller.signal);
    const [, back] = capacitorState.addListener.mock.lastCall!;
    back({ canGoBack: true });
    expect(capacitorState.minimizeApp).toHaveBeenCalledOnce();
    controller.abort();
  });

  it('removes a listener that resolves after a route has already unmounted', async () => {
    capacitorState.isNativePlatform.mockReturnValue(true);
    const remove = vi.fn(async () => undefined);
    capacitorState.addListener.mockResolvedValueOnce({ remove });
    const controller = new AbortController();
    const subscription = nativeBridge.onBackButton(() => false, vi.fn(), controller.signal);
    controller.abort();
    await subscription;
    expect(remove).toHaveBeenCalledOnce();
  });
});

describe('central login bridge', () => {
  it('never opens the native login or logout path in the browser', async () => {
    capacitorState.isNativePlatform.mockReturnValue(false);
    await expect(nativeBridge.startCentralLogin()).rejects.toThrow();
    await expect(nativeBridge.openCentralLogout()).rejects.toThrow();
    await expect(nativeBridge.cancelCentralLogin()).resolves.toBeUndefined();
  });
  it('accepts only a code and verifier from the dedicated native plugin', async () => {
    capacitorState.isNativePlatform.mockReturnValue(true);
    capacitorState.isPluginAvailable.mockImplementation((name?: string) => name === 'CentralAuth');
    const attempt = { code: 'c'.repeat(43), codeVerifier: 'v'.repeat(43) };
    capacitorState.centralAuth.start.mockResolvedValueOnce({ ...attempt, code: 'invalid' });
    await expect(nativeBridge.startCentralLogin()).rejects.toThrow('중앙 로그인 응답');
    capacitorState.centralAuth.start.mockResolvedValueOnce(attempt);
    await expect(nativeBridge.startCentralLogin()).resolves.toEqual(attempt);
    await nativeBridge.cancelCentralLogin();
    await nativeBridge.openCentralLogout();
    expect(capacitorState.centralAuth.cancel).toHaveBeenCalledOnce();
    expect(capacitorState.centralAuth.logout).toHaveBeenCalledOnce();
  });
});

describe('native system bar theme', () => {
  beforeEach(() => {
    capacitorState.isNativePlatform.mockReset().mockReturnValue(false);
    capacitorState.isPluginAvailable.mockReset().mockReturnValue(false);
    capacitorState.setStyle.mockReset().mockResolvedValue(undefined);
  });

  it('does nothing in a browser or when the native plugin is unavailable', async () => {
    await expect(nativeBridge.setSystemBarsTheme('dark')).resolves.toBeUndefined();
    expect(capacitorState.isPluginAvailable).not.toHaveBeenCalled();
    expect(capacitorState.setStyle).not.toHaveBeenCalled();

    capacitorState.isNativePlatform.mockReturnValue(true);
    await expect(nativeBridge.setSystemBarsTheme('light')).resolves.toBeUndefined();
    expect(capacitorState.isPluginAvailable).toHaveBeenCalledWith('SystemBars');
    expect(capacitorState.setStyle).not.toHaveBeenCalled();
  });

  it('uses light content for dark UI and dark content for light UI', async () => {
    capacitorState.isNativePlatform.mockReturnValue(true);
    capacitorState.isPluginAvailable.mockReturnValue(true);

    await nativeBridge.setSystemBarsTheme('dark');
    await nativeBridge.setSystemBarsTheme('light');

    expect(capacitorState.setStyle).toHaveBeenNthCalledWith(1, { style: 'DARK' });
    expect(capacitorState.setStyle).toHaveBeenNthCalledWith(2, { style: 'LIGHT' });
  });

  it('contains native plugin failures so theme controls stay responsive', async () => {
    capacitorState.isNativePlatform.mockReturnValue(true);
    capacitorState.isPluginAvailable.mockReturnValue(true);
    capacitorState.setStyle.mockRejectedValueOnce(new Error('native unavailable'));

    await expect(nativeBridge.setSystemBarsTheme('dark')).resolves.toBeUndefined();
  });
});
