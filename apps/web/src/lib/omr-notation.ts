import { createScoreMeasureClock, type TempoMap } from '@feelmyrythm/core';
import { children, firstChild } from './musicxml-elements';
import type { MusicXmlPart } from './musicxml-accompaniment';
import { canonicalMeasureNumber } from './scoreApi';

export interface MeasureNotation {
  kind: 'notes' | 'rests' | 'fullRest' | 'empty';
  meterQuarters?: number;
  /** A silent alignment slot without a corresponding bar in this part of the source. */
  alignmentGap?: true;
}

/** Only an explicit, unambiguous time signature can supply a source bar length. */
export function readReviewMeter(attributes: Element): number | undefined {
  const times = [...children(attributes, 'time')];
  if (
    times.length !== 1 ||
    times[0]!.hasAttribute('number') ||
    firstChild(times[0]!, 'senza-misura')
  )
    return undefined;
  const signature = times[0]!;
  const beats = [...children(signature, 'beats')];
  const units = [...children(signature, 'beat-type')];
  if (!beats.length || beats.length !== units.length) return undefined;
  let length = 0;
  for (const [i, count] of beats.entries()) {
    const terms = count.textContent?.trim().split(/\s*\+\s*/);
    const unit = units[i]!.textContent?.trim() ?? '';
    if (!terms?.every((term) => /^[1-9]\d*$/.test(term)) || !/^[1-9]\d*$/.test(unit))
      return undefined;
    length += (terms.reduce((total, n) => total + Number(n), 0) * 4) / Number(unit);
  }
  return Number.isFinite(length) && length > 0 && length <= 1024 ? length : undefined;
}

export interface MeasureToReview {
  scoreMeasure: number;
  canonical?: number;
  reason: 'empty' | 'alignmentGap' | 'restsOnly' | 'short' | 'long';
  written: number;
  expected?: number;
  basis?: 'map' | 'xml';
}

interface BarRange {
  first: number;
  last: number;
}

function sourceRange(part: MusicXmlPart): BarRange | undefined {
  const first = part.measures.findIndex((measure) => !measure.notation?.alignmentGap);
  if (first < 0) return undefined;
  let last = part.measures.length - 1;
  while (last > first && part.measures[last]!.notation?.alignmentGap) last--;
  return { first: first + 1, last: last + 1 };
}

function outside(range: BarRange, overlap?: BarRange): BarRange[] {
  if (!overlap) return [range];
  const edges = [];
  if (range.first < overlap.first) edges.push({ first: range.first, last: overlap.first - 1 });
  if (range.last > overlap.last) edges.push({ first: overlap.last + 1, last: range.last });
  return edges;
}

/** Written ordinals include a pickup or full rest exactly once, as in playback. */
export function omrPartCoverage(part: MusicXmlPart, offset: number, totalMeasures?: number) {
  const source = sourceRange(part);
  if (totalMeasures === undefined) return { source };
  const practice = { first: 1, last: totalMeasures };
  const first = source && Math.max(practice.first, source.first + offset);
  const last = source && Math.min(practice.last, source.last + offset);
  const overlap =
    first !== undefined && last !== undefined && first <= last ? { first, last } : undefined;
  const sourceOverlap = overlap && { first: overlap.first - offset, last: overlap.last - offset };
  return {
    source,
    practice: {
      total: totalMeasures,
      overlap,
      uncovered: outside(practice, overlap),
      outsideMap: source ? outside(source, sourceOverlap) : [],
    },
  };
}

export function findOmrMeasureIssues(parts: MusicXmlPart[], offset: number, map?: TempoMap) {
  const clock = map && createScoreMeasureClock(map);
  const quarters = new Map<number, number>();
  const issues = new Map<string, MeasureToReview[]>();
  for (const part of parts) {
    const rows: MeasureToReview[] = [];
    const writtenRange = sourceRange(part);
    for (const [i, measure] of part.measures.entries()) {
      const notation = measure.notation;
      if (!notation || notation.kind === 'fullRest') continue;
      const scoreMeasure = i + 1;
      if (
        notation.alignmentGap &&
        (!writtenRange || scoreMeasure < writtenRange.first || scoreMeasure > writtenRange.last)
      )
        continue;
      const number = canonicalMeasureNumber(scoreMeasure, offset);
      const canonical =
        number !== undefined && (!map || number <= map.totalMeasures) ? number : undefined;
      const written = measure.durationQuarters;
      const useMap = Boolean(map && canonical !== undefined);
      let expected = notation.meterQuarters;
      if (clock && useMap && canonical !== undefined) {
        if (!quarters.has(canonical)) quarters.set(canonical, clock(canonical).lengthQuarters);
        expected = quarters.get(canonical);
      }
      let reason: MeasureToReview['reason'];
      if (notation.alignmentGap) reason = 'alignmentGap';
      else if (notation.kind === 'empty') reason = 'empty';
      else if (expected === undefined && notation.kind === 'rests') reason = 'restsOnly';
      else if (expected !== undefined && written > 0 && Math.abs(written - expected) > 1e-7)
        reason = written < expected ? 'short' : 'long';
      else continue;
      rows.push({
        scoreMeasure,
        ...(canonical !== undefined ? { canonical } : {}),
        reason,
        written,
        ...(expected === undefined ? {} : { expected, basis: useMap ? 'map' : 'xml' }),
      });
    }
    if (rows.length) issues.set(part.id, rows);
  }
  return issues;
}
