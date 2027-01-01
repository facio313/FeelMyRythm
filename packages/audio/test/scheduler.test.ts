import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BeatQueue,
  ENSEMBLE_LOOKAHEAD_SEC,
  LOOKAHEAD_SEC,
  LookaheadScheduler,
  SCHEDULER_TICK_MS,
  TimelineTransport,
  WorkerSchedulerTimer,
  type AudioEngine,
  type ClickKind,
  type PerformanceTimelineLike,
  type SchedulerTimer,
} from '../src/index.js';

class FakeEngine implements AudioEngine {
  time = 0;
  started = false;
  readonly scheduled: { at: number; kind: ClickKind }[] = [];
  readonly cancelledFrom: number[] = [];
  startCalls = 0;
  stopCalls = 0;

  scheduleClick(atAudioTime: number, kind: ClickKind): void {
    this.scheduled.push({ at: atAudioTime, kind });
  }

  now(): number {
    return this.time;
  }

  outputLatency(): number {
    return 0.02;
  }

  async start(): Promise<void> {
    this.startCalls += 1;
    this.started = true;
  }

  stop(): void {
    this.stopCalls += 1;
    this.started = false;
  }

  cancelScheduledFrom(atAudioTime: number): void {
    this.cancelledFrom.push(atAudioTime);
    for (let index = this.scheduled.length - 1; index >= 0; index -= 1) {
      if (this.scheduled[index]!.at >= atAudioTime) this.scheduled.splice(index, 1);
    }
  }
}

class ManualTimer implements SchedulerTimer {
  running = false;
  private listener: (() => void) | null = null;

  start(listener: () => void): void {
    this.running = true;
    this.listener = listener;
  }

  stop(): void {
    this.running = false;
    this.listener = null;
  }

  fire(): void {
    if (this.running) this.listener?.();
  }
}

