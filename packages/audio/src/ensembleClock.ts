import {
  canCancelScheduledAudio,
  type AudioEngine,
  type AudioOutputTimestamp,
  type CancellableAudioEngine,
} from './engine.js';

// The browser audio rendering thread continues while JavaScript is paused.
// A pinned room can pre-schedule four 120 BPM beats and cancel them on stop.
export const ENSEMBLE_LOOKAHEAD_SEC = 2;
const MAX_CORRECTION_PER_SECOND = 0.008;

interface ReservedClick {
  score: number;
  device: number;
}

// The rendering thread owns a click once scheduled. Between two reserved
// clicks both the display and cancellation must use that same time mapping.
function interpolate(value: number, from: number, to: number, a: number, b: number) {
  if (value === from) return a;
  if (value === to) return b;
  return a + ((value - from) / (to - from)) * (b - a);
}

function limitCorrection(error: number, seconds: number) {
  const step = seconds * MAX_CORRECTION_PER_SECOND;
  return Math.min(step, Math.max(-step, error));
}

/** In a room the score clock follows server time. The output device's clock can
 * move relative to it after playback starts, e.g. when the output buffer changes. */
export function followEnsembleOutput(
  engine: AudioEngine,
  initial: AudioOutputTimestamp | undefined,
  initialServerOffsetMs: number,
  latestServerOffsetMs?: () => number,
  observe?: (value: {
    deviceTimeSec: number;
    outputPhaseDeltaMs: number;
    serverDeltaMs: number;
    targetMs: number;
    shiftMs: number;
    playbackShiftMs: number;
  }) => void,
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
  const reserved: ReservedClick[] = [];
  let cursor: ReservedClick = { score: lastCheck, device: lastCheck };
  let hasScheduled = false;

  function scoreTime(device: number) {
    while (reserved.length && reserved[0]!.device <= device) cursor = reserved.shift()!;
    const next = reserved[0];
    let score: number;
    if (next) {
      score = interpolate(device, cursor.device, next.device, cursor.score, next.score);
    } else if (hasScheduled) {
      // Through rests the elapsed time is measured on the device. Use the
      // shortest possible score interval to maintain the same rate bound.
      const elapsed = device - cursor.device;
      const error = shift - (cursor.device - cursor.score);
      score =
        cursor.score + elapsed - limitCorrection(error, elapsed / (1 + MAX_CORRECTION_PER_SECOND));
    } else {
      score = Math.max(cursor.score, device - shift);
    }
    cursor = { score, device };
    return score;
  }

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
              shift += limitCorrection(error, Math.min(elapsed, 0.5));
            }
            const score = scoreTime(deviceTime);
            observe?.({
              deviceTimeSec: deviceTime,
              outputPhaseDeltaMs:
                (stamp.audioTimeSec - stamp.performanceTimeMs / 1000 - initialPhase) * 1000,
              serverDeltaMs: serverOffset - initialServerOffsetMs,
              targetMs: target * 1000,
              shiftMs: shift * 1000,
              playbackShiftMs: (deviceTime - score) * 1000,
            });
            return score;
          }
        }
      }
      return scoreTime(deviceTime);
    },
    scheduleClick(time, kind) {
      // A delayed worker can now reserve several subdivisions together. Bound
      // correction by the interval between clicks, not the delay between ticks.
      const previous = reserved.at(-1) ?? cursor;
      const interval = time - previous.score;
      const previousShift = previous.device - previous.score;
      const device =
        time + previousShift + limitCorrection(shift - previousShift, Math.max(0, interval));
      engine.scheduleClick(device, kind);
      if (interval > 0) reserved.push({ score: time, device });
      hasScheduled = true;
    },
    cancelScheduledFrom(time) {
      const index = reserved.findIndex((click) => click.score >= time);
      const prior = (index < 0 ? reserved.at(-1) : reserved[index - 1]) ?? cursor;
      const next = reserved[index];
      const device =
        next && time >= prior.score
          ? interpolate(time, prior.score, next.score, prior.device, next.device)
          : prior.device + (time - prior.score);
      engine.cancelScheduledFrom(device);
      if (index >= 0) reserved.length = index;
    },
    outputLatency: () => engine.outputLatency(),
    start: () => engine.start(),
    stop() {
      reserved.length = 0;
      engine.stop();
    },
  };
  return adapted;
}
