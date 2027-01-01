import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import {
  AudioEnvironmentError,
  MedianStabilizer,
  TUNER_A4_PRESETS,
  TunerEngine,
  detectPitch,
  frequencyToNote,
} from '../src/index.js';

function sine(frequency: number, sampleRate = 48_000, size = 4096): Float32Array {
  return Float32Array.from(
    { length: size },
    (_, index) => 0.75 * Math.sin((2 * Math.PI * frequency * index) / sampleRate),
  );
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, reject, resolve };
}

function mediaStreamHarness(): { stream: MediaStream; stopTrack: ReturnType<typeof vi.fn> } {
  const stopTrack = vi.fn();
  const stream = {
    getTracks: () => [{ stop: stopTrack }],
  } as unknown as MediaStream;
  return { stopTrack, stream };
}

function audioContextHarness(addModule: (url: string) => Promise<void>): {
  addModule: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  context: AudioContext;
  createMediaStreamSource: ReturnType<typeof vi.fn>;
} {
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const gain = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    gain: { value: 1 },
  };
  const addModuleMock = vi.fn(addModule);
  const close = vi.fn(async () => undefined);
  const createMediaStreamSource = vi.fn(() => source);
  const context = {
    audioWorklet: { addModule: addModuleMock },
    close,
    createGain: vi.fn(() => gain),
    createMediaStreamSource,
    destination: {},
    resume: vi.fn(async () => undefined),
    sampleRate: 48_000,
    state: 'running',
  } as unknown as AudioContext;
  return { addModule: addModuleMock, close, context, createMediaStreamSource };
}

let createUrl: MockInstance<typeof URL.createObjectURL>;
let revokeUrl: MockInstance<typeof URL.revokeObjectURL>;

