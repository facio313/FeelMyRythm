import { selectCalibration } from './outputCalibration';
import { act, renderHook } from '@testing-library/react';
import {
  calibratedVisualTimeMs,
  expandTimeline,
  type PerformanceTimeline,
  type TempoMap,
} from '@feelmyrythm/core';
import type {
  AudioEngine,
  BeatQueue,
  PerformanceTimelineLike,
  SchedulerStartOptions,
  TimelineTransition,
} from '@feelmyrythm/audio';
import type * as FeelMyRythmAudio from '@feelmyrythm/audio';
import { parseMusicXmlAccompaniment } from './musicxml-accompaniment';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const powerMocks = vi.hoisted(() => ({
  native: false,
  latencyHints: [] as Array<AudioContextLatencyCategory | undefined>,
  foregroundStart: vi.fn(async () => undefined),
  foregroundDispose: vi.fn(async () => undefined),
  schedulers: [] as Array<{ onEnded: (() => void) | null }>,
  queues: [] as BeatQueue[],
  starts: [] as SchedulerStartOptions[],
  scheduledAudioTime: 2 as number | undefined,
  queueTimelineTransition: vi.fn<(timeline: PerformanceTimelineLike) => TimelineTransition>(),
  acquireWakeLock: vi.fn(async () => undefined),
  releaseWakeLock: vi.fn(async () => undefined),
  disposeWakeLock: vi.fn(async () => undefined),
  keepAwake: vi.fn(async () => undefined),
  beatHaptic: vi.fn(async (_accent: number) => undefined),
  allowSleep: vi.fn(async () => undefined),
  createAudioEngine: vi.fn(
    () =>
      null as null | {
        onStopped: (() => void) | null;
        start(): Promise<void>;
        now(): number;
        outputLatency(): number;
        stop(): void;
        setVolume(): void;
        dispose(): Promise<void>;
      },
  ),
}));

vi.mock('@feelmyrythm/audio', async (importOriginal) => {
  const actual = await importOriginal<typeof FeelMyRythmAudio>();
  class MockBrowserWakeLockAdapter {
    acquire() {
      return powerMocks.acquireWakeLock();
    }
    release() {
      return powerMocks.releaseWakeLock();
    }
    dispose() {
      return powerMocks.disposeWakeLock();
    }
  }

  class MockServerAudioMapper extends actual.ServerAudioMapper {
    override serverToScheduledAudio(serverTimeMs: number, calibrationOffsetSec?: number) {
      return (
        powerMocks.scheduledAudioTime ??
        super.serverToScheduledAudio(serverTimeMs, calibrationOffsetSec)
      );
    }
  }

  class MockTimelineTransport {
    readonly scheduler = { onEnded: null as (() => void) | null };
    readonly beatQueue = new actual.BeatQueue();
    private options: SchedulerStartOptions | null = null;
    isPlaying = true;

    constructor(private readonly engine: AudioEngine) {
      powerMocks.schedulers.push(this.scheduler);
      powerMocks.queues.push(this.beatQueue);
    }

    startPrepared(options: SchedulerStartOptions) {
      this.options = options;
      powerMocks.starts.push(options);
      this.isPlaying = true;
      return options.anchorAudioTime;
    }

    stop() {
      this.isPlaying = false;
    }

    now() {
      return this.engine.now();
    }

    position() {
      return this.options
        ? this.options.anchorTimelineTimeSec + this.engine.now() - this.options.anchorAudioTime
        : 0;
    }

    queueTimelineTransition(timeline: PerformanceTimelineLike) {
      return powerMocks.queueTimelineTransition(timeline);
    }
  }

  class MockWebAudioEngine {
    constructor(options: { latencyHint?: AudioContextLatencyCategory }) {
      powerMocks.latencyHints.push(options.latencyHint);
    }
    start = powerMocks.foregroundStart;
    scheduleTone() {}
    now() {
      return 1;
    }
    outputLatency() {
      return 0;
    }
    stop() {}
    setVolume() {}
    dispose = powerMocks.foregroundDispose;
  }

  return {
    ...actual,
    BrowserWakeLockAdapter: MockBrowserWakeLockAdapter,
    OffsetServerPerformanceMapper: actual.OffsetServerPerformanceMapper,
    ServerAudioMapper: MockServerAudioMapper,
    TimelineTransport: MockTimelineTransport,
    WebAudioEngine: MockWebAudioEngine,
  };
});

vi.mock('@feelmyrythm/mobile', () => ({
  nativeBridge: {
    get native() {
      return powerMocks.native;
    },
    beatHaptic: powerMocks.beatHaptic,
    keepAwake: powerMocks.keepAwake,
    allowSleep: powerMocks.allowSleep,
    createAudioEngine: powerMocks.createAudioEngine,
  },
}));

import {
  lateJoinEntry,
  parseVisualOffsetMs,
  readVisualOffsetMs,
  useMetronome,
  VISUAL_OFFSET_MAX_MS,
  VISUAL_OFFSET_MIN_MS,
  visualFrameAudioTimeSec,
} from './useMetronome';

const timeline: PerformanceTimeline = {
  tempoMapRevision: 1,
  totalDurationSec: 3,
  entries: [0, 1, 2].map((startTimeSec, index) => ({
    measureNumber: index + 10,
    pass: 1,
    sectionId: 'section-1',
    startTimeSec,
    beats: [
      {
        timeSec: startTimeSec,
        accent: 2,
        isSubdivision: false,
        beatIndex: 0,
        subdivisionIndex: 0,
      },
    ],
  })),
};

const map: TempoMap = {
  id: 'map-1',
  repertoireItemId: 'local',
  revision: 1,
  totalMeasures: 1,
  sections: [
    {
      id: 'section-1',
      startMeasure: 1,
      endMeasure: 1,
      timeSignature: { num: 4, denom: 4 },
      bpm: 120,
      beatUnit: 'quarter',
      subdivision: 1,
    },
  ],
  jumps: [],
  countIn: { measures: 1, useSectionMeter: true },
};

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  powerMocks.native = false;
  powerMocks.latencyHints.length = 0;
  powerMocks.foregroundStart.mockReset().mockResolvedValue(undefined);
  powerMocks.foregroundDispose.mockReset().mockResolvedValue(undefined);
  powerMocks.schedulers.length = 0;
  powerMocks.queues.length = 0;
  powerMocks.starts.length = 0;
  powerMocks.scheduledAudioTime = 2;
  powerMocks.queueTimelineTransition.mockReset();
  powerMocks.acquireWakeLock.mockClear();
  powerMocks.releaseWakeLock.mockClear();
  powerMocks.disposeWakeLock.mockClear();
  powerMocks.keepAwake.mockClear();
  powerMocks.beatHaptic.mockClear();
  powerMocks.allowSleep.mockClear();
  powerMocks.createAudioEngine.mockReset().mockReturnValue(null);
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1),
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function createEngine(start = vi.fn<() => Promise<void>>(async () => undefined)) {
  return {
    onStopped: null as (() => void) | null,
    start,
    now: vi.fn(() => 1),
    outputLatency: vi.fn(() => 0),
    stop: vi.fn(),
    setVolume: vi.fn(),
    dispose: vi.fn<() => Promise<void>>(async () => undefined),
  };
}

describe('lateJoinEntry', () => {
  it('keeps the requested measure when count-in has begun but its anchor is schedulable', () => {
    expect(lateJoinEntry(timeline, 0, true)?.measureNumber).toBe(10);
  });

  it('uses the following measure once the current boundary is no longer schedulable', () => {
    expect(lateJoinEntry(timeline, 0, false)?.measureNumber).toBe(11);
    expect(lateJoinEntry(timeline, 0.2, false)?.measureNumber).toBe(11);
    expect(lateJoinEntry(timeline, 2.1, false)).toBeUndefined();
  });
});

