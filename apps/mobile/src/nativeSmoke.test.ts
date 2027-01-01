import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const script = readFileSync(new URL('../scripts/smoke/playback.mjs', import.meta.url), 'utf8');

const ios = {
  id: 'work.bonifacio.feelmyrythm.dev',
  platform: 'ios',
  protocol: 'capacitor:',
  host: 'dev.app.feelmyrythm.local',
  central: false,
};
const release = {
  ...ios,
  id: 'work.bonifacio.feelmyrythm',
  host: 'app.feelmyrythm.local',
  central: true,
};
const android = { platform: 'android', protocol: 'https:' };

it('does not start checking the bridge from the static startup placeholder', () => {
  const available = vi.fn();
  const context = createContext({
    document: { querySelector: (selector: string) => (selector === '#root > *' ? {} : null) },
    Capacitor: { Plugins: {}, isPluginAvailable: available },
  });
  expect(runInContext(script, context)).toBe('booting');
  expect(available).not.toHaveBeenCalled();
});

it.each([
  ['#root .startup-placeholder', 'booting:placeholder'],
  ['#pwa-security-heading', 'booting:startup'],
  ['#root .loading-panel', 'booting:session'],
  ['#main-content .play-button:disabled', 'booting:map'],
  ['#root .loading-panel [role="alert"]', 'failed:session-screen'],
  ['[role="alert"] #pwa-security-heading', 'failed:startup-screen'],
])('reports only the startup stage for %s', (match, result) => {
  const context = createContext({
    document: {
      querySelector: (selector: string) => (selector === match ? { textContent: 'private' } : null),
    },
  });
  expect(runInContext(script, context)).toBe(result);
});

it('reports an outstanding bridge call without repeating the request', () => {
  const getInfo = vi.fn(() => new Promise(() => {}));
  const context = createContext({
    document: { querySelector: (selector: string) => selector.includes('.play-button') },
    Capacitor: { Plugins: { App: { getInfo } }, isPluginAvailable: () => true },
  });
  expect(runInContext(script, context)).toBe('running:identity');
  expect(runInContext(script, context)).toBe('running:identity');
  expect(getInfo).toHaveBeenCalledTimes(1);
});

it.each<[string, string, typeof ios]>([
  ['normal', 'passed', ios],
  ['ios-central', 'passed', release],
  ['android-local', 'passed', { ...ios, ...android }],
  ['android-central', 'passed', { ...release, ...android }],
  ['missing-plugin', 'failed:plugin', ios],
  ['unknown-app', 'failed:identity', { ...ios, id: 'unknown' }],
  ['wrong-host', 'failed:origin', { ...ios, host: release.host }],
  ['wrong-scheme', 'failed:origin', { ...release, protocol: 'https:' }],
  ['not-native', 'failed:origin', { ...ios, platform: 'web' }],
  ['unexpected-auth', 'failed:central-auth', { ...ios, central: true }],
  ['missing-auth', 'failed:central-auth', { ...release, ...android, central: false }],
  ['release-shows-play', 'failed:startup', release],
  ['local-shows-login', 'failed:startup', ios],
  ['early-stop', 'failed:natural-end', ios],
  ['stale-session', 'failed:natural-end', ios],
  ['accept-after-stop', 'failed:stop', ios],
])('detects %s results in the installed-app playback check', async (scenario, outcome, device) => {
  let stopped: ((event: { reason: string; playbackId: number }) => void) | undefined;
  let clock = 0;
  let playing = false;
  const plugin = {
    addListener: vi.fn(async (_name: string, action: typeof stopped) => {
      stopped = action;
      return { remove: vi.fn() };
    }),
    start: vi.fn(async () => {
      playing = true;
      return { nativeTimeSec: 5, startTimeSec: 4.95, outputLatencySec: 0.02 };
    }),
    scheduleClicks: vi.fn(async ({ clicks }: { clicks: unknown[] }) => {
      if (!playing && scenario !== 'accept-after-stop') throw new Error('stopped');
      if (clicks.length) {
        clock = scenario === 'early-stop' ? 500 : 1600;
        stopped?.({ reason: 'naturalEnd', playbackId: scenario === 'stale-session' ? 3000 : 3001 });
        playing = false;
      }
    }),
    stop: vi.fn(async () => {
      playing = false;
    }),
  };
  const login =
    scenario === 'local-shows-login' ||
    (device.id === release.id && scenario !== 'release-shows-play');
  const context = createContext({
    document: {
      querySelector: (selector: string) =>
        selector.includes(login ? 'central-login-title' : 'play-button') ? {} : null,
    },
    location: { protocol: device.protocol, host: device.host },
    performance: { now: () => clock },
    Capacitor: {
      Plugins: { NativeAudio: plugin, App: { getInfo: async () => ({ id: device.id }) } },
      getPlatform: () => device.platform,
      isPluginAvailable: (name: string) =>
        name === 'CentralAuth' ? device.central : scenario !== 'missing-plugin',
    },
  });
  runInContext(script, context);
  await vi.waitFor(() => expect(runInContext(script, context)).toBe(outcome));
  if (outcome === 'passed') {
    expect(plugin.start).toHaveBeenCalledTimes(2);
    expect(plugin.start).toHaveBeenCalledWith({ playbackId: 3001, volume: 0 });
    expect(playing).toBe(false);
  } else if (
    [
      'failed:plugin',
      'failed:identity',
      'failed:origin',
      'failed:central-auth',
      'failed:startup',
    ].includes(outcome)
  ) {
    expect(plugin.start).not.toHaveBeenCalled();
  }
});
