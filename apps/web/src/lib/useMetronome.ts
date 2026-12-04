import {
  AudioPerformanceMapper,
  BrowserWakeLockAdapter,
  ENSEMBLE_LOOKAHEAD_SEC,
  followEnsembleOutput,
  OffsetServerPerformanceMapper,
  ServerAudioMapper,
  TimelineTransport,
  type AudioEngine,
  type ScheduledBeat,
} from '@feelmyrythm/audio';
import {
  buildCountIn,
  expandTimeline,
  locate,
  seekPoint,
  type PerformanceTimeline,
  type PracticeLoop,
  type TempoMap,
} from '@feelmyrythm/core';
import { nativeBridge } from '@feelmyrythm/mobile';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildAccompanimentTones, type ScoreAccompaniment } from './scoreAccompaniment';
import type { BeatFrame } from '@feelmyrythm/ui';
import {
  ORIGINAL_SPEED,
  practiceSpeedRatio,
  scaleScoreTimeline,
  scaleScoreTones,
} from './scorePracticeSpeed';
import { createPlatformAudioEngine, type ManagedAudioEngine } from './audioEngine';

export interface MetronomePosition {
  measureNumber: number;
  nextMeasureNumber?: number;
  pass: number;
  practiceIteration?: number;
  beatIndex: number;
  beatCount: number;
  sectionId: string;
  isCountIn: boolean;
  isWaiting?: boolean;
  countdown?: number;
  isResting?: boolean;
  isFermata?: boolean;
  bpm?: number;
}

export interface MetronomeController {
  playing: boolean;
  position: MetronomePosition;
  frameSource: () => BeatFrame;
  prepareAudio: () => Promise<void>;
  start: (
    measure?: number,
    pass?: number,
    withCountIn?: boolean,
    accompaniment?: ScoreAccompaniment,
    practiceSpeedPercent?: number,
    practiceLoop?: PracticeLoop,
  ) => Promise<void>;
  startSynchronized: (options: {
    measure: number;
    pass: number;
    serverStartTimeMs: number;
    serverOffsetMs: number;
    latestServerOffsetMs?: () => number;
    withCountIn?: boolean;
  }) => Promise<void>;
  stop: () => void;
  setVolume: (volume: number) => void;
}

export const VISUAL_OFFSET_STORAGE_KEY = 'fmr.visualOffsetMs';
export const VISUAL_OFFSET_MIN_MS = -100;
export const VISUAL_OFFSET_MAX_MS = 100;

