import { expandTimeline } from '@feelmyrythm/core';
import { expect, it } from 'vitest';
import { createDefaultTempoMap } from './defaultTempoMap';
import {
  type DisplayTimeline,
  queueDisplayTimeline,
  releasePastTimelines,
  timelineAt,
} from './displayTimeline';

function binding(revision: number, anchorAudioTime: number): DisplayTimeline {
  const map = createDefaultTempoMap('local', revision);
  map.sections[0]!.bpm = 90 + revision;
  const timeline = expandTimeline(map);
  return {
    timeline,
    sections: map.sections,
    anchorAudioTime,
    anchorTimelineTimeSec: timeline.entries[revision - 1]!.startTimeSec,
  };
}

it.each([-100, 0, 100])(
  'keeps only live bindings through 50 edits with %i ms visual offset',
  (ms) => {
    const offset = ms / 1000;
    let active = binding(1, 0);
    const current = [active];
    for (let measure = 2; measure <= 51; measure++) {
      const boundary =
        active.anchorAudioTime +
        active.timeline.entries[measure - 1]!.startTimeSec -
        active.anchorTimelineTimeSec;
      const next = binding(measure, boundary);
      // Multiple changes to the same upcoming bar replace one another.
      queueDisplayTimeline(current, binding(measure, boundary));
      queueDisplayTimeline(current, next);
      expect(current).toHaveLength(2);
      for (const delta of [-0.15, -0.05, 0.05, 0.15]) {
        const audible = boundary + delta;
        const visible = audible + offset;
        releasePastTimelines(current, audible, visible);
        expect(timelineAt(current, audible)).toBe(audible < boundary ? active : next);
        expect(timelineAt(current, visible)).toBe(visible < boundary ? active : next);
      }
      expect(current).toHaveLength(1);
      expect(current[0]).toBe(next);
      active = next;
    }
  },
);
