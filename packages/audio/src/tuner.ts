import { AudioEnvironmentError, assertFiniteNumber } from './errors.js';
import { closeBrowserAudioContext, createBrowserAudioContext } from './webAudioEngine.js';

const DEFAULT_YIN_THRESHOLD = 0.15;
const SEMITONE_RATIO = 2 ** (1 / 12);

export const TUNER_MIN_WINDOW_SIZE = 2048;
export const TUNER_MAX_WINDOW_SIZE = 4096;
export { TUNER_A4_PRESETS } from './concertPitch.js';

export interface PitchDetectionOptions {
  readonly minFrequency?: number;
  readonly maxFrequency?: number;
  readonly threshold?: number;
  readonly silenceRms?: number;
}

export interface PitchDetectionResult {
  readonly frequency: number;
  readonly clarity: number;
  readonly periodSamples: number;
  readonly rms: number;
}

export interface NoteReading {
  readonly midi: number;
  readonly name: string;
  readonly octave: number;
  readonly cents: number;
}

export interface TunerReading extends PitchDetectionResult, NoteReading {
  readonly a4: number;
  readonly timestampMs: number;
}

/** YIN pitch detection for monophonic instrument frames. */
export function detectPitch(
  samples: Float32Array,
  sampleRate: number,
  options: PitchDetectionOptions = {},
): PitchDetectionResult | null {
  validateWindowSize(samples.length);
  assertFiniteNumber(sampleRate, 'sampleRate');
  if (sampleRate <= 0) throw new RangeError('sampleRate must be greater than zero');

  const minFrequency = positive(options.minFrequency ?? 27, 'minFrequency');
  const maxFrequency = positive(options.maxFrequency ?? 2_000, 'maxFrequency');
  if (maxFrequency <= minFrequency) {
    throw new RangeError('maxFrequency must be greater than minFrequency');
  }
  const threshold = inOpenUnitInterval(options.threshold ?? DEFAULT_YIN_THRESHOLD, 'threshold');
  const silenceRms = nonNegative(options.silenceRms ?? 0.01, 'silenceRms');

  let sumSquares = 0;
  for (const sample of samples) sumSquares += sample * sample;
  const rms = Math.sqrt(sumSquares / samples.length);
  if (rms < silenceRms) return null;

  // Use the same number of sample pairs at every lag. Keep one neighbor on
  // either side of a candidate so an unfinished trough cannot become a pitch.
  const comparisonLength = Math.floor(samples.length / 2);
  const maximumTau = Math.min(Math.ceil(sampleRate / minFrequency) + 1, comparisonLength);
  const difference = new Float64Array(maximumTau + 1);
  const normalized = new Float64Array(maximumTau + 1);
  normalized[0] = 1;
  let runningSum = 0;
  let selectedTau = -1;
  for (let tau = 1; tau <= maximumTau; tau += 1) {
    let total = 0;
    for (let index = 0; index < comparisonLength; index += 1) {
      const delta = samples[index]! - samples[index + tau]!;
      total += delta * delta;
    }
    difference[tau] = total;
    runningSum += total;
    normalized[tau] = runningSum === 0 ? 1 : (total * tau) / runningSum;

    const candidate = tau - 1;
    if (candidate < 2) continue;
    const value = normalized[candidate]!;
    if (value >= normalized[candidate - 1]! || value > normalized[tau]!) continue;
    if (selectedTau < 0 || value < normalized[selectedTau]!) selectedTau = candidate;
    if (value < threshold) break;
  }
  if (selectedTau < 0 || normalized[selectedTau]! > Math.max(0.25, threshold * 1.5)) return null;

  // The YIN normalized curve selects the period. Refine it on the unnormalized
  // difference curve to avoid biasing short periods toward higher pitches.
  const periodSamples = interpolateMinimum(difference, selectedTau);
  const frequency = sampleRate / periodSamples;
  if (frequency < minFrequency || frequency > maxFrequency) return null;
  return {
    frequency,
    clarity: Math.max(0, Math.min(1, 1 - normalized[selectedTau]!)),
    periodSamples,
    rms,
  };
}

export const detectPitchYin = detectPitch;

const noteNames = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

export function midiNoteName(midi: number): Pick<NoteReading, 'name' | 'octave'> {
  if (!Number.isInteger(midi)) throw new RangeError('MIDI note must be an integer.');
  return { name: noteNames[((midi % 12) + 12) % 12]!, octave: Math.floor(midi / 12) - 1 };
}

