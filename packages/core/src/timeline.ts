import { TimelineExpansionError } from './errors.js';
import { compileMeasureTempos } from './measure-tempo.js';
import type {
  Accent,
  Beat,
  CodaDirective,
  DaCapoDirective,
  DalSegnoDirective,
  ExpandTimelineOptions,
  LocateResult,
  MeasureExpression,
  PerformanceTimeline,
  PracticeLoop,
  RepeatDirective,
  TempoMap,
  TempoSection,
  TimelineMeasure,
} from './types.js';
import { assertValidTempoMap, beatsPerMeasure, noteValueInQuarterNotes } from './validation.js';

const DEFAULT_MAX_ENTRIES = 100_000;
const MAX_PRACTICE_CLICKS = 250_000;
const TIME_EPSILON_SEC = 1e-9;

export function tempoAtMeasureStart(map: TempoMap, measure: number): number {
  assertValidTempoMap(map);
  if (!Number.isInteger(measure) || measure < 1 || measure > map.totalMeasures) {
    throw new RangeError('measure must be a measure in the map');
  }
  return compileMeasureTempos(map, beatsPerMeasure).bpmAt(measure);
}

interface RepeatPassContext {
  repeat: RepeatDirective;
  pass: number;
}

interface MeasureTiming {
  beatOffset: number;
  beatCount: number;
  nominalBeatStart: number;
}

interface SectionTiming {
  section: TempoSection;
  totalBeats: number;
  measures: Map<number, MeasureTiming>;
}

type NavigationDirective = DaCapoDirective | DalSegnoDirective;

interface NavigationPoint {
  directive: NavigationDirective;
  triggerIndex: number;
  order: number;
}

function isStrictlyInside(inner: RepeatDirective, outer: RepeatDirective): boolean {
  return (
    inner.startMeasure >= outer.startMeasure &&
    inner.endMeasure <= outer.endMeasure &&
    (inner.startMeasure !== outer.startMeasure || inner.endMeasure !== outer.endMeasure)
  );
}

function directRepeatsInRange(
  repeats: readonly RepeatDirective[],
  startMeasure: number,
  endMeasure: number,
  container?: RepeatDirective,
): RepeatDirective[] {
  const candidates = repeats.filter(
    (repeat) =>
      repeat !== container &&
      repeat.startMeasure >= startMeasure &&
      repeat.endMeasure <= endMeasure,
  );

  return candidates
    .filter(
      (candidate) =>
        !candidates.some((other) => other !== candidate && isStrictlyInside(candidate, other)),
    )
    .sort((left, right) => left.startMeasure - right.startMeasure);
}

function isIncludedByVoltas(measure: number, contexts: readonly RepeatPassContext[]): boolean {
  return contexts.every(({ repeat, pass }) => {
    const coveringEndings = (repeat.endings ?? []).filter(
      (ending) => ending.measures[0] <= measure && measure <= ending.measures[1],
    );
    return (
      coveringEndings.length === 0 ||
      coveringEndings.some((ending) => ending.forPass.includes(pass))
    );
  });
}

function buildRepeatRoute(map: TempoMap, maxEntries: number): number[] {
  const repeats = map.jumps.filter((jump): jump is RepeatDirective => jump.type === 'repeat');
  const route: number[] = [];

  const append = (measure: number): void => {
    if (route.length >= maxEntries) {
      throw new TimelineExpansionError(
        `Timeline expansion exceeded maxEntries (${String(maxEntries)}) while applying repeats`,
      );
    }
    route.push(measure);
  };

  const expandSpan = (
    startMeasure: number,
    endMeasure: number,
    contexts: readonly RepeatPassContext[],
    container?: RepeatDirective,
  ): void => {
    const directRepeats = directRepeatsInRange(repeats, startMeasure, endMeasure, container);
    let childIndex = 0;
    let measure = startMeasure;

    while (measure <= endMeasure) {
      const child = directRepeats[childIndex];
      if (child !== undefined && child.startMeasure === measure) {
        for (let pass = 1; pass <= child.times; pass += 1) {
          expandSpan(
            child.startMeasure,
            child.endMeasure,
            [...contexts, { repeat: child, pass }],
            child,
          );
        }
        measure = child.endMeasure + 1;
        childIndex += 1;
        continue;
      }

      if (isIncludedByVoltas(measure, contexts)) append(measure);
      measure += 1;
    }
  };

  expandSpan(1, map.totalMeasures, []);
  return route;
}

