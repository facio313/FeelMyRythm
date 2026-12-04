import { noteValueInQuarterNotes, type TempoSection } from '@feelmyrythm/core';
import type { ScoreRegion } from '../lib/musicxml-layout';
import type { MetronomePosition } from '../lib/useMetronome';

export function ScoreBeatGuide({
  region,
  position,
  section,
  pickupBeats,
}: {
  region: ScoreRegion;
  position: MetronomePosition;
  section: TempoSection;
  pickupBeats: number | undefined;
}) {
  if (position.isCountIn || position.isWaiting || position.isResting) return null;
  const count = pickupBeats ?? position.beatCount;
  const index = position.beatIndex - (position.beatCount - count);
  if (index < 0 || index >= count) return null;
  const { x, y, w, h } = region.rect;
  const quarter = index * noteValueInQuarterNotes(section.beatUnit);
  // A sustained note can span several beats. Keep the cursor on its written column.
  const column = region.noteColumns?.findLast((entry) => entry.quarters <= quarter + 1e-7);
  return column ? (
    <line
      className="score-beat-guide"
      aria-hidden="true"
      x1={column.x}
      x2={column.x}
      y1={y}
      y2={y + h}
    />
  ) : (
    <line
      className="score-beat-guide"
      aria-hidden="true"
      x1={x + (w * index) / count}
      x2={x + (w * (index + 1)) / count}
      y1={y + h}
      y2={y + h}
    />
  );
}