export function frequencyToNote(frequency: number, a4 = 440): NoteReading {
  const validFrequency = positive(frequency, 'frequency');
  const validA4 = validateA4(a4);
  const midiFloat = 69 + 12 * Math.log2(validFrequency / validA4);
  const midi = Math.round(midiFloat);
  const cents = 1_200 * Math.log2(validFrequency / (validA4 * 2 ** ((midi - 69) / 12)));
  return {
    midi,
    ...midiNoteName(midi),
    cents: Math.abs(cents) < 1e-10 ? 0 : cents,
  };
}

export class MedianStabilizer {
  private readonly values: number[] = [];

  constructor(private readonly windowSize = 5) {
    if (!Number.isInteger(windowSize) || windowSize < 1 || windowSize % 2 === 0) {
      throw new RangeError('windowSize must be a positive odd integer');
    }
  }

  push(value: number): number {
    assertFiniteNumber(value, 'value');
    this.values.push(value);
    if (this.values.length > this.windowSize) this.values.shift();
    return this.value()!;
  }

  value(): number | null {
    if (this.values.length === 0) return null;
    const sorted = [...this.values].sort((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 1) return sorted[middle]!;
    return (sorted[middle - 1]! + sorted[middle]!) / 2;
  }

  clear(): void {
    this.values.length = 0;
  }
}

export interface TunerMediaDevicesLike {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
}

export interface TunerEngineOptions extends PitchDetectionOptions {
  readonly windowSize?: number;
  readonly hopSize?: number;
  readonly medianWindowSize?: number;
  readonly a4?: number;
  readonly context?: AudioContext;
  readonly contextFactory?: () => AudioContext;
  readonly mediaDevices?: TunerMediaDevicesLike;
}

let tunerProcessorSequence = 0;

/** Browser microphone adapter; AudioWorklet collects frames, YIN remains deterministic TS. */
export class TunerEngine {
  onReading: ((reading: TunerReading | null) => void) | null = null;
  onInputLost: ((reason: 'ended' | 'stalled' | 'processor') => void) | null = null;
  private inputWatch?: ReturnType<typeof setTimeout> | undefined;
  private readonly inputEnded = () => this.endInput('ended');
  private readonly processorFailed = () => this.endInput('processor');
  private readonly inputMuted = () => {
    if (!this.running || this.inputPaused) return;
    this.lastReading = null;
    this.onReading?.(null);
  };
  private endInput(reason: 'ended' | 'stalled' | 'processor') {
    if (!this.running) return;
    this.stop();
    this.onReading?.(null);
    this.onInputLost?.(reason);
  }
  // AudioWorklet input can disappear without an ended event. Bound the
  // lifetime of the last reading, independently of the pitch detector.
  private watchInput() {
    clearTimeout(this.inputWatch);
    this.inputWatch = undefined;
    if (this.running && !this.inputPaused) {
      this.inputWatch = setTimeout(() => this.endInput('stalled'), 1500);
    }
  }

  private readonly windowSize: number;
  private readonly hopSize: number;
  private readonly detectionOptions: PitchDetectionOptions;
  private readonly stabilizer: MedianStabilizer;
  private readonly contextFactory: () => AudioContext;
  private readonly ownsContext: boolean;
  private readonly mediaDevices: TunerMediaDevicesLike | null;
  private context: AudioContext | null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private worklet: AudioWorkletNode | null = null;
  private silentGain: GainNode | null = null;
  private running = false;
  private startPromise: Promise<void> | null = null;
  private lifecycleGeneration = 0;
  private a4: number;
  private lastReading: TunerReading | null = null;
  private consecutiveMisses = 0;
  private inputPaused = false;
  private candidate: {
    frequency: number;
    frames: number;
    weak: boolean;
    initialRms: number;
  } | null = null;

  constructor(options: TunerEngineOptions = {}) {
    this.windowSize = options.windowSize ?? 4096;
    validateWindowSize(this.windowSize);
    this.hopSize = options.hopSize ?? Math.floor(this.windowSize / 2);
    if (!Number.isInteger(this.hopSize) || this.hopSize < 1 || this.hopSize > this.windowSize) {
      throw new RangeError('hopSize must be an integer between 1 and windowSize');
    }
    this.a4 = validateA4(options.a4 ?? 440);
    this.stabilizer = new MedianStabilizer(options.medianWindowSize ?? 5);
    this.detectionOptions = pickDetectionOptions(options);
    this.context = options.context ?? null;
    this.ownsContext = options.context === undefined;
    this.contextFactory = options.contextFactory ?? createBrowserAudioContext;
    this.mediaDevices =
      options.mediaDevices ??
      (typeof navigator === 'undefined' || navigator.mediaDevices === undefined
        ? null
        : navigator.mediaDevices);
  }

