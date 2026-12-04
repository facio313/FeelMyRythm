import { createScoreMeasureClock, type TempoMap } from '@feelmyrythm/core';
import { children, firstChild } from './musicxml-elements';
import type { MusicXmlPart } from './musicxml-accompaniment';
import { canonicalMeasureNumber } from './scoreApi';

export interface MeasureNotation {
  kind: 'notes' | 'rests' | 'fullRest' | 'empty';
  meterQuarters?: number;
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
  reason: 'empty' | 'restsOnly' | 'short' | 'long';
  written: number;
  expected?: number;
  basis?: 'map' | 'xml';
}

export function findOmrMeasureIssues(parts: MusicXmlPart[], offset: number, map?: TempoMap) {
  const clock = map && createScoreMeasureClock(map);
  const quarters = new Map<number, number>();
  const issues = new Map<string, MeasureToReview[]>();
  for (const part of parts) {
    const rows: MeasureToReview[] = [];
    for (const [i, measure] of part.measures.entries()) {
      const notation = measure.notation;
      if (!notation || notation.kind === 'fullRest') continue;
      const scoreMeasure = i + 1;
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
      if (notation.kind === 'empty') reason = 'empty';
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
