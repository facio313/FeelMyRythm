import { requireConcertAHz } from './concertPitch.js';
import {
  CLICK_KINDS,
  type AudioEngine,
  type AudioOutputTimestamp,
  type ClickKind,
} from './engine.js';
import { AudioEnvironmentError, assertFiniteNumber } from './errors.js';
import { createPercussionBuffer } from './percussion.js';
import { LOOKAHEAD_SEC } from './scheduler.js';

export type ClickSampleSource = AudioBuffer | ArrayBuffer;

export interface WebAudioEngineOptions {
  /** Injecting a context is useful when sharing a context or testing. */
  context?: AudioContext;
  contextFactory?: () => AudioContext;
  /** Only used for owned contexts. The browser may choose another buffer size. */
  latencyHint?: AudioContextLatencyCategory;
  /** Missing kinds receive deterministic built-in PCM clicks. */
  samples?: Partial<Record<ClickKind, ClickSampleSource>>;
  volume?: number;
}

interface ScheduledSource {
  readonly source: AudioScheduledSourceNode;
  toneEnd?: number;
  readonly release?: () => void;
  readonly atAudioTime: number;
}

// A running output supplies recent frames. A frozen background timestamp cannot anchor a new start.
const MAX_OUTPUT_FRAME_AGE_MS = 1_000;
const OUTPUT_FRAME_POLL_MS = 12;
const MAX_OUTPUT_WAIT_MS = 144;

/** Web Audio clicks and selected foreground score voices share one output clock and master gain. */
export class WebAudioEngine implements AudioEngine {
  onInterrupted: (() => void) | null = null;
  private context: AudioContext | null;
  private readonly handleStateChange = () => {
    const state = this.context?.state;
    if (this.started && this.onInterrupted && (state === 'interrupted' || state === 'suspended')) {
      this.onInterrupted();
    }
  };
  private readonly ownsContext: boolean;
  private readonly contextFactory: () => AudioContext;
  private readonly configuredSamples: Partial<Record<ClickKind, ClickSampleSource>>;
  private readonly buffers = new Map<ClickKind, AudioBuffer>();
  private readonly scheduled = new Set<ScheduledSource>();
  private readonly drumBuffers = new Map<number, AudioBuffer>();
  private gain: GainNode | null = null;
  private preparePromise: Promise<void> | null = null;
  private lifecyclePromise: Promise<void> = Promise.resolve();
  private started = false;
  private resumedAtMs = 0;
  private volume: number;

  constructor(options: WebAudioEngineOptions = {}) {
    this.context = options.context ?? null;
    this.ownsContext = options.context === undefined;
    const latencyHint = options.latencyHint ?? 'interactive';
    this.contextFactory = options.contextFactory ?? (() => createBrowserAudioContext(latencyHint));
    this.configuredSamples = options.samples ?? {};
    this.volume = normalizeVolume(options.volume ?? 0.8);
  }

  get isReady(): boolean {
    return this.started && this.buffers.size === CLICK_KINDS.length;
  }

  async start(): Promise<void> {
    const operation = this.lifecyclePromise.then(() => this.startInternal());
    this.lifecyclePromise = operation.catch(() => undefined);
    await operation;
  }

  private async startInternal(): Promise<void> {
    const context = this.ensureContext();
    if (context.state === 'closed') {
      throw new AudioEnvironmentError('audio-context-closed', 'The Web Audio context is closed.');
    }

    if (context.state === 'suspended' || (this.onInterrupted && context.state === 'interrupted')) {
      this.resumedAtMs = performance.now();
      await context.resume();
    }
    this.ensureGain(context);

    this.preparePromise ??= this.prepareBuffers(context).catch((error: unknown) => {
      this.preparePromise = null;
      throw error;
    });
    await this.preparePromise;
    if (this.onInterrupted && context.state !== 'running')
      throw new Error('The audio output is still interrupted.');
    this.started = true;
  }

  scheduleClick(atAudioTime: number, kind: ClickKind): void {
    assertFiniteNumber(atAudioTime, 'atAudioTime');
    const context = this.context;
    const gain = this.gain;
    const buffer = this.buffers.get(kind);
    if (!this.started || context === null || gain === null || buffer === undefined) {
      throw new AudioEnvironmentError(
        'audio-engine-not-started',
        'WebAudioEngine.start() must finish before clicks can be scheduled.',
      );
    }

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(gain);
    const actualStartTime = Math.max(atAudioTime, context.currentTime);
    const scheduled: ScheduledSource = { source, atAudioTime: actualStartTime };
    this.scheduled.add(scheduled);
    source.onended = () => this.scheduled.delete(scheduled);
    source.start(actualStartTime);
  }

