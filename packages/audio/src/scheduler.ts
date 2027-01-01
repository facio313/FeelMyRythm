import { requireConcertAHz } from './concertPitch.js';
import {
  canCancelScheduledAudio,
  canScheduleAudioBatch,
  type AudioEngine,
  type CancellableAudioEngine,
  type ClickKind,
} from './engine.js';
import { AudioEnvironmentError, assertFiniteNumber } from './errors.js';

export const SCHEDULER_TICK_MS = 25;
export const LOOKAHEAD_SEC = 0.12;

export interface TimelineBeatLike {
  readonly timeSec: number;
  readonly accent: 0 | 1 | 2;
  readonly isSubdivision: boolean;
}

export interface TimelineMeasureLike {
  readonly measureNumber: number;
  readonly pass: number;
  readonly sectionId: string;
  readonly startTimeSec: number;
  readonly beats: readonly TimelineBeatLike[];
  readonly resumeCountIn?: readonly (TimelineBeatLike & { readonly countdown: number })[];
}

export interface TimelineTone {
  readonly timeSec: number;
  readonly durationSec: number;
  readonly midi: number;
  readonly velocity?: number;
  readonly percussion?: true;
}

interface PendingTone {
  readonly audioTime: number;
  readonly durationSec: number;
  readonly midi: number;
  readonly velocity?: number;
  readonly percussionOffset?: number;
  readonly concertAHz?: number;
}

/** Structurally compatible with packages/core PerformanceTimeline. */
export interface PerformanceTimelineLike {
  readonly tempoMapRevision: number;
  readonly entries: readonly TimelineMeasureLike[];
  readonly totalDurationSec: number;
  readonly tones?: readonly TimelineTone[];
  /** Tuning of pitched score voices only. Clicks and drum timbres keep their original pitch. */
  readonly concertAHz?: number;
  /** When false only count-in cues sound; written beats still drive position. */
  readonly withBeatClicks?: boolean;
}

/** `timeSec` is relative to the main anchor and is normally negative. */
export interface CountInBeatLike {
  readonly timeSec: number;
  readonly countdown?: number;
  readonly accent?: 0 | 1 | 2;
}

export interface ScheduledBeat {
  readonly id: string;
  readonly audioTime: number;
  readonly timelineTimeSec: number;
  readonly kind: ClickKind;
  readonly accent: 0 | 1 | 2;
  readonly isSubdivision: boolean;
  readonly isCountIn: boolean;
  readonly muted?: boolean;
  readonly countdown?: number;
  readonly measureNumber?: number;
  readonly pass?: number;
  readonly sectionId?: string;
  readonly entryIndex?: number;
  readonly beatIndex?: number;
}

export class BeatQueue {
  private readonly beats: ScheduledBeat[] = [];

  get size(): number {
    return this.beats.length;
  }

  get latestAudioTime(): number | undefined {
    return this.beats.at(-1)?.audioTime;
  }

  push(beat: ScheduledBeat): void {
    const last = this.beats.at(-1);
    if (!last || last.audioTime <= beat.audioTime) {
      this.beats.push(beat);
      return;
    }
    this.beats.splice(this.boundary(beat.audioTime, true), 0, beat);
  }

  private boundary(time: number, after = false) {
    let left = 0,
      right = this.beats.length;
    while (left < right) {
      const mid = Math.floor((left + right) / 2);
      const at = this.beats[mid]!.audioTime;
      if (at < time || (after && at === time)) left = mid + 1;
      else right = mid;
    }
    return left;
  }

  snapshot(): readonly ScheduledBeat[] {
    return this.beats.slice();
  }

  between(fromAudioTime: number, toAudioTime: number): readonly ScheduledBeat[] {
    assertFiniteNumber(fromAudioTime, 'fromAudioTime');
    assertFiniteNumber(toAudioTime, 'toAudioTime');
    return this.beats.slice(this.boundary(fromAudioTime), this.boundary(toAudioTime));
  }