function firstIndexOfMeasure(route: readonly number[], measure: number): number {
  return route.findIndex((candidate) => candidate === measure);
}

function lastIndexOfMeasure(route: readonly number[], measure: number): number {
  for (let index = route.length - 1; index >= 0; index -= 1) {
    if (route[index] === measure) return index;
  }
  return -1;
}

function applyNavigation(
  map: TempoMap,
  repeatRoute: readonly number[],
  maxEntries: number,
): number[] {
  const navigationPoints: NavigationPoint[] = map.jumps
    .map((directive, order): NavigationPoint | undefined => {
      if (directive.type !== 'dc' && directive.type !== 'ds') return undefined;
      const triggerIndex = lastIndexOfMeasure(repeatRoute, directive.atMeasure);
      if (triggerIndex < 0) {
        throw new TimelineExpansionError(
          `${directive.type.toUpperCase()} measure ${String(directive.atMeasure)} is absent after volta expansion`,
        );
      }
      return { directive, triggerIndex, order };
    })
    .filter((point): point is NavigationPoint => point !== undefined)
    .sort((left, right) => left.order - right.order);

  const coda = map.jumps.find((directive): directive is CodaDirective => directive.type === 'coda');
  const executedNavigation = new Set<number>();
  let activeFine: number | undefined;
  let codaArmed = false;
  let codaUsed = false;
  let routeIndex = 0;
  const result: number[] = [];

  while (routeIndex < repeatRoute.length) {
    if (result.length >= maxEntries) {
      throw new TimelineExpansionError(
        `Timeline expansion exceeded maxEntries (${String(maxEntries)}) while applying navigation jumps`,
      );
    }

    const measure = repeatRoute[routeIndex];
    if (measure === undefined) break;
    result.push(measure);

    if (activeFine === measure) break;

    if (codaArmed && !codaUsed && coda !== undefined && measure === coda.toCodaMeasure) {
      let codaIndex = repeatRoute.findIndex(
        (candidate, index) => index > routeIndex && candidate === coda.codaMeasure,
      );
      if (codaIndex < 0) codaIndex = firstIndexOfMeasure(repeatRoute, coda.codaMeasure);
      if (codaIndex < 0) {
        throw new TimelineExpansionError(
          `Coda measure ${String(coda.codaMeasure)} is absent after volta expansion`,
        );
      }
      codaUsed = true;
      routeIndex = codaIndex;
      continue;
    }

    const navigation = navigationPoints.find(
      (point) => point.triggerIndex === routeIndex && !executedNavigation.has(point.order),
    );
    if (navigation !== undefined) {
      executedNavigation.add(navigation.order);
      activeFine = navigation.directive.alFine;
      codaArmed = navigation.directive.alCoda === true;

      if (navigation.directive.type === 'dc') {
        routeIndex = 0;
      } else {
        const segnoIndex = firstIndexOfMeasure(repeatRoute, navigation.directive.segnoMeasure);
        if (segnoIndex < 0) {
          throw new TimelineExpansionError(
            `Segno measure ${String(navigation.directive.segnoMeasure)} is absent after volta expansion`,
          );
        }
        routeIndex = segnoIndex;
      }
      continue;
    }

    routeIndex += 1;
  }

  return result;
}

function sectionForMeasure(map: TempoMap, measure: number): TempoSection {
  let low = 0;
  let high = map.sections.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const section = map.sections[middle];
    if (section === undefined) break;
    if (measure < section.startMeasure) high = middle - 1;
    else if (measure > section.endMeasure) low = middle + 1;
    else return section;
  }
  throw new TimelineExpansionError(`No tempo section covers measure ${String(measure)}`);
}

