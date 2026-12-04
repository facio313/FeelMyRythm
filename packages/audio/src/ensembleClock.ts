import {
  canCancelScheduledAudio,
  type AudioEngine,
  type AudioOutputTimestamp,
  type CancellableAudioEngine,
} from './engine.js';

export const ENSEMBLE_LOOKAHEAD_SEC = 0.75;

/** In a room the score clock follows server time. The output device's clock can
 * move relative to it after playback starts, e.g. when the output buffer changes. */
export function followEnsembleOutput(
  engine: AudioEngine,
  initial: AudioOutputTimestamp | undefined,
  initialServerOffsetMs: number,
  latestServerOffsetMs?: () => number,
): AudioEngine {
  if (
    !initial ||
    !engine.outputTimestamp ||
    !canCancelScheduledAudio(engine) ||
    engine.schedulingStrategy === 'entireTimeline'
  )
    return engine;
  const initialPhase = initial.audioTimeSec - initial.performanceTimeMs / 1000;
  let lastCheck = engine.now();
  let lastFrame = initial.performanceTimeMs;
  let shift = 0;
  const samples: number[] = [];

  const adapted: CancellableAudioEngine = {
    now() {
      const deviceTime = engine.now();
      const elapsed = deviceTime - lastCheck;
      if (elapsed >= 0.25) {
        lastCheck = deviceTime;
        const stamp = engine.outputTimestamp?.();
        const serverOffset = latestServerOffsetMs?.() ?? initialServerOffsetMs;
        if (stamp && stamp.performanceTimeMs > lastFrame && Number.isFinite(serverOffset)) {
          lastFrame = stamp.performanceTimeMs;
          samples.push(
            stamp.audioTimeSec -
              stamp.performanceTimeMs / 1000 -
              initialPhase -
              (serverOffset - initialServerOffsetMs) / 1000,
          );
          if (samples.length > 3) samples.shift();
          if (samples.length === 3) {
            const target = [...samples].sort((a, b) => a - b)[1]!;
            const error = target - shift;
            if (Math.abs(error) > 0.0005) {
              // Change future intervals gradually (at most 4ms per 500ms beat).
              // A long suspension must not jump the displayed score backwards.
              const step = Math.min(elapsed, 0.5) * 0.008;
              shift += Math.min(step, Math.max(-step, error));
            }
          }
        }
      }
      return deviceTime - shift;
    },
    scheduleClick: (time, kind) => engine.scheduleClick(time + shift, kind),
    cancelScheduledFrom: (time) => engine.cancelScheduledFrom(time + shift),
    outputLatency: () => engine.outputLatency(),
    start: () => engine.start(),
    stop: () => engine.stop(),
  };
  return adapted;
}
