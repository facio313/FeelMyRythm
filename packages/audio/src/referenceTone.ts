import { assertFiniteNumber } from './errors.js';
import { closeBrowserAudioContext, createBrowserAudioContext } from './webAudioEngine.js';

export const REFERENCE_TONE_SECONDS = 4;
const level = 0.06;
const attackSec = 0.025;
const releaseSec = 0.045;
// Let output latency and the immediate acoustic tail pass before reopening microphone input.
const silentTailSec = 0.15;

export interface TunerReferenceTone {
  setFrequency(frequency: number): void;
  stop(): void;
  dispose(): void;
}

export function playTunerReferenceTone(
  frequency: number,
  onFinished: (error?: Error) => void,
): TunerReferenceTone {
  assertFiniteNumber(frequency, 'frequency');
  if (frequency <= 0) throw new RangeError('Reference frequency must be positive.');
  const context = createBrowserAudioContext();
  let oscillator: OscillatorNode | undefined;
  let gain: GainNode | undefined;
  let closed = false;
  let releasing = false;
  let started = context.state === 'running';
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  function finish(error?: Error, notify = true) {
    if (closed) return;
    closed = true;
    clearTimeout(watchdog);
    context.removeEventListener('statechange', stateChanged);
    if (oscillator) {
      oscillator.onended = null;
      oscillator.disconnect();
    }
    gain?.disconnect();
    void closeBrowserAudioContext(context).catch(() => undefined);
    if (notify) onFinished(error);
  }

  function stateChanged() {
    if (context.state === 'running') started = true;
    else if (started || context.state === 'closed') finish();
  }

  try {
    oscillator = context.createOscillator();
    gain = context.createGain();
    const start = context.currentTime;
    const end = start + REFERENCE_TONE_SECONDS;
    oscillator.type = 'triangle';
    oscillator.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(level, start + attackSec);
    gain.gain.setValueAtTime(level, end - releaseSec);
    gain.gain.linearRampToValueAtTime(0, end);
    oscillator.connect(gain).connect(context.destination);
    oscillator.onended = () => finish();
    oscillator.start(start);
    oscillator.stop(end + silentTailSec);
    context.addEventListener('statechange', stateChanged);
    // Audio-clock stop above owns the sound duration. Also release a suspended context if resume stalls.
    watchdog = setTimeout(
      () => finish(new Error('Reference audio did not finish.')),
      (REFERENCE_TONE_SECONDS + 2) * 1000,
    );
    if (!started)
      void context.resume().catch(() => finish(new Error('Reference audio could not start.')));

    return {
      setFrequency(hz) {
        if (!closed && !releasing)
          oscillator?.frequency.setTargetAtTime(hz, context.currentTime, 0.004);
      },
      stop() {
        if (closed || releasing) return;
        releasing = true;
        const now = context.currentTime;
        if (context.state !== 'running') {
          finish();
          return;
        }
        if (now >= end - releaseSec) return;
        const amplitude = level * Math.min(1, Math.max(0, (now - start) / attackSec));
        gain!.gain.cancelScheduledValues(now);
        gain!.gain.setValueAtTime(amplitude, now);
        gain!.gain.linearRampToValueAtTime(0, now + releaseSec);
        oscillator!.stop(now + releaseSec + silentTailSec);
      },
      dispose() {
        finish();
      },
    };
  } catch (error) {
    finish(undefined, false);
    throw error;
  }
}
