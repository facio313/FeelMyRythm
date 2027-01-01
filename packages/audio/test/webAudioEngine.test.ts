import { describe, expect, it, vi } from 'vitest';

import { CLICK_KINDS, isSupportedPercussionKey, WebAudioEngine } from '../src/index.js';

class FakeAudioBuffer {
  readonly duration: number;
  readonly numberOfChannels = 1;
  readonly data: Float32Array;

  constructor(
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.duration = length / sampleRate;
    this.data = new Float32Array(length);
  }

  getChannelData(): Float32Array {
    return this.data;
  }

  copyFromChannel(): void {}
  copyToChannel(): void {}
}

class FakeBufferSource {
  buffer: AudioBuffer | null = null;
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  offset = 0;
  duration?: number;
  stoppedAt?: number;
  readonly disconnect = vi.fn();
  stopped = false;

  connect(): void {}

  start(at: number, offset = 0, duration?: number): void {
    this.startedAt = at;
    this.offset = offset;
    if (duration !== undefined) this.duration = duration;
  }

  stop(at?: number): void {
    if (at !== undefined) {
      this.stoppedAt = at;
      return;
    }
    this.stopped = true;
    this.onended?.();
  }
}

class FakeAudioContext extends EventTarget {
  state: AudioContextState = 'suspended';
  currentTime = 4;
  sampleRate = 48_000;
  baseLatency = 0.01;
  outputLatency = 0.02;
  destination = {} as AudioDestinationNode;
  createdBuffers = 0;
  decodedBuffers = 0;
  readonly sources: FakeBufferSource[] = [];
  readonly gain = {
    gain: { value: 1, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
    connect: () => undefined,
    disconnect: vi.fn(),
  };
  resumeCalls = 0;
  suspendCalls = 0;
  deferSuspend = false;
  private finishPendingSuspend: (() => void) | null = null;

  async resume(): Promise<void> {
    this.resumeCalls += 1;
    this.state = 'running';
  }

  async suspend(): Promise<void> {
    this.suspendCalls += 1;
    if (this.deferSuspend) {
      await new Promise<void>((resolve) => {
        this.finishPendingSuspend = resolve;
      });
    }
    this.state = 'suspended';
  }

  finishSuspend(): void {
    this.finishPendingSuspend?.();
    this.finishPendingSuspend = null;
  }

  async close(): Promise<void> {
    this.state = 'closed';
  }

  createGain(): GainNode {
    return this.gain as unknown as GainNode;
  }

  createBuffer(_channels: number, length: number, sampleRate: number): AudioBuffer {
    this.createdBuffers += 1;
    return new FakeAudioBuffer(length, sampleRate) as unknown as AudioBuffer;
  }

  async decodeAudioData(_data: ArrayBuffer): Promise<AudioBuffer> {
    this.decodedBuffers += 1;
    return new FakeAudioBuffer(128, this.sampleRate) as unknown as AudioBuffer;
  }

  createBufferSource(): AudioBufferSourceNode {
    const source = new FakeBufferSource();
    this.sources.push(source);
    return source as unknown as AudioBufferSourceNode;
  }
}

describe('WebAudioEngine', () => {
  it('keeps interactive as default and asks the browser for playback on request', async () => {
    const hints: Array<AudioContextOptions['latencyHint']> = [];
    class RecordingContext extends FakeAudioContext {
      constructor(options: AudioContextOptions) {
        super();
        hints.push(options.latencyHint);
      }
    }
    vi.stubGlobal('AudioContext', RecordingContext);
    try {
      const solo = new WebAudioEngine();
      const room = new WebAudioEngine({ latencyHint: 'playback' });
      expect(hints).toEqual([]);
      await solo.start();
      await room.start();
      await room.start();
      expect(hints).toEqual(['interactive', 'playback']);
      await solo.dispose();
      await room.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['suspended', 'interrupted'] as const)(
    'notifies the room when active output becomes %s, but ignores intentional stopping',
    async (state) => {
      const context = new FakeAudioContext();
      const engine = new WebAudioEngine({ context: context as unknown as AudioContext });
      engine.onInterrupted = vi.fn(() => engine.stop());
      await engine.start();
      engine.scheduleClick(6, 'downbeat');
      context.state = state;
      context.dispatchEvent(new Event('statechange'));
      expect(engine.onInterrupted).toHaveBeenCalledOnce();
      expect(context.sources[0]?.stopped).toBe(true);
      await engine.start();
      expect(context.state).toBe('running');
      engine.stop();
      await engine.dispose();
      context.dispatchEvent(new Event('statechange'));
      expect(engine.onInterrupted).toHaveBeenCalledOnce();
    },
  );

  it('tunes pitched voices to the chosen concert A and keeps the legacy default', async () => {
    const context = new FakeAudioContext();
    const played: number[] = [];
    Object.assign(context, {
      createOscillator() {
        const oscillator = Object.assign(new FakeBufferSource(), {
          frequency: { value: 0 },
          type: '',
        });
        oscillator.start = () => {
          played.push(oscillator.frequency.value);
        };
        return oscillator;
      },
    });
    const engine = new WebAudioEngine({ context: context as unknown as AudioContext });
    await engine.start();
    engine.scheduleTone(5, 0.5, 69);
    engine.scheduleTone(5, 0.5, 69, 90, 415);
    engine.scheduleTone(5, 0.5, 81, 90, 443);
    expect(() => engine.scheduleTone(5, 0.5, 69, 90, 441)).toThrow(RangeError);
    expect(played).toEqual([440, 415, 886]);
    await engine.dispose();
  });

  it('prepares only selected GM hits, reuses their finite decays and releases stopped or cancelled nodes', async () => {
    const keys = [
      35, 36, 37, 38, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 55, 56, 57, 59,
    ];
    expect(Array.from({ length: 128 }, (_, i) => i).filter(isSupportedPercussionKey)).toEqual(keys);
    expect(isSupportedPercussionKey(36.5)).toBe(false);
    const context = new FakeAudioContext();
    const engine = new WebAudioEngine({ context: context as unknown as AudioContext });
    expect(() => engine.preparePercussion(new Set([36]))).toThrow();
    await engine.start();
    const clicks = context.createdBuffers;
    engine.preparePercussion(new Set(keys));
    engine.preparePercussion(new Set(keys));
    expect(context.createdBuffers).toBe(clicks + keys.length);
    for (const key of keys) engine.schedulePercussion(5, 2, key);
    const buffers = context.sources.map((s) => s.buffer!);
    expect(new Set(buffers).size).toBe(keys.length);
    for (const buffer of buffers) {
      const pcm = buffer.getChannelData(0);
      expect(pcm.every(Number.isFinite)).toBe(true);
      expect(pcm.some((value) => Math.abs(value) > 0.1)).toBe(true);
      expect(pcm[0]).toBe(0);
      expect(Math.abs(pcm[pcm.length - 1]!)).toBe(0);
      expect(buffer.duration).toBeLessThan(1);
    }
    const crossings = (key: number) => {
      const segment = buffers[keys.indexOf(key)]!.getChannelData(0).subarray(240, 1200);
      return segment.reduce(
        (count, value, i) => count + Number(i > 0 && value * segment[i - 1]! < 0),
        0,
      );
    };
    expect(crossings(42)).toBeGreaterThan(crossings(56) * 5); // bright hat vs cowbell
    expect(crossings(38)).toBeGreaterThan(crossings(37) * 3); // noise snare vs sidestick
    expect(crossings(56)).toBeGreaterThan(crossings(36) * 3);
    expect(crossings(50)).toBeGreaterThan(crossings(41) * 1.5); // high tom vs low floor tom
    engine.schedulePercussion(5, 1, 36, 0);
    engine.schedulePercussion(3, 2, 36); // The original attack and full decay already passed.
    expect(context.sources).toHaveLength(keys.length);
    engine.schedulePercussion(3.98, 0.1, 36, 45, 0.04);
    const late = context.sources.at(-1)!;
    expect(late.buffer).toBe(buffers[keys.indexOf(36)]);
    expect(late.startedAt).toBe(4);
    expect(late.offset).toBeCloseTo(0.06);
    expect(late.duration).toBeCloseTo(0.08);
    expect(context.gain.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.11, 4.001);
    const natural = context.sources[0]!;
    natural.onended?.();
    expect(natural.disconnect).toHaveBeenCalledTimes(1);
    engine.cancelScheduledFrom(4.04);
    engine.cancelScheduledFrom(4.06);
    expect(late.stoppedAt).toBe(4.04);
    expect(
      context.sources.slice(1, -1).every((s) => s.stopped && s.disconnect.mock.calls.length === 1),
    ).toBe(true);
    engine.stop();
    expect(late.disconnect).toHaveBeenCalledTimes(1);
    expect(context.gain.disconnect).toHaveBeenCalledTimes(keys.length + 1);
    await engine.dispose();
  });

  it('discards implausible latency on the first WebKit frame and reads the next valid value', async () => {
    const context = new FakeAudioContext();
    context.currentTime = 0;
    context.outputLatency = 92622.389;
    const engine = new WebAudioEngine({ context: context as unknown as AudioContext });
    await engine.start();

    expect(engine.outputLatency()).toBeCloseTo(0.01, 8);
    context.currentTime = 0.1;
    context.outputLatency = 0.182;
    expect(engine.outputLatency()).toBeCloseTo(0.192, 8);
    context.baseLatency = 97206.707;
    expect(engine.outputLatency()).toBeCloseTo(0.182, 8);
    context.baseLatency = Number.NaN;
    context.outputLatency = -0.12;
    expect(engine.outputLatency()).toBe(0);
    engine.stop();
  });

  it('prepares four buffers and schedules only AudioBufferSource nodes', async () => {
    const context = new FakeAudioContext();
    const engine = new WebAudioEngine({
      context: context as unknown as AudioContext,
      samples: { beat: new ArrayBuffer(8) },
    });
    await engine.start();

    expect(context.decodedBuffers).toBe(1);
    expect(context.createdBuffers).toBe(3);
    for (const [index, kind] of CLICK_KINDS.entries()) engine.scheduleClick(5 + index, kind);
    expect(context.sources.map(({ startedAt }) => startedAt)).toEqual([5, 6, 7, 8]);
    expect(engine.outputLatency()).toBeCloseTo(0.03, 8);

    engine.stop();
    expect(context.sources.every(({ stopped }) => stopped)).toBe(true);
  });

  it('waits for an in-flight suspend before resuming a rapid restart', async () => {
    const context = new FakeAudioContext();
    const engine = new WebAudioEngine({ context: context as unknown as AudioContext });
    await engine.start();
    context.deferSuspend = true;

    engine.stop();
    const restarted = engine.start();
    await Promise.resolve();
    await Promise.resolve();
    expect(context.suspendCalls).toBe(1);
    expect(context.resumeCalls).toBe(1);

    context.finishSuspend();
    await restarted;
    expect(context.resumeCalls).toBe(2);
    expect(context.state).toBe('running');
    expect(engine.isReady).toBe(true);
    engine.scheduleClick(5, 'beat');
    expect(context.sources.at(-1)?.startedAt).toBe(5);
  });

  it('exposes only current output frames from the running context', async () => {
    let now = 2_000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const context = new FakeAudioContext();
      const engine = new WebAudioEngine({ context: context as unknown as AudioContext });
      await engine.start();
      expect(engine.outputTimestamp()).toBeUndefined();

      const read = vi.fn<() => AudioTimestamp>();
      Object.assign(context, { getOutputTimestamp: read });
      now = 2_100;
      for (const timestamp of [
        { contextTime: 0, performanceTime: 0 },
        { contextTime: NaN, performanceTime: now },
        { contextTime: 4.5, performanceTime: now },
        { contextTime: 3.95 },
        { contextTime: 3.95, performanceTime: now + 50 },
      ]) {
        read.mockReturnValue(timestamp);
        expect(engine.outputTimestamp()).toBeUndefined();
      }
      read.mockReturnValue({ contextTime: 3.95, performanceTime: now - 5 });
      expect(engine.outputTimestamp()).toEqual({ audioTimeSec: 3.95, performanceTimeMs: 2_095 });
      engine.stop();
      expect(engine.outputTimestamp()).toBeUndefined();
      now += 25;
      await engine.start();
      expect(engine.outputTimestamp()).toBeUndefined();
      read.mockReturnValue({ contextTime: 3.98, performanceTime: now });
      expect(engine.outputTimestamp()).toEqual({ audioTimeSec: 3.98, performanceTimeMs: 2_125 });
      now += 5_000;
      expect(engine.outputTimestamp()).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });

  it('uses the first silent output frame and bounds the wait by the playback deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const context = new FakeAudioContext();
      const engine = new WebAudioEngine({ context: context as unknown as AudioContext });
      await engine.start();
      const current = () => true;
      expect(await engine.waitForOutputTimestamp(3_000, current)).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
      const read = vi.fn<() => AudioTimestamp>(() => ({ contextTime: 0, performanceTime: 0 }));
      Object.assign(context, { getOutputTimestamp: read });
      // Only 10 ms remain after reserving the reported 30 ms latency and 120 ms lookahead.
      expect(await engine.waitForOutputTimestamp(160, current)).toBeUndefined();
      expect(await engine.waitForOutputTimestamp(-100, current)).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
      const waiting = engine.waitForOutputTimestamp(3_000, current);
      await vi.advanceTimersByTimeAsync(12);
      expect(read).toHaveBeenCalledTimes(1);
      read.mockReturnValueOnce({ contextTime: 3.95, performanceTime: 23 });
      await vi.advanceTimersByTimeAsync(12);
      expect(await waiting).toEqual({ audioTimeSec: 3.95, performanceTimeMs: 23 });
      expect(vi.getTimerCount()).toBe(0);

      const noFrames = engine.waitForOutputTimestamp(3_000, current);
      await vi.advanceTimersByTimeAsync(144);
      expect(await noFrames).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