  scheduleTone(
    atAudioTime: number,
    durationSec: number,
    midi: number,
    velocity = 90,
    concertAHz = 440,
  ): void {
    const context = this.context;
    if (!this.started || !context || !this.gain) {
      throw new AudioEnvironmentError(
        'audio-engine-not-started',
        'Start the audio engine before scheduling notes.',
      );
    }
    assertFiniteNumber(atAudioTime, 'atAudioTime');
    assertFiniteNumber(durationSec, 'durationSec');
    assertFiniteNumber(midi, 'midi');
    if (!Number.isInteger(velocity) || velocity < 0 || velocity > 127)
      throw new RangeError('Invalid note velocity.');
    if (midi < 0 || midi > 127 || durationSec <= 0)
      throw new RangeError('Invalid accompaniment note.');
    const start = Math.max(context.currentTime, atAudioTime);
    const end = atAudioTime + durationSec;
    if (start >= end || velocity === 0) return;
    const reference = requireConcertAHz(concertAHz);
    const oscillator = context.createOscillator();
    oscillator.type = 'triangle';
    oscillator.frequency.value = reference * 2 ** ((midi - 69) / 12);
    const envelope = context.createGain();
    const length = end - start;
    envelope.gain.setValueAtTime(0, start);
    const peakGain = (0.08 * velocity) / 90;
    envelope.gain.linearRampToValueAtTime(peakGain, start + Math.min(0.008, length / 3));
    envelope.gain.setValueAtTime(peakGain, end - Math.min(0.035, length / 3));
    envelope.gain.linearRampToValueAtTime(0, end);
    this.connectScoreVoice(oscillator, envelope, this.gain, start, end);
    oscillator.start(start);
    oscillator.stop(end);
  }

  preparePercussion(keys: ReadonlySet<number>): void {
    if (!this.started || !this.context)
      throw new AudioEnvironmentError(
        'audio-engine-not-started',
        'Start the audio engine before preparing drums.',
      );
    for (const key of keys) this.drumBuffer(this.context, key);
  }

  private drumBuffer(context: AudioContext, midi: number): AudioBuffer {
    const cached = this.drumBuffers.get(midi);
    if (cached) return cached;
    const buffer = createPercussionBuffer(context, midi);
    this.drumBuffers.set(midi, buffer);
    return buffer;
  }

  schedulePercussion(
    atAudioTime: number,
    durationSec: number,
    midi: number,
    velocity = 90,
    offsetSec = 0,
  ): void {
    const context = this.context;
    if (!this.started || !context || !this.gain) {
      throw new AudioEnvironmentError(
        'audio-engine-not-started',
        'Start the audio engine before scheduling drums.',
      );
    }
    assertFiniteNumber(atAudioTime, 'atAudioTime');
    assertFiniteNumber(durationSec, 'durationSec');
    assertFiniteNumber(offsetSec, 'offsetSec');
    if (durationSec <= 0 || offsetSec < 0)
      throw new RangeError('Invalid percussion duration or offset.');
    if (!Number.isInteger(velocity) || velocity < 0 || velocity > 127)
      throw new RangeError('Invalid note velocity.');
    if (velocity === 0) return;

    const buffer = this.drumBuffer(context, midi);
    const start = Math.max(atAudioTime, context.currentTime);
    const offset = offsetSec + (start - atAudioTime);
    const length = Math.min(durationSec - (start - atAudioTime), buffer.duration - offset);
    if (length <= 0) return;
    const end = start + length;
    const source = context.createBufferSource();
    source.buffer = buffer;
    const envelope = context.createGain();
    const peak = (0.22 * velocity) / 90;
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(peak, start + Math.min(0.001, length / 3));
    envelope.gain.setValueAtTime(peak, end - Math.min(0.006, length / 3));
    envelope.gain.linearRampToValueAtTime(0, end);
    this.connectScoreVoice(source, envelope, this.gain, start, end);
    source.start(start, offset, length);
  }

  private connectScoreVoice(
    source: AudioScheduledSourceNode,
    envelope: GainNode,
    output: GainNode,
    start: number,
    end: number,
  ): void {
    source.connect(envelope);
    envelope.connect(output);
    const release = () => {
      if (!this.scheduled.delete(scheduled)) return;
      source.onended = null;
      source.disconnect();
      envelope.disconnect();
    };
    const scheduled: ScheduledSource = { source, atAudioTime: start, toneEnd: end, release };
    this.scheduled.add(scheduled);
    source.onended = release;
  }