  get isRunning(): boolean {
    return this.running;
  }

  get reading(): TunerReading | null {
    return this.lastReading;
  }

  get concertA(): number {
    return this.a4;
  }

  setA4(a4: number): void {
    this.a4 = validateA4(a4);
    this.stabilizer.clear();
    this.candidate = null;
    this.lastReading = null;
  }

  /** Keep a user-authorized stream while preventing the reference speaker tone from being measured. */
  setInputPaused(paused: boolean): void {
    if (this.inputPaused === paused) return;
    this.inputPaused = paused;
    this.watchInput();
    for (const track of this.stream?.getTracks() ?? []) track.enabled = !paused;
    this.stabilizer.clear();
    this.candidate = null;
    this.lastReading = null;
    this.consecutiveMisses = 0;
    this.onReading?.(null);
  }

  processFrame(
    samples: Float32Array,
    sampleRate: number,
    timestampMs = currentTimestamp(),
  ): TunerReading | null {
    if (this.inputPaused) return null;
    const detected = detectPitch(samples, sampleRate, this.detectionOptions);
    if (detected === null) {
      this.consecutiveMisses += 1;
      this.candidate = null;
      if (this.consecutiveMisses >= 3) this.stabilizer.clear();
    } else {
      this.consecutiveMisses = 0;
    }
    if (!detected || !this.confirmPitch(detected)) {
      this.lastReading = null;
      this.onReading?.(null);
      return null;
    }
    const stabilizedFrequency = this.stabilizer.push(detected.frequency);
    const note = frequencyToNote(stabilizedFrequency, this.a4);
    const reading: TunerReading = {
      ...detected,
      ...note,
      frequency: stabilizedFrequency,
      a4: this.a4,
      timestampMs,
    };
    this.lastReading = reading;
    this.onReading?.(reading);
    return reading;
  }

  private confirmPitch(reading: PitchDetectionResult): boolean {
    const previous = this.stabilizer.value();
    const weak = 1 - reading.clarity > (this.detectionOptions.threshold ?? DEFAULT_YIN_THRESHOLD);
    if (previous === null ? !weak : withinSemitone(previous, reading.frequency)) {
      this.candidate = null;
      return true;
    }

    // Bow attacks and string decay can briefly move YIN to another harmonic.
    // Mixing different registers into a median can also display a note never played.
    if (!this.candidate || !withinSemitone(this.candidate.frequency, reading.frequency)) {
      this.candidate = {
        frequency: reading.frequency,
        frames: 0,
        weak: false,
        initialRms: reading.rms,
      };
    }
    this.candidate.frames += 1;
    this.candidate.weak ||= weak;
    const required = previous === null ? 2 : this.candidate.weak ? 4 : 3;
    if (this.candidate.frames < required) return false;
    // A weak octave that lost at least 6 dB during confirmation can be the
    // previous string's decaying harmonic. Recheck from its present level so
    // a genuinely quieter sustained note can still establish itself.
    if (
      previous !== null &&
      weak &&
      reading.rms <= this.candidate.initialRms / 2 &&
      withinSemitone(
        Math.max(previous, reading.frequency),
        2 * Math.min(previous, reading.frequency),
      )
    ) {
      this.candidate = { frequency: reading.frequency, frames: 1, weak, initialRms: reading.rms };
      return false;
    }
    this.candidate = null;
    this.stabilizer.clear();
    return true;
  }

  start(): Promise<void> {
    if (this.running) return Promise.resolve();
    if (this.startPromise) return this.startPromise;
    const generation = ++this.lifecycleGeneration;
    const pending = this.startGeneration(generation).finally(() => {
      if (this.startPromise === pending) this.startPromise = null;
    });
    this.startPromise = pending;
    return pending;
  }