/** Take the first start-to-end passage, retaining only visits inside the written bounds. */
function selectPracticeRoute(route: number[], loop: PracticeLoop, totalMeasures: number): number[] {
  const { startMeasure, endMeasure, times } = loop;
  if (
    !Number.isInteger(startMeasure) ||
    !Number.isInteger(endMeasure) ||
    startMeasure < 1 ||
    endMeasure < startMeasure ||
    endMeasure > totalMeasures
  ) {
    throw new RangeError('Practice range must be an inclusive interval within the score');
  }
  if (!Number.isInteger(times) || times < 1 || times > 8) {
    throw new RangeError('Practice repetitions must be an integer from 1 to 8');
  }
  const start = route.indexOf(startMeasure);
  const end = start === -1 ? -1 : route.indexOf(endMeasure, start);
  if (end === -1) {
    throw new TimelineExpansionError(
      'The score does not visit the selected practice boundaries in order',
    );
  }
  return route
    .slice(start, end + 1)
    .filter((measure) => measure >= startMeasure && measure <= endMeasure);
}

function measurePolicies(section: TempoSection, measure: number, expression?: MeasureExpression) {
  return expression ?? (measure === section.endMeasure ? section : undefined);
}

// Count the actual clicks before allocating beat objects, including reentry cues across loop boundaries.
function checkPracticeSize(
  map: TempoMap,
  route: number[],
  plays: number,
  expressions: ReadonlyMap<number, MeasureExpression>,
) {
  const length = route.length * plays;
  const startSection = sectionForMeasure(map, route[0]!);
  let clicks = map.countIn.measures * Math.round(beatsPerMeasure(startSection));
  for (let i = 0; i < length; i++) {
    const measure = route[i % route.length]!;
    const section = sectionForMeasure(map, measure);
    const policies = measurePolicies(section, measure, expressions.get(measure));
    const primary =
      measure === 1 && map.anacrusis ? map.anacrusis.beats : Math.round(beatsPerMeasure(section));
    const subdivision = section.subdivision ?? 1;
    clicks += primary * subdivision - (policies?.fermata ? subdivision - 1 : 0);
    if (i + 1 < length && policies?.breath?.countIn) {
      const nextSection = sectionForMeasure(map, route[(i + 1) % route.length]!);
      clicks += map.countIn.measures * Math.round(beatsPerMeasure(nextSection));
    }
    if (clicks > MAX_PRACTICE_CLICKS) {
      throw new TimelineExpansionError(
        `Practice range exceeds ${String(MAX_PRACTICE_CLICKS)} clicks`,
      );
    }
  }
}

function createSectionTimings(map: TempoMap): Map<string, SectionTiming> {
  const timings = new Map<string, SectionTiming>();
  for (const section of map.sections) {
    const fullBeatCount = Math.round(beatsPerMeasure(section));
    const measures = new Map<number, MeasureTiming>();
    const anacrusisBeats = map.anacrusis?.beats;
    let beatOffset = 0;
    for (let measure = section.startMeasure; measure <= section.endMeasure; measure += 1) {
      const isPickup = measure === 1 && anacrusisBeats !== undefined;
      const beatCount = isPickup ? anacrusisBeats : fullBeatCount;
      const nominalBeatStart = isPickup ? fullBeatCount - beatCount : 0;
      measures.set(measure, { beatOffset, beatCount, nominalBeatStart });
      beatOffset += beatCount;
    }
    timings.set(section.id, { section, totalBeats: beatOffset, measures });
  }
  return timings;
}

function tempoAt(sectionTiming: SectionTiming, beatPosition: number): number {
  const { section, totalBeats } = sectionTiming;
  if (section.tempoChange?.type === 'aTempo') return section.tempoChange.targetBpm;
  const targetBpm = section.tempoChange?.targetBpm ?? section.bpm;
  return section.bpm + ((targetBpm - section.bpm) * beatPosition) / totalBeats;
}

/** Integrates 60 / BPM over score-beat position for continuous linear BPM changes. */
function durationBetween(sectionTiming: SectionTiming, startBeat: number, endBeat: number): number {
  const { section, totalBeats } = sectionTiming;
  if (section.tempoChange?.type === 'aTempo') {
    return (60 * (endBeat - startBeat)) / section.tempoChange.targetBpm;
  }
  const targetBpm = section.tempoChange?.targetBpm ?? section.bpm;
  const slope = (targetBpm - section.bpm) / totalBeats;
  if (Math.abs(slope) < Number.EPSILON) return (60 * (endBeat - startBeat)) / section.bpm;

  const startBpm = section.bpm + slope * startBeat;
  const endBpm = section.bpm + slope * endBeat;
  return (60 / slope) * Math.log(endBpm / startBpm);
}