  now(): number {
    return this.context?.currentTime ?? 0;
  }

  outputTimestamp(): AudioOutputTimestamp | undefined {
    const context = this.context;
    if (!this.started || context?.state !== 'running') return undefined;
    const stamp = context.getOutputTimestamp?.();
    if (!stamp) return undefined;
    const { contextTime, performanceTime } = stamp;
    const now = performance.now();
    if (
      contextTime !== undefined &&
      contextTime > 0 &&
      contextTime <= context.currentTime &&
      performanceTime !== undefined &&
      performanceTime > 0 &&
      performanceTime <= now &&
      performanceTime >= Math.max(this.resumedAtMs, now - MAX_OUTPUT_FRAME_AGE_MS)
    ) {
      return { audioTimeSec: contextTime, performanceTimeMs: performanceTime };
    }
    return undefined;
  }

  async waitForOutputTimestamp(
    startPerformanceTimeMs: number,
    isCurrent: () => boolean,
  ): Promise<AudioOutputTimestamp | undefined> {
    const context = this.context;
    if (typeof context?.getOutputTimestamp !== 'function') return undefined;
    const schedulingReserveMs = (this.outputLatency() + LOOKAHEAD_SEC) * 1_000;
    const deadline = Math.min(
      performance.now() + MAX_OUTPUT_WAIT_MS,
      startPerformanceTimeMs - schedulingReserveMs,
    );
    for (let waitedMs = 0; waitedMs < MAX_OUTPUT_WAIT_MS; waitedMs += OUTPUT_FRAME_POLL_MS) {
      if (
        performance.now() + OUTPUT_FRAME_POLL_MS > deadline ||
        !this.started ||
        context.state !== 'running' ||
        globalThis.document?.hidden ||
        !isCurrent()
      )
        break;
      await new Promise<void>((resolve) => setTimeout(resolve, OUTPUT_FRAME_POLL_MS));
      if (!isCurrent() || performance.now() > deadline) return undefined;
      const stamp = this.outputTimestamp();
      if (stamp) return stamp;
    }
    return undefined;
  }

  outputLatency(): number {
    const context = this.context;
    if (context === null) return 0;
    const base = reportedLatency(context.baseLatency);
    const output = reportedLatency(
      (context as AudioContext & { readonly outputLatency?: number }).outputLatency ?? 0,
    );
    return base + output <= MAX_REPORTED_LATENCY_SEC ? base + output : base;
  }

  setVolume(volume: number): void {
    this.volume = normalizeVolume(volume);
    if (this.gain !== null) this.gain.gain.value = this.volume;
  }

  cancelScheduledFrom(atAudioTime: number): void {
    assertFiniteNumber(atAudioTime, 'atAudioTime');
    for (const scheduled of [...this.scheduled]) {
      if (scheduled.atAudioTime + Number.EPSILON < atAudioTime) {
        if (scheduled.toneEnd !== undefined && scheduled.toneEnd > atAudioTime) {
          scheduled.source.stop(atAudioTime);
          scheduled.toneEnd = atAudioTime;
        }
        continue;
      }
      stopSource(scheduled.source);
      scheduled.release?.();
      this.scheduled.delete(scheduled);
    }
  }

  cancelScheduled(): void {
    for (const scheduled of [...this.scheduled]) {
      stopSource(scheduled.source);
      scheduled.release?.();
      this.scheduled.delete(scheduled);
    }
  }

  stop(): void {
    this.cancelScheduled();
    this.started = false;
    const operation = this.lifecyclePromise.then(async () => {
      const context = this.context;
      if (context !== null && context.state === 'running') await context.suspend();
      this.started = false;
    });
    this.lifecyclePromise = operation.catch(() => undefined);
  }

  async dispose(): Promise<void> {
    this.stop();
    await this.lifecyclePromise;
    const context = this.context;
    context?.removeEventListener('statechange', this.handleStateChange);
    this.context = null;
    this.gain?.disconnect();
    this.gain = null;
    this.buffers.clear();
    this.drumBuffers.clear();
    this.preparePromise = null;
    this.lifecyclePromise = Promise.resolve();
    if (this.ownsContext && context !== null && context.state !== 'closed') await context.close();
  }

  private ensureContext(): AudioContext {
    this.context ??= this.contextFactory();
    if (this.onInterrupted) this.context.addEventListener('statechange', this.handleStateChange);
    return this.context;
  }

  private ensureGain(context: AudioContext): void {
    if (this.gain !== null) return;
    this.gain = context.createGain();
    this.gain.gain.value = this.volume;
    this.gain.connect(context.destination);
  }