  currentAt(audioTime: number, maxAgeSec = 0.2): ScheduledBeat | null {
    assertFiniteNumber(audioTime, 'audioTime');
    assertFiniteNumber(maxAgeSec, 'maxAgeSec');
    const beat = this.beats[this.boundary(audioTime, true) - 1];
    return beat && audioTime - beat.audioTime <= maxAgeSec ? beat : null;
  }

  nextAtOrAfter(audioTime: number): ScheduledBeat | null {
    assertFiniteNumber(audioTime, 'audioTime');
    return this.beats[this.boundary(audioTime)] ?? null;
  }

  pruneBefore(audioTime: number): void {
    assertFiniteNumber(audioTime, 'audioTime');
    const count = this.boundary(audioTime);
    if (count) this.beats.splice(0, count);
  }

  removeFrom(audioTime: number): void {
    assertFiniteNumber(audioTime, 'audioTime');
    this.beats.length = this.boundary(audioTime);
  }

  clear(): void {
    this.beats.length = 0;
  }
}

export interface SchedulerTimer {
  readonly running: boolean;
  start(listener: () => void, onFailure?: (error: Error) => void): void;
  stop(): void;
}

const workerTimerScript = `let timer=null;onmessage=(event)=>{if(event.data==='start'){if(timer===null)timer=setInterval(()=>postMessage('tick'),${SCHEDULER_TICK_MS});}else if(event.data==='stop'){if(timer!==null)clearInterval(timer);timer=null;}};`;

/** A main-thread controller whose cadence is generated inside a Web Worker. */
export class WorkerSchedulerTimer implements SchedulerTimer {
  private worker: Worker | null = null;
  private blobUrl?: string | undefined;
  private releaseScript() {
    if (this.blobUrl === undefined) return;
    URL.revokeObjectURL(this.blobUrl);
    this.blobUrl = undefined;
  }
  private startInline(listener: () => void, onFailure?: (error: Error) => void) {
    const url = 'data:application/javascript,' + encodeURIComponent(workerTimerScript);
    this.startWorker(new Worker(url), listener, false, onFailure);
  }

  get running(): boolean {
    return this.worker !== null;
  }

  start(listener: () => void, onFailure?: (error: Error) => void): void {
    this.stop();
    if (
      typeof Worker === 'undefined' ||
      typeof Blob === 'undefined' ||
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      throw new AudioEnvironmentError(
        'worker-unsupported',
        'This browser cannot run the metronome Worker scheduler.',
      );
    }

    try {
      this.blobUrl = URL.createObjectURL(
        new Blob([workerTimerScript], { type: 'application/javascript' }),
      );
      this.startWorker(new Worker(this.blobUrl), listener, true, onFailure);
    } catch {
      this.releaseScript();
      this.startInline(listener, onFailure);
    }
  }

  private startWorker(
    worker: Worker,
    listener: () => void,
    retryInline: boolean,
    onFailure?: (error: Error) => void,
  ): void {
    this.worker = worker;
    let receivedTick = false;
    worker.onmessage = ({ data }) => {
      if (worker !== this.worker || data !== 'tick') return;
      // WebKit may still be fetching the local module after the constructor returns.
      if (!receivedTick) this.releaseScript();
      receivedTick = true;
      listener();
    };
    worker.onerror = (event) => {
      if (worker !== this.worker) return;
      this.releaseScript();
      if (retryInline && !receivedTick) {
        worker.terminate();
        this.worker = null;
        event.preventDefault();
        try {
          this.startInline(listener, onFailure);
        } catch (cause) {
          if (!onFailure) throw cause;
          onFailure(
            new AudioEnvironmentError(
              'worker-unsupported',
              '박자 예약 타이머를 다시 시작하지 못했습니다.',
              { cause },
            ),
          );
        }
      } else if (onFailure) {
        event.preventDefault();
        worker.terminate();
        this.worker = null;
        onFailure(
          new AudioEnvironmentError(
            'worker-unsupported',
            '박자 예약이 중단되었습니다. 다시 재생하세요.',
          ),
        );
      }
    };
    try {
      worker.postMessage('start');
    } catch (cause) {
      this.worker = null;
      worker.terminate();
      throw cause;
    }
  }