function accentPattern(section: TempoSection, fullBeatCount: number): Accent[] {
  if (section.accentPattern !== undefined) return section.accentPattern;
  return Array.from({ length: fullBeatCount }, (_, index): Accent => (index === 0 ? 2 : 0));
}

function resolveMeasureTiming(
  map: TempoMap,
  measureNumber: number,
  sectionTimings: ReadonlyMap<string, SectionTiming>,
  tempoPlan: ReturnType<typeof compileMeasureTempos>,
  expression: MeasureExpression | undefined,
) {
  const section = sectionForMeasure(map, measureNumber);
  let sectionTiming = sectionTimings.get(section.id);
  let measureTiming = sectionTiming?.measures.get(measureNumber);
  if (sectionTiming === undefined || measureTiming === undefined) {
    throw new TimelineExpansionError(`Missing timing data for measure ${String(measureNumber)}`);
  }

  const override = tempoPlan.timingAt(measureNumber);
  if (override) {
    sectionTiming = {
      ...sectionTiming,
      section: {
        ...section,
        bpm: override.startBpm,
        tempoChange: { type: override.type, targetBpm: override.targetBpm },
      },
      totalBeats: override.totalBeats,
    };
    measureTiming = { ...measureTiming, beatOffset: override.beatOffset };
  }

  const fullBeatCount = Math.round(beatsPerMeasure(section));
  const fermata = measurePolicies(section, measureNumber, expression)?.fermata;
  const heldBeat = (fermata?.beat ?? fullBeatCount) - 1 - measureTiming.nominalBeatStart;
  const heldScoreBeat = measureTiming.beatOffset + heldBeat;
  const extraDuration = fermata
    ? durationBetween(sectionTiming, heldScoreBeat, heldScoreBeat + 1) * fermata.extraBeats
    : 0;

  return {
    section,
    sectionTiming,
    measureTiming,
    fullBeatCount,
    fermata,
    heldBeat,
    heldScoreBeat,
    extraDuration,
  };
}

/** Converts offsets in a written measure (quarter notes) to local performance seconds. */
export function createScoreMeasureClock(map: TempoMap) {
  assertValidTempoMap(map);
  const timings = createSectionTimings(map);
  const tempos = compileMeasureTempos(map, beatsPerMeasure);
  const expressions = new Map((map.measureExpressions ?? []).map((item) => [item.measure, item]));
  return (measure: number) => {
    const { section, sectionTiming, measureTiming, heldBeat, extraDuration } = resolveMeasureTiming(
      map,
      measure,
      timings,
      tempos,
      expressions.get(measure),
    );
    const quartersPerBeat = noteValueInQuarterNotes(section.beatUnit);
    const lengthQuarters = measureTiming.beatCount * quartersPerBeat;
    return {
      lengthQuarters,
      secondsAt(quarters: number): number {
        if (!Number.isFinite(quarters) || quarters < 0 || quarters > lengthQuarters) {
          throw new RangeError('Written position is outside the measure');
        }
        const beat = quarters / quartersPerBeat;
        // Stretch notes inside a held beat and preserve silence after the measure.
        const hold = extraDuration * Math.min(1, Math.max(0, beat - heldBeat));
        return (
          durationBetween(
            sectionTiming,
            measureTiming.beatOffset,
            measureTiming.beatOffset + beat,
          ) + hold
        );
      },
    };
  };
}