describe('visual frame calibration', () => {
  it('accepts only finite offsets inside the Settings range', () => {
    expect(parseVisualOffsetMs(String(VISUAL_OFFSET_MIN_MS))).toBe(VISUAL_OFFSET_MIN_MS);
    expect(parseVisualOffsetMs(String(VISUAL_OFFSET_MAX_MS))).toBe(VISUAL_OFFSET_MAX_MS);
    expect(parseVisualOffsetMs(String(VISUAL_OFFSET_MIN_MS - 0.1))).toBeNull();
    expect(parseVisualOffsetMs(String(VISUAL_OFFSET_MAX_MS + 0.1))).toBeNull();
    expect(parseVisualOffsetMs('')).toBeNull();
    expect(parseVisualOffsetMs('Infinity')).toBeNull();
  });

  it('uses zero when persisted visual calibration is absent or invalid', () => {
    expect(readVisualOffsetMs({ getItem: () => null })).toBe(0);
    expect(readVisualOffsetMs({ getItem: () => 'not-a-number' })).toBe(0);
    expect(readVisualOffsetMs({ getItem: () => '16.7' })).toBe(16.7);
  });

  it('looks ahead for positive offsets and behind for negative offsets', () => {
    expect(visualFrameAudioTimeSec(2, 40)).toBeCloseTo(2.04);
    expect(visualFrameAudioTimeSec(2, -40)).toBeCloseTo(1.96);

    const targetEventMs = 2_040;
    const calibration = {
      outputLatencySec: 0,
      manualOffsetMs: 0,
      visualOffsetMs: 40,
    };
    const earlyRenderTimeMs = calibratedVisualTimeMs(targetEventMs, calibration);
    expect(earlyRenderTimeMs).toBe(2_000);
    expect(visualFrameAudioTimeSec(earlyRenderTimeMs / 1_000, 40)).toBeCloseTo(
      targetEventMs / 1_000,
    );

    const delayedEventMs = 1_960;
    const delayedRenderTimeMs = calibratedVisualTimeMs(delayedEventMs, {
      ...calibration,
      visualOffsetMs: -40,
    });
    expect(delayedRenderTimeMs).toBe(2_000);
    expect(visualFrameAudioTimeSec(delayedRenderTimeMs / 1_000, -40)).toBeCloseTo(
      delayedEventMs / 1_000,
    );
  });
});