beforeEach(() => {
  createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:tuner-worklet');
  revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  vi.stubGlobal(
    'AudioWorkletNode',
    class {
      readonly connect = vi.fn();
      readonly disconnect = vi.fn();
      readonly port = { onmessage: null };
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('YIN pitch detection', () => {
  it.each([220, 440, 880, 1760])('detects a synthetic %d Hz tone', (frequency) => {
    const result = detectPitch(sine(frequency), 48_000, {
      minFrequency: 80,
      maxFrequency: 2_000,
    });
    expect(result).not.toBeNull();
    const centsError = 1_200 * Math.log2(result!.frequency / frequency);
    expect(Math.abs(centsError)).toBeLessThan(2);
    expect(result!.clarity).toBeGreaterThan(0.8);
  });

  it.each([44_100, 48_000])('reads low open strings and high notes at %d Hz', (rate) => {
    for (const frequency of [30.87, 41.2, 55, 65.41, 1_975.53]) {
      const samples = sine(frequency, rate).map(
        (sample, index) => 0.7 * sample + 0.3 * Math.sin((4 * Math.PI * frequency * index) / rate),
      );
      const result = detectPitch(samples, rate);
      expect(result, String(frequency)).not.toBeNull();
      expect(Math.abs(1_200 * Math.log2(result!.frequency / frequency))).toBeLessThan(2);
    }
  });

  it('rejects pitches beyond the search range instead of reporting the boundary or a subharmonic', () => {
    expect(detectPitch(sine(49), 48_000, { minFrequency: 50 })).toBeNull();
    expect(detectPitch(sine(2010), 48_000, { maxFrequency: 2_000 })).toBeNull();
    expect(detectPitch(sine(40, 96_000), 96_000)).toBeNull();
  });

  it('rejects silence and frame sizes outside 2048-4096', () => {
    expect(detectPitch(new Float32Array(2048), 48_000)).toBeNull();
    expect(() => detectPitch(sine(440, 48_000, 1024), 48_000)).toThrow(RangeError);
    expect(() => detectPitch(sine(440, 48_000, 8192), 48_000)).toThrow(RangeError);
  });

  it('converts frequency to note/cents using the selected concert A', () => {
    expect(frequencyToNote(442, 442)).toMatchObject({ name: 'A', octave: 4, cents: 0 });
    expect(TUNER_A4_PRESETS).toEqual([415, 430, 440, 442, 443]);
  });

  it('stabilizes readings with a rolling median', () => {
    const median = new MedianStabilizer(5);
    [440, 440.2, 900, 439.9, 440.1].forEach((value) => median.push(value));
    expect(median.value()).toBeCloseTo(440.1, 8);
  });

  it('withholds brief harmonic jumps during an attack and accepts a sustained new string', () => {
    const tuner = new TunerEngine();
    expect(tuner.processFrame(sine(220), 48_000)?.midi).toBe(57);
    expect(tuner.processFrame(sine(440), 48_000)).toBeNull();
    expect(tuner.processFrame(sine(440), 48_000)).toBeNull();
    expect(tuner.processFrame(sine(220), 48_000)?.midi).toBe(57);

    expect(tuner.processFrame(sine(110), 48_000)).toBeNull();
    expect(tuner.processFrame(sine(110), 48_000)).toBeNull();
    expect(tuner.processFrame(sine(110), 48_000)?.midi).toBe(45);
  });

  it('confirms weaker periodic estimates at acquisition and when changing strings', () => {
    let seed = 1;
    const noisyBass = sine(110).map((sample) => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return sample + 0.5 * (2 * (seed / 2 ** 32) - 1);
    });
    expect(detectPitch(noisyBass, 48_000)!.clarity).toBeLessThan(0.85);
    const tuner = new TunerEngine();
    expect(tuner.processFrame(noisyBass, 48_000)).toBeNull();
    expect(tuner.processFrame(noisyBass, 48_000)?.midi).toBe(45);
    tuner.stop();

    expect(tuner.processFrame(sine(220), 48_000)?.midi).toBe(57);
    for (let frame = 0; frame < 3; frame += 1) {
      expect(tuner.processFrame(noisyBass, 48_000)).toBeNull();
    }
    expect(tuner.processFrame(noisyBass, 48_000)?.midi).toBe(45);
  });

  it('withholds a fading weak octave while allowing a quieter sustained note to take over', () => {
    const tuner = new TunerEngine();
    const rate = 48_000;
    let seed = 1;
    const harmonic = sine(110).map((sample) => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return sample + 0.5 * (2 * (seed / 2 ** 32) - 1);
    });
    expect(detectPitch(harmonic, rate)!.clarity).toBeLessThan(0.85);
    expect(tuner.processFrame(sine(55), rate)?.midi).toBe(33);
    for (const level of [1, 0.8, 0.6, 0.45]) {
      expect(
        tuner.processFrame(
          harmonic.map((value) => level * value),
          rate,
        ),
      ).toBeNull();
    }
    const quiet = harmonic.map((value) => 0.45 * value);
    expect(tuner.processFrame(quiet, rate)).toBeNull();
    expect(tuner.processFrame(quiet, rate)).toBeNull();
    expect(tuner.processFrame(quiet, rate)?.midi).toBe(45);
  });

  it('reports a typed safe error when browser tuner APIs are unavailable', async () => {
    vi.stubGlobal('AudioWorkletNode', undefined);
    const tuner = new TunerEngine();
    await expect(tuner.start()).rejects.toBeInstanceOf(AudioEnvironmentError);
  });

  it('shares one in-flight microphone start across concurrent callers', async () => {
    const microphone = deferred<MediaStream>();
    const { stopTrack, stream } = mediaStreamHarness();
    const audio = audioContextHarness(async () => undefined);
    const getUserMedia = vi.fn(() => microphone.promise);
    const tuner = new TunerEngine({
      contextFactory: () => audio.context,
      mediaDevices: { getUserMedia },
    });

    const firstStart = tuner.start();
    const secondStart = tuner.start();

    expect(secondStart).toBe(firstStart);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    microphone.resolve(stream);
    await expect(firstStart).resolves.toBeUndefined();

    expect(tuner.isRunning).toBe(true);
    expect(audio.addModule).toHaveBeenCalledTimes(1);
    expect(audio.createMediaStreamSource).toHaveBeenCalledTimes(1);
    tuner.stop();
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it.each(['ended', 'stalled', 'processor'] as const)(
    'releases input on %s but not during a requested reference tone pause',
    async (reason) => {
      const worklet = new EventTarget();
      vi.stubGlobal(
        'AudioWorkletNode',
        class extends EventTarget {
          connect = vi.fn();
          disconnect = vi.fn();
          port = { onmessage: null };
          constructor() {
            super();
            worklet.addEventListener('processorerror', () =>
              this.dispatchEvent(new Event('processorerror')),
            );
          }
        },
      );
      vi.useFakeTimers();
      try {
        const audio = audioContextHarness(async () => undefined);
        const track = Object.assign(new EventTarget(), { stop: vi.fn() });
        const stream = { getTracks: () => [track] } as unknown as MediaStream;
        const engine = new TunerEngine({
          context: audio.context,
          mediaDevices: { getUserMedia: async () => stream },
        });
        engine.onInputLost = vi.fn();
        await engine.start();
        engine.setInputPaused(true);
        vi.advanceTimersByTime(3000);
        expect(engine.isRunning).toBe(true);
        engine.setInputPaused(false);
        if (reason === 'ended') track.dispatchEvent(new Event('ended'));
        else if (reason === 'processor') worklet.dispatchEvent(new Event('processorerror'));
        else vi.advanceTimersByTime(1600);
        expect(engine.isRunning).toBe(false);
        expect(track.stop).toHaveBeenCalledOnce();
        expect(engine.onInputLost).toHaveBeenCalledExactlyOnceWith(reason);
        expect(engine.reading).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it.each([48_000, 96_000])(
    'drops stale worklet messages and acknowledges only one input at %i Hz',
    async (rate) => {
      const feed: {
        onmessage: ((event: { data: { frame: Float32Array; endFrame: number } }) => void) | null;
        postMessage: ReturnType<typeof vi.fn>;
      } = { onmessage: null, postMessage: vi.fn() };
      vi.stubGlobal(
        'AudioWorkletNode',
        class {
          readonly connect = vi.fn();
          readonly disconnect = vi.fn();
          readonly port = feed;
        },
      );
      const audio = audioContextHarness(async () => undefined);
      Object.defineProperties(audio.context, {
        sampleRate: { value: rate },
        currentTime: { value: 2 },
      });
      const { stream } = mediaStreamHarness();
      const tuner = new TunerEngine({
        context: audio.context,
        mediaDevices: { getUserMedia: async () => stream },
      });
      const analyze = vi.spyOn(tuner, 'processFrame');
      const publish = vi.fn();
      tuner.onReading = publish;
      await tuner.start();
      const frame = sine(440);
      feed.onmessage?.({ data: { frame, endFrame: rate } });
      expect(publish).toHaveBeenLastCalledWith(null);
      expect(analyze).not.toHaveBeenCalled();
      expect(feed.postMessage).toHaveBeenCalledOnce();
      const now = vi.spyOn(performance, 'now').mockReturnValue(3000);
      feed.onmessage?.({ data: { frame, endFrame: rate * 1.95 } });
      expect(analyze).toHaveBeenLastCalledWith(frame, 48000, 2950);
      expect(feed.postMessage).toHaveBeenCalledTimes(2);
      now.mockRestore();
      tuner.stop();
      expect(feed.onmessage).toBeNull();
    },
  );

  it('loads the identical built-in worklet offline when the blob module fails', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const load = vi
      .fn<(url: string) => Promise<void>>()
      .mockRejectedValueOnce(new DOMException('Blob unavailable offline', 'AbortError'))
      .mockResolvedValueOnce(undefined);
    const audio = audioContextHarness(load);
    const { stream, stopTrack } = mediaStreamHarness();
    const getUserMedia = vi.fn(async () => stream);
    const tuner = new TunerEngine({
      contextFactory: () => audio.context,
      mediaDevices: { getUserMedia },
    });
    await tuner.start();

    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenNthCalledWith(1, 'blob:tuner-worklet');
    const blob = createUrl.mock.calls[0]?.[0];
    if (!(blob instanceof Blob)) throw new Error('Expected the generated worklet blob');
    expect(load.mock.calls[1]?.[0]).toBe(
      `data:text/javascript;charset=utf-8,${encodeURIComponent(await blob.text())}`,
    );
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(audio.createMediaStreamSource).toHaveBeenCalledOnce();
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:tuner-worklet');
    expect(tuner.isRunning).toBe(true);
    tuner.stop();
    expect(stopTrack).toHaveBeenCalledOnce();
  });

  it.each([
    { onLine: true, errorName: 'AbortError', closed: false },
    { onLine: undefined, errorName: 'AbortError', closed: false },
    { onLine: false, errorName: 'SecurityError', closed: false },
    { onLine: false, errorName: 'NotAllowedError', closed: false },
    { onLine: false, errorName: 'AbortError', closed: true },
  ])(
    'preserves the blob failure for $errorName, onLine=$onLine, closed=$closed',
    async ({ onLine, errorName, closed }) => {
      vi.stubGlobal('navigator', { onLine });
      const failure = new DOMException('Worklet unavailable', errorName);
      const audio = audioContextHarness(async () => {
        throw failure;
      });
      if (closed) Object.defineProperty(audio.context, 'state', { value: 'closed' });
      const { stream, stopTrack } = mediaStreamHarness();
      const tuner = new TunerEngine({
        context: audio.context,
        mediaDevices: { getUserMedia: async () => stream },
      });
      await expect(tuner.start()).rejects.toMatchObject({
        code: 'tuner-start-failed',
        cause: failure,
      });
      expect(audio.addModule).toHaveBeenCalledOnce();
      expect(audio.createMediaStreamSource).not.toHaveBeenCalled();
      expect(stopTrack).toHaveBeenCalledOnce();
    },
  );

  it('releases the microphone and owned context if offline module loading also fails', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const blocked = new DOMException('Inline module denied', 'SecurityError');
    const load = vi
      .fn<(url: string) => Promise<void>>()
      .mockRejectedValueOnce(new DOMException('Blob unavailable', 'AbortError'))
      .mockRejectedValueOnce(blocked);
    const audio = audioContextHarness(load);
    const { stream, stopTrack } = mediaStreamHarness();
    const tuner = new TunerEngine({
      contextFactory: () => audio.context,
      mediaDevices: { getUserMedia: async () => stream },
    });

    await expect(tuner.start()).rejects.toMatchObject({
      code: 'tuner-start-failed',
      cause: blocked,
    });
    expect(load).toHaveBeenCalledTimes(2);
    expect(revokeUrl).toHaveBeenCalledOnce();
    expect(audio.createMediaStreamSource).not.toHaveBeenCalled();
    expect(stopTrack).toHaveBeenCalledOnce();
    expect(audio.close).toHaveBeenCalledOnce();
  });

  it('does not load either module URL when microphone permission is denied offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const failure = new DOMException('Microphone denied', 'NotAllowedError');
    const audio = audioContextHarness(async () => undefined);
    const tuner = new TunerEngine({
      contextFactory: () => audio.context,
      mediaDevices: {
        getUserMedia: async () => {
          throw failure;
        },
      },
    });
    await expect(tuner.start()).rejects.toMatchObject({
      code: 'tuner-start-failed',
      cause: failure,
    });
    expect(audio.addModule).not.toHaveBeenCalled();
    expect(audio.close).toHaveBeenCalledOnce();
  });

  it('stops a microphone stream that resolves after stop during start', async () => {
    const microphone = deferred<MediaStream>();
    const { stopTrack, stream } = mediaStreamHarness();
    const audio = audioContextHarness(async () => undefined);
    const getUserMedia = vi.fn(() => microphone.promise);
    const tuner = new TunerEngine({
      contextFactory: () => audio.context,
      mediaDevices: { getUserMedia },
    });

    const start = tuner.start();
    tuner.stop();
    microphone.resolve(stream);
    await expect(start).resolves.toBeUndefined();

    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(audio.addModule).not.toHaveBeenCalled();
    expect(audio.createMediaStreamSource).not.toHaveBeenCalled();
    expect(audio.close).toHaveBeenCalledTimes(1);
    expect(tuner.isRunning).toBe(false);
  });

  it('can start a fresh input after cancellation while the old permission request is still pending', async () => {
    const firstPermission = deferred<MediaStream>();
    const oldStream = mediaStreamHarness();
    const currentStream = mediaStreamHarness();
    const getUserMedia = vi
      .fn<() => Promise<MediaStream>>()
      .mockReturnValueOnce(firstPermission.promise)
      .mockResolvedValueOnce(currentStream.stream);
    const tuner = new TunerEngine({
      contextFactory: () => audioContextHarness(async () => undefined).context,
      mediaDevices: { getUserMedia },
    });
    const first = tuner.start();
    tuner.stop();
    await tuner.start();
    firstPermission.resolve(oldStream.stream);
    await first;
    expect(oldStream.stopTrack).toHaveBeenCalledOnce();
    expect(currentStream.stopTrack).not.toHaveBeenCalled();
    expect(tuner.isRunning).toBe(true);
    tuner.stop();
  });

  it('drops paused frames and clears the previous pitch before microphone analysis resumes', () => {
    const tuner = new TunerEngine();
    expect(tuner.processFrame(sine(220), 48_000)?.midi).toBe(57);
    tuner.setInputPaused(true);
    expect(tuner.processFrame(sine(440), 48_000)).toBeNull();
    tuner.setInputPaused(false);
    expect(tuner.processFrame(sine(330), 48_000)?.midi).toBe(64);
  });

  it.each(['blob success', 'blob failure', 'inline success'])(
    'keeps a stopped input cancelled after a delayed %s',
    async (outcome) => {
      vi.stubGlobal('navigator', { onLine: false });
      const moduleLoad = deferred<void>();
      const { stopTrack, stream } = mediaStreamHarness();
      const load = vi.fn(() => moduleLoad.promise);
      if (outcome === 'inline success')
        load.mockRejectedValueOnce(new DOMException('Blob unavailable', 'AbortError'));
      const expectedLoads = outcome === 'inline success' ? 2 : 1;
      const audio = audioContextHarness(load);
      const getUserMedia = vi.fn(async () => stream);
      const tuner = new TunerEngine({
        contextFactory: () => audio.context,
        mediaDevices: { getUserMedia },
      });

      const start = tuner.start();
      await vi.waitFor(() => expect(audio.addModule).toHaveBeenCalledTimes(expectedLoads));
      tuner.stop();
      if (outcome === 'blob failure')
        moduleLoad.reject(new DOMException('Blob unavailable', 'AbortError'));
      else moduleLoad.resolve();
      await expect(start).resolves.toBeUndefined();

      expect(audio.addModule).toHaveBeenCalledTimes(expectedLoads);
      expect(revokeUrl).toHaveBeenCalledOnce();
      expect(stopTrack).toHaveBeenCalledTimes(1);
      expect(audio.createMediaStreamSource).not.toHaveBeenCalled();
      expect(audio.close).toHaveBeenCalledTimes(1);
      expect(tuner.isRunning).toBe(false);
    },
  );
});