function createTimelineMeasure(
  map: TempoMap,
  measureNumber: number,
  pass: number,
  startTimeSec: number,
  sectionTimings: ReadonlyMap<string, SectionTiming>,
  tempoPlan: ReturnType<typeof compileMeasureTempos>,
  expression: MeasureExpression | undefined,
): { entry: TimelineMeasure; durationSec: number } {
  const {
    section,
    sectionTiming,
    measureTiming,
    fullBeatCount,
    fermata,
    heldBeat,
    heldScoreBeat,
    extraDuration,
  } = resolveMeasureTiming(map, measureNumber, sectionTimings, tempoPlan, expression);
  const accents = accentPattern(section, fullBeatCount);
  const subdivision = section.subdivision ?? 1;
  const beats: Beat[] = [];

  for (let localBeat = 0; localBeat < measureTiming.beatCount; localBeat += 1) {
    const nominalBeat = measureTiming.nominalBeatStart + localBeat;
    const scoreBeat = measureTiming.beatOffset + localBeat;
    for (let sub = 0; sub < subdivision; sub += 1) {
      if (fermata && localBeat === heldBeat && sub > 0) continue;
      const fraction = sub / subdivision;
      beats.push({
        timeSec:
          startTimeSec +
          durationBetween(sectionTiming, measureTiming.beatOffset, scoreBeat + fraction) +
          (localBeat > heldBeat ? extraDuration : 0),
        accent: sub === 0 ? (accents[nominalBeat] ?? 0) : 0,
        isSubdivision: sub !== 0,
        beatIndex: nominalBeat,
        subdivisionIndex: sub,
        bpm: tempoAt(sectionTiming, scoreBeat + fraction),
      });
    }
  }

  let durationSec = durationBetween(
    sectionTiming,
    measureTiming.beatOffset,
    measureTiming.beatOffset + measureTiming.beatCount,
  );
  const entry: TimelineMeasure = {
    measureNumber,
    pass,
    sectionId: section.id,
    startTimeSec,
    beats,
  };
  if (fermata) {
    const heldBeatDuration = durationBetween(sectionTiming, heldScoreBeat, heldScoreBeat + 1);
    const holdStart =
      startTimeSec + durationBetween(sectionTiming, measureTiming.beatOffset, heldScoreBeat);
    durationSec += extraDuration;
    entry.fermata = {
      startTimeSec: holdStart,
      endTimeSec: holdStart + heldBeatDuration + extraDuration,
    };
  }
  return { entry, durationSec };
}

export function expandTimeline(
  map: TempoMap,
  options: ExpandTimelineOptions = {},
): PerformanceTimeline {
  assertValidTempoMap(map);
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
    throw new RangeError('maxEntries must be a positive integer');
  }

  const repeatRoute = buildRepeatRoute(map, maxEntries);
  const scoreRoute = applyNavigation(map, repeatRoute, maxEntries);
  const loop = options.practiceLoop;
  const route = loop ? selectPracticeRoute(scoreRoute, loop, map.totalMeasures) : scoreRoute;
  const visits = route.length * (loop?.times ?? 1);
  if (visits > maxEntries) {
    throw new TimelineExpansionError(`Practice range exceeds maxEntries (${String(maxEntries)})`);
  }
  if (route.length === 0) {
    throw new TimelineExpansionError('TempoMap expands to an empty performance timeline');
  }

  const expressions = new Map((map.measureExpressions ?? []).map((item) => [item.measure, item]));
  if (loop) checkPracticeSize(map, route, loop.times, expressions);
  const sectionTimings = createSectionTimings(map);
  const tempoPlan = compileMeasureTempos(map, beatsPerMeasure);
  const passes = new Map<number, number>();
  const entries: TimelineMeasure[] = [];
  let timelineTime = 0;

  for (let routeIndex = 0; routeIndex < visits; routeIndex++) {
    const measureNumber = route[routeIndex % route.length]!;
    const pass = (passes.get(measureNumber) ?? 0) + 1;
    passes.set(measureNumber, pass);
    const { entry, durationSec } = createTimelineMeasure(
      map,
      measureNumber,
      pass,
      timelineTime,
      sectionTimings,
      tempoPlan,
      expressions.get(measureNumber),
    );
    if (loop) entry.practiceIteration = 1 + Math.floor(routeIndex / route.length);
    entries.push(entry);
    timelineTime += durationSec;
    const section = sectionForMeasure(map, measureNumber);
    const expression = expressions.get(measureNumber);
    const breath = measurePolicies(section, measureNumber, expression)?.breath;
    if (breath) {
      entry.breath = { startTimeSec: timelineTime, endTimeSec: timelineTime + breath.durationSec };
      timelineTime += breath.durationSec;
      const nextMeasure =
        routeIndex + 1 < visits ? route[(routeIndex + 1) % route.length] : undefined;
      if (breath.countIn && nextMeasure !== undefined) {
        const nextSection = sectionForMeasure(map, nextMeasure);
        const beatCount = Math.round(beatsPerMeasure(nextSection));
        const bpm = tempoPlan.bpmAt(nextMeasure);
        const beatDuration = 60 / bpm;
        const count = beatCount * map.countIn.measures;
        entry.resumeCountIn = Array.from({ length: count }, (_, index) => ({
          timeSec: timelineTime + index * beatDuration,
          accent: index % beatCount === 0 ? 2 : 1,
          isSubdivision: false,
          beatIndex: index % beatCount,
          subdivisionIndex: 0,
          countdown: beatCount - (index % beatCount),
          bpm,
        }));
        timelineTime += count * beatDuration;
      }
    }
  }

  return {
    tempoMapRevision: map.revision,
    entries,
    totalDurationSec: timelineTime,
  };
}