describe('WorkerSchedulerTimer startup', () => {
  class TimerWorker {
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    readonly postMessage = vi.fn();
    readonly terminate = vi.fn();
    constructor(readonly url: string) {
      workers.push(this);
    }
    tick() {
      this.onmessage?.({ data: 'tick' });
    }
    fail() {
      const error = new Event('error', { cancelable: true });
      this.onerror?.(error);
      return error;
    }
  }
  const workers: TimerWorker[] = [];
  function setup(online: boolean) {
    workers.length = 0;
    vi.stubGlobal('Worker', TimerWorker);
    vi.stubGlobal('navigator', { onLine: online });
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:timer');
    const listener = vi.fn();
    const timer = new WorkerSchedulerTimer();
    timer.start(listener);
    return { timer, listener, blob, revoke };
  }
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([true, false])(
    'retries a failed launch once with the identical embedded timer, online=%s',
    async (online) => {
      const { timer, listener, blob, revoke } = setup(online);
      expect(revoke).not.toHaveBeenCalled();
      const first = workers[0]!;
      expect(first.url).toBe('blob:timer');
      expect(first.postMessage).toHaveBeenCalledWith('start');
      expect(first.fail().defaultPrevented).toBe(true);
      expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:timer');
      const fallback = workers[1]!;
      expect(first.terminate).toHaveBeenCalledOnce();
      const source = blob.mock.calls[0]![0];
      if (!(source instanceof Blob)) throw new Error('Expected a Blob timer script');
      const script = await source.text();
      expect(fallback.url).toBe('data:application/javascript,' + encodeURIComponent(script));
      expect(fallback.postMessage).toHaveBeenCalledWith('start');
      first.tick();
      first.fail();
      expect(listener).not.toHaveBeenCalled();
      expect(workers).toHaveLength(2);
      fallback.tick();
      expect(listener).toHaveBeenCalledOnce();
      timer.stop();
      expect(fallback.terminate).toHaveBeenCalledOnce();
      fallback.tick();
      expect(listener).toHaveBeenCalledOnce();
    },
  );

  it('preserves an error from the fallback without allocating a third worker', () => {
    const { timer, listener } = setup(false);
    workers[0]!.fail();
    expect(workers[1]!.fail().defaultPrevented).toBe(false);
    expect(workers).toHaveLength(2);
    expect(listener).not.toHaveBeenCalled();
    timer.stop();
  });

  it('retains the blob URL until the first tick or an early stop', () => {
    const { timer, revoke } = setup(true);
    expect(revoke).not.toHaveBeenCalled();
    workers[0]!.tick();
    workers[0]!.tick();
    timer.stop();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:timer');
    timer.start(vi.fn());
    timer.stop();
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it('leaves errors after a successful tick on the original worker', () => {
    for (const online of [true, false]) {
      const { timer, listener } = setup(online);
      const first = workers[0]!;
      first.tick();
      expect(first.fail().defaultPrevented).toBe(false);
      first.tick();
      expect(listener).toHaveBeenCalledTimes(2);
      expect(workers).toHaveLength(1);
      timer.stop();
    }
  });

  it.each(['online', 'fallback', 'during playback'])(
    'ends a broken %s timer and supports restarting',
    (mode) => {
      const { timer } = setup(mode !== 'fallback');
      const engine = new FakeEngine();
      const scheduler = new LookaheadScheduler(engine, { timer });
      const failure = vi.fn();
      scheduler.onError = failure;
      const options = { timeline: timeline(), anchorTimelineTimeSec: 0, anchorAudioTime: 0 };
      scheduler.start(options);
      if (mode !== 'during playback') workers.at(-1)!.fail();
      if (mode === 'during playback') workers.at(-1)!.tick();
      const failed = workers.at(-1)!;
      failed.fail();
      failed.tick();
      expect(scheduler.isRunning).toBe(false);
      expect(timer.running).toBe(false);
      expect(failure).toHaveBeenCalledOnce();
      scheduler.start(options);
      expect(scheduler.isRunning).toBe(true);
      failed.fail();
      expect(failure).toHaveBeenCalledOnce();
      scheduler.stop();
    },
  );

  it('ignores queued errors and ticks from a replaced or stopped offline worker', () => {
    const { timer, listener } = setup(false);
    const first = workers[0]!;
    const nextListener = vi.fn();
    timer.start(nextListener);
    const second = workers[1]!;
    first.tick();
    first.fail();
    expect(listener).not.toHaveBeenCalled();
    expect(workers).toHaveLength(2);
    timer.stop();
    second.tick();
    second.fail();
    expect(nextListener).not.toHaveBeenCalled();
    expect(timer.running).toBe(false);
    expect(workers).toHaveLength(2);
  });
});

it('appends a long ordered batch in linear time and searches duplicates in chronological order', () => {
  let reads = 0;
  const queue = new BeatQueue();
  for (let i = 0; i < 10000; i++) {
    queue.push({
      id: String(i),
      get audioTime() {
        reads++;
        return i / 2;
      },
      timelineTimeSec: i / 2,
      kind: 'beat',
      accent: 1,
      isCountIn: false,
      isSubdivision: false,
    });
  }
  expect(queue.size).toBe(10000);
  expect(reads).toBeLessThan(25_000);
  reads = 0;
  queue.push({
    id: 'also',
    audioTime: 1,
    timelineTimeSec: 1,
    kind: 'sub',
    accent: 1,
    isCountIn: false,
    isSubdivision: true,
  });
  expect(queue.nextAtOrAfter(1)?.id).toBe('2');
  expect(queue.currentAt(1)?.id).toBe('also');
  expect(queue.between(1, 1.5).map((beat) => beat.id)).toEqual(['2', 'also']);
  expect(reads).toBeLessThan(100);
});

class NativeBatchEngine extends FakeEngine {
  readonly schedulingStrategy = 'entireTimeline' as const;
  batchCalls = 0;
  endAudioTime: number | undefined;

  scheduleClicks(
    clicks: readonly { atAudioTime: number; kind: ClickKind }[],
    endAudioTime?: number,
  ): void {
    this.endAudioTime = endAudioTime;
    this.batchCalls += 1;
    for (const click of clicks) this.scheduleClick(click.atAudioTime, click.kind);
  }
}

function timeline(secondMeasureBeats = [1, 1.5]): PerformanceTimelineLike {
  return {
    tempoMapRevision: 1,
    totalDurationSec: 2,
    entries: [
      {
        measureNumber: 1,
        pass: 1,
        sectionId: 'a',
        startTimeSec: 0,
        beats: [
          { timeSec: 0, accent: 2, isSubdivision: false },
          { timeSec: 0.5, accent: 1, isSubdivision: false },
        ],
      },
      {
        measureNumber: 2,
        pass: 1,
        sectionId: 'b',
        startTimeSec: 1,
        beats: secondMeasureBeats.map((timeSec, index) => ({
          timeSec,
          accent: index === 0 ? (2 as const) : index === 1 ? (0 as const) : (1 as const),
          isSubdivision: index === 1,
        })),
      },
    ],
  };
}

describe('LookaheadScheduler', () => {
  it.each([0, 0.24, 1.26])(
    'pre-schedules the pinned room onsets through a %ss main-thread pause',
    (duration) => {
      const timer = new ManualTimer();
      const engine = new FakeEngine();
      const scheduler = new LookaheadScheduler(engine, {
        timer,
        lookaheadSec: ENSEMBLE_LOOKAHEAD_SEC,
      });
      scheduler.start({ timeline: timeline(), anchorTimelineTimeSec: 0, anchorAudioTime: 0 });
      engine.time = duration;
      timer.fire();
      expect(engine.scheduled.map((item) => item.at)).toEqual([0, 0.5, 1, 1.5]);
      expect(scheduler.missedClickCount).toBe(0);
      scheduler.stop();
    },
  );
  it('counts dropped audible onsets without playing a catchup burst', () => {
    const timer = new ManualTimer();
    const engine = new FakeEngine();
    const scheduler = new LookaheadScheduler(engine, { timer, lookaheadSec: 0.1 });
    const missed = vi.fn<NonNullable<LookaheadScheduler['onMissedBeat']>>();
    scheduler.onMissedBeat = missed;
    scheduler.start({ timeline: timeline(), anchorTimelineTimeSec: 0, anchorAudioTime: 0 });
    engine.time = 1.26;
    timer.fire();
    expect(scheduler.missedClickCount).toBe(2);
    expect(missed.mock.calls.map(([beat]) => beat.audioTime)).toEqual([0.5, 1]);
    expect(engine.scheduled.map((item) => item.at)).toEqual([0]);
    scheduler.stop();
  });

  it.each([0.05, 0.14, 0.2])('shares a local audio and display anchor after %ss setup', (delay) => {
    for (const withCountIn of [true, false]) {
      const engine = new FakeEngine();
      const timer = new ManualTimer();
      const start = timer.start.bind(timer);
      timer.start = (listener) => {
        engine.time += delay;
        start(listener);
      };
      const transport = new TimelineTransport(engine, { timer, lookaheadSec: 5 });
      const anchor = transport.startPrepared({
        timeline: timeline(),
        anchorTimelineTimeSec: 0,
        anchorAudioTime: 0.12 + (withCountIn ? 1 : 0),
        localLeadSec: 0.12,
        countIn: withCountIn ? [{ timeSec: -1, accent: 1 }] : [],
      });
      expect(engine.scheduled[0]!.at).toBeGreaterThanOrEqual(delay);
      expect(engine.scheduled[0]!.at).toBeCloseTo(anchor - (withCountIn ? 1 : 0));
      expect(engine.scheduled.find((item) => item.kind === 'downbeat')!.at).toBeCloseTo(anchor);
      engine.time = anchor;
      expect(transport.position()).toBeCloseTo(0);
      transport.stop();
    }
  });

  it.each([FakeEngine, NativeBatchEngine])(
    'keeps silent beats on the visual timeline for %s',
    (Engine) => {
      const engine = new Engine();
      const scheduler = new LookaheadScheduler(engine, {
        timer: new ManualTimer(),
        lookaheadSec: 20,
      });
      const accents = [2, 0, 1, 0] as const;
      scheduler.start({
        timeline: {
          tempoMapRevision: 1,
          totalDurationSec: 16,
          entries: Array.from({ length: 8 }, (_, index) => ({
            measureNumber: index + 1,
            sectionId: 'score',
            pass: 1,
            startTimeSec: 2 * index,
            beats: accents.map((accent, beat) => ({
              timeSec: 2 * index + beat / 2,
              accent,
              isSubdivision: false,
            })),
          })),
        },
        countIn: accents.map((accent, beat) => ({ timeSec: -2 + beat / 2, accent })),
        anchorTimelineTimeSec: 0,
        anchorAudioTime: 2,
      });
      expect(scheduler.beatQueue.size).toBe(36);
      expect(engine.scheduled.map(({ at }) => at)).toEqual([
        0,
        0.5,
        1,
        1.5,
        ...Array.from({ length: 16 }, (_, i) => 2 + i),
      ]);
      expect(scheduler.beatQueue.currentAt(2.5)).toMatchObject({ accent: 0, beatIndex: 1 });
      scheduler.stop();
    },
  );

  it('anchors pitched notes to clicks after count-in and rejoins a sustained note at a seek boundary', () => {
    const timer = new ManualTimer();
    const notes: number[][] = [];
    const engine = Object.assign(new FakeEngine(), {
      scheduleTone: (time: number, duration: number, midi: number) =>
        notes.push([time, duration, midi]),
    });
    const scheduler = new LookaheadScheduler(engine, { timer });
    scheduler.start({
      timeline: {
        ...timeline(),
        tones: [
          { timeSec: 0.5, durationSec: 1, midi: 60 },
          { timeSec: 1.5, durationSec: 0.25, midi: 64 },
        ],
      },
      anchorTimelineTimeSec: 1,
      anchorAudioTime: 1,
      countIn: [{ timeSec: -1 }],
    });
    expect(engine.scheduled).toEqual([{ at: 0, kind: 'countIn' }]);
    expect(notes).toEqual([]);
    engine.time = 0.9;
    timer.fire();
    expect(notes).toEqual([[1, 0.5, 60]]);
    expect(engine.scheduled.at(-1)).toEqual({ at: 1, kind: 'downbeat' });
    scheduler.stop();
    engine.time = 1.41;
    timer.fire();
    expect(notes).toHaveLength(1);
  });

  it('prepares only audible kit keys, preserving a drum decay offset on anchor entry and late ticks', () => {
    const timer = new ManualTimer();
    const engine = Object.assign(new FakeEngine(), {
      schedulePercussion: vi.fn(),
      preparePercussion: vi.fn(),
      scheduleTone: vi.fn(),
    });
    const scheduler = new LookaheadScheduler(engine, { timer });
    scheduler.start({
      timeline: {
        ...timeline(),
        totalDurationSec: 3,
        concertAHz: 415,
        tones: [
          { timeSec: 0.75, durationSec: 1, midi: 36, percussion: true, velocity: 70 },
          { timeSec: 1, durationSec: 0.5, midi: 36 },
          { timeSec: 1.5, durationSec: 0.5, midi: 42, percussion: true },
          { timeSec: 1, durationSec: 1, midi: 56, percussion: true, velocity: 0 },
        ],
      },
      anchorTimelineTimeSec: 1,
      anchorAudioTime: 1,
    });
    expect(engine.preparePercussion).toHaveBeenCalledWith(new Set([36, 42]));
    expect(engine.schedulePercussion).not.toHaveBeenCalled();
    engine.time = 0.95;
    timer.fire();
    expect(engine.schedulePercussion).toHaveBeenCalledWith(1, 0.75, 36, 70, 0.25);
    expect(engine.scheduleTone).toHaveBeenCalledWith(1, 0.5, 36, undefined, 415);
    engine.time = 1.5625;
    timer.fire();
    expect(engine.schedulePercussion).toHaveBeenLastCalledWith(
      1.5625,
      0.4375,
      42,
      undefined,
      0.0625,
    );
    expect(engine.schedulePercussion).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });

  it('keeps initial and reentry cues, sounding notes and visual beats when accompaniment has no metronome clicks', () => {
    const batch = new NativeBatchEngine();
    const tones: number[] = [];
    const engine = Object.assign(batch, {
      scheduleTone: (at: number) => tones.push(at),
    });
    const scheduler = new LookaheadScheduler(engine, { timer: new ManualTimer() });
    const base = timeline([2, 2.5]);
    scheduler.start({
      timeline: {
        ...base,
        totalDurationSec: 3,
        withBeatClicks: false,
        tones: [{ timeSec: 0, durationSec: 0.5, midi: 62 }],
        entries: [
          {
            ...base.entries[0]!,
            resumeCountIn: [{ timeSec: 1.5, accent: 2, isSubdivision: false, countdown: 1 }],
          },
          { ...base.entries[1]!, startTimeSec: 2 },
        ],
      },
      countIn: [{ timeSec: -0.5 }],
      anchorAudioTime: 0.5,
      anchorTimelineTimeSec: 0,
    });
    expect(tones).toEqual([0.5]);
    expect(engine.scheduled).toEqual([
      { at: 0, kind: 'countIn' },
      { at: 2, kind: 'countIn' },
    ]);
    expect(
      scheduler.beatQueue
        .snapshot()
        .filter((beat) => !beat.isCountIn)
        .map((beat) => beat.audioTime),
    ).toEqual([0.5, 1, 2.5, 3]);
    expect(scheduler.beatQueue.currentAt(2.5)?.measureNumber).toBe(2);
  });

  it('leaves breath silence empty, schedules reentry cues and waits for the complete final hold', () => {
    const engine = new NativeBatchEngine();
    const timer = new ManualTimer();
    const scheduler = new LookaheadScheduler(engine, { timer });
    let ended = 0;
    scheduler.onEnded = () => {
      ended += 1;
    };
    scheduler.start({
      timeline: {
        tempoMapRevision: 1,
        totalDurationSec: 9,
        entries: [
          {
            measureNumber: 1,
            pass: 1,
            sectionId: 'a',
            startTimeSec: 0,
            beats: [{ timeSec: 0, accent: 2, isSubdivision: false }],
            resumeCountIn: [
              { timeSec: 4, accent: 2, isSubdivision: false, countdown: 2 },
              { timeSec: 5, accent: 1, isSubdivision: false, countdown: 1 },
            ],
          },
          {
            measureNumber: 2,
            pass: 1,
            sectionId: 'b',
            startTimeSec: 6,
            beats: [{ timeSec: 6, accent: 2, isSubdivision: false }],
          },
        ],
      },
      anchorTimelineTimeSec: 0,
      anchorAudioTime: 0,
    });
    expect(engine.scheduled).toEqual([
      { at: 0, kind: 'downbeat' },
      { at: 4, kind: 'countIn' },
      { at: 5, kind: 'countIn' },
      { at: 6, kind: 'downbeat' },
    ]);
    expect(scheduler.beatQueue.snapshot()[1]).toMatchObject({
      isCountIn: true,
      countdown: 2,
      measureNumber: 2,
      sectionId: 'b',
    });
    engine.time = 6.2;
    timer.fire();
    expect(ended).toBe(0);
    expect(scheduler.isRunning).toBe(true);
    engine.time = 9.2;
    timer.fire();
    expect(ended).toBe(1);
  });

  it('uses the specified 25 ms worker cadence and 120 ms lookahead window', () => {
    expect(SCHEDULER_TICK_MS).toBe(25);
    expect(LOOKAHEAD_SEC).toBe(0.12);
  });

  it('only schedules beats inside the audio-clock lookahead and mirrors them to BeatQueue', () => {
    const engine = new FakeEngine();
    const timer = new ManualTimer();
    const queue = new BeatQueue();
    engine.time = 10;
    const scheduler = new LookaheadScheduler(engine, { timer, beatQueue: queue });

    scheduler.start({
      timeline: timeline(),
      anchorTimelineTimeSec: 0,
      anchorAudioTime: 10,
    });

    expect(engine.scheduled).toEqual([{ at: 10, kind: 'downbeat' }]);
    expect(queue.snapshot().map((beat) => beat.audioTime)).toEqual([10]);

    engine.time = 10.39;
    timer.fire();
    expect(engine.scheduled.at(-1)).toEqual({ at: 10.5, kind: 'beat' });
    expect(queue.snapshot().map((beat) => beat.audioTime)).toEqual([10, 10.5]);
  });

  it('schedules count-in beats relative to the main timeline anchor', () => {
    const engine = new FakeEngine();
    const timer = new ManualTimer();
    engine.time = 20;
    const scheduler = new LookaheadScheduler(engine, { timer });

    scheduler.start({
      timeline: timeline(),
      anchorTimelineTimeSec: 0,
      anchorAudioTime: 21,
      countIn: [
        { timeSec: -1, countdown: 2 },
        { timeSec: -0.5, countdown: 1 },
      ],
    });

    expect(engine.scheduled[0]).toEqual({ at: 20, kind: 'countIn' });
    expect(scheduler.beatQueue.snapshot()[0]).toMatchObject({
      audioTime: 20,
      kind: 'countIn',
      isCountIn: true,
      countdown: 2,
    });
  });

  it('supplies an end time to native playback even when every beat is silent', () => {
    const engine = new NativeBatchEngine();
    const scheduler = new LookaheadScheduler(engine, { timer: new ManualTimer() });
    scheduler.start({
      timeline: { ...timeline([]), withBeatClicks: false },
      anchorTimelineTimeSec: 0,
      anchorAudioTime: 10,
    });
    scheduler.tick();
    expect(engine.scheduled).toEqual([]);
    expect(engine.batchCalls).toBe(1);
    expect(engine.endAudioTime).toBe(12);
    scheduler.stop();
  });

  it('hands the full timeline to a native batch engine before WebView suspension', () => {
    const engine = new NativeBatchEngine();
    const scheduler = new LookaheadScheduler(engine, { timer: new ManualTimer() });
    engine.time = 10;

    scheduler.start({
      timeline: timeline(),
      anchorTimelineTimeSec: 0,
      anchorAudioTime: 10,
    });

    expect(engine.batchCalls).toBe(1);
    expect(engine.scheduled).toEqual([
      { at: 10, kind: 'downbeat' },
      { at: 10.5, kind: 'beat' },
      { at: 11, kind: 'downbeat' },
      { at: 11.5, kind: 'sub' },
    ]);
    expect(scheduler.beatQueue.size).toBe(4);
  });
});

describe('TimelineTransport', () => {
  it('does not suspend the engine as part of starting a fresh schedule', async () => {
    const engine = new FakeEngine();
    const transport = new TimelineTransport(engine, { timer: new ManualTimer() });

    await transport.start({
      timeline: timeline(),
      anchorTimelineTimeSec: 0,
      anchorAudioTime: 0,
    });

    expect(engine.startCalls).toBe(1);
    expect(engine.stopCalls).toBe(0);
  });

  it('schedules immediately on the prepared engine without resampling its clock', async () => {
    const engine = new FakeEngine();
    const transport = new TimelineTransport(engine, { timer: new ManualTimer() });
    await engine.start();
    transport.startPrepared({ timeline: timeline(), anchorTimelineTimeSec: 0, anchorAudioTime: 0 });

    expect(engine.startCalls).toBe(1);
    expect(engine.scheduled[0]).toEqual({ at: 0, kind: 'downbeat' });
    transport.stop();
    expect(transport.isPlaying).toBe(false);
    expect(engine.stopCalls).toBe(1);
  });

  it('keeps the requested measure as the earliest possible transition throughout count-in', async () => {
    const engine = new FakeEngine();
    const transport = new TimelineTransport(engine, { timer: new ManualTimer() });
    engine.time = 100;
    await transport.start({
      timeline: timeline(),
      anchorTimelineTimeSec: 1,
      anchorAudioTime: 104,
      countIn: Array.from({ length: 8 }, (_, index) => ({
        timeSec: index / 2 - 4,
        accent: 1 as const,
      })),
    });
    engine.time = 100.1;
    const transition = transport.queueTimelineTransition(timeline());
    expect(transition).toMatchObject({ measureNumber: 2, pass: 1, audioTime: 104 });
    expect(engine.cancelledFrom).toEqual([104]);
    expect(
      transport.beatQueue.snapshot().every((beat) => beat.isCountIn || beat.measureNumber === 2),
    ).toBe(true);
    engine.time = 104.1;
    expect(() => transport.queueTimelineTransition(timeline())).toThrow(
      expect.objectContaining({ code: 'timeline-transition-ended' }),
    );
  });

  it.each(
    [FakeEngine, NativeBatchEngine].flatMap((Engine) =>
      [
        { intro: 1, previousBeats: 4, previousBpm: 120 },
        { intro: 2, previousBeats: 4, previousBpm: 120 },
        { intro: 1, previousBeats: 3, previousBpm: 72 },
        { intro: 2, previousBeats: 3, previousBpm: 90 },
        { intro: 2, previousBeats: 3, previousBpm: 91 },
      ].map((plan) => ({ ...plan, Engine, strategy: Engine.name })),
    ),
  )(
    '$strategy edits bar 9 after $intro count-in bars without leaking bar 8 ($previousBeats/4 at $previousBpm)',
    async ({ intro, previousBeats, previousBpm, Engine }) => {
      const create = (bpm: number): PerformanceTimelineLike => {
        let time = 0;
        const entries = Array.from({ length: 10 }, (_, i) => {
          const differs = previousBeats !== 4 && i < 8;
          const startTimeSec = time;
          const beats = Array.from({ length: differs ? previousBeats : 4 }, (_, index) => {
            const timeSec = time;
            time += 60 / (differs ? previousBpm : bpm);
            return {
              timeSec,
              accent: index === 0 ? (2 as const) : (1 as const),
              isSubdivision: false,
            };
          });
          return {
            measureNumber: i + 1,
            pass: 1,
            sectionId: differs ? 'first' : 'main',
            startTimeSec,
            beats,
          };
        });
        return { tempoMapRevision: 1, totalDurationSec: time, entries };
      };
      const timer = new ManualTimer();
      const engine = new Engine();
      engine.time = 100;
      const transport = new TimelineTransport(engine, { timer });
      const initial = create(120);
      const start = 100 + intro * 2;
      await transport.start({
        timeline: initial,
        anchorTimelineTimeSec: initial.entries[8]!.startTimeSec,
        anchorAudioTime: start,
        countIn: Array.from({ length: intro * 4 }, (_, i) => ({
          timeSec: i / 2 - intro * 2,
          accent: 1 as const,
        })),
      });
      engine.time = 100.1;
      const replacement = transport.queueTimelineTransition(create(125));
      expect(replacement.audioTime).toBeCloseTo(start);
      expect(replacement.measureNumber).toBe(9);
      for (let i = 2; i <= intro * 20 + 5; i++) {
        engine.time = 100 + i / 10;
        timer.fire();
      }
      const prefix = engine.scheduled.slice(0, intro * 4);
      expect(prefix.map((b) => b.kind)).toEqual(Array(intro * 4).fill('countIn'));
      expect(engine.scheduled[intro * 4]).toEqual({ at: start, kind: 'downbeat' });
      expect(engine.scheduled[intro * 4 + 1]?.at).toBeCloseTo(start + 60 / 125);
      const queue = transport.beatQueue.snapshot();
      expect(queue.filter((b) => b.isCountIn)).toHaveLength(intro * 4);
      const measures = queue.filter((b) => !b.isCountIn).map((b) => b.measureNumber);
      if (engine instanceof NativeBatchEngine) {
        expect(engine.batchCalls).toBe(2);
        expect(measures).toEqual([9, 9, 9, 9, 10, 10, 10, 10]);
        expect(engine.endAudioTime).toBeCloseTo(start + (8 * 60) / 125);
      } else {
        expect(measures).toEqual([9, 9]);
      }
      transport.stop();
    },
  );

  it('does not cancel already scheduled sound when a replacement contains invalid times', async () => {
    const engine = new NativeBatchEngine();
    const transport = new TimelineTransport(engine, { timer: new ManualTimer() });
    await transport.start({ timeline: timeline(), anchorTimelineTimeSec: 0, anchorAudioTime: 0 });
    const scheduled = engine.scheduled.slice();
    expect(() => transport.queueTimelineTransition(timeline([Number.NaN]))).toThrow();
    expect(engine.cancelledFrom).toEqual([]);
    expect(engine.scheduled).toEqual(scheduled);
    transport.stop();
  });

  it('replaces future beats at the next measure boundary', async () => {
    const engine = new FakeEngine();
    const timer = new ManualTimer();
    engine.time = 100;
    const transport = new TimelineTransport(engine, { timer });
    await transport.start({
      timeline: timeline(),
      anchorTimelineTimeSec: 0,
      anchorAudioTime: 100,
    });

    engine.time = 100.2;
    const transition = transport.queueTimelineTransition(timeline([1, 1.25, 1.75]));
    expect(transition).toMatchObject({
      audioTime: 101,
      measureNumber: 2,
      pass: 1,
    });
    expect(engine.cancelledFrom).toEqual([101]);

    engine.time = 100.9;
    timer.fire();
    engine.time = 101.15;
    timer.fire();
    engine.time = 101.64;
    timer.fire();
    expect(engine.scheduled.some(({ at }) => at === 101.25)).toBe(true);
    expect(engine.scheduled.some(({ at }) => at === 101.5)).toBe(false);
    expect(transport.position()).toBeCloseTo(1.64, 8);
  });

  it('cancels an old click already inside lookahead before replacing it', async () => {
    const engine = new FakeEngine();
    const timer = new ManualTimer();
    engine.time = 0.89;
    const transport = new TimelineTransport(engine, { timer });
    await transport.start({
      timeline: timeline(),
      anchorTimelineTimeSec: 0,
      anchorAudioTime: 0,
    });
    expect(engine.scheduled).toContainEqual({ at: 1, kind: 'downbeat' });

    const base = timeline([1, 1.25]);
    const replacement: PerformanceTimelineLike = {
      ...base,
      entries: [
        base.entries[0]!,
        {
          ...base.entries[1]!,
          beats: [
            { timeSec: 1, accent: 1, isSubdivision: false },
            { timeSec: 1.25, accent: 0, isSubdivision: true },
          ],
        },
      ],
    };
    transport.queueTimelineTransition(replacement);

    expect(engine.scheduled.filter(({ at }) => at === 1)).toEqual([{ at: 1, kind: 'beat' }]);
    expect(transport.beatQueue.snapshot().filter(({ audioTime }) => audioTime === 1)).toHaveLength(
      1,
    );
  });
});
