import { buildCountIn, expandTimeline, seekPoint } from '../../../packages/core/src/timeline';
import { assertValidTempoMap, beatsPerMeasure } from '../../../packages/core/src/validation';
import type { PracticeLoop } from '../../../packages/core/src/types';

function required<T>(item: T | undefined): T {
  if (item === undefined) throw new RangeError('박자와 속도가 있는 마디가 필요합니다.');
  return item;
}

// Called with JSON arguments, never with source code from an imported file or peer.
export function compile(json: string, start: number, loopJSON: string, countIn: boolean): string {
  const map: unknown = JSON.parse(json);
  assertValidTempoMap(map);
  const practiceLoop = JSON.parse(loopJSON) as PracticeLoop | null;
  const timeline = expandTimeline(map, practiceLoop ? { practiceLoop } : {});
  const anchor = practiceLoop ? 0 : seekPoint(timeline, start);
  const intro = countIn ? buildCountIn(map, anchor, timeline) : [];
  // A written 6/8 may have two dotted-quarter clicks. Keep both quantities.
  const meters = new Map(
    map.sections.map((section) => [
      section.id,
      { ...section.timeSignature, count: Math.round(beatsPerMeasure(section)) },
    ]),
  );
  const events: number[][] = [];
  const origin = intro[0]?.timeSec ?? anchor;
  const entries = timeline.entries.filter((entry) => entry.startTimeSec >= anchor);
  function emit(
    entry: (typeof entries)[number],
    time: number,
    index: number,
    kind: number,
    bpm: number,
  ) {
    const meter = required(meters.get(entry.sectionId));
    events.push([
      time - origin,
      entry.measureNumber,
      index,
      meter.count,
      kind,
      bpm,
      entry.pass,
      meter.num,
      meter.denom,
    ]);
  }
  function cue(time: number, index: number, entry: (typeof entries)[number]) {
    emit(entry, time, index, 4, required(entry.beats[0]?.bpm));
  }
  for (const beat of intro) cue(beat.timeSec, beat.beatIndex, required(entries[0]));
  entries.forEach((entry, i) => {
    for (const beat of entry.beats) {
      emit(
        entry,
        beat.timeSec,
        beat.beatIndex,
        beat.isSubdivision ? 3 : beat.accent,
        required(beat.bpm),
      );
    }
    for (const beat of entry.resumeCountIn ?? [])
      cue(beat.timeSec, beat.beatIndex, required(entries[i + 1]));
  });
  return JSON.stringify({
    duration: timeline.totalDurationSec - origin,
    total: map.totalMeasures,
    events,
  });
}
