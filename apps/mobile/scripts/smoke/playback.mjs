// Evaluated by the Android instrumentation and iOS simulator only, in the running app's WebView.
(() => {
  const host = globalThis;
  if (host.__fmrPlaybackSmoke) return host.__fmrPlaybackSmoke;
  const cap = host.Capacitor;
  // The static placeholder is also a child of #root. Wait for the fresh-install action.
  const login = !!host.document.querySelector(
    '#root [aria-labelledby="central-login-title"] button:not(:disabled)',
  );
  const play = !!host.document.querySelector('#main-content .play-button:not(:disabled)');
  if (!login && !play) {
    if (host.document.querySelector('#root .loading-panel [role="alert"]'))
      return 'failed:session-screen';
    if (host.document.querySelector('[role="alert"] #pwa-security-heading'))
      return 'failed:startup-screen';
    if (host.document.querySelector('#root .startup-placeholder')) return 'booting:placeholder';
    if (host.document.querySelector('#pwa-security-heading')) return 'booting:startup';
    if (host.document.querySelector('#root .loading-panel')) return 'booting:session';
    if (host.document.querySelector('#main-content .play-button:disabled')) return 'booting:map';
    return 'booting';
  }
  if (!cap?.Plugins) return 'booting:bridge';
  if (
    !['App', 'NativeAudio', 'FileExport', 'SecureStorage'].every((name) =>
      cap.isPluginAvailable(name),
    )
  ) {
    return 'failed:plugin';
  }
  const audio = cap.Plugins.NativeAudio;
  let phase = 'identity';
  function enter(next) {
    phase = next;
    host.__fmrPlaybackSmoke = 'running:' + phase;
  }
  async function verify() {
    // Check the installed shell without opening a browser or reading any credentials.
    enter('identity');
    const { id } = await cap.Plugins.App.getInfo();
    const central = id === 'work.bonifacio.feelmyrythm';
    if (!central && id !== 'work.bonifacio.feelmyrythm.dev') return false;
    enter('origin');
    const platform = cap.getPlatform();
    const protocol = platform === 'ios' ? 'capacitor:' : platform === 'android' ? 'https:' : null;
    const hostname = central ? 'app.feelmyrythm.local' : 'dev.app.feelmyrythm.local';
    if (host.location.protocol !== protocol || host.location.host !== hostname) return false;
    enter('central-auth');
    if (cap.isPluginAvailable('CentralAuth') !== central) return false;
    enter('startup');
    if (central ? !login || play : !play || login) return false;
    enter('listener');
    let signal;
    const stopped = new Promise((resolve) => {
      signal = resolve;
    });
    const events = [];
    const listener = await audio.addListener('stopped', (event) => {
      events.push(event);
      signal(event);
    });
    try {
      enter('start');
      const before = host.performance.now();
      const { nativeTimeSec, startTimeSec, outputLatencySec } = await audio.start({
        playbackId: 3001,
        volume: 0,
      });
      if (
        ![nativeTimeSec, startTimeSec, outputLatencySec].every(Number.isFinite) ||
        nativeTimeSec < startTimeSec ||
        outputLatencySec < 0 ||
        events.length
      )
        return false;
      enter('schedule');
      await audio.scheduleClicks({
        clicks: [
          { kind: 'countIn', atTimeSec: nativeTimeSec + 0.2 },
          { kind: 'downbeat', atTimeSec: nativeTimeSec + 0.4 },
        ],
        endTimeSec: nativeTimeSec + 1.6,
      });
      enter('natural-end');
      const event = await stopped;
      if (
        event.playbackId !== 3001 ||
        event.reason !== 'naturalEnd' ||
        host.performance.now() - before < 1500
      )
        return false;
      enter('restart');
      const next = await audio.start({ playbackId: 3002, volume: 0 });
      await audio.scheduleClicks({ clicks: [], endTimeSec: next.nativeTimeSec + 10 });
      enter('stop');
      await audio.stop();
      // A stopped engine must reject new audio until the next successful start.
      try {
        await audio.scheduleClicks({ clicks: [], endTimeSec: next.nativeTimeSec + 12 });
        return false;
      } catch {
        return events.length === 1;
      }
    } finally {
      await audio.stop();
      await listener.remove();
    }
  }
  void verify()
    .then((passed) => {
      host.__fmrPlaybackSmoke = passed ? 'passed' : 'failed:' + phase;
    })
    .catch(() => {
      host.__fmrPlaybackSmoke = 'failed:' + phase;
    });
  return host.__fmrPlaybackSmoke;
})();
