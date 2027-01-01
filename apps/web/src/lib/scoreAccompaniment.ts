import {
  createScoreMeasureClock,
  expandTimeline,
  seekPoint,
  type PracticeLoop,
  type PerformanceTimeline,
  type TempoMap,
} from '@feelmyrythm/core';
import type { TimelineTone } from '@feelmyrythm/audio';
import type { MusicXmlAccompaniment, MusicXmlNote, MusicXmlPart } from './musicxml-accompaniment';

export interface ScoreAccompaniment {
  parts: MusicXmlAccompaniment['parts'];
  measureNumberOffset: number;
  withBeatClicks?: boolean;
  concertAHz?: number;
}

/** Use the same score range and seek point as the audio transport. */
export function playbackIssue(
  map: TempoMap | undefined,
  parts: ScoreAccompaniment['parts'],
  offset: number,
  startMeasure = 1,
  loop?: PracticeLoop,
  withBeatClicks = true,
): string | undefined {
  if (!map || !parts.length) return;
  try {
    const timeline = loop ? expandTimeline(map, { practiceLoop: loop }) : expandTimeline(map);
    const from = loop ? 0 : seekPoint(timeline, startMeasure, 1);
    const tones = buildAccompanimentTones(
      map,
      timeline,
      { parts, measureNumberOffset: offset },
      from,
    );
    if (!withBeatClicks && !tones.length)
      return '이 구간에서는 선택한 반주가 들리지 않습니다. 다른 마디나 파트를 고르거나 메트로놈 클릭을 켜세요.';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function tieKey(note: MusicXmlNote) {
  return JSON.stringify([
    note.voice,
    note.staff,
    note.midi,
    Boolean(note.percussion),
    Boolean(note.octaveDouble),
  ]);
}

export interface PartEntry {
  first?: { measure: number; notes: MusicXmlNote[] };
  silentTie?: true;
  restartMeasure?: number;
}

// Review follows the written score, independently of any selected loop. A tie starting
// at zero velocity stays silent, but seeking to a later bar can rearticulate its end.
export function partEntries(parts: MusicXmlPart[], map?: TempoMap, offset = 0) {
  let clock: ReturnType<typeof createScoreMeasureClock> | undefined;
  // As in expandTimeline, a written expression supersedes any section-end policy.
  const pauses = new Set(map?.sections.filter((s) => s.breath).map((s) => s.endMeasure));
  for (const expression of map?.measureExpressions ?? []) {
    if (expression.breath) pauses.add(expression.measure);
    else pauses.delete(expression.measure);
  }
  function entry(part: MusicXmlPart): PartEntry {
    const result: PartEntry = {};
    const held = new Map<string, { measure: number; end: number }>();
    for (const [index, bar] of part.measures.entries()) {
      const measure = index + 1;
      for (const note of bar.notes) {
        if (result.first && note.onsetQuarters - result.first.notes[0]!.onsetQuarters >= 1e-7)
          return result;
        const key = note.tieStart || held.size ? tieKey(note) : undefined;
        const previous = key && note.tieStop ? held.get(key) : undefined;
        let continuation = false;
        if (
          previous &&
          (previous.measure === measure ||
            (previous.measure === measure - 1 && !pauses.has(previous.measure + offset)))
        ) {
          let position = note.onsetQuarters;
          if (previous.measure < measure) {
            const number = previous.measure + offset;
            const prior = part.measures[index - 1]!;
            if (map && number > 0 && number <= map.totalMeasures) {
              clock ??= createScoreMeasureClock(map);
              position += clock(number).lengthQuarters;
            } else {
              position += prior.notation?.meterQuarters ?? prior.durationQuarters;
            }
          }
          continuation = Math.abs(previous.end - position) < 1e-7;
        }
        if (note.velocity !== 0) {
          if (continuation) {
            result.silentTie = true;
            if (previous?.measure !== measure) result.restartMeasure ??= measure;
          } else {
            result.first ??= { measure, notes: [] };
            result.first.notes.push(note);
          }
        }
        if (key) {
          if (note.tieStart)
            held.set(key, { measure, end: note.onsetQuarters + note.durationQuarters });
          else held.delete(key);
        }
      }
      if (result.first) return result;
    }
    return result;
  }
  return new Map(parts.map((part) => [part.id, entry(part)]));
}

interface SoundingNote {
  timeSec: number;
  durationSec: number;
  midi: number;
  velocity?: number;
  percussion?: true;
}

// Limit expanded work as repeats can multiply even a small source score.
const MAX_NOTE_VISITS = 250_000;

export function buildAccompanimentTones(
  map: TempoMap,
  timeline: PerformanceTimeline,
  accompaniment: ScoreAccompaniment,
  startTimeSec = 0,
): TimelineTone[] {
  const measureClock = createScoreMeasureClock(map);
  const clocks = new Map<number, ReturnType<typeof measureClock>>();
  const tones: SoundingNote[] = [];
  let visits = 0;
  for (const part of accompaniment.parts) {
    let previous = 0;
    const ties = new Map<string, SoundingNote>();
    for (const entry of timeline.entries) {
      if (entry.startTimeSec + 1e-7 < startTimeSec) continue;
      const number = entry.measureNumber - accompaniment.measureNumberOffset;
      if (number !== previous + 1) ties.clear();
      previous = number;
      const source = part.measures[number - 1];
      if (!source?.notes.length) continue;
      let clock = clocks.get(entry.measureNumber);
      if (!clock) {
        clock = measureClock(entry.measureNumber);
        clocks.set(entry.measureNumber, clock);
      }
      for (const note of source.notes) {
        visits += 1;
        if (visits > MAX_NOTE_VISITS) {
          throw new Error('반주의 음표가 너무 많습니다. 파트나 템포맵의 반복 횟수를 줄여 주세요.');
        }
        const endQuarter = note.onsetQuarters + note.durationQuarters;
        if (endQuarter > clock.lengthQuarters + 1e-7) {
          throw new Error(
            `${part.name}의 ${number}마디 성부 ${note.voice}의 음표(MIDI ${note.midi}, 4분음표 기준 ${note.onsetQuarters}에서 시작)가 연결된 템포맵의 마디 길이를 넘습니다. 박자표와 못갖춘마디를 확인해 주세요.`,
          );
        }
        const start =
          entry.startTimeSec + clock.secondsAt(Math.min(clock.lengthQuarters, note.onsetQuarters));
        const end =
          entry.startTimeSec + clock.secondsAt(Math.min(clock.lengthQuarters, endQuarter));
        const key = tieKey(note);
        const tied = note.tieStop ? ties.get(key) : undefined;
        let tone: SoundingNote;
        if (tied && Math.abs(tied.timeSec + tied.durationSec - start) < 1e-7) {
          tone = tied;
          tone.durationSec = end - tone.timeSec;
        } else {
          tone = {
            midi: note.midi,
            ...(note.percussion ? { percussion: true } : {}),
            timeSec: start,
            durationSec: end - start,
            ...(note.velocity === undefined ? {} : { velocity: note.velocity }),
          };
          if (tone.velocity !== 0) tones.push(tone);
        }
        if (note.tieStart) ties.set(key, tone);
        else ties.delete(key);
      }
    }
  }
  // Events in dense clusters must not create unbounded numbers of audio nodes during one timer tick.
  tones.sort((a, b) => a.timeSec - b.timeSec);
  const ends: number[] = [];
  for (const tone of tones) {
    for (let i = ends.length - 1; i >= 0; i--) {
      if (ends[i]! <= tone.timeSec + 1e-7) ends.splice(i, 1);
    }
    if (ends.length >= 96)
      throw new Error('동시에 울리는 음이 너무 많습니다. 선택한 반주 파트를 줄여 주세요.');
    ends.push(tone.timeSec + tone.durationSec);
  }
  return tones;
}