export function locate(timeline: PerformanceTimeline, elapsedSec: number): LocateResult {
  if (!Number.isFinite(elapsedSec)) throw new RangeError('elapsedSec must be finite');
  if (timeline.entries.length === 0) throw new RangeError('timeline must contain an entry');

  const boundedTime = Math.min(Math.max(elapsedSec, 0), timeline.totalDurationSec);
  let low = 0;
  let high = timeline.entries.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const entry = timeline.entries[middle];
    if (entry !== undefined && entry.startTimeSec <= boundedTime) low = middle + 1;
    else high = middle - 1;
  }
  const entryIndex = Math.max(0, high);
  const entry = timeline.entries[entryIndex];
  if (entry === undefined || entry.beats.length === 0) {
    throw new RangeError('timeline entry must contain at least one beat');
  }

  low = 0;
  high = entry.beats.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const beat = entry.beats[middle];
    if (beat !== undefined && beat.timeSec <= boundedTime) low = middle + 1;
    else high = middle - 1;
  }
  return { entryIndex, beatIndex: Math.max(0, high) };
}

export function seekPoint(timeline: PerformanceTimeline, measure: number, pass?: number): number {
  if (!Number.isInteger(measure) || measure <= 0) {
    throw new RangeError('measure must be a positive integer');
  }
  if (pass !== undefined && (!Number.isInteger(pass) || pass <= 0)) {
    throw new RangeError('pass must be a positive integer');
  }
  const entry = timeline.entries.find(
    (candidate) =>
      candidate.measureNumber === measure && (pass === undefined || candidate.pass === pass),
  );
  if (entry === undefined) {
    throw new RangeError(
      `Measure ${String(measure)}${pass === undefined ? '' : ` pass ${String(pass)}`} is not in the timeline`,
    );
  }
  return entry.startTimeSec;
}

export function buildCountIn(
  map: TempoMap,
  fromTimeSec: number,
  activeTimeline?: PerformanceTimeline,
): Beat[] {
  assertValidTempoMap(map);
  if (!Number.isFinite(fromTimeSec)) throw new RangeError('fromTimeSec must be finite');
  const timeline = activeTimeline ?? expandTimeline(map);
  if (timeline.tempoMapRevision !== map.revision)
    throw new RangeError('Count-in timeline revision does not match the tempo map');
  const anchor = timeline.entries.find(
    (entry) => Math.abs(entry.startTimeSec - fromTimeSec) <= TIME_EPSILON_SEC,
  );
  if (anchor === undefined) {
    throw new RangeError('fromTimeSec must be an exact value returned by seekPoint');
  }

  const section = sectionForMeasure(map, anchor.measureNumber);
  const fullBeatCount = Math.round(beatsPerMeasure(section));
  const bpm = compileMeasureTempos(map, beatsPerMeasure).bpmAt(anchor.measureNumber);
  const beatDurationSec = 60 / bpm;
  const count = map.countIn.measures * fullBeatCount;
  const startTimeSec = fromTimeSec - count * beatDurationSec;
  const accents = accentPattern(section, fullBeatCount);

  return Array.from({ length: count }, (_, index): Beat => {
    const beatIndex = index % fullBeatCount;
    return {
      timeSec: startTimeSec + index * beatDurationSec,
      accent: accents[beatIndex] ?? 0,
      isSubdivision: false,
      beatIndex,
      subdivisionIndex: 0,
    };
  });
}
