import { readPracticeDefaults } from './practiceDefaults';
import { median } from '@feelmyrythm/core';

export const TAP_MODE_KEY = 'fmr.tapTempoMode';
export type TapMode = 'full-range' | 'classic';

export function readTapMode(): TapMode {
  return readPracticeDefaults().tapMode;
}

// Use one monotonic clock for press timing and feedback expiry (rAF timestamps).
export function measureTap(previous: readonly number[], pressedAt?: number) {
  const activatedAt = performance.now();
  const mode = readTapMode();
  const now = mode === 'full-range' ? (pressedAt ?? activatedAt) : activatedAt;
  return { ...recordTempoTap(previous, now, mode), activatedAt };
}

export function recordTempoTap(previous: readonly number[], now: number, mode: TapMode) {
  const intervals = (times: readonly number[]) =>
    times.slice(1).map((time, index) => time - times[index]!);
  const last = previous.at(-1);
  // The longest interval that rounds to 20 BPM. Once a faster pulse is established,
  // preserve the familiar two-second break between independent attempts.
  const slowest = 60_000 / 19.5;
  const maxGap =
    mode === 'classic'
      ? 2000
      : previous.length < 2
        ? slowest
        : Math.min(slowest, Math.max(2000, median(intervals(previous)) * 1.5));
  if (last === undefined || now < last || now - last > maxGap) {
    return { taps: [now], bpm: null };
  }
  const taps = [...previous.slice(-7), now];
  const periods = intervals(taps);
  const period =
    mode === 'classic'
      ? periods.sort((a, b) => a - b)[Math.floor(periods.length / 2)]!
      : median(periods);
  const rawBpm = 60_000 / period;
  const bpm = mode === 'classic' ? rawBpm : Math.round(rawBpm);
  return { taps, bpm: bpm >= 20 && bpm <= 400 ? bpm : null };
}
