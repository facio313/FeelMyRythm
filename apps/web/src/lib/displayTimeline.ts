import type { PerformanceTimeline, TempoSection } from '@feelmyrythm/core';

/** The meter and beat unit must move with their scheduled timeline. */
export interface DisplayTimeline {
  timeline: PerformanceTimeline;
  sections: readonly TempoSection[];
  anchorTimelineTimeSec: number;
  anchorAudioTime: number;
}

export function queueDisplayTimeline(current: DisplayTimeline[], replacement: DisplayTimeline) {
  while (
    current.length &&
    current[current.length - 1]!.anchorAudioTime >= replacement.anchorAudioTime
  )
    current.pop();
  current.push(replacement);
}

export function timelineAt(current: readonly DisplayTimeline[], audioTime: number) {
  return current.findLast((entry) => entry.anchorAudioTime <= audioTime) ?? current[0];
}

/** The audible position and the offset visual position can straddle a boundary. */
export function releasePastTimelines(
  current: DisplayTimeline[],
  audioTime: number,
  visualTime: number,
) {
  const earliest = Math.min(audioTime, visualTime);
  while (current.length > 1 && current[1]!.anchorAudioTime <= earliest) current.shift();
}