export function parseVisualOffsetMs(raw: string | null): number | null {
  if (raw === null || raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= VISUAL_OFFSET_MIN_MS && value <= VISUAL_OFFSET_MAX_MS
    ? value
    : null;
}

export function readVisualOffsetMs(storage: Pick<Storage, 'getItem'> = localStorage): number {
  return parseVisualOffsetMs(storage.getItem(VISUAL_OFFSET_STORAGE_KEY)) ?? 0;
}

/**
 * Positive visual calibration renders an event early. At render time we
 * therefore look the same distance ahead on the audio timeline.
 */
export function visualFrameAudioTimeSec(audioTimeSec: number, visualOffsetMs: number): number {
  if (!Number.isFinite(audioTimeSec)) throw new RangeError('audioTimeSec must be finite');
  if (!Number.isFinite(visualOffsetMs)) throw new RangeError('visualOffsetMs must be finite');
  return audioTimeSec + visualOffsetMs / 1_000;
}

const idlePosition: MetronomePosition = {
  measureNumber: 1,
  pass: 1,
  beatIndex: 0,
  beatCount: 4,
  sectionId: '',
  isCountIn: false,
  isWaiting: false,
};

interface DisplayAnchor {
  position: MetronomePosition;
  firstAudioTime: number;
  countIn: {
    audioTime: number;
    accent: 0 | 1 | 2;
    countdown: number;
  }[];
  timelines: {
    timeline: PerformanceTimeline;
    anchorTimelineTimeSec: number;
    anchorAudioTime: number;
  }[];
}

function primaryBeatCount(timeline: PerformanceTimeline, entryIndex: number): number {
  const entry = timeline.entries[entryIndex];
  if (!entry) return 4;
  return Math.max(1, ...entry.beats.map((beat) => beat.beatIndex + 1));
}

function beatProgress(time: number, start: number, end: number): number {
  return end > start ? Math.min(1, Math.max(0, (time - start) / (end - start))) : 0;
}

type PlaybackFrame = BeatFrame & Pick<MetronomePosition, 'practiceIteration' | 'nextMeasureNumber'>;

function frameFor(
  engine: AudioEngine | null,
  transport: TimelineTransport | null,
  timeline: PerformanceTimeline,
  fallback: MetronomePosition,
  visualOffsetMs: number,
  anchor: DisplayAnchor | null,
): PlaybackFrame {
  if (!engine || !transport?.isPlaying) {
    return {
      beatIndex: fallback.beatIndex,
      beatCount: fallback.beatCount,
      progress: 0,
      accent: fallback.beatIndex === 0 ? 2 : 1,
      measureNumber: fallback.measureNumber,
      pass: fallback.pass,
      sectionId: fallback.sectionId,
      isWaiting: fallback.isWaiting ?? false,
    };
  }
  const audioNow = transport.now();
  const visualAudioTime = visualFrameAudioTimeSec(audioNow, visualOffsetMs);
  if (anchor && Math.min(audioNow, visualAudioTime) < anchor.firstAudioTime) {
    return {
      beatIndex: anchor.position.beatIndex,
      beatCount: anchor.position.beatCount,
      progress: 0,
      accent: 0,
      measureNumber: anchor.position.measureNumber,
      ...(anchor.position.nextMeasureNumber === undefined
        ? {}
        : { nextMeasureNumber: anchor.position.nextMeasureNumber }),
      pass: anchor.position.pass,
      ...(anchor.position.practiceIteration === undefined
        ? {}
        : { practiceIteration: anchor.position.practiceIteration }),
      sectionId: anchor.position.sectionId,
      ...(anchor.position.bpm === undefined ? {} : { bpm: anchor.position.bpm }),
      isWaiting: true,
    };
  }
  const mainAudioTime = anchor?.timelines[0]?.anchorAudioTime;
  if (anchor && mainAudioTime !== undefined && visualAudioTime < mainAudioTime) {
    const index = anchor.countIn.findLastIndex((beat) => beat.audioTime <= visualAudioTime);
    const current = anchor.countIn[index];
    if (current) {
      return {
        beatIndex: 0,
        beatCount: anchor.position.beatCount,
        progress: beatProgress(
          visualAudioTime,
          current.audioTime,
          anchor.countIn[index + 1]?.audioTime ?? mainAudioTime,
        ),
        accent: current.accent,
        isCountIn: true,
        countInValue: current.countdown,
        measureNumber: anchor.position.measureNumber,
        ...(anchor.position.nextMeasureNumber === undefined
          ? {}
          : { nextMeasureNumber: anchor.position.nextMeasureNumber }),
        pass: anchor.position.pass,
        ...(anchor.position.practiceIteration === undefined
          ? {}
          : { practiceIteration: anchor.position.practiceIteration }),
        sectionId: anchor.position.sectionId,
        ...(anchor.position.bpm === undefined ? {} : { bpm: anchor.position.bpm }),
      };
    }
  }
  const binding =
    anchor?.timelines.findLast((candidate) => candidate.anchorAudioTime <= visualAudioTime) ??
    anchor?.timelines[0];
  const activeTimeline = binding?.timeline ?? timeline;
  const timelinePosition = binding
    ? binding.anchorTimelineTimeSec + visualAudioTime - binding.anchorAudioTime
    : (transport.position() ?? 0) + (visualAudioTime - audioNow);
  const located = locate(activeTimeline, timelinePosition);
  const entry = activeTimeline.entries[located.entryIndex]!;
  const beat = entry.beats[located.beatIndex]!;
  const nextEntry = activeTimeline.entries[located.entryIndex + 1];
  const context = {
    measureNumber: entry.measureNumber,
    ...(nextEntry && { nextMeasureNumber: nextEntry.measureNumber }),
    pass: entry.pass,
    ...(entry.practiceIteration === undefined
      ? {}
      : { practiceIteration: entry.practiceIteration }),
    sectionId: entry.sectionId,
    ...(beat.bpm === undefined ? {} : { bpm: beat.bpm }),
  };
  if (
    entry.breath &&
    timelinePosition >= entry.breath.startTimeSec &&
    (!nextEntry || timelinePosition < entry.breath.endTimeSec)
  ) {
    return {
      ...context,
      beatIndex: beat.beatIndex,
      beatCount: primaryBeatCount(activeTimeline, located.entryIndex),
      progress: 0,
      accent: 0,
      isResting: true,
    };
  }
  const cues = entry.resumeCountIn;
  if (
    nextEntry &&
    cues?.length &&
    timelinePosition >= cues[0]!.timeSec &&
    timelinePosition < nextEntry.startTimeSec
  ) {
    const index = cues.findLastIndex((cue) => cue.timeSec <= timelinePosition);
    const cue = cues[index]!;
    const afterCueMeasure = activeTimeline.entries[located.entryIndex + 2]?.measureNumber;
    return {
      beatIndex: 0,
      beatCount: primaryBeatCount(activeTimeline, located.entryIndex + 1),
      progress: beatProgress(
        timelinePosition,
        cue.timeSec,
        cues[index + 1]?.timeSec ?? nextEntry.startTimeSec,
      ),
      accent: cue.accent,
      isCountIn: true,
      countInValue: cue.countdown,
      measureNumber: nextEntry.measureNumber,
      ...(afterCueMeasure === undefined ? {} : { nextMeasureNumber: afterCueMeasure }),
      pass: nextEntry.pass,
      ...(nextEntry.practiceIteration === undefined
        ? {}
        : { practiceIteration: nextEntry.practiceIteration }),
      sectionId: nextEntry.sectionId,
      ...(cue.bpm === undefined ? {} : { bpm: cue.bpm }),
    };
  }
  const isFermata =
    entry.fermata !== undefined &&
    timelinePosition >= entry.fermata.startTimeSec &&
    (timelinePosition < entry.fermata.endTimeSec ||
      (!nextEntry &&
        !entry.breath &&
        entry.fermata.endTimeSec >= activeTimeline.totalDurationSec - 1e-9));
  const nextBeatTime =
    entry.beats[located.beatIndex + 1]?.timeSec ??
    (entry.fermata && entry.fermata.endTimeSec > beat.timeSec
      ? entry.fermata.endTimeSec
      : undefined) ??
    entry.breath?.startTimeSec ??
    activeTimeline.entries[located.entryIndex + 1]?.beats[0]?.timeSec ??
    activeTimeline.totalDurationSec;
  return {
    ...context,
    beatIndex: beat.beatIndex,
    beatCount: primaryBeatCount(activeTimeline, located.entryIndex),
    progress: isFermata ? 0 : beatProgress(timelinePosition, beat.timeSec, nextBeatTime),
    accent: beat.accent,
    isSubdivision: beat.isSubdivision,
    measureNumber: entry.measureNumber,
    isFermata,
  };
}

function positionFromFrame(
  frame: PlaybackFrame,
  timeline: PerformanceTimeline,
  scheduled: ScheduledBeat | null,
  fallback: MetronomePosition,
): MetronomePosition {
  const entry = scheduled?.entryIndex === undefined ? null : timeline.entries[scheduled.entryIndex];
  return {
    measureNumber: frame.measureNumber ?? entry?.measureNumber ?? 1,
    ...(frame.nextMeasureNumber === undefined
      ? {}
      : { nextMeasureNumber: frame.nextMeasureNumber }),
    ...(frame.practiceIteration === undefined
      ? {}
      : { practiceIteration: frame.practiceIteration }),
    pass: frame.pass ?? scheduled?.pass ?? entry?.pass ?? fallback.pass,
    beatIndex: frame.beatIndex,
    beatCount: frame.beatCount,
    sectionId: frame.sectionId ?? scheduled?.sectionId ?? entry?.sectionId ?? fallback.sectionId,
    isCountIn: frame.isCountIn ?? false,
    isWaiting: frame.isWaiting ?? false,
    isResting: frame.isResting ?? false,
    isFermata: frame.isFermata ?? false,
    ...(frame.bpm === undefined ? {} : { bpm: frame.bpm }),
    ...(frame.countInValue === undefined ? {} : { countdown: frame.countInValue }),
  };
}

export function lateJoinEntry(
  timeline: PerformanceTimeline,
  currentTimelineTimeSec: number,
  includeCurrentBoundary: boolean,
) {
  const epsilon = 1e-9;
  return timeline.entries.find((entry) =>
    includeCurrentBoundary
      ? entry.startTimeSec >= currentTimelineTimeSec - epsilon
      : entry.startTimeSec > currentTimelineTimeSec + epsilon,
  );
}

const ROOM_START_GRACE_SEC = 0.02;

function roomOutputFrameDeadline(
  timeline: PerformanceTimeline,
  anchorSec: number,
  firstBeatMs: number,
  firstRelativeSec: number,
  nowMs: number,
): number {
  if (nowMs <= firstBeatMs + ROOM_START_GRACE_SEC * 1_000) return firstBeatMs;
  const downbeatMs = firstBeatMs - firstRelativeSec * 1_000;
  if (nowMs <= downbeatMs + ROOM_START_GRACE_SEC * 1_000) return downbeatMs;
  const currentSec = anchorSec + (nowMs - downbeatMs) / 1_000;
  const next = lateJoinEntry(timeline, currentSec, false);
  return next ? downbeatMs + (next.startTimeSec - anchorSec) * 1_000 : firstBeatMs;
}

export function useMetronome(
  map: TempoMap,
  countInSource: 'settings' | 'score' = 'settings',
  onAudioInterrupted?: () => void,
): MetronomeController {
  const sourceTimeline = useMemo(() => expandTimeline(map), [map]);
  const timelineRef = useRef(sourceTimeline);
  const practiceSpeed = useRef(ORIGINAL_SPEED);
  const playingPracticeLoop = useRef(false);
  const engineRef = useRef<ManagedAudioEngine | null>(null);
  const usingForegroundAudio = useRef(false);
  const engineRetirementRef = useRef<Promise<void> | null>(null);
  const engineStartRef = useRef<{ engine: ManagedAudioEngine; promise: Promise<void> } | null>(
    null,
  );
  const accompanimentRef = useRef<ScoreAccompaniment | undefined>(undefined);
  const transportRef = useRef<TimelineTransport | null>(null);
  const displayAnchorRef = useRef<DisplayAnchor | null>(null);
  const wakeLockRef = useRef<BrowserWakeLockAdapter | null>(null);
  const playbackPowerActiveRef = useRef(false);
  const audioRequestedRef = useRef(false);
  const audioClockRef = useRef(new AudioPerformanceMapper());
  const startRequestRef = useRef(0);
  const visualOffsetMsRef = useRef(readVisualOffsetMs());
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState<MetronomePosition>(() => ({
    ...idlePosition,
    sectionId: map.sections[0]?.id ?? '',
    beatCount: map.sections[0]?.timeSignature.num ?? 4,
  }));
  const positionRef = useRef(position);
  const lastHapticRef = useRef('');

  const setDisplayAnchor = useCallback(
    (
      timeline: PerformanceTimeline,
      anchorTime: number,
      anchorAudioTime: number,
      countIn: readonly { timeSec: number; accent: 0 | 1 | 2; countdown: number }[],
    ) => {
      const located = locate(timeline, anchorTime);
      const entry = timeline.entries[located.entryIndex]!;
      const anchorBeat = entry.beats[located.beatIndex]!;
      const nextEntry = timeline.entries[located.entryIndex + 1];
      const position: MetronomePosition = {
        measureNumber: entry.measureNumber,
        ...(nextEntry && { nextMeasureNumber: nextEntry.measureNumber }),
        pass: entry.pass,
        ...(entry.practiceIteration === undefined
          ? {}
          : { practiceIteration: entry.practiceIteration }),
        beatIndex: entry.beats[located.beatIndex]!.beatIndex,
        beatCount: primaryBeatCount(timeline, located.entryIndex),
        sectionId: entry.sectionId,
        isCountIn: false,
        isWaiting: true,
        ...(anchorBeat.bpm === undefined ? {} : { bpm: anchorBeat.bpm }),
      };
      displayAnchorRef.current = {
        position,
        firstAudioTime: anchorAudioTime + (countIn[0]?.timeSec ?? 0),
        countIn: countIn.map((beat) => ({
          audioTime: anchorAudioTime + beat.timeSec,
          accent: beat.accent,
          countdown: beat.countdown,
        })),
        timelines: [{ timeline, anchorTimelineTimeSec: anchorTime, anchorAudioTime }],
      };
      positionRef.current = position;
      setPosition(position);
    },
    [],
  );

  const clearDisplayPhase = useCallback(() => {
    displayAnchorRef.current = null;
    setPosition((current) => {
      const next = {
        ...current,
        isWaiting: false,
        isCountIn: false,
        isResting: false,
        isFermata: false,
      };
      positionRef.current = next;
      return next;
    });
  }, []);

  const releasePlaybackPower = useCallback(() => {
    if (!playbackPowerActiveRef.current) return;
    playbackPowerActiveRef.current = false;
    void wakeLockRef.current?.release().catch(() => undefined);
    void nativeBridge.allowSleep();
  }, []);

  const finishPlayback = useCallback(
    (request: number, engine: AudioEngine) => {
      if (request !== startRequestRef.current || !audioRequestedRef.current) return;
      audioRequestedRef.current = false;
      engine.stop();
      clearDisplayPhase();
      setPlaying(false);
      releasePlaybackPower();
    },
    [clearDisplayPhase, releasePlaybackPower],
  );

  const keepPlaybackAwake = useCallback(() => {
    if (playbackPowerActiveRef.current) return;
    playbackPowerActiveRef.current = true;
    const wakeLock = wakeLockRef.current ?? new BrowserWakeLockAdapter();
    wakeLockRef.current = wakeLock;
    void wakeLock.acquire().catch(() => undefined);
    void nativeBridge.keepAwake();
  }, []);

  const bindExternalStop = useCallback(
    (engine: ManagedAudioEngine) => {
      const handleStop = () => {
        if (engineRef.current !== engine) return;
        startRequestRef.current += 1;
        audioRequestedRef.current = false;
        transportRef.current?.stop();
        clearDisplayPhase();
        setPlaying(false);
        releasePlaybackPower();
      };
      if ('onStopped' in engine) engine.onStopped = handleStop;
      if (onAudioInterrupted && 'onInterrupted' in engine) {
        engine.onInterrupted = () => {
          if (engineRef.current !== engine || !audioRequestedRef.current) return;
          onAudioInterrupted();
          if (!transportRef.current) engine.stop();
          handleStop();
        };
      }
    },
    [clearDisplayPhase, onAudioInterrupted, releasePlaybackPower],
  );

  const retireAudioEngine = useCallback((engine: ManagedAudioEngine) => {
    if ('onStopped' in engine) engine.onStopped = null;
    if ('onInterrupted' in engine) engine.onInterrupted = null;
    const pending = engineStartRef.current;
    const previous = pending?.engine === engine ? pending.promise : engineRetirementRef.current;
    const dispose = () => engine.dispose();
    // Both engines share the device output session. Finish pending starts and releases in order.
    engineRetirementRef.current = previous ? previous.then(dispose, dispose) : dispose();
    return engineRetirementRef.current;
  }, []);

  const getAudioEngine = useCallback(
    (pitched = false) => {
      let engine = engineRef.current;
      if (
        engine &&
        ((pitched && !engine.scheduleTone) || (!pitched && usingForegroundAudio.current))
      ) {
        void retireAudioEngine(engine);
        engine = null;
      }
      if (!engine) {
        engine = createPlatformAudioEngine(
          Number(localStorage.getItem('fmr.volume') ?? 0.75),
          pitched,
        );
        usingForegroundAudio.current = Boolean(pitched && nativeBridge.native);
      }
      engineRef.current = engine;
      bindExternalStop(engine);
      return engine;
    },
    [bindExternalStop, retireAudioEngine],
  );

  const startAudioEngine = useCallback((engine: ManagedAudioEngine): Promise<void> => {
    if (engineStartRef.current?.engine === engine) return engineStartRef.current.promise;
    const retirement = engineRetirementRef.current;
    const starting = retirement
      ? retirement.then(() => {
          if (engineRef.current === engine && audioRequestedRef.current) return engine.start();
        })
      : engine.start();
    const promise = starting.finally(() => {
      if (engineRetirementRef.current === retirement) engineRetirementRef.current = null;
      if (engineStartRef.current?.promise === promise) engineStartRef.current = null;
    });
    engineStartRef.current = { engine, promise };
    return promise;
  }, []);

  const prepareAudio = useCallback(async () => {
    if (transportRef.current?.isPlaying) return;
    const request = startRequestRef.current;
    const engine = getAudioEngine();
    audioRequestedRef.current = true;
    try {
      await startAudioEngine(engine);
    } catch (error) {
      if (request === startRequestRef.current && engineRef.current === engine) {
        audioRequestedRef.current = false;
        engine.stop();
      }
      throw error;
    }
    if (request !== startRequestRef.current || engineRef.current !== engine) {
      if (engineRef.current !== engine || !audioRequestedRef.current) engine.stop();
      throw new DOMException('오디오 준비가 취소되었습니다.', 'AbortError');
    }
  }, [getAudioEngine, startAudioEngine]);

  useEffect(() => {
    // Finish a finite exercise using the exact map with which it started.
    if (playingPracticeLoop.current && transportRef.current?.isPlaying) return;
    const previous = timelineRef.current;
    const timeline = scaleScoreTimeline(sourceTimeline, practiceSpeed.current);
    timelineRef.current = timeline;
    if (transportRef.current?.isPlaying && previous !== timeline) {
      try {
        const accompaniment = accompanimentRef.current;
        const transition = transportRef.current.queueTimelineTransition(
          accompaniment
            ? {
                ...timeline,
                ...(accompaniment.withBeatClicks === false ? { withBeatClicks: false } : {}),
                ...(accompaniment.concertAHz === undefined
                  ? {}
                  : { concertAHz: accompaniment.concertAHz }),
                tones: scaleScoreTones(
                  buildAccompanimentTones(map, sourceTimeline, accompaniment),
                  practiceSpeed.current,
                ),
              }
            : timeline,
        );
        const anchor = displayAnchorRef.current;
        if (anchor) {
          anchor.timelines = [
            ...anchor.timelines.filter((binding) => binding.anchorAudioTime < transition.audioTime),
            {
              timeline,
              anchorTimelineTimeSec: transition.toTimelineTimeSec,
              anchorAudioTime: transition.audioTime,
            },
          ];
        }
      } catch {
        // The transport may already be at its final measure; a fresh start will use the new map.
      }
    }
  }, [map, sourceTimeline]);

  const frameSource = useCallback(
    () =>
      frameFor(
        engineRef.current,
        transportRef.current,
        timelineRef.current,
        positionRef.current,
        visualOffsetMsRef.current,
        displayAnchorRef.current,
      ),
    [],
  );

  useEffect(() => {
    if (!playing) return;
    let animationFrame = 0;
    const sample = () => {
      const engine = engineRef.current;
      const transport = transportRef.current;
      if (engine) audioClockRef.current.sampleNow(engine, performance.now());
      const frame = frameFor(
        engine,
        transport,
        timelineRef.current,
        positionRef.current,
        0,
        displayAnchorRef.current,
      );
      const audioNow = transport?.now() ?? 0;
      const audibleScheduled =
        engine && transport ? transport.beatQueue.currentAt(audioNow, 4) : null;
      const nextPosition = positionFromFrame(
        frame,
        timelineRef.current,
        audibleScheduled,
        positionRef.current,
      );
      setPosition((current) => {
        if (
          current.measureNumber === nextPosition.measureNumber &&
          current.nextMeasureNumber === nextPosition.nextMeasureNumber &&
          current.pass === nextPosition.pass &&
          current.practiceIteration === nextPosition.practiceIteration &&
          current.beatIndex === nextPosition.beatIndex &&
          current.beatCount === nextPosition.beatCount &&
          current.sectionId === nextPosition.sectionId &&
          current.isCountIn === nextPosition.isCountIn &&
          current.isWaiting === nextPosition.isWaiting &&
          current.isResting === nextPosition.isResting &&
          current.isFermata === nextPosition.isFermata &&
          current.bpm === nextPosition.bpm &&
          current.countdown === nextPosition.countdown
        ) {
          return current;
        }
        positionRef.current = nextPosition;
        return nextPosition;
      });
      if (
        audibleScheduled &&
        audibleScheduled.id !== lastHapticRef.current &&
        audibleScheduled.audioTime <= audioNow
      ) {
        lastHapticRef.current = audibleScheduled.id;
        // Haptics intentionally remain on the unadjusted audible clock.
        void nativeBridge.beatHaptic(audibleScheduled.accent);
      }
      if (transport && !transport.isPlaying) setPlaying(false);
      else animationFrame = requestAnimationFrame(sample);
    };
    animationFrame = requestAnimationFrame(sample);
    return () => cancelAnimationFrame(animationFrame);
  }, [playing]);

  useEffect(
    () => () => {
      startRequestRef.current += 1;
      audioRequestedRef.current = false;
      transportRef.current?.stop();
      releasePlaybackPower();
      void wakeLockRef.current?.dispose();
      const engine = engineRef.current;
      engineRef.current = null;
      if (engine)
        void retireAudioEngine(engine).catch((error: unknown) => {
          console.error('Could not release the audio engine.', error);
        });
    },
    [releasePlaybackPower, retireAudioEngine],
  );

  const start = useCallback(
    async (
      measure = 1,
      pass = 1,
      withCountIn = true,
      accompaniment?: ScoreAccompaniment,
      practiceSpeedPercent = ORIGINAL_SPEED,
      practiceLoop?: PracticeLoop,
    ) => {
      const percent = countInSource === 'score' ? practiceSpeedPercent : ORIGINAL_SPEED;
      const ratio = practiceSpeedRatio(percent);
      const request = ++startRequestRef.current;
      audioRequestedRef.current = true;
      visualOffsetMsRef.current = readVisualOffsetMs();
      transportRef.current?.stop();
      accompanimentRef.current = accompaniment;
      const engine = getAudioEngine(Boolean(accompaniment));
      let transport: TimelineTransport | null = null;
      try {
        await startAudioEngine(engine);
        if (request !== startRequestRef.current) {
          if (engineRef.current !== engine || !audioRequestedRef.current) engine.stop();
          return;
        }
        audioClockRef.current.clear();
        audioClockRef.current.sampleNow(engine, performance.now());
        transport = new TimelineTransport(engine);
        transportRef.current = transport;
        const loop = countInSource === 'score' ? practiceLoop : undefined;
        const practiceTimeline = loop
          ? expandTimeline(map, { practiceLoop: loop })
          : sourceTimeline;
        playingPracticeLoop.current = Boolean(loop);
        const timeline = scaleScoreTimeline(practiceTimeline, percent);
        timelineRef.current = timeline;
        practiceSpeed.current = percent;
        const sourceAnchor = loop ? 0 : seekPoint(sourceTimeline, measure, pass);
        const anchorTimelineTimeSec = sourceAnchor / ratio;
        const storedCountIn =
          countInSource === 'settings' ? localStorage.getItem('fmr.countInMeasures') : null;
        const preferredCountInMeasures: 1 | 2 =
          storedCountIn === '1' || storedCountIn === '2'
            ? (Number(storedCountIn) as 1 | 2)
            : map.countIn.measures;
        const localPlaybackMap = {
          ...map,
          countIn: { ...map.countIn, measures: preferredCountInMeasures },
        };
        const rawCountIn = withCountIn
          ? buildCountIn(localPlaybackMap, sourceAnchor, practiceTimeline)
          : [];
        const countInBeatCount = Math.max(1, ...rawCountIn.map((beat) => beat.beatIndex + 1));
        const countIn = rawCountIn.map((beat) => ({
          timeSec: (beat.timeSec - sourceAnchor) / ratio,
          accent: beat.accent,
          countdown: countInBeatCount - beat.beatIndex,
        }));
        const firstRelative = countIn[0]?.timeSec ?? 0;
        const scoreTimeline = accompaniment
          ? {
              ...timeline,
              ...(accompaniment.withBeatClicks === false ? { withBeatClicks: false } : {}),
              ...(accompaniment.concertAHz === undefined
                ? {}
                : { concertAHz: accompaniment.concertAHz }),
              tones: scaleScoreTones(
                buildAccompanimentTones(map, practiceTimeline, accompaniment, sourceAnchor),
                percent,
              ),
            }
          : timeline;
        const anchorAudioTime = engine.now() + 0.12 - Math.min(0, firstRelative);
        setDisplayAnchor(timelineRef.current, anchorTimelineTimeSec, anchorAudioTime, countIn);
        transport.startPrepared({
          timeline: scoreTimeline,
          anchorTimelineTimeSec,
          anchorAudioTime,
          countIn,
        });
        transport.scheduler.onEnded = () => finishPlayback(request, engine);
        keepPlaybackAwake();
        setPlaying(true);
      } catch (error) {
        if (request === startRequestRef.current) {
          audioRequestedRef.current = false;
          transport?.stop();
          engine.stop();
          clearDisplayPhase();
          setPlaying(false);
          releasePlaybackPower();
        }
        throw error;
      }
    },
    [
      clearDisplayPhase,
      countInSource,
      sourceTimeline,
      getAudioEngine,
      keepPlaybackAwake,
      finishPlayback,
      map,
      releasePlaybackPower,
      setDisplayAnchor,
      startAudioEngine,
    ],
  );

  const startSynchronized = useCallback(
    async ({
      measure,
      pass,
      serverStartTimeMs,
      serverOffsetMs,
      latestServerOffsetMs,
      withCountIn = true,
    }: {
      measure: number;
      pass: number;
      serverStartTimeMs: number;
      serverOffsetMs: number;
      latestServerOffsetMs?: () => number;
      withCountIn?: boolean;
    }) => {
      accompanimentRef.current = undefined;
      playingPracticeLoop.current = false;
      const request = ++startRequestRef.current;
      audioRequestedRef.current = true;
      visualOffsetMsRef.current = readVisualOffsetMs();
      transportRef.current?.stop();
      const engine = getAudioEngine();
      let transport: TimelineTransport | null = null;
      try {
        await startAudioEngine(engine);
        if (request !== startRequestRef.current) {
          if (engineRef.current !== engine || !audioRequestedRef.current) engine.stop();
          return;
        }
        const timeline = sourceTimeline;
        const sourceAnchorSec = seekPoint(timeline, measure, pass);
        let anchorTimelineTimeSec = sourceAnchorSec;
        const rawCountIn = withCountIn ? buildCountIn(map, sourceAnchorSec, timeline) : [];
        let countIn = rawCountIn.map((beat, index) => ({
          timeSec: beat.timeSec - anchorTimelineTimeSec,
          accent: beat.accent,
          countdown:
            Math.max(...rawCountIn.map((candidate) => candidate.beatIndex)) + 1 - beat.beatIndex,
          index,
        }));
        const firstRelative = countIn[0]?.timeSec ?? 0;
        const storedOffset = localStorage.getItem('fmr.calibrationOffsetMs');
        const offsetMs = storedOffset?.trim() ? Number(storedOffset) : Number.NaN;
        const hasCalibration = Number.isFinite(offsetMs);
        const manualOffsetSec = hasCalibration ? offsetMs / 1_000 : 0;
        // Tap calibration measures the residual against the engine's reported latency.
        const serverClock = new OffsetServerPerformanceMapper(serverOffsetMs);
        let outputTimestamp = hasCalibration ? undefined : engine.outputTimestamp?.();
        if (!hasCalibration && !outputTimestamp && engine.waitForOutputTimestamp) {
          outputTimestamp = await engine.waitForOutputTimestamp(
            roomOutputFrameDeadline(
              timeline,
              sourceAnchorSec,
              serverClock.serverToPerformance(serverStartTimeMs),
              firstRelative,
              performance.now(),
            ),
            () => request === startRequestRef.current,
          );
          if (request !== startRequestRef.current) return;
        }
        audioClockRef.current.clear();
        audioClockRef.current.sampleNow(engine, performance.now());
        const roomEngine = followEnsembleOutput(
          engine,
          outputTimestamp,
          serverOffsetMs,
          latestServerOffsetMs,
        );
        // The room's pinned map is known in advance, and a stop cancels queued audio.
        // Keep the next beat ready across a busy renderer or a delayed worker tick.
        practiceSpeed.current = ORIGINAL_SPEED;
        timelineRef.current = timeline;
        transport = new TimelineTransport(roomEngine, { lookaheadSec: ENSEMBLE_LOOKAHEAD_SEC });
        transportRef.current = transport;
        const mapper = new ServerAudioMapper(
          serverClock,
          audioClockRef.current,
          () => engine.outputLatency(),
          outputTimestamp,
        );
        let anchorAudioTime =
          mapper.serverToScheduledAudio(serverStartTimeMs, manualOffsetSec) - firstRelative;

        if (anchorAudioTime + firstRelative < engine.now() - ROOM_START_GRACE_SEC) {
          const mainServerTime = serverStartTimeMs - firstRelative * 1000;
          const serverNow = performance.now() + serverOffsetMs;
          const anchorStillSchedulable = anchorAudioTime >= engine.now() - ROOM_START_GRACE_SEC;
          const currentTimelineTime = anchorStillSchedulable
            ? anchorTimelineTimeSec
            : anchorTimelineTimeSec + Math.max(0, serverNow - mainServerTime) / 1000;
          const nextEntry = lateJoinEntry(timeline, currentTimelineTime, anchorStillSchedulable);
          if (!nextEntry) throw new Error('동기 타임라인의 다음 마디 경계가 없습니다.');
          anchorTimelineTimeSec = nextEntry.startTimeSec;
          const nextBoundaryServerTime =
            mainServerTime + (nextEntry.startTimeSec - sourceAnchorSec) * 1000;
          anchorAudioTime = mapper.serverToScheduledAudio(nextBoundaryServerTime, manualOffsetSec);
          countIn = [];
        }

        setDisplayAnchor(timeline, anchorTimelineTimeSec, anchorAudioTime, countIn);
        transport.startPrepared({
          timeline,
          anchorTimelineTimeSec,
          anchorAudioTime,
          countIn,
        });
        transport.scheduler.onEnded = () => finishPlayback(request, engine);
        keepPlaybackAwake();
        setPlaying(true);
      } catch (error) {
        if (request === startRequestRef.current) {
          audioRequestedRef.current = false;
          transport?.stop();
          engine.stop();
          clearDisplayPhase();
          setPlaying(false);
          releasePlaybackPower();
        }
        throw error;
      }
    },
    [
      clearDisplayPhase,
      getAudioEngine,
      keepPlaybackAwake,
      finishPlayback,
      map,
      releasePlaybackPower,
      setDisplayAnchor,
      sourceTimeline,
      startAudioEngine,
    ],
  );

  const stop = useCallback(() => {
    startRequestRef.current += 1;
    audioRequestedRef.current = false;
    if (transportRef.current) transportRef.current.stop();
    else if (!engineStartRef.current) engineRef.current?.stop();
    clearDisplayPhase();
    setPlaying(false);
    releasePlaybackPower();
  }, [clearDisplayPhase, releasePlaybackPower]);

  const setVolume = useCallback((volume: number) => {
    localStorage.setItem('fmr.volume', String(volume));
    engineRef.current?.setVolume(volume);
  }, []);

  return {
    playing,
    position,
    frameSource,
    prepareAudio,
    start,
    startSynchronized,
    stop,
    setVolume,
  };
}