describe('scheduled playback display phase', () => {
  const mixedMap: TempoMap = {
    ...map,
    totalMeasures: 6,
    sections: [
      { ...map.sections[0]!, id: 'four-beats', startMeasure: 1, endMeasure: 4, bpm: 96 },
      {
        ...map.sections[0]!,
        id: 'three-beats',
        startMeasure: 5,
        endMeasure: 6,
        bpm: 132,
        timeSignature: { num: 3, denom: 4 },
      },
    ],
  };

  function controllableEngine() {
    let audioNow = 1;
    const engine = {
      onStopped: null as (() => void) | null,
      start: vi.fn(async () => undefined),
      now: () => audioNow,
      outputLatency: () => 0,
      stop: vi.fn(),
      setVolume: vi.fn(),
      dispose: vi.fn(async () => undefined),
    };
    powerMocks.createAudioEngine.mockReturnValue(engine);
    return (time: number) => {
      audioNow = time;
      act(() => {
        const sample = vi.mocked(requestAnimationFrame).mock.calls.at(-1)?.[0];
        sample?.(0);
      });
    };
  }

  function queueAnchorBeat() {
    const start = powerMocks.starts.at(-1)!;
    const entryIndex = start.timeline.entries.findIndex(
      (entry) => entry.startTimeSec === start.anchorTimelineTimeSec,
    );
    const entry = start.timeline.entries[entryIndex]!;
    powerMocks.queues.at(-1)!.push({
      id: 'anchor',
      audioTime: start.anchorAudioTime,
      timelineTimeSec: start.anchorTimelineTimeSec,
      kind: 'downbeat',
      accent: 2,
      isSubdivision: false,
      isCountIn: false,
      measureNumber: entry.measureNumber,
      pass: entry.pass,
      sectionId: entry.sectionId,
      entryIndex,
      beatIndex: 0,
    });
  }

  it('keeps silent beats on screen through the last bar without extra clicks or haptics', async () => {
    const { LookaheadScheduler } =
      await vi.importActual<typeof FeelMyRythmAudio>('@feelmyrythm/audio');
    powerMocks.native = true;
    const advance = controllableEngine();
    const muted: TempoMap = {
      ...map,
      totalMeasures: 8,
      sections: [{ ...map.sections[0]!, endMeasure: 8, accentPattern: [2, 0, 1, 0] }],
    };
    const { result, unmount } = renderHook(() => useMetronome(muted));
    await act(async () => result.current.start(1, 1, true));
    const start = powerMocks.starts.at(-1)!;
    const queue = powerMocks.queues.at(-1)!;
    const scheduleClick = vi.fn();
    const scheduler = new LookaheadScheduler(
      { ...createEngine(), scheduleClick },
      { beatQueue: queue, timer: { running: false, start() {}, stop() {} }, lookaheadSec: 20 },
    );
    scheduler.start(start);
    expect(scheduleClick).toHaveBeenCalledTimes(20);
    expect(queue.size).toBe(36);
    expect(start.timeline.totalDurationSec).toBe(16);
    for (let i = 0; i < 36; i++) {
      await act(async () => advance(start.anchorAudioTime - 2 + i / 2 + 0.01));
      const frame = result.current.frameSource();
      if (i < 4) {
        expect(frame).toMatchObject({ isCountIn: true, countInValue: 4 - i });
      } else {
        const expected = { measureNumber: Math.floor(i / 4), beatIndex: i % 4 };
        expect(frame).toMatchObject({ ...expected, accent: [2, 0, 1, 0][i % 4] });
        expect(result.current.position).toMatchObject(expected);
      }
    }
    expect(powerMocks.beatHaptic).toHaveBeenCalledTimes(20);
    expect(powerMocks.beatHaptic).not.toHaveBeenCalledWith(0);
    scheduler.stop();
    unmount();
  });

  it('skips hidden and stale haptics and stops requesting an unavailable plugin for this playback', async () => {
    powerMocks.native = true;
    const advance = controllableEngine();
    const { result, unmount } = renderHook(() => useMetronome(map));
    await act(async () => result.current.start(1, 1, false));
    queueAnchorBeat();
    const queue = powerMocks.queues.at(-1)!;
    const first = queue.snapshot()[0]!;
    advance(first.audioTime + 0.3);
    expect(powerMocks.beatHaptic).not.toHaveBeenCalled();
    const add = (index: number) =>
      queue.push({ ...first, audioTime: first.audioTime + index / 2, id: String(index) });
    add(1);
    advance(first.audioTime + 0.45);
    document.dispatchEvent(new Event('visibilitychange'));
    powerMocks.beatHaptic.mockRejectedValueOnce(new Error('not supported'));
    await act(async () => advance(first.audioTime + 0.51));
    expect(powerMocks.beatHaptic).toHaveBeenCalledOnce();
    add(2);
    await act(async () => advance(first.audioTime + 1.01));
    expect(powerMocks.beatHaptic).toHaveBeenCalledOnce();
    unmount();
  });

  it('does not interrupt playback on failed wake calls and reports a missing native engine', async () => {
    powerMocks.native = true;
    powerMocks.keepAwake.mockRejectedValueOnce(new Error('not available'));
    powerMocks.allowSleep.mockRejectedValueOnce(new Error('try again'));
    const { result, unmount } = renderHook(() => useMetronome(map));
    expect(result.current.foregroundAudioOnly).toBe(true);
    await act(async () => result.current.start(1, 1, false));
    expect(result.current.playing).toBe(true);
    await act(async () => result.current.stop());
    expect(result.current.playing).toBe(false);
    unmount();
  });

  it('shows half-beat progress before the next click enters the lookahead queue', async () => {
    const advanceAudio = controllableEngine();
    const { result } = renderHook(() => useMetronome(map));
    await act(async () => result.current.start(1, 1, false));
    const start = powerMocks.starts.at(-1)!;
    queueAnchorBeat();

    advanceAudio(start.anchorAudioTime + 0.25);

    expect(powerMocks.queues.at(-1)?.size).toBe(1);
    expect(powerMocks.queues.at(-1)?.nextAtOrAfter(start.anchorAudioTime + 0.25)).toBeNull();
    expect(result.current.frameSource()).toMatchObject({ beatIndex: 0, measureNumber: 1 });
    expect(result.current.frameSource().progress).toBeCloseTo(0.5);
  });

  it.each([1, 2])(
    'continues the remaining beats after a middle-beat fermata with %s measures',
    async (totalMeasures) => {
      const advanceAudio = controllableEngine();
      const markedMap: TempoMap = {
        ...map,
        totalMeasures,
        sections: [{ ...map.sections[0]!, startMeasure: 1, endMeasure: totalMeasures, bpm: 120 }],
        measureExpressions: [{ measure: 1, fermata: { beat: 2, extraBeats: 1 } }],
      };
      const { result } = renderHook(() => useMetronome(markedMap));
      await act(async () => result.current.start(1, 1, false));
      const anchor = powerMocks.starts.at(-1)!.anchorAudioTime;
      advanceAudio(anchor + 0.75);
      expect(result.current.frameSource()).toMatchObject({
        beatIndex: 1,
        isFermata: true,
        progress: 0,
      });
      advanceAudio(anchor + 1.75);
      expect(result.current.frameSource()).toMatchObject({
        beatIndex: 2,
        isFermata: false,
        progress: 0.5,
      });
      advanceAudio(anchor + 2.25);
      expect(result.current.frameSource()).toMatchObject({
        beatIndex: 3,
        isFermata: false,
        progress: 0.5,
      });
    },
  );

  it.each([
    [null, 1],
    [null, 2],
    [1, 1],
    [1, 2],
    [2, 1],
    [2, 2],
  ] as const)(
    'uses device %s only when selected at start and retains score %i after a breath',
    async (device, score) => {
      localStorage.setItem('fmr.practiceDefaults.v1', JSON.stringify({ countInMeasures: device }));
      const rehearsal: TempoMap = {
        ...map,
        totalMeasures: 2,
        sections: [{ ...map.sections[0]!, endMeasure: 2 }],
        countIn: { ...map.countIn, measures: score },
        measureExpressions: [{ measure: 1, breath: { durationSec: 1, countIn: true } }],
      };
      for (const source of ['score', 'settings'] as const) {
        controllableEngine();
        const hook = renderHook(() => useMetronome(rehearsal, source));
        await act(async () => hook.result.current.start(1, 1, true));
        const length = source === 'score' ? score : (device ?? score);
        expect(powerMocks.starts.at(-1)?.countIn).toHaveLength(length * 4);
        expect(hook.result.current.timeline?.entries[0]?.resumeCountIn).toHaveLength(score * 4);
        hook.unmount();
      }
    },
  );

  it('uses a measure tempo instruction for direct starts and their count-in display', async () => {
    const advanceAudio = controllableEngine();
    const markedMap: TempoMap = {
      ...map,
      totalMeasures: 2,
      sections: [{ ...map.sections[0]!, startMeasure: 1, endMeasure: 2, bpm: 120 }],
      measureExpressions: [{ measure: 2, tempoChange: { type: 'aTempo', targetBpm: 90 } }],
    };
    const { result } = renderHook(() => useMetronome(markedMap));
    await act(async () => result.current.start(2, 1, true));
    const start = powerMocks.starts.at(-1)!;
    expect(result.current.position).toMatchObject({ measureNumber: 2, bpm: 90, isWaiting: true });
    const firstCue = start.anchorAudioTime + start.countIn![0]!.timeSec;
    advanceAudio(firstCue + 0.1);
    expect(result.current.frameSource()).toMatchObject({
      isCountIn: true,
      bpm: 90,
      measureNumber: 2,
    });
    advanceAudio(start.anchorAudioTime + 1 / 3);
    expect(result.current.frameSource()).toMatchObject({
      bpm: 90,
      measureNumber: 2,
    });
    expect(result.current.frameSource().progress).toBeCloseTo(0.5, 10);
  });

  it.each([false, true])(
    'shows holds, breath silence and automatic reentry with count-in=%s',
    async (countIn) => {
      const advanceAudio = controllableEngine();
      const expressiveMap: TempoMap = {
        ...map,
        totalMeasures: 2,
        sections: [
          {
            ...map.sections[0]!,
            id: 'held',
            startMeasure: 1,
            endMeasure: 1,
            bpm: 120,
            fermata: { extraBeats: 1 },
            breath: { durationSec: 1, countIn },
          },
          {
            ...map.sections[0]!,
            id: 'return',
            startMeasure: 2,
            endMeasure: 2,
            bpm: 60,
            timeSignature: { num: 3, denom: 4 },
            tempoChange: { type: 'aTempo', targetBpm: 120 },
          },
        ],
      };
      const { result } = renderHook(() => useMetronome(expressiveMap));
      await act(async () => result.current.start(1, 1, false));
      const anchor = powerMocks.starts.at(-1)!.anchorAudioTime;
      queueAnchorBeat();
      advanceAudio(anchor + 1.6);
      expect(result.current.frameSource()).toMatchObject({
        isFermata: true,
        beatIndex: 3,
        progress: 0,
      });
      expect(result.current.position).toMatchObject({ isFermata: true, measureNumber: 1 });
      advanceAudio(anchor + 2.75);
      expect(result.current.frameSource()).toMatchObject({
        isResting: true,
        accent: 0,
        progress: 0,
      });
      expect(result.current.position).toMatchObject({ isResting: true, sectionId: 'held' });
      if (countIn) {
        advanceAudio(anchor + 3.6);
        expect(result.current.frameSource()).toMatchObject({
          isCountIn: true,
          countInValue: 3,
          measureNumber: 2,
          beatCount: 3,
          bpm: 120,
        });
        expect(result.current.position).toMatchObject({
          isCountIn: true,
          sectionId: 'return',
          pass: 1,
        });
      }
      advanceAudio(anchor + (countIn ? 5 : 3.5) + 0.25);
      expect(result.current.frameSource()).toMatchObject({
        measureNumber: 2,
        beatIndex: 0,
        bpm: 120,
        progress: 0.5,
      });
      expect(result.current.position).toMatchObject({
        sectionId: 'return',
        isResting: false,
        isFermata: false,
        isCountIn: false,
      });
    },
  );

  it('uses expanded beat times through tempo ramps, subdivisions, measure boundaries and the final beat', async () => {
    const changingMap: TempoMap = {
      ...map,
      totalMeasures: 2,
      sections: [
        {
          ...map.sections[0]!,
          bpm: 60,
          subdivision: 2,
          tempoChange: { type: 'accel', targetBpm: 120 },
        },
        {
          ...map.sections[0]!,
          id: 'three-beats',
          startMeasure: 2,
          endMeasure: 2,
          timeSignature: { num: 3, denom: 4 },
          bpm: 90,
        },
      ],
    };
    const expanded = expandTimeline(changingMap);
    const advanceAudio = controllableEngine();
    const { result } = renderHook(() => useMetronome(changingMap));
    await act(async () => result.current.start(1, 1, false));
    const start = powerMocks.starts.at(-1)!;
    queueAnchorBeat();

    for (const [entryIndex, entry] of expanded.entries.entries()) {
      for (const [beatIndex, beat] of entry.beats.entries()) {
        const nextTime =
          entry.beats[beatIndex + 1]?.timeSec ??
          expanded.entries[entryIndex + 1]?.startTimeSec ??
          expanded.totalDurationSec;
        advanceAudio(start.anchorAudioTime + (beat.timeSec + nextTime) / 2);
        expect(result.current.frameSource()).toMatchObject({
          beatIndex: beat.beatIndex,
          measureNumber: entry.measureNumber,
          isSubdivision: beat.isSubdivision,
        });
        expect(result.current.frameSource().progress).toBeCloseTo(0.5);
      }
    }
    advanceAudio(start.anchorAudioTime + expanded.totalDurationSec + 0.01);
    expect(result.current.frameSource().progress).toBe(1);
    expect(powerMocks.queues.at(-1)?.size).toBe(1);
  });

  it.each(['local', 'synchronized'] as const)(
    'uses the full %s count-in plan without looked-ahead queue entries',
    async (mode) => {
      const countInMap = { ...mixedMap, countIn: { ...mixedMap.countIn, measures: 2 as const } };
      const advanceAudio = controllableEngine();
      const { result } = renderHook(() => useMetronome(countInMap));
      await act(async () => {
        if (mode === 'local') await result.current.start(5, 1, true);
        else {
          await result.current.startSynchronized({
            measure: 5,
            pass: 1,
            serverStartTimeMs: 2_000,
            serverOffsetMs: 0,
          });
        }
      });
      const start = powerMocks.starts.at(-1)!;
      expect(start.countIn).toHaveLength(6);
      for (const [index, beat] of start.countIn!.entries()) {
        const nextTime = start.countIn![index + 1]?.timeSec ?? 0;
        advanceAudio(start.anchorAudioTime + (beat.timeSec + nextTime) / 2);
        expect(result.current.frameSource()).toMatchObject({
          measureNumber: 5,
          beatCount: 3,
          isCountIn: true,
          countInValue: beat.countdown,
          accent: beat.accent,
        });
        expect(result.current.frameSource().progress).toBeCloseTo(0.5);
      }
      advanceAudio(start.anchorAudioTime + 0.01);
      expect(result.current.frameSource().isCountIn).not.toBe(true);
      expect(result.current.frameSource().beatIndex).toBe(0);
      expect(powerMocks.queues.at(-1)?.size).toBe(0);
    },
  );

  it.each([-100, 0, 100])(
    'applies a %sms visual offset to count-in and normal progress',
    async (offset) => {
      localStorage.setItem('fmr.visualOffsetMs', String(offset));
      const advanceAudio = controllableEngine();
      const { result } = renderHook(() => useMetronome(mixedMap));
      await act(async () => result.current.start(5, 1, true));
      const start = powerMocks.starts.at(-1)!;
      const lastCountIn = start.countIn!.at(-1)!;
      advanceAudio(start.anchorAudioTime + lastCountIn.timeSec / 2 - offset / 1_000);
      expect(result.current.frameSource()).toMatchObject({ isCountIn: true, countInValue: 1 });
      expect(result.current.frameSource().progress).toBeCloseTo(0.5);

      for (const t of [-0.005, 0.005]) {
        advanceAudio(start.anchorAudioTime + t - offset / 1000);
        expect(result.current.frameSource().isCountIn === true).toBe(t < 0);
        expect(result.current.visualPosition?.isCountIn).toBe(t < 0);
        expect(result.current.position.isCountIn).toBe(t - offset / 1000 < 0);
      }
      const entry = start.timeline.entries.find((entry) => entry.measureNumber === 5)!;
      const halfBeat = (entry.beats[1]!.timeSec - entry.beats[0]!.timeSec) / 2;
      advanceAudio(start.anchorAudioTime + halfBeat - offset / 1_000);
      expect(result.current.frameSource().isCountIn).not.toBe(true);
      expect(result.current.frameSource().progress).toBeCloseTo(0.5);
    },
  );

  it.each([-100, 0, 100])(
    'keeps the old tempo until the queued transition with a %sms visual offset',
    async (offset) => {
      localStorage.setItem('fmr.visualOffsetMs', String(offset));
      const originalMap: TempoMap = {
        ...map,
        totalMeasures: 2,
        sections: [{ ...map.sections[0]!, endMeasure: 2, bpm: 60 }],
      };
      const editedMap: TempoMap = {
        ...originalMap,
        revision: 2,
        sections: [{ ...originalMap.sections[0]!, bpm: 120 }],
      };
      const advanceAudio = controllableEngine();
      const { result, rerender } = renderHook(({ map }) => useMetronome(map), {
        initialProps: { map: originalMap },
      });
      await act(async () => result.current.start(1, 1, false));
      const start = powerMocks.starts.at(-1)!;
      advanceAudio(start.anchorAudioTime + 3.5 - offset / 1_000);
      powerMocks.queueTimelineTransition.mockReturnValue({
        audioTime: start.anchorAudioTime + 4,
        fromTimelineTimeSec: 4,
        toTimelineTimeSec: 2,
        measureNumber: 2,
        pass: 1,
      });
      rerender({ map: editedMap });
      expect(powerMocks.queueTimelineTransition).toHaveBeenCalledTimes(1);
      advanceAudio(start.anchorAudioTime + 3.5 - offset / 1000);
      expect(result.current.displaySections).toBe(originalMap.sections);
      expect(result.current.changeNotice).toBe('2마디부터 변경을 적용합니다.');
      expect(result.current.frameSource()).toMatchObject({ measureNumber: 1, beatIndex: 3 });
      expect(result.current.frameSource().progress).toBeCloseTo(0.5);

      advanceAudio(start.anchorAudioTime + 4.05 - offset / 1_000);
      expect(result.current.displaySections).toBe(editedMap.sections);
      expect(result.current.changeNotice).toBe('');
      expect(result.current.frameSource()).toMatchObject({ measureNumber: 2, beatIndex: 0 });
      expect(result.current.frameSource().progress).toBeCloseTo(0.1);
      advanceAudio(start.anchorAudioTime + 4.25 - offset / 1_000);
      expect(result.current.frameSource().progress).toBeCloseTo(0.5);
      expect(powerMocks.starts).toHaveLength(1);
    },
  );

  it.each([
    ['timeline-transition-ended', '다음 재생부터'],
    ['timeline-transition-unavailable', '다시 재생하세요'],
  ])('retains the playing meter and explains %s', async (code, reason) => {
    const advanceAudio = controllableEngine();
    const { result, rerender } = renderHook(({ map }) => useMetronome(map), {
      initialProps: { map },
    });
    await act(async () => result.current.start(1, 1, false));
    const start = powerMocks.starts.at(-1)!;
    powerMocks.queueTimelineTransition.mockImplementation(() => {
      throw Object.assign(new Error('no following boundary'), { code });
    });
    const next = {
      ...map,
      revision: 2,
      sections: [{ ...map.sections[0]!, timeSignature: { num: 3, denom: 4 } }],
    };
    rerender({ map: next });
    advanceAudio(start.anchorAudioTime + 0.4);
    expect(result.current.displaySections).toBe(map.sections);
    expect(result.current.frameSource().beatCount).toBe(4);
    expect(result.current.changeNotice).toContain(reason);
    act(() => result.current.stop());
    expect(result.current.displaySections).toBeUndefined();
    expect(result.current.changeNotice).toBe('');
    await act(async () => result.current.start(1, 1, false));
    expect(result.current.displaySections).toBe(next.sections);
    advanceAudio(powerMocks.starts.at(-1)!.anchorAudioTime + 0.4);
    expect(result.current.frameSource().beatCount).toBe(3);
  });

  it('keeps the selected 5th measure and 3-beat section during the local scheduling lead time', async () => {
    const advanceAudio = controllableEngine();
    const { result } = renderHook(() => useMetronome(mixedMap));
    await act(async () => result.current.start(5, 1, false));

    expect(result.current.position).toMatchObject({
      measureNumber: 5,
      pass: 1,
      beatCount: 3,
      sectionId: 'three-beats',
      isWaiting: true,
      isCountIn: false,
    });
    expect(result.current.frameSource()).toMatchObject({
      measureNumber: 5,
      beatCount: 3,
      isWaiting: true,
    });
    const start = powerMocks.starts.at(-1)!;
    expect(start.anchorAudioTime).toBeCloseTo(1.12);
    expect(start.anchorTimelineTimeSec).toBe(10);
    expect(start.countIn).toEqual([]);

    advanceAudio(1.1);
    expect(result.current.position.measureNumber).toBe(5);
    expect(result.current.position.isWaiting).toBe(true);
    queueAnchorBeat();
    advanceAudio(start.anchorAudioTime);
    expect(result.current.position).toMatchObject({
      measureNumber: 5,
      beatCount: 3,
      sectionId: 'three-beats',
      isWaiting: false,
    });
    expect(result.current.frameSource().isWaiting).not.toBe(true);
  });

  it.each([
    { saved: null, timed: true, expected: 5.81 },
    { saved: null, timed: 'warmup', expected: 5.81 },
    { saved: '   ', timed: true, expected: 5.81 },
    { saved: 'Infinity', timed: true, expected: 5.81 },
    { saved: null, timed: false, expected: 5.93 },
    { saved: '0', timed: true, expected: 5.93 },
    { saved: '20', timed: true, expected: 5.91 },
    { saved: '1200', timed: true, expected: 5.81 },
    { saved: '-20', timed: true, baseline: 0.03, expected: 5.99 },
  ])(
    'schedules a room click with calibration $saved and output timing $timed',
    async ({ saved, timed, expected, baseline }) => {
      if (saved !== null) localStorage.setItem('fmr.calibrationOffsetMs', saved);
      if (saved?.trim() && Number.isFinite(Number(saved)) && Math.abs(Number(saved)) <= 1000) {
        selectCalibration({
          outputLabel: 'wire',
          offsetMs: Number(saved),
          ...(baseline === undefined ? {} : { outputLatencySec: baseline }),
        });
      }
      const clock = vi.spyOn(performance, 'now').mockReturnValue(1_000);
      try {
        const stamp = { audioTimeSec: 4.8, performanceTimeMs: 990 };
        const waitForOutputTimestamp = vi.fn(async () => stamp);
        const engine = {
          onStopped: null,
          start: vi.fn(async () => undefined),
          now: () => 5,
          outputLatency: () => 0.07,
          ...(timed
            ? {
                outputTimestamp: () => (timed === 'warmup' ? undefined : stamp),
                waitForOutputTimestamp,
              }
            : {}),
          stop: vi.fn(),
          setVolume: vi.fn(),
          dispose: vi.fn(async () => undefined),
        };
        powerMocks.createAudioEngine.mockReturnValue(engine);
        powerMocks.scheduledAudioTime = undefined;
        const { result } = renderHook(() => useMetronome(map));
        await act(async () =>
          result.current.startSynchronized({
            measure: 1,
            pass: 1,
            serverStartTimeMs: 2_100,
            serverOffsetMs: 100,
            withCountIn: false,
          }),
        );
        expect(powerMocks.starts.at(-1)?.anchorAudioTime).toBeCloseTo(expected, 9);
        expect(waitForOutputTimestamp).toHaveBeenCalledTimes(timed === 'warmup' ? 1 : 0);
      } finally {
        clock.mockRestore();
      }
    },
  );

  it.each([
    { withCountIn: false, expectedMeasure: 6 },
    { withCountIn: true, expectedMeasure: 5 },
  ])(
    'waits for an output frame at the next playable boundary (count-in $withCountIn)',
    async ({ withCountIn, expectedMeasure }) => {
      const now = vi.spyOn(performance, 'now').mockReturnValue(5_000);
      try {
        const waitForOutputTimestamp = vi.fn(async (_deadline: number) => ({
          audioTimeSec: 4.98,
          performanceTimeMs: 4_995,
        }));
        const engine = {
          ...createEngine(),
          now: () => 5,
          outputTimestamp: () => undefined,
          waitForOutputTimestamp,
        };
        powerMocks.createAudioEngine.mockReturnValue(engine);
        powerMocks.scheduledAudioTime = undefined;
        const { result } = renderHook(() => useMetronome(mixedMap));
        await act(async () =>
          result.current.startSynchronized({
            measure: 5,
            pass: 1,
            serverStartTimeMs: 4_100,
            serverOffsetMs: 100,
            withCountIn,
          }),
        );
        const barSec = (3 * 60) / 132;
        expect(waitForOutputTimestamp.mock.calls[0]?.[0]).toBeCloseTo(4_000 + barSec * 1_000);
        const start = powerMocks.starts.at(-1)!;
        expect(
          start.timeline.entries.find((entry) => entry.startTimeSec === start.anchorTimelineTimeSec)
            ?.measureNumber,
        ).toBe(expectedMeasure);
        expect(start.countIn).toEqual([]);
        expect(start.anchorAudioTime).toBeCloseTo(4.98 + barSec - 0.995);
      } finally {
        now.mockRestore();
      }
    },
  );

  it.each([0, 0.05, 0.1])(
    'compares a candidate downbeat against the corrected device deadline at %ss latency',
    async (latency) => {
      const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
      try {
        const engine = createEngine();
        engine.outputLatency.mockReturnValue(latency);
        powerMocks.createAudioEngine.mockReturnValue(engine);
        powerMocks.scheduledAudioTime = undefined;
        selectCalibration({ outputLabel: 'speaker', offsetMs: 0, outputLatencySec: latency });
        const piece = {
          ...map,
          totalMeasures: 3,
          sections: [{ ...map.sections[0]!, endMeasure: 3 }],
        };
        const { result } = renderHook(() => useMetronome(piece));
        await act(async () =>
          result.current.startSynchronized({
            measure: 1,
            pass: 1,
            serverStartTimeMs: 1050,
            serverOffsetMs: 0,
            withCountIn: false,
          }),
        );
        const run = powerMocks.starts.at(-1)!;
        expect(run.anchorTimelineTimeSec).toBe(latency === 0 ? 0 : 2);
        expect(run.anchorAudioTime).toBeGreaterThan(1);
      } finally {
        clock.mockRestore();
      }
    },
  );

  it('waits for a future synchronized start even when visual calibration looks ahead', async () => {
    localStorage.setItem('fmr.visualOffsetMs', '100');
    const advanceAudio = controllableEngine();
    powerMocks.scheduledAudioTime = 4;
    const { result } = renderHook(() => useMetronome(mixedMap));
    await act(async () =>
      result.current.startSynchronized({
        measure: 5,
        pass: 1,
        serverStartTimeMs: 4_000,
        serverOffsetMs: 0,
        withCountIn: false,
      }),
    );
    queueAnchorBeat();

    advanceAudio(3.95);
    expect(result.current.frameSource()).toMatchObject({
      measureNumber: 5,
      beatCount: 3,
      isWaiting: true,
    });
    expect(result.current.position).toMatchObject({
      measureNumber: 5,
      isWaiting: true,
      isCountIn: false,
    });
    advanceAudio(4);
    expect(result.current.position).toMatchObject({
      measureNumber: 5,
      isWaiting: false,
      isCountIn: false,
    });
    expect(result.current.frameSource().isWaiting).not.toBe(true);
  });

  it('reports the next performed measure across a repeat and its final pass', async () => {
    const advanceAudio = controllableEngine();
    const repeated: TempoMap = {
      ...mixedMap,
      jumps: [{ type: 'repeat', startMeasure: 2, endMeasure: 5, times: 2 }],
    };
    const { result } = renderHook(() => useMetronome(repeated));
    await act(async () => result.current.start(5, 1, false));
    const start = powerMocks.starts.at(-1)!;
    advanceAudio(start.anchorAudioTime + 0.05);
    expect(result.current.position).toMatchObject({
      measureNumber: 5,
      pass: 1,
      nextMeasureNumber: 2,
    });
    const nextPass = start.timeline.entries.find(
      (entry) => entry.measureNumber === 5 && entry.pass === 2,
    )!;
    advanceAudio(
      start.anchorAudioTime + nextPass.startTimeSec - start.anchorTimelineTimeSec + 0.05,
    );
    expect(result.current.position).toMatchObject({
      measureNumber: 5,
      pass: 2,
      nextMeasureNumber: 6,
    });
  });

  it('keeps anchor meter, section and repeated pass through waiting, count-in and the first main beat', async () => {
    const advanceAudio = controllableEngine();
    powerMocks.scheduledAudioTime = 4;
    const repeated: TempoMap = {
      ...mixedMap,
      jumps: [{ type: 'repeat', startMeasure: 1, endMeasure: 6, times: 2 }],
    };
    const { result } = renderHook(() => useMetronome(repeated));
    await act(async () =>
      result.current.startSynchronized({
        measure: 5,
        pass: 2,
        serverStartTimeMs: 4_000,
        serverOffsetMs: 0,
      }),
    );
    const start = powerMocks.starts.at(-1)!;
    const firstCountIn = start.countIn![0]!;
    const firstAudioTime = start.anchorAudioTime + firstCountIn.timeSec;
    expect(firstAudioTime).toBeCloseTo(4);
    expect(start.countIn).toHaveLength(3);
    powerMocks.queues.at(-1)!.push({
      id: 'count-in',
      audioTime: firstAudioTime,
      timelineTimeSec: start.anchorTimelineTimeSec + firstCountIn.timeSec,
      kind: 'countIn',
      accent: 2,
      isSubdivision: false,
      isCountIn: true,
      countdown: 3,
    });
    queueAnchorBeat();

    advanceAudio(3.99);
    expect(result.current.position).toMatchObject({
      measureNumber: 5,
      pass: 2,
      beatCount: 3,
      isWaiting: true,
    });
    advanceAudio(firstAudioTime);
    expect(result.current.position).toMatchObject({
      measureNumber: 5,
      pass: 2,
      beatCount: 3,
      sectionId: 'three-beats',
      isWaiting: false,
      isCountIn: true,
      countdown: 3,
    });
    expect(result.current.frameSource()).toMatchObject({
      measureNumber: 5,
      beatCount: 3,
      isCountIn: true,
      countInValue: 3,
    });
    advanceAudio(start.anchorAudioTime);
    expect(result.current.position).toMatchObject({
      measureNumber: 5,
      pass: 2,
      beatCount: 3,
      sectionId: 'three-beats',
      isWaiting: false,
      isCountIn: false,
    });
  });

  it('clears the waiting phase when a scheduled start is cancelled', async () => {
    controllableEngine();
    const { result } = renderHook(() => useMetronome(mixedMap));
    await act(async () => result.current.start(5, 1, false));
    expect(result.current.position.isWaiting).toBe(true);
    act(() => result.current.stop());

    expect(result.current.playing).toBe(false);
    expect(result.current.position.isWaiting).toBe(false);
    expect(result.current.frameSource().isWaiting).toBe(false);
  });
});