  private async startGeneration(generation: number): Promise<void> {
    if (
      this.mediaDevices === null ||
      typeof AudioWorkletNode === 'undefined' ||
      typeof Blob === 'undefined' ||
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      throw new AudioEnvironmentError(
        'tuner-unsupported',
        'This browser does not provide microphone AudioWorklet support.',
      );
    }

    const context = this.context ?? this.contextFactory();
    this.context = context;
    if (context.audioWorklet === undefined) {
      if (this.ownsContext) void closeBrowserAudioContext(context).catch(() => undefined);
      if (this.ownsContext) this.context = null;
      throw new AudioEnvironmentError(
        'tuner-unsupported',
        'This browser does not provide AudioContext.audioWorklet.',
      );
    }

    try {
      if (context.state === 'suspended') await context.resume();
      if (generation !== this.lifecycleGeneration) return;
      const stream = await this.mediaDevices.getUserMedia({
        audio: {
          autoGainControl: false,
          echoCancellation: false,
          noiseSuppression: false,
        },
        video: false,
      });
      if (generation !== this.lifecycleGeneration) {
        stopStream(stream);
        return;
      }
      this.stream = stream;
      if (this.inputPaused) for (const track of stream.getTracks()) track.enabled = false;

      // Keep the analysis window long enough for open bass strings, including
      // capture devices running at 88.2, 96, or 192 kHz.
      const stride = Math.max(1, Math.ceil(context.sampleRate / 48_000));
      const analysisRate = context.sampleRate / stride;
      const processorName = `feelmyrythm-tuner-${++tunerProcessorSequence}`;
      const processorSource = workletSource(processorName, this.windowSize, this.hopSize, stride);
      const sourceUrl = URL.createObjectURL(
        new Blob([processorSource], { type: 'application/javascript' }),
      );
      try {
        await context.audioWorklet.addModule(sourceUrl);
      } catch (error) {
        if (generation !== this.lifecycleGeneration) return;
        if (
          globalThis.navigator?.onLine !== false ||
          context.state === 'closed' ||
          (error instanceof Error &&
            (error.name === 'SecurityError' || error.name === 'NotAllowedError'))
        ) {
          throw error;
        }
        // Offline WebKit can reject a local blob URL while accepting the same inline module.
        await context.audioWorklet.addModule(
          `data:text/javascript;charset=utf-8,${encodeURIComponent(processorSource)}`,
        );
      } finally {
        URL.revokeObjectURL(sourceUrl);
      }
      if (generation !== this.lifecycleGeneration) return;

      const source = context.createMediaStreamSource(stream);
      const worklet = new AudioWorkletNode(context, processorName, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      const silentGain = context.createGain();
      silentGain.gain.value = 0;
      worklet.port.onmessage = (event: MessageEvent<{ frame: Float32Array; endFrame: number }>) => {
        if (generation !== this.lifecycleGeneration) return;
        try {
          if (this.inputPaused) return;
          if (stream.getTracks().some((track) => track.muted)) {
            this.inputMuted();
            return;
          }
          this.watchInput();
          const { frame, endFrame } = event.data;
          const ageMs = Math.max(0, (context.currentTime - endFrame / context.sampleRate) * 1000);
          const freshnessMs = Math.max(150, (2000 * this.hopSize) / analysisRate);
          if (!Number.isFinite(ageMs) || ageMs > freshnessMs) {
            this.stabilizer.clear();
            this.candidate = null;
            this.lastReading = null;
            this.consecutiveMisses = 0;
            this.onReading?.(null);
            return;
          }
          this.processFrame(frame, analysisRate, currentTimestamp() - ageMs);
        } finally {
          // A busy renderer can hold at most one frame. The next capture reads the newest ring.
          worklet.port.postMessage('ready');
        }
      };
      source.connect(worklet);
      worklet.connect(silentGain);
      silentGain.connect(context.destination);
      this.source = source;
      this.worklet = worklet;
      this.silentGain = silentGain;
      this.running = true;
      worklet.addEventListener?.('processorerror', this.processorFailed);
      for (const track of stream.getTracks()) {
        track.addEventListener?.('ended', this.inputEnded);
        track.addEventListener?.('mute', this.inputMuted);
      }
      if (stream.getTracks().some((track) => track.readyState === 'ended')) {
        this.endInput('ended');
        return;
      }
      this.watchInput();
    } catch (error) {
      if (generation !== this.lifecycleGeneration) return;
      this.releaseResources();
      if (error instanceof AudioEnvironmentError) throw error;
      throw new AudioEnvironmentError(
        'tuner-start-failed',
        'The microphone tuner could not be started.',
        { cause: error },
      );
    }
  }

  stop(): void {
    this.lifecycleGeneration += 1;
    this.startPromise = null;
    this.releaseResources();
  }

  private releaseResources(): void {
    clearTimeout(this.inputWatch);
    this.inputWatch = undefined;
    for (const track of this.stream?.getTracks() ?? []) {
      track.removeEventListener?.('ended', this.inputEnded);
      track.removeEventListener?.('mute', this.inputMuted);
    }
    this.worklet?.removeEventListener?.('processorerror', this.processorFailed);
    disconnect(this.source);
    if (this.worklet) this.worklet.port.onmessage = null;
    disconnect(this.worklet);
    disconnect(this.silentGain);
    this.source = null;
    this.worklet = null;
    this.silentGain = null;
    if (this.stream) stopStream(this.stream);
    this.stream = null;
    this.running = false;
    this.consecutiveMisses = 0;
    this.stabilizer.clear();
    this.candidate = null;
    this.lastReading = null;
    const context = this.context;
    if (this.ownsContext) {
      this.context = null;
      if (context !== null) void closeBrowserAudioContext(context).catch(() => undefined);
    }
  }
}

function withinSemitone(left: number, right: number): boolean {
  return Math.max(left, right) <= Math.min(left, right) * SEMITONE_RATIO;
}

function interpolateMinimum(values: Float64Array, index: number): number {
  if (index <= 0 || index >= values.length - 1) return index;
  const left = values[index - 1]!;
  const center = values[index]!;
  const right = values[index + 1]!;
  const denominator = left - 2 * center + right;
  if (Math.abs(denominator) < Number.EPSILON) return index;
  const shift = Math.max(-1, Math.min(1, (0.5 * (left - right)) / denominator));
  return index + shift;
}

function validateWindowSize(size: number): void {
  if (!Number.isInteger(size) || size < TUNER_MIN_WINDOW_SIZE || size > TUNER_MAX_WINDOW_SIZE) {
    throw new RangeError(
      `window size must be an integer from ${TUNER_MIN_WINDOW_SIZE} to ${TUNER_MAX_WINDOW_SIZE}`,
    );
  }
}

function validateA4(a4: number): number {
  const value = positive(a4, 'a4');
  if (value < 400 || value > 480) throw new RangeError('a4 must be between 400 and 480 Hz');
  return value;
}

function pickDetectionOptions(options: TunerEngineOptions): PitchDetectionOptions {
  const result: {
    minFrequency?: number;
    maxFrequency?: number;
    threshold?: number;
    silenceRms?: number;
  } = {};
  if (options.minFrequency !== undefined) result.minFrequency = options.minFrequency;
  if (options.maxFrequency !== undefined) result.maxFrequency = options.maxFrequency;
  if (options.threshold !== undefined) result.threshold = options.threshold;
  if (options.silenceRms !== undefined) result.silenceRms = options.silenceRms;
  return result;
}

function workletSource(
  processorName: string,
  windowSize: number,
  hopSize: number,
  stride: number,
): string {
  return `
    class FrameCollector extends AudioWorkletProcessor {
      constructor() {
        super();
        this.awaitingAck=false;
        this.port.onmessage=()=>{ this.awaitingAck=false; };
        this.ring = new Float32Array(${windowSize});
        this.write = 0;
        this.filled = 0;
        this.since = 0;
        this.recent = new Float32Array(${stride});
        this.phase = 0;
        this.sum = 0;
        this.blockSum = 0;
      }
      process(inputs, outputs) {
        const input = inputs[0]?.[0];
        outputs[0]?.[0]?.fill(0);
        if (!input) return true;
        for (let i = 0; i < input.length; i++) {
          let sample = input[i];
          if (${stride} > 1) {
            // Two cascaded moving averages suppress frequencies folding back
            // near the pitch range when retaining every Nth sample.
            this.sum += sample - this.recent[this.phase];
            this.recent[this.phase] = sample;
            this.blockSum += this.sum;
            if (++this.phase < ${stride}) continue;
            sample = this.blockSum / ${stride * stride};
            this.phase = 0;
            this.blockSum = 0;
          }
          this.ring[this.write] = sample;
          this.write = (this.write + 1) % this.ring.length;
          this.filled = Math.min(this.ring.length, this.filled + 1);
          this.since++;
          if (!this.awaitingAck && this.filled === this.ring.length && this.since >= ${hopSize}) {
            const frame = new Float32Array(this.ring.length);
            frame.set(this.ring.subarray(this.write));
            frame.set(this.ring.subarray(0, this.write), this.ring.length - this.write);
            this.awaitingAck=true;
            this.port.postMessage({frame,endFrame:currentFrame+i+1}, [frame.buffer]);
            this.since = 0;
          }
        }
        return true;
      }
    }
    registerProcessor(${JSON.stringify(processorName)}, FrameCollector);
  `;
}

function disconnect(node: AudioNode | null): void {
  try {
    node?.disconnect();
  } catch {
    // Disconnecting an already detached node is idempotent for our lifecycle.
  }
}

function stopStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

function currentTimestamp(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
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

function inOpenUnitInterval(value: number, label: string): number {
  assertFiniteNumber(value, label);
  if (value <= 0 || value >= 1) throw new RangeError(`${label} must be between 0 and 1`);
  return value;
}