  stop(): void {
    this.releaseScript();
    if (this.worker === null) return;
    const worker = this.worker;
    this.worker = null;
    try {
      worker.postMessage('stop');
    } finally {
      worker.terminate();
    }
  }
}

export interface SchedulerStartOptions {
  readonly timeline: PerformanceTimelineLike;
  /** Timeline time represented by `anchorAudioTime`. */
  readonly anchorTimelineTimeSec: number;
  readonly anchorAudioTime: number;
  readonly countIn?: readonly CountInBeatLike[];
  /** Only a free-running local timeline may move its anchor during setup. */
  readonly localLeadSec?: number;
  /** A synchronized transport must rejoin at a different boundary instead. */
  readonly requireFirstBeat?: boolean;
}

export interface LookaheadSchedulerOptions {
  readonly timer?: SchedulerTimer;
  readonly beatQueue?: BeatQueue;
  readonly lookaheadSec?: number;
  readonly lateToleranceSec?: number;
  readonly endTailSec?: number;
}

interface PendingBeat {
  readonly scheduled: ScheduledBeat;
  readonly muted?: boolean;
}

export class LookaheadScheduler {
  readonly beatQueue: BeatQueue;
  onScheduledBeat: ((beat: ScheduledBeat) => void) | null = null;
  onEnded: (() => void) | null = null;
  onError: ((error: Error) => void) | null = null;
  onMissedBeat: ((beat: ScheduledBeat, observedAudioTime: number) => void) | null = null;
  missedClickCount = 0;
  private nextBeat = 0;

  private readonly timer: SchedulerTimer;
  private readonly lookaheadSec: number;
  private readonly lateToleranceSec: number;
  private readonly endTailSec: number;
  private pending: PendingBeat[] = [];
  private tones: PendingTone[] = [];
  private nextTone = 0;
  private endAudioTime: number | null = null;
  private running = false;

  constructor(
    private readonly engine: AudioEngine,
    options: LookaheadSchedulerOptions = {},
  ) {
    this.timer = options.timer ?? new WorkerSchedulerTimer();
    this.beatQueue = options.beatQueue ?? new BeatQueue();
    this.lookaheadSec = positive(options.lookaheadSec ?? LOOKAHEAD_SEC, 'lookaheadSec');
    this.lateToleranceSec = nonNegative(options.lateToleranceSec ?? 0.02, 'lateToleranceSec');
    this.endTailSec = nonNegative(options.endTailSec ?? 0.1, 'endTailSec');
  }

  get isRunning(): boolean {
    return this.running;
  }

  start(options: SchedulerStartOptions): number {
    this.stop();
    validateStartOptions(options);
    this.missedClickCount = 0;
    this.tones = this.prepareTones(options);
    this.pending = flattenSchedule(options);
    this.endAudioTime = Math.max(
      options.anchorAudioTime + options.timeline.totalDurationSec - options.anchorTimelineTimeSec,
      this.pending.at(-1)?.scheduled.audioTime ?? Number.NEGATIVE_INFINITY,
    );
    this.running = true;
    try {
      this.timer.start(
        () => {
          try {
            this.tick();
          } catch (error) {
            this.fail(error);
          }
        },
        (error) => this.fail(error),
      );
      const earliest = options.anchorAudioTime + Math.min(0, options.countIn?.[0]?.timeSec ?? 0);
      const now = this.engine.now();
      let adjustment = 0;
      if (options.localLeadSec !== undefined && earliest < now + 0.04) {
        adjustment = now + positive(options.localLeadSec, 'localLeadSec') - earliest;
        this.pending = this.pending.map((p) => ({
          ...p,
          scheduled: { ...p.scheduled, audioTime: p.scheduled.audioTime + adjustment },
        }));
        this.tones = this.tones.map((t) => ({ ...t, audioTime: t.audioTime + adjustment }));
        this.endAudioTime += adjustment;
      }
      if (options.requireFirstBeat && earliest < now)
        throw new AudioEnvironmentError('start-boundary-expired', '첫 박 예약 시각이 지났습니다.');
      this.tick();
      return options.anchorAudioTime + adjustment;
    } catch (error) {
      this.stop();
      throw error;
    }
  }

