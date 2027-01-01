// Paste into the development room's console before enabling its audio.
(() => {
  if (globalThis.garakClickProbe) throw new Error('Click probe already installed in this page');
  const { GainNode, AudioBufferSourceNode, AudioWorkletNode, URL, Blob, performance } = globalThis;
  const limit = 32768;
  const events = [];
  const schedules = [];
  const missedClicks = [];
  const frameGaps = [];
  const longTasks = [];
  const visibility = [];
  let previousFrameMs;
  let previousStamp;
  let raf;
  let observer;
  const visible = () => globalThis.document?.visibilityState ?? 'unknown';
  function onVisibility() {
    capture(visibility, { observedMs: performance.now(), state: visible() });
  }
  function onMissed({ detail }) {
    if (
      state !== 'ready' ||
      !detail ||
      !Number.isFinite(detail.audioTimeSec) ||
      !Number.isFinite(detail.observedAudioTimeSec)
    )
      return;
    const { audioTimeSec, observedAudioTimeSec, measure, pass, beatIndex, kind } = detail;
    capture(missedClicks, {
      audioTimeSec,
      observedAudioTimeSec,
      measure,
      pass,
      beatIndex,
      kind,
      observedMs: performance.now(),
    });
  }
  function observeFrame() {
    if (state !== 'ready') return;
    const observedMs = performance.now();
    if (previousFrameMs !== undefined && observedMs - previousFrameMs >= 50)
      capture(frameGaps, { startMs: previousFrameMs, endMs: observedMs, visibility: visible() });
    previousFrameMs = observedMs;
    raf = globalThis.requestAnimationFrame(observeFrame);
  }
  function startMonitoring() {
    globalThis.addEventListener?.('fmr:missed-click', onMissed);
    globalThis.document?.addEventListener?.('visibilitychange', onVisibility);
    onVisibility();
    if (globalThis.requestAnimationFrame) observeFrame();
    if (globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) {
      try {
        observer = new globalThis.PerformanceObserver((list) => {
          for (const { startTime, duration } of list.getEntries())
            capture(longTasks, { startMs: startTime, durationMs: duration });
        });
        observer.observe({ type: 'longtask' });
      } catch (error) {
        errors.push(String(error));
      }
    }
  }
  const errors = [];
  const gainConnect = GainNode.prototype.connect;
  const bufferStart = AudioBufferSourceNode.prototype.start;
  const processor = 'garak-recorded-clicks';
  let state = 'armed';
  let context;
  let gain;
  let node;
  let truncated = false;
  let timestampReadError = null;
  function capture(list, item) {
    if (list.length < limit) list.push(item);
    else truncated = true;
  }
  function observeSchedule(...args) {
    const result = bufferStart.apply(this, args);
    if (this.context === context) {
      const contextTimeSec = context.currentTime;
      const audioTimeSec = args[0] ?? 0;
      capture(schedules, {
        audioTimeSec,
        contextTimeSec,
        observedMs: performance.now(),
        leadMs: (audioTimeSec - contextTimeSec) * 1000,
      });
    }
    return result;
  }
  async function attach(master) {
    gain = master;
    // The observation branch writes silence. The app's original destination stays connected.
    const source = `
      registerProcessor('${processor}', class extends AudioWorkletProcessor {
        constructor() {
          super();
          this.next = 0;
          this.port.onmessage = () => { this.stopped = true; };
        }
        process(inputs) {
          if (this.stopped) return false;
          const samples = inputs[0]?.[0];
          if (samples) {
            for (let i = 0; i < samples.length; i++) {
              const frame = currentFrame + i;
              if (frame >= this.next && Math.abs(samples[i]) > 0.003) {
                this.port.postMessage(frame);
                this.next = frame + Math.ceil(sampleRate * 0.15);
              }
            }
          }
          return true;
        }
      });
    `;
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    try {
      await context.audioWorklet.addModule(url);
      if (state !== 'attaching') return;
      node = new AudioWorkletNode(context, processor, { outputChannelCount: [1] });
      node.port.onmessage = ({ data: frame }) => {
        const observedMs = performance.now();
        if (state !== 'ready') return;
        let stamp;
        if (timestampReadError === null) {
          try {
            stamp = context.getOutputTimestamp?.();
          } catch (error) {
            timestampReadError = String(error);
          }
        }
        const contextTimeSec = context.currentTime;
        const validStamp =
          Number.isFinite(stamp?.performanceTime) &&
          Number.isFinite(stamp?.contextTime) &&
          stamp.performanceTime > 0;
        const repeatedStamp =
          validStamp &&
          stamp.performanceTime === previousStamp?.performanceTime &&
          stamp.contextTime === previousStamp.contextTime;
        const renderedMs = (1000 * frame) / context.sampleRate;
        capture(events, {
          frame,
          observedMs,
          contextTimeSec,
          visibility: visible(),
          // Audio clock distance also includes rendering quantum and output buffering.
          frameAgeMs: contextTimeSec * 1000 - renderedMs,
          outputTimestampAgeMs: validStamp ? observedMs - stamp.performanceTime : null,
          repeatedOutputTimestamp: Boolean(repeatedStamp),
          estimatedOutputEpochMs: validStamp
            ? performance.timeOrigin + stamp.performanceTime + renderedMs - stamp.contextTime * 1000
            : null,
          outputContextTimeSec: stamp?.contextTime ?? null,
          outputPerformanceTimeMs: stamp?.performanceTime ?? null,
        });
        previousStamp = stamp;
      };
      gainConnect.call(gain, node);
      node.connect(context.destination);
      state = 'ready';
      startMonitoring();
    } catch (error) {
      errors.push(String(error));
      if (state !== 'stopped') state = 'failed';
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  function restoreConnect() {
    if (GainNode.prototype.connect !== observeConnect) return;
    if (ownConnect) Object.defineProperty(GainNode.prototype, 'connect', ownConnect);
    else delete GainNode.prototype.connect;
  }
  function observeConnect(...args) {
    const result = gainConnect.apply(this, args);
    if (state === 'armed' && args[0] === this.context.destination) {
      context = this.context;
      state = 'attaching';
      restoreConnect();
      void attach(this);
    }
    return result;
  }
  // Preserve an existing own connect method as well as the native inherited method.
  const ownConnect = Object.getOwnPropertyDescriptor(GainNode.prototype, 'connect');
  const status = () => ({
    state,
    clickCount: events.length,
    scheduleCount: schedules.length,
    missedClickCount: missedClicks.length,
    frameGapCount: frameGaps.length,
    longTaskSupported: Boolean(observer),
    longTaskCount: longTasks.length,
    truncated,
    sampleRate: context?.sampleRate ?? null,
    timestampSupported: typeof context?.getOutputTimestamp === 'function',
    timestampReadError,
    errors: [...errors],
  });
  globalThis.garakClickProbe = {
    status,
    currentTime: () => context?.currentTime ?? null,
    owns: (candidate) => context === candidate,
    export() {
      return {
        ...status(),
        timeOrigin: performance.timeOrigin,
        clicks: [...events],
        schedules: [...schedules],
        missedClicks: [...missedClicks],
        frameGaps: [...frameGaps],
        longTasks: [...longTasks],
        visibility: [...visibility],
      };
    },
    stop() {
      state = 'stopped';
      if (raf !== undefined) globalThis.cancelAnimationFrame?.(raf);
      observer?.disconnect();
      globalThis.removeEventListener?.('fmr:missed-click', onMissed);
      globalThis.document?.removeEventListener?.('visibilitychange', onVisibility);
      restoreConnect();
      if (AudioBufferSourceNode.prototype.start === observeSchedule)
        AudioBufferSourceNode.prototype.start = bufferStart;
      if (gain && node) {
        gain.disconnect(node);
        node.disconnect();
        node.port.postMessage('stop');
        node.port.close();
        node = undefined;
      }
    },
  };
  GainNode.prototype.connect = observeConnect;
  AudioBufferSourceNode.prototype.start = observeSchedule;
})();