  private async prepareBuffers(context: AudioContext): Promise<void> {
    const prepared = new Map<ClickKind, AudioBuffer>();
    try {
      for (const kind of CLICK_KINDS) {
        const source = this.configuredSamples[kind];
        if (source === undefined) {
          prepared.set(kind, createDefaultClickBuffer(context, kind));
        } else if (source instanceof ArrayBuffer) {
          prepared.set(kind, await context.decodeAudioData(source.slice(0)));
        } else {
          prepared.set(kind, source);
        }
      }
    } catch (error) {
      throw new AudioEnvironmentError(
        'audio-sample-decode-failed',
        'One or more click samples could not be prepared.',
        { cause: error },
      );
    }

    this.buffers.clear();
    this.drumBuffers.clear();
    for (const [kind, buffer] of prepared) this.buffers.set(kind, buffer);
  }
}

/** WebKit can complete a new context's queued auto-start after an immediate close.
 * Wait for suspension to settle before closing a context that still reports suspended.
 */
export async function closeBrowserAudioContext(context: AudioContext): Promise<void> {
  if (context.state === 'suspended') {
    // A platform interruption or an overlapping close can reject suspension.
    // Closing below still releases an owned context.
    await context.suspend().catch(() => undefined);
  }
  if (context.state !== 'closed') await context.close();
}

export function createBrowserAudioContext(
  latencyHint: AudioContextLatencyCategory = 'interactive',
): AudioContext {
  type AudioContextConstructor = new (options?: AudioContextOptions) => AudioContext;
  const browserGlobal = globalThis as typeof globalThis & {
    AudioContext?: AudioContextConstructor;
    webkitAudioContext?: AudioContextConstructor;
  };
  const Constructor = browserGlobal.AudioContext ?? browserGlobal.webkitAudioContext;
  if (Constructor === undefined) {
    throw new AudioEnvironmentError(
      'audio-context-unsupported',
      'This browser does not provide the Web Audio API.',
    );
  }
  return new Constructor({ latencyHint });
}

function createDefaultClickBuffer(context: AudioContext, kind: ClickKind): AudioBuffer {
  const definitions: Record<
    ClickKind,
    {
      readonly frequency: number;
      readonly overtone: number;
      readonly duration: number;
      readonly gain: number;
    }
  > = {
    downbeat: { frequency: 1_760, overtone: 2.1, duration: 0.055, gain: 0.95 },
    beat: { frequency: 1_180, overtone: 2.4, duration: 0.045, gain: 0.72 },
    sub: { frequency: 760, overtone: 1.7, duration: 0.028, gain: 0.46 },
    countIn: { frequency: 2_240, overtone: 1.45, duration: 0.06, gain: 0.82 },
  };
  const definition = definitions[kind];
  const length = Math.max(1, Math.ceil(definition.duration * context.sampleRate));
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const channel = buffer.getChannelData(0);

  for (let index = 0; index < length; index += 1) {
    const time = index / context.sampleRate;
    const attack = Math.min(1, time / 0.0008);
    const envelope = attack * Math.exp(-time * (kind === 'sub' ? 115 : 78));
    const primary = Math.sin(2 * Math.PI * definition.frequency * time);
    const overtone = Math.sin(
      2 * Math.PI * definition.frequency * definition.overtone * time + 0.35,
    );
    const transient = deterministicNoise(index) * Math.exp(-time * 260);
    channel[index] =
      definition.gain * envelope * (0.68 * primary + 0.24 * overtone + 0.08 * transient);
  }
  return buffer;
}

function deterministicNoise(index: number): number {
  const value = Math.sin((index + 1) * 12.9898) * 43_758.5453;
  return (value - Math.floor(value)) * 2 - 1;
}

// WebKit may report a value in the tens of thousands of seconds before the
// first output frame. Keep valid components and re-read both on the next call.
// Match the range accepted for a saved output calibration.
const MAX_REPORTED_LATENCY_SEC = 1;

function reportedLatency(value: number): number {
  return Number.isFinite(value) && value > 0 && value <= MAX_REPORTED_LATENCY_SEC ? value : 0;
}

function normalizeVolume(value: number): number {
  assertFiniteNumber(value, 'volume');
  if (value < 0 || value > 1) throw new RangeError('volume must be between 0 and 1');
  return value;
}

function stopSource(source: AudioScheduledSourceNode): void {
  try {
    source.stop();
  } catch {
    // A source that naturally ended or never started is already harmless.
  }
}