  private fail(error: unknown) {
    if (!this.running) return;
    this.stop();
    this.onError?.(
      error instanceof Error ? error : new Error('재생 예약이 중단되었습니다.', { cause: error }),
    );
  }

  tick(): void {
    if (!this.running) return;
    const now = this.engine.now();
    const horizon =
      this.engine.schedulingStrategy === 'entireTimeline'
        ? Number.POSITIVE_INFINITY
        : now + this.lookaheadSec;
    while (this.nextTone < this.tones.length) {
      const tone = this.tones[this.nextTone]!;
      if (tone.audioTime > horizon) break;
      const start = Math.max(now, tone.audioTime);
      const duration = tone.durationSec - (start - tone.audioTime);
      if (duration > 0) {
        if (tone.percussionOffset !== undefined) {
          this.engine.schedulePercussion?.(
            start,
            duration,
            tone.midi,
            tone.velocity,
            tone.percussionOffset + (start - tone.audioTime),
          );
        } else {
          this.engine.scheduleTone?.(start, duration, tone.midi, tone.velocity, tone.concertAHz);
        }
      }
      this.nextTone += 1;
    }
    let consumed = 0;
    const due: PendingBeat[] = [];
    for (let index = this.nextBeat; index < this.pending.length; index++) {
      const pending = this.pending[index]!;
      const beat = pending.scheduled;
      if (beat.audioTime > horizon + Number.EPSILON) break;
      consumed += 1;
      if (beat.audioTime < now - this.lateToleranceSec) {
        if (!pending.muted) {
          this.missedClickCount += 1;
          this.onMissedBeat?.(beat, now);
        }
        continue;
      }
      due.push(pending);
    }
    const audible = due.filter((beat) => !beat.muted);
    if (
      canScheduleAudioBatch(this.engine) &&
      (audible.length > 0 || (consumed > 0 && this.engine.schedulingStrategy === 'entireTimeline'))
    ) {
      this.engine.scheduleClicks(
        audible.map(({ scheduled }) => ({
          atAudioTime: scheduled.audioTime,
          kind: scheduled.kind,
        })),
        this.endAudioTime ?? undefined,
      );
    } else {
      for (const { scheduled } of audible)
        this.engine.scheduleClick(scheduled.audioTime, scheduled.kind);
    }
    for (const { scheduled, muted } of due) {
      const beat = muted ? { ...scheduled, muted: true } : scheduled;
      this.beatQueue.push(beat);
      this.onScheduledBeat?.(beat);
    }
    this.nextBeat += consumed;

    if (
      this.nextBeat >= this.pending.length &&
      (this.endAudioTime === null || now >= this.endAudioTime + this.endTailSec)
    ) {
      this.finish();
    }
  }

