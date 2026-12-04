import { median } from '@feelmyrythm/core';

export const TAP_MODE_KEY = 'fmr.tapTempoMode';
export type TapMode = 'full-range' | 'classic';

export function readTapMode(): TapMode {
  return localStorage.getItem(TAP_MODE_KEY) === 'classic' ? 'classic' : 'full-range';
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

export function recordSectionTempoTap(previous: readonly number[], now: number, mode: TapMode) {
  if (mode !== 'classic') return recordTempoTap(previous, now, mode);
  // Older editor versions used the mean interval and clamped the result to the supported range.
  const last = previous.at(-1);
  if (last === undefined || now <= last || now - last > 2000) return { taps: [now], bpm: null };
  const taps = [...previous.slice(-7), now];
  const mean = (now - taps[0]!) / (taps.length - 1);
  return { taps, bpm: Math.max(20, Math.min(400, Math.round(60_000 / mean))) };
}
