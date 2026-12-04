import {
  createScoreMeasureClock,
  type PerformanceTimeline,
  type TempoMap,
} from '@feelmyrythm/core';
import type { TimelineTone } from '@feelmyrythm/audio';
import type { MusicXmlAccompaniment } from './musicxml-accompaniment';

export interface ScoreAccompaniment {
  parts: MusicXmlAccompaniment['parts'];
  measureNumberOffset: number;
  withBeatClicks?: boolean;
  concertAHz?: number;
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
        const key = JSON.stringify([
          note.voice,
          note.staff,
          note.midi,
          Boolean(note.percussion),
          Boolean(note.octaveDouble),
        ]);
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