  replaceTimelineFrom(transitionAudioTime: number, replacement: SchedulerStartOptions): void {
    if (!this.running) {
      throw new AudioEnvironmentError(
        'timeline-transition-unavailable',
        'A timeline transition requires an active scheduler.',
      );
    }
    assertFiniteNumber(transitionAudioTime, 'transitionAudioTime');
    if (transitionAudioTime < this.engine.now() - this.lateToleranceSec) {
      throw new AudioEnvironmentError(
        'timeline-transition-unavailable',
        'The requested timeline transition boundary has already passed.',
      );
    }
    validateStartOptions(replacement);
    const replacementTones = this.prepareTones(replacement);

    const incoming = flattenSchedule(replacement).filter(
      ({ scheduled }) => scheduled.audioTime >= transitionAudioTime - Number.EPSILON,
    );
    if (transitionAudioTime < this.engine.now() - this.lateToleranceSec) {
      throw new AudioEnvironmentError(
        'timeline-transition-unavailable',
        'The measure boundary passed while preparing replacement clicks.',
      );
    }
    const scheduledAcrossBoundary = this.beatQueue.nextAtOrAfter(transitionAudioTime) !== null;
    if (scheduledAcrossBoundary && !canCancelScheduledAudio(this.engine)) {
      throw new AudioEnvironmentError(
        'timeline-transition-unavailable',
        'The audio adapter cannot cancel looked-ahead clicks at the transition boundary.',
      );
    }
    if (canCancelScheduledAudio(this.engine)) {
      (this.engine as CancellableAudioEngine).cancelScheduledFrom(transitionAudioTime);
    }
    this.beatQueue.removeFrom(transitionAudioTime);
    const retainedTones = this.tones
      .slice(this.nextTone)
      .filter((tone) => tone.audioTime < transitionAudioTime)
      .map((tone) => ({
        ...tone,
        durationSec: Math.min(tone.durationSec, transitionAudioTime - tone.audioTime),
      }));
    this.tones = [...retainedTones, ...replacementTones];
    this.nextTone = 0;

    const retained = this.pending
      .slice(this.nextBeat)
      .filter(({ scheduled }) => scheduled.audioTime < transitionAudioTime);
    this.nextBeat = 0;
    this.pending = [...retained, ...incoming].sort(
      (left, right) => left.scheduled.audioTime - right.scheduled.audioTime,
    );
    this.endAudioTime = Math.max(
      replacement.anchorAudioTime +
        replacement.timeline.totalDurationSec -
        replacement.anchorTimelineTimeSec,
      this.pending.at(-1)?.scheduled.audioTime ?? Number.NEGATIVE_INFINITY,
      this.beatQueue.latestAudioTime ?? Number.NEGATIVE_INFINITY,
    );
    this.tick();
  }

  stop(): void {
    if (this.running && canCancelScheduledAudio(this.engine)) {
      this.engine.cancelScheduledFrom(this.engine.now());
    }
    this.timer.stop();
    this.running = false;
    this.pending = [];
    this.nextBeat = 0;
    this.endAudioTime = null;
    this.tones = [];
    this.nextTone = 0;
    this.beatQueue.clear();
  }

  private prepareTones(options: SchedulerStartOptions): PendingTone[] {
    const tones = options.timeline.tones;
    if (!tones?.length) return [];
    const concertAHz = requireConcertAHz(options.timeline.concertAHz);
    const result: PendingTone[] = [];
    const drumKeys = new Set<number>();
    for (const tone of tones) {
      if (
        tone.velocity !== undefined &&
        (!Number.isInteger(tone.velocity) || tone.velocity < 0 || tone.velocity > 127)
      ) {
        throw new RangeError('Invalid note velocity.');
      }
      if (tone.velocity === 0) continue;
      const start = Math.max(tone.timeSec, options.anchorTimelineTimeSec);
      const end = Math.min(tone.timeSec + tone.durationSec, options.timeline.totalDurationSec);
      if (end > start) {
        if (tone.percussion ? !this.engine.schedulePercussion : !this.engine.scheduleTone) {
          throw new Error('이 오디오 엔진은 선택한 악보 반주를 지원하지 않습니다.');
        }
        if (tone.percussion) drumKeys.add(tone.midi);
        result.push({
          audioTime: options.anchorAudioTime + start - options.anchorTimelineTimeSec,
          durationSec: end - start,
          midi: tone.midi,
          ...(tone.percussion ? { percussionOffset: start - tone.timeSec } : { concertAHz }),
          ...(tone.velocity === undefined ? {} : { velocity: tone.velocity }),
        });
      }
    }
    if (drumKeys.size) this.engine.preparePercussion?.(drumKeys);
    return result.sort((left, right) => left.audioTime - right.audioTime);
  }

  private finish(): void {
    this.timer.stop();
    this.running = false;
    this.pending = [];
    this.nextBeat = 0;
    this.tones = [];
    this.nextTone = 0;
    this.onEnded?.();
  }
}

