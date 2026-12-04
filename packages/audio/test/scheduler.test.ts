import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BeatQueue,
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
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:timer');
    const listener = vi.fn();
    const timer = new WorkerSchedulerTimer();
    timer.start(listener);
    return { timer, listener, blob };
  }
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('retries a failed offline launch once with exactly the embedded timer script', async () => {
    const { timer, listener, blob } = setup(false);
    const first = workers[0]!;
    expect(first.url).toBe('blob:timer');
    expect(first.postMessage).toHaveBeenCalledWith('start');
    expect(first.fail().defaultPrevented).toBe(true);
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
  });

  it('preserves an error from the fallback without allocating a third worker', () => {
    const { timer, listener } = setup(false);
    workers[0]!.fail();
    expect(workers[1]!.fail().defaultPrevented).toBe(false);
    expect(workers).toHaveLength(2);
    expect(listener).not.toHaveBeenCalled();
    timer.stop();
  });

  it('leaves foreground startup and errors after a successful offline tick on the original worker', () => {
    for (const online of [true, false]) {
      const { timer, listener } = setup(online);
      const first = workers[0]!;
      if (online) expect(first.fail().defaultPrevented).toBe(false);
      first.tick();
      expect(first.fail().defaultPrevented).toBe(false);
      first.tick();
      expect(listener).toHaveBeenCalledTimes(2);
      expect(workers).toHaveLength(1);
      timer.stop();
    }
  });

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

class NativeBatchEngine extends FakeEngine {
  readonly schedulingStrategy = 'entireTimeline' as const;
  batchCalls = 0;

  scheduleClicks(clicks: readonly { atAudioTime: number; kind: ClickKind }[]): void {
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
          { timeSec: 0.5, accent: 0, isSubdivision: false },
        ],
      },
      {
        measureNumber: 2,
        pass: 1,
        sectionId: 'b',
        startTimeSec: 1,
        beats: secondMeasureBeats.map((timeSec, index) => ({
          timeSec,
          accent: index === 0 ? (2 as const) : index === 1 ? (1 as const) : (0 as const),
          isSubdivision: index === 1,
        })),
      },
    ],
  };
}

describe('LookaheadScheduler', () => {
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
