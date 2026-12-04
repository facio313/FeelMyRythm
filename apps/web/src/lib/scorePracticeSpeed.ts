import type { Beat, PerformanceTimeline, TimelineHold } from '@feelmyrythm/core';
import type { TimelineTone } from '@feelmyrythm/audio';

export const MIN_PRACTICE_SPEED = 25;
export const ORIGINAL_SPEED = 100;

export function practiceSpeedRatio(percent: number): number {
  if (!Number.isInteger(percent) || percent < MIN_PRACTICE_SPEED || percent > ORIGINAL_SPEED)
    throw new RangeError('연습 속도는 25~100% 사이의 정수로 설정해 주세요.');
  return percent / ORIGINAL_SPEED;
}

/** Scale the expanded performance, including explicit silence, without editing score metadata. */
export function scaleScoreTimeline(
  source: PerformanceTimeline,
  percent: number,
): PerformanceTimeline {
  const ratio = practiceSpeedRatio(percent);
  if (ratio === 1) return source;
  const beat = <T extends Beat>(value: T): T => ({
    ...value,
    timeSec: value.timeSec / ratio,
    ...(value.bpm === undefined ? {} : { bpm: value.bpm * ratio }),
  });
  const hold = (value: TimelineHold): TimelineHold => ({
    startTimeSec: value.startTimeSec / ratio,
    endTimeSec: value.endTimeSec / ratio,
  });
  return {
    ...source,
    totalDurationSec: source.totalDurationSec / ratio,
    entries: source.entries.map((entry) => ({
      ...entry,
      startTimeSec: entry.startTimeSec / ratio,
      beats: entry.beats.map(beat),
      ...(entry.fermata ? { fermata: hold(entry.fermata) } : {}),
      ...(entry.breath ? { breath: hold(entry.breath) } : {}),
      ...(entry.resumeCountIn ? { resumeCountIn: entry.resumeCountIn.map(beat) } : {}),
    })),
  };
}

export function scaleScoreTones(tones: TimelineTone[], percent: number): TimelineTone[] {
  const ratio = practiceSpeedRatio(percent);
  if (ratio === 1) return tones;
  return tones.map((tone) => ({
    ...tone,
    timeSec: tone.timeSec / ratio,
    durationSec: tone.durationSec / ratio,
  }));
}