function flattenSchedule(options: SchedulerStartOptions): PendingBeat[] {
  const result: PendingBeat[] = [];
  for (const [index, countIn] of (options.countIn ?? []).entries()) {
    assertFiniteNumber(countIn.timeSec, `countIn[${index}].timeSec`);
    const audioTime = options.anchorAudioTime + countIn.timeSec;
    const base = {
      id: `count-in:${index}:${audioTime}`,
      audioTime,
      timelineTimeSec: options.anchorTimelineTimeSec + countIn.timeSec,
      kind: 'countIn' as const,
      accent: countIn.accent ?? (index === 0 ? (2 as const) : (1 as const)),
      isSubdivision: false,
      isCountIn: true,
    };
    const scheduled: ScheduledBeat =
      countIn.countdown === undefined ? base : { ...base, countdown: countIn.countdown };
    result.push({ scheduled });
  }

  options.timeline.entries.forEach((entry, entryIndex) => {
    entry.beats.forEach((beat, beatIndex) => {
      if (beat.timeSec + Number.EPSILON < options.anchorTimelineTimeSec) return;
      assertFiniteNumber(
        beat.timeSec,
        `timeline.entries[${entryIndex}].beats[${beatIndex}].timeSec`,
      );
      const audioTime = options.anchorAudioTime + (beat.timeSec - options.anchorTimelineTimeSec);
      result.push({
        muted:
          options.timeline.withBeatClicks === false || (!beat.isSubdivision && beat.accent === 0),
        scheduled: {
          id: `timeline:${entryIndex}:${beatIndex}:${audioTime}`,
          audioTime,
          timelineTimeSec: beat.timeSec,
          kind: clickKindFor(beat),
          accent: beat.accent,
          isSubdivision: beat.isSubdivision,
          isCountIn: false,
          measureNumber: entry.measureNumber,
          pass: entry.pass,
          sectionId: entry.sectionId,
          entryIndex,
          beatIndex,
        },
      });
    });
    const nextEntry = options.timeline.entries[entryIndex + 1];
    for (const [cueIndex, beat] of (entry.resumeCountIn ?? []).entries()) {
      if (!nextEntry) throw new RangeError('Reentry count-in requires a following timeline entry');
      if (beat.timeSec + Number.EPSILON < options.anchorTimelineTimeSec) continue;
      assertFiniteNumber(
        beat.timeSec,
        `timeline.entries[${entryIndex}].resumeCountIn[${cueIndex}].timeSec`,
      );
      const audioTime = options.anchorAudioTime + (beat.timeSec - options.anchorTimelineTimeSec);
      result.push({
        scheduled: {
          id: `resume-count-in:${entryIndex}:${cueIndex}:${audioTime}`,
          audioTime,
          timelineTimeSec: beat.timeSec,
          kind: 'countIn',
          accent: beat.accent,
          isSubdivision: false,
          isCountIn: true,
          countdown: beat.countdown,
          measureNumber: nextEntry.measureNumber,
          pass: nextEntry.pass,
          sectionId: nextEntry.sectionId,
          entryIndex: entryIndex + 1,
          beatIndex: 0,
        },
      });
    }
  });
  return result.sort((left, right) => left.scheduled.audioTime - right.scheduled.audioTime);
}

function clickKindFor(beat: TimelineBeatLike): ClickKind {
  if (beat.isSubdivision) return 'sub';
  return beat.accent === 2 ? 'downbeat' : 'beat';
}

function validateStartOptions(options: SchedulerStartOptions): void {
  assertFiniteNumber(options.anchorTimelineTimeSec, 'anchorTimelineTimeSec');
  assertFiniteNumber(options.anchorAudioTime, 'anchorAudioTime');
  assertFiniteNumber(options.timeline.totalDurationSec, 'timeline.totalDurationSec');
}

function positive(value: number, label: string): number {
  assertFiniteNumber(value, label);
  if (value <= 0) throw new RangeError(`${label} must be greater than zero`);
  return value;
}

function nonNegative(value: number, label: string): number {
  assertFiniteNumber(value, label);
  if (value < 0) throw new RangeError(`${label} must not be negative`);
  return value;
}
