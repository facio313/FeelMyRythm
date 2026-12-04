// Paste into the development room's console before enabling its audio.
(() => {
  if (globalThis.garakClickProbe) throw new Error('Click probe already installed in this page');
  const { GainNode, AudioBufferSourceNode, AudioWorkletNode, URL, Blob, performance } = globalThis;
  const limit = 32768;
  const events = [];
  const schedules = [];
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
    if (this.context === context)
      capture(schedules, { audioTimeSec: args[0] ?? 0, contextTimeSec: context.currentTime });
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
        capture(events, {
          frame,
          observedMs,
          contextTimeSec: context.currentTime,
          outputContextTimeSec: stamp?.contextTime ?? null,
          outputPerformanceTimeMs: stamp?.performanceTime ?? null,
        });
      };
      gainConnect.call(gain, node);
      node.connect(context.destination);
      state = 'ready';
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
    truncated,
    sampleRate: context?.sampleRate ?? null,
    timestampSupported: typeof context?.getOutputTimestamp === 'function',
    timestampReadError,
    errors: [...errors],
  });
  globalThis.garakClickProbe = {
    status,
    export() {
      return {
        ...status(),
        timeOrigin: performance.timeOrigin,
        clicks: [...events],
        schedules: [...schedules],
      };
    },
    stop() {
      state = 'stopped';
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