describe('audio preparation', () => {
  function pianoPart() {
    const { parts } = parseMusicXmlAccompaniment(
      '<score-partwise><part-list><score-part id="p"><part-name>Piano</part-name></score-part></part-list>' +
        '<part id="p"><measure><attributes><divisions>1</divisions></attributes>' +
        '<note><pitch><step>A</step><octave>4</octave></pitch><duration>1</duration></note></measure></part></score-partwise>',
    );
    return { parts, measureNumberOffset: 0 };
  }

  it('plays the selected part with score count-in on native and returns click-only playback to the native queue', async () => {
    powerMocks.native = true;
    localStorage.setItem('fmr.countInMeasures', '2');
    const native = createEngine();
    powerMocks.createAudioEngine.mockReturnValue(native);
    const { result, unmount } = renderHook(() => useMetronome(map, 'score'));
    await act(async () => result.current.start(1, 1, true, pianoPart()));

    expect(powerMocks.foregroundStart).toHaveBeenCalledOnce();
    expect(native.start).not.toHaveBeenCalled();
    const first = powerMocks.starts[0]!;
    expect(first.countIn).toHaveLength(4);
    expect(first.countIn![0]!.timeSec).toBe(-2);
    expect(first.timeline.tones).toEqual([{ timeSec: 0, durationSec: 0.5, midi: 69 }]);

    act(() => result.current.stop());
    await act(async () => result.current.start(1, 1, false));
    expect(powerMocks.foregroundDispose).toHaveBeenCalledOnce();
    expect(native.start).toHaveBeenCalledOnce();
    expect(powerMocks.starts[1]!.timeline.tones).toBeUndefined();
    expect(powerMocks.starts[1]!.countIn).toEqual([]);
    unmount();
    expect(native.dispose).toHaveBeenCalledOnce();

    const home = renderHook(() => useMetronome(map));
    await act(async () => home.result.current.start());
    expect(powerMocks.starts[2]!.countIn).toHaveLength(8);
    home.unmount();
  });

  it('waits for outgoing native playback to release its audio session before starting a score part', async () => {
    powerMocks.native = true;
    const native = createEngine();
    let finishClose: () => void = () => {
      throw new Error('Native disposal has not started');
    };
    native.dispose.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishClose = resolve;
        }),
    );
    powerMocks.createAudioEngine.mockReturnValue(native);
    const { result, unmount } = renderHook(() => useMetronome(map, 'score'));
    await act(async () => result.current.start(1, 1, false));

    const startPart = result.current.start(1, 1, false, pianoPart());
    await act(async () => {
      await Promise.resolve();
    });
    expect(native.dispose).toHaveBeenCalledOnce();
    expect(powerMocks.foregroundStart).not.toHaveBeenCalled();
    await act(async () => {
      finishClose();
      await startPart;
    });

    expect(powerMocks.foregroundStart).toHaveBeenCalledOnce();
    expect(result.current.playing).toBe(true);
    unmount();
    expect(powerMocks.foregroundDispose).toHaveBeenCalledOnce();
  });

  it.each(['stop', 'unmount'] as const)(
    'does not start foreground sound after %s during an engine switch',
    async (cancel) => {
      powerMocks.native = true;
      const native = createEngine();
      let finishClose: () => void = () => {
        throw new Error('Native disposal has not started');
      };
      native.dispose.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishClose = resolve;
          }),
      );
      powerMocks.createAudioEngine.mockReturnValue(native);
      const { result, unmount } = renderHook(() => useMetronome(map, 'score'));
      await act(async () => result.current.start(1, 1, false));
      const pending = result.current.start(1, 1, false, pianoPart());
      if (cancel === 'unmount') unmount();
      else act(() => result.current.stop());
      await act(async () => {
        finishClose();
        await pending;
      });
      expect(powerMocks.foregroundStart).not.toHaveBeenCalled();
      expect(powerMocks.starts).toHaveLength(1);
      if (cancel === 'stop') unmount();
      expect(powerMocks.foregroundDispose).toHaveBeenCalledOnce();
    },
  );

  it('reports a native session release error without starting both engines and allows another play attempt', async () => {
    powerMocks.native = true;
    const native = createEngine();
    native.dispose.mockRejectedValueOnce(new Error('Native output busy'));
    powerMocks.createAudioEngine.mockReturnValue(native);
    const { result, unmount } = renderHook(() => useMetronome(map, 'score'));
    await act(async () => result.current.start(1, 1, false));
    await act(async () => {
      await expect(result.current.start(1, 1, false, pianoPart())).rejects.toThrow(
        'Native output busy',
      );
    });
    expect(result.current.playing).toBe(false);
    expect(powerMocks.foregroundStart).not.toHaveBeenCalled();
    await act(async () => result.current.start(1, 1, false, pianoPart()));
    expect(powerMocks.foregroundStart).toHaveBeenCalledOnce();
    expect(result.current.playing).toBe(true);
    unmount();
  });

  it('selects continuous playback only for uncalibrated web rooms, including direct joins', async () => {
    const { result } = renderHook(() => useMetronome(map, 'settings', undefined, 'member'));
    const join = () =>
      result.current.startSynchronized({
        measure: 1,
        pass: 1,
        serverStartTimeMs: 4_000,
        serverOffsetMs: 0,
        withCountIn: false,
      });
    selectCalibration({ outputLabel: 'speaker', offsetMs: 0 }, 'someone-else');
    await act(async () => result.current.prepareAudio());
    expect(powerMocks.latencyHints).toEqual(['playback']);
    await act(join);
    expect(powerMocks.latencyHints).toEqual(['playback']);
    act(() => result.current.stop());
    selectCalibration({ outputLabel: 'speaker', offsetMs: 0, outputLatencySec: 0.03 }, 'member');
    await act(join);
    expect(powerMocks.latencyHints).toEqual(['playback', 'interactive']);
    act(() => result.current.stop());
    await act(async () => result.current.prepareAudio());
    selectCalibration(null, 'member');
    await act(join);
    expect(powerMocks.latencyHints).toEqual(['playback', 'interactive', 'playback']);
    act(() => result.current.stop());
    await act(async () => result.current.start(1, 1, false));
    expect(powerMocks.latencyHints).toEqual(['playback', 'interactive', 'playback', 'interactive']);
    expect(powerMocks.foregroundDispose).toHaveBeenCalledTimes(3);
  });

  it('does not open a native playback session when only marking ready', async () => {
    powerMocks.native = true;
    const { result } = renderHook(() => useMetronome(map));
    await act(async () => result.current.prepareAudio());
    expect(powerMocks.createAudioEngine).not.toHaveBeenCalled();
    expect(result.current.playing).toBe(false);
  });

  it('prepares one engine for concurrent clicks without starting playback or wake controls', async () => {
    const engine = createEngine();
    powerMocks.createAudioEngine.mockReturnValue(engine);
    const { result } = renderHook(() => useMetronome(map));
    const initialFrame = result.current.frameSource();

    await act(async () => {
      await Promise.all([result.current.prepareAudio(), result.current.prepareAudio()]);
    });

    expect(engine.start).toHaveBeenCalledTimes(1);
    expect(powerMocks.createAudioEngine).toHaveBeenCalledTimes(1);
    expect(result.current.playing).toBe(false);
    expect(result.current.frameSource()).toEqual(initialFrame);
    expect(powerMocks.schedulers).toHaveLength(0);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(powerMocks.acquireWakeLock).not.toHaveBeenCalled();
    expect(powerMocks.keepAwake).not.toHaveBeenCalled();

    act(() => result.current.stop());
    expect(engine.stop).toHaveBeenCalledTimes(1);
  });

  it.each(['stop', 'unmount', 'external-stop'] as const)(
    'rejects preparation cancelled by %s and stops the engine if it finishes later',
    async (cancel) => {
      let finishStart: (() => void) | undefined;
      const engine = createEngine(
        vi.fn(
          () =>
            new Promise<void>((resolve) => {
              finishStart = resolve;
            }),
        ),
      );
      powerMocks.createAudioEngine.mockReturnValue(engine);
      const { result, unmount } = renderHook(() => useMetronome(map));
      const preparing = result.current.prepareAudio();

      act(() => {
        if (cancel === 'unmount') unmount();
        else if (cancel === 'external-stop') engine.onStopped?.();
        else result.current.stop();
      });
      await act(async () => {
        finishStart?.();
        await expect(preparing).rejects.toMatchObject({ name: 'AbortError' });
      });

      expect(engine.stop).toHaveBeenCalledTimes(1);
      expect(powerMocks.schedulers).toHaveLength(0);
      expect(powerMocks.keepAwake).not.toHaveBeenCalled();
      if (cancel === 'unmount') expect(engine.dispose).toHaveBeenCalledTimes(1);
    },
  );

  it('does not let cancelled preparation stop a newer synchronized start', async () => {
    let finishStart: (() => void) | undefined;
    const engine = createEngine(
      vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishStart = resolve;
          }),
      ),
    );
    powerMocks.createAudioEngine.mockReturnValue(engine);
    const { result } = renderHook(() => useMetronome(map));
    const preparing = result.current.prepareAudio();
    act(() => result.current.stop());
    const starting = result.current.startSynchronized({
      measure: 1,
      pass: 1,
      serverStartTimeMs: performance.now() + 1_000,
      serverOffsetMs: 0,
      withCountIn: false,
    });

    await act(async () => {
      finishStart?.();
      await expect(preparing).rejects.toMatchObject({ name: 'AbortError' });
      await starting;
    });

    expect(engine.start).toHaveBeenCalledTimes(1);
    expect(engine.stop).not.toHaveBeenCalled();
    expect(result.current.playing).toBe(true);
  });

  it.each(['stop', 'unmount', 'replace'] as const)(
    'abandons an output frame wait on %s without starting stale playback',
    async (action) => {
      let finish: (() => void) | undefined;
      const waitForOutputTimestamp = vi.fn(
        (_target: number, _isCurrent: () => boolean) =>
          new Promise<undefined>((resolve) => {
            finish = () => resolve(undefined);
          }),
      );
      const engine = { ...createEngine(), waitForOutputTimestamp };
      powerMocks.createAudioEngine.mockReturnValue(engine);
      const { result, unmount } = renderHook(() => useMetronome(map));
      const first = result.current.startSynchronized({
        measure: 1,
        pass: 1,
        serverStartTimeMs: performance.now() + 3_000,
        serverOffsetMs: 0,
        withCountIn: false,
      });
      await vi.waitFor(() => expect(waitForOutputTimestamp).toHaveBeenCalledOnce());
      const isCurrent = waitForOutputTimestamp.mock.calls[0]![1];
      expect(isCurrent()).toBe(true);
      expect(powerMocks.starts).toHaveLength(0);
      if (action === 'unmount') unmount();
      else if (action === 'replace') await act(async () => result.current.start(1, 1, false));
      else act(() => result.current.stop());
      expect(isCurrent()).toBe(false);
      await act(async () => {
        finish?.();
        await first;
      });
      expect(powerMocks.starts).toHaveLength(action === 'replace' ? 1 : 0);
      if (action === 'replace') {
        expect(result.current.playing).toBe(true);
        expect(engine.stop).not.toHaveBeenCalled();
      }
    },
  );

  it('propagates preparation failures and permits retry on the next click', async () => {
    const engine = createEngine(
      vi.fn(async () => undefined).mockRejectedValueOnce(new Error('blocked')),
    );
    powerMocks.createAudioEngine.mockReturnValue(engine);
    const { result } = renderHook(() => useMetronome(map));

    await expect(result.current.prepareAudio()).rejects.toThrow('blocked');
    expect(engine.stop).toHaveBeenCalledTimes(1);
    await result.current.prepareAudio();
    expect(engine.start).toHaveBeenCalledTimes(2);
    expect(result.current.playing).toBe(false);
    expect(powerMocks.schedulers).toHaveLength(0);
  });

  it('keeps an active transport untouched when preparing again', async () => {
    const engine = createEngine();
    powerMocks.createAudioEngine.mockReturnValue(engine);
    const { result } = renderHook(() => useMetronome(map));
    await act(async () => result.current.start(1, 1, false));
    engine.start.mockClear();

    await result.current.prepareAudio();

    expect(engine.start).not.toHaveBeenCalled();
    expect(engine.stop).not.toHaveBeenCalled();
    expect(powerMocks.schedulers).toHaveLength(1);
    expect(result.current.playing).toBe(true);
  });
});

