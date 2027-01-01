import { KeepAwake } from '@capacitor-community/keep-awake';
import { App } from '@capacitor/app';
import { Capacitor, registerPlugin, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { createDeepLinkInbox } from './deepLink';
import { saveFile } from './fileExport';
import { createWakeControl } from './wakeControl';
import { createNativeAudioEngine, type NativeAudioEngine } from './nativeAudio';

export { NativeAudioEngine, createNativeAudioEngine } from './nativeAudio';

export { platformStorage } from './secureStorage';

export interface CentralLoginResult {
  readonly code: string;
  readonly codeVerifier: string;
}

interface CentralAuthPlugin {
  start(): Promise<CentralLoginResult>;
  cancel(): Promise<void>;
  logout(): Promise<void>;
}

const centralAuth = registerPlugin<CentralAuthPlugin>('CentralAuth');
const wake = createWakeControl(KeepAwake);
const inbox = createDeepLinkInbox({
  addListener: (name, listener) => App.addListener(name, listener),
  // iOS delivers cold and warm appUrlOpen events, retaining them until a
  // listener appears. Its getLaunchUrl() keeps the old URL across page reloads.
  getLaunchUrl: () =>
    Capacitor.getPlatform() === 'ios' ? Promise.resolve(undefined) : App.getLaunchUrl(),
});
if (Capacitor.isNativePlatform()) {
  void App.addListener('appStateChange', ({ isActive }) => {
    if (isActive)
      void wake.resume().catch(() => console.warn('Screen wake state could not be restored.'));
  }).catch(() => console.warn('Screen wake lifecycle is unavailable.'));
  // Re-attempt a failed registration on subscription. Do not log callback URLs.
  void inbox.prepare().catch(() => undefined);
}

function requireCentralAuth() {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('CentralAuth'))
    throw new Error('이 앱에서는 중앙 로그인 창을 열 수 없습니다. 앱 업데이트를 확인해 주세요.');
  return centralAuth;
}

export interface NativeBridge {
  readonly native: boolean;
  readonly platform?: string;
  readonly nativeAudioAvailable: boolean;
  saveFile: typeof saveFile;
  keepAwake(): Promise<void>;
  allowSleep(): Promise<void>;
  beatHaptic(accent: 0 | 1 | 2): Promise<void>;
  setSystemBarsTheme(theme: 'dark' | 'light'): Promise<void>;
  onDeepLink(
    listener: (path: string) => void,
    signal?: AbortSignal,
    onInvalid?: () => void,
  ): Promise<() => void>;
  onBackButton(
    closeLayer: () => boolean,
    goBack: (() => void) | undefined,
    signal: AbortSignal,
  ): Promise<void>;
  startCentralLogin(): Promise<CentralLoginResult>;
  cancelCentralLogin(): Promise<void>;
  openCentralLogout(): Promise<void>;
  createAudioEngine?(options?: { volume?: number }): NativeAudioEngine | null;
}

export const nativeBridge: NativeBridge = {
  native: Capacitor.isNativePlatform(),
  platform: Capacitor.getPlatform(),
  get nativeAudioAvailable() {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('NativeAudio');
  },
  saveFile,
  async keepAwake() {
    if (Capacitor.isNativePlatform()) await wake.request(true);
  },
  async allowSleep() {
    if (Capacitor.isNativePlatform()) await wake.request(false);
  },
  async beatHaptic(accent) {
    if (!Capacitor.isNativePlatform()) return;
    await Haptics.impact({
      style:
        accent === 2 ? ImpactStyle.Heavy : accent === 1 ? ImpactStyle.Medium : ImpactStyle.Light,
    });
  },
  async setSystemBarsTheme(theme) {
    if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('SystemBars')) return;
    try {
      await SystemBars.setStyle({
        // Capacitor's Dark style means light content on a dark background.
        style: theme === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
      });
    } catch {
      // Theme changes must remain usable when a platform cannot update its system bars.
    }
  },
  async onDeepLink(listener, signal, onInvalid) {
    if (!Capacitor.isNativePlatform()) return () => undefined;
    return inbox.subscribe(listener, signal, onInvalid);
  },
  async onBackButton(closeLayer, goBack, signal) {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android' || signal.aborted)
      return;
    const handle = await App.addListener('backButton', ({ canGoBack }) => {
      if (signal.aborted || closeLayer()) return;
      if (canGoBack && goBack) goBack();
      else
        void App.minimizeApp().catch(() => console.warn('App could not move to the background.'));
    });
    if (signal.aborted) await handle.remove();
    else
      signal.addEventListener(
        'abort',
        () => {
          void handle.remove().catch(() => console.warn('App back listener could not be removed.'));
        },
        { once: true },
      );
  },
  async startCentralLogin() {
    const result = await requireCentralAuth().start();
    const valid = (value: unknown) =>
      typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
    if (!valid(result?.code) || !valid(result.codeVerifier))
      throw new Error('중앙 로그인 응답을 확인할 수 없습니다. 다시 로그인해 주세요.');
    return { code: result.code, codeVerifier: result.codeVerifier };
  },
  async cancelCentralLogin() {
    if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('CentralAuth'))
      await centralAuth.cancel();
  },
  async openCentralLogout() {
    await requireCentralAuth().logout();
  },
  createAudioEngine(options) {
    return createNativeAudioEngine(options);
  },
};