describe('natural playback power cleanup', () => {
  it('keeps an unconfirmed native stop local and clears the warning only on a new attempt', async () => {
    const engine = { ...createEngine(), onInterrupted: null as null | ((reason?: string) => void) };
    const interruptRoom = vi.fn();
    powerMocks.createAudioEngine.mockReturnValue(engine);
    const { result } = renderHook(() => useMetronome(map, 'settings', interruptRoom));
    await act(async () => result.current.start(1, 1, false));
    act(() => powerMocks.schedulers[0]?.onEnded?.());
    expect(result.current.completed).toBe(true);
    act(() => engine.onInterrupted?.('stopError'));
    expect(result.current.playbackError).toMatch(/정지를 확인할 수 없습니다/);
    expect(result.current.completed).toBe(false);
    expect(result.current.playing).toBe(false);
    expect(powerMocks.allowSleep).toHaveBeenCalledOnce();
    expect(interruptRoom).not.toHaveBeenCalled();
    act(() => result.current.stop());
    expect(result.current.playbackError).toMatch(/정지를 확인할 수 없습니다/);
    await act(async () => result.current.start(1, 1, false));
    expect(result.current.playbackError).toBe('');
    expect(result.current.playing).toBe(true);
  });

  it('stops an audio session that finishes starting after the user has cancelled playback', async () => {
    let finishStart: (() => void) | undefined;
    const nativeEngine = {
      onStopped: null as (() => void) | null,
      start: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishStart = resolve;
          }),
      ),
      now: vi.fn(() => 1),
      outputLatency: vi.fn(() => 0),
      stop: vi.fn(),
      setVolume: vi.fn(),
      dispose: vi.fn(async () => undefined),
    };
    powerMocks.createAudioEngine.mockReturnValue(nativeEngine);
    const { result } = renderHook(() => useMetronome(map));
    let pendingStart: Promise<void> | undefined;

    act(() => {
      pendingStart = result.current.start(1, 1, false);
    });
    act(() => result.current.stop());
    await act(async () => {
      finishStart?.();
      await pendingStart;
    });

    expect(nativeEngine.stop).toHaveBeenCalledTimes(1);
    expect(result.current.playing).toBe(false);
    expect(powerMocks.keepAwake).not.toHaveBeenCalled();
  });

  it('retains the interrupted pass on the audio clock and resumes at its downbeat', async () => {
    const engine = { ...createEngine(), onInterrupted: null as null | ((reason?: string) => void) };
    powerMocks.createAudioEngine.mockReturnValue(engine);
    const twoBars = {
      ...map,
      totalMeasures: 2,
      sections: [{ ...map.sections[0]!, endMeasure: 2 }],
    };
    const { result } = renderHook(() => useMetronome(twoBars, 'score'));
    const loop = { startMeasure: 1, endMeasure: 2, times: 3 };
    await act(async () => result.current.start(1, 1, false, undefined, 100, loop));
    const initial = powerMocks.starts.at(-1)!;
    const expected = initial.timeline.entries[2]!;
    engine.now.mockReturnValue(initial.anchorAudioTime + expected.startTimeSec + 0.05);
    act(() => engine.onInterrupted?.());
    expect(result.current.playing).toBe(false);
    expect(result.current.interruption).toEqual({ measure: 1, pass: 2 });
    await act(async () => result.current.start(1, 2, true, undefined, 100, loop, true));
    expect(powerMocks.starts.at(-1)?.anchorTimelineTimeSec).toBeCloseTo(expected.startTimeSec);
    expect(result.current.interruption).toBeUndefined();
  });

  it('stops audio and power controls when a worker fails after launch', async () => {
    const engine = createEngine();
    powerMocks.createAudioEngine.mockReturnValue(engine);
    const interrupted = vi.fn();
    const { result } = renderHook(() => useMetronome(map, 'settings', interrupted));
    await act(async () => result.current.start(1, 1, false));
    const scheduler = powerMocks.schedulers.at(-1) as { onError?: (error: Error) => void };
    act(() => scheduler.onError?.(new Error('timer stopped')));
    expect(result.current.playing).toBe(false);
    expect(result.current.playbackError).toContain('다시 재생');
    expect(interrupted).toHaveBeenCalledOnce();
    expect(powerMocks.releaseWakeLock).toHaveBeenCalledOnce();
    expect(powerMocks.allowSleep).toHaveBeenCalledOnce();
  });

  it('closes the current audio session when synchronized start validation fails', async () => {
    const nativeEngine = {
      onStopped: null as (() => void) | null,
      start: vi.fn(async () => undefined),
      now: vi.fn(() => 100),
      outputLatency: vi.fn(() => 0),
      stop: vi.fn(),
      setVolume: vi.fn(),
      dispose: vi.fn(async () => undefined),
    };
    powerMocks.createAudioEngine.mockReturnValue(nativeEngine);
    const { result } = renderHook(() => useMetronome(map));

    await expect(
      act(async () =>
        result.current.startSynchronized({
          measure: 1,
          pass: 1,
          serverStartTimeMs: 0,
          serverOffsetMs: 0,
          withCountIn: false,
        }),
      ),
    ).rejects.toThrow('다음 마디 경계');

    expect(nativeEngine.stop).toHaveBeenCalledTimes(1);
    expect(result.current.playing).toBe(false);
    expect(powerMocks.keepAwake).not.toHaveBeenCalled();
  });

  it.each(['local', 'synchronized'] as const)(
    'releases browser and native wake controls exactly once after %s playback ends',
    async (mode) => {
      const { result, unmount } = renderHook(() => useMetronome(map));

      await act(async () => {
        if (mode === 'local') {
          await result.current.start(1, 1, false);
        } else {
          await result.current.startSynchronized({
            measure: 1,
            pass: 1,
            serverStartTimeMs: performance.now() + 1_000,
            serverOffsetMs: 0,
            withCountIn: false,
          });
        }
      });

      expect(powerMocks.acquireWakeLock).toHaveBeenCalledTimes(1);
      expect(powerMocks.keepAwake).toHaveBeenCalledTimes(1);
      const onEnded = powerMocks.schedulers.at(-1)?.onEnded;
      expect(onEnded).toBeTypeOf('function');

      act(() => {
        onEnded?.();
        onEnded?.();
        result.current.stop();
      });

      expect(powerMocks.releaseWakeLock).toHaveBeenCalledTimes(1);
      expect(powerMocks.allowSleep).toHaveBeenCalledTimes(1);

      unmount();
      expect(powerMocks.releaseWakeLock).toHaveBeenCalledTimes(1);
      expect(powerMocks.allowSleep).toHaveBeenCalledTimes(1);
    },
  );

  it('stops the transport and releases power after a native media control stop', async () => {
    const nativeEngine = {
      onStopped: null as (() => void) | null,
      start: vi.fn(async () => undefined),
      now: vi.fn(() => 1),
      outputLatency: vi.fn(() => 0),
      stop: vi.fn(),
      setVolume: vi.fn(),
      dispose: vi.fn(async () => undefined),
    };
    powerMocks.createAudioEngine.mockReturnValue(nativeEngine);
    const { result } = renderHook(() => useMetronome(map));

    await act(async () => result.current.start(1, 1, false));
    expect(result.current.playing).toBe(true);

    act(() => nativeEngine.onStopped?.());

    expect(result.current.playing).toBe(false);
    expect(powerMocks.releaseWakeLock).toHaveBeenCalledTimes(1);
    expect(powerMocks.allowSleep).toHaveBeenCalledTimes(1);
  });
});
