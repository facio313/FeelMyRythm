import type { CancellableAudioEngine, ClickKind, ScheduledClick } from '@feelmyrythm/audio';
import { Capacitor, registerPlugin } from '@capacitor/core';

export interface NativeAudioStartResult {
  readonly startTimeSec?: number;
  readonly nativeTimeSec: number;
  readonly outputLatencySec: number;
}

interface NativeClickBatch {
  clicks: readonly { atTimeSec: number; kind: ClickKind }[];
  endTimeSec?: number;
  replaceFromSec?: number;
}

export interface NativeAudioPluginContract {
  start(options: { volume: number; playbackId: number }): Promise<NativeAudioStartResult>;
  scheduleClicks(options: NativeClickBatch): Promise<void>;
  cancelScheduledFrom(options: { atTimeSec: number }): Promise<void>;
  setVolume(options: { volume: number }): Promise<void>;
  stop(): Promise<void>;
  addListener?(
    eventName: 'stopped',
    listener: (event: { reason: string; playbackId: number }) => void,
  ): Promise<{ remove(): Promise<void> }>;
}

export interface NativeAudioEngineOptions {
  readonly volume?: number;
  readonly plugin?: NativeAudioPluginContract;
  readonly performanceNow?: () => number;
}

const NativeAudio = registerPlugin<NativeAudioPluginContract>('NativeAudio');

// Every route and calibration screen targets the same platform output.
interface NativeOutput {
  operations: Promise<void>;
  owner: NativeAudioEngine | null;
  nextPlaybackId: number;
}

const outputs = new WeakMap<NativeAudioPluginContract, NativeOutput>();

/**
 * Maps the browser performance clock onto the platform monotonic clock once at startup.
 * Native code owns the complete click queue, so playback does not depend on WebView timers
 * after TimelineScheduler has transferred the deterministic timeline.
 */
export class NativeAudioEngine implements CancellableAudioEngine {
  readonly schedulingStrategy = 'entireTimeline' as const;
  onStopped: (() => void) | null = null;
  onInterrupted: ((reason?: string) => void) | null = null;

  private readonly plugin: NativeAudioPluginContract;
  private readonly performanceNow: () => number;
  private readonly output: NativeOutput;
  private playbackId: number | null = null;
  private pendingCut: { atTimeSec: number; replacement?: NativeClickBatch } | null = null;
  private anchorNativeTimeSec = 0;
  private anchorPerformanceTimeMs = 0;
  private latencySec = 0;
  private volume: number;
  private started = false;
  private stopError: { generation: number; error: Error } | null = null;
  private disposed = false;
  private readonly listenerHandle: Promise<{ remove(): Promise<void> } | null>;

  constructor(options: NativeAudioEngineOptions = {}) {
    this.plugin = options.plugin ?? NativeAudio;
    this.output = outputs.get(this.plugin) ?? {
      operations: Promise.resolve(),
      owner: null,
      nextPlaybackId: 1,
    };
    outputs.set(this.plugin, this.output);
    this.performanceNow = options.performanceNow ?? (() => performance.now());
    this.volume = normalizeVolume(options.volume ?? 0.8);
    this.listenerHandle =
      this.plugin.addListener?.('stopped', ({ reason, playbackId }) => {
        if (this.playbackId !== playbackId) return;
        const wasPlaying = this.started;
        this.release();
        if (wasPlaying) this.notifyStopped(reason);
      }) ?? Promise.resolve(null);
  }

  async start(): Promise<void> {
    if (this.disposed) throw new Error('Native audio engine has been disposed.');
    if (this.started) return;
    const previous = this.output.owner;
    previous?.stop();
    const playbackId = this.output.nextPlaybackId++;
    this.stopError = null;
    this.playbackId = playbackId;
    this.output.owner = this;
    const checkCurrent = () => {
      if (this.playbackId !== playbackId)
        throw new DOMException('Playback cancelled.', 'AbortError');
    };
    const start = this.output.operations.then(async () => {
      try {
        await this.listenerHandle;
        checkCurrent();
        const beforeMs = this.performanceNow();
        const result = await this.plugin.start({ volume: this.volume, playbackId });
        const afterMs = this.performanceNow();
        checkCurrent();
        if (!Number.isFinite(result.nativeTimeSec) || !Number.isFinite(result.outputLatencySec)) {
          throw new Error('Native audio returned an invalid clock sample.');
        }
        const setupMs =
          (result.nativeTimeSec - (result.startTimeSec ?? result.nativeTimeSec)) * 1_000;
        if (!Number.isFinite(setupMs) || setupMs < 0)
          throw new Error('Native audio returned invalid setup time.');
        // Only the residual bridge transit contributes to clock mapping uncertainty.
        this.anchorNativeTimeSec = result.nativeTimeSec;
        this.anchorPerformanceTimeMs = afterMs - Math.max(0, afterMs - beforeMs - setupMs) / 2;
        this.latencySec = Math.max(0, result.outputLatencySec);
        this.started = true;
      } catch (error) {
        if (this.playbackId === playbackId) {
          this.release();
          await this.stopPlatform();
        }
        throw error;
      }
    });
    // The caller observes startup errors. Keep the shared output available for a retry.
    this.output.operations = start.catch(() => undefined);
    if (previous && previous !== this) previous.notifyStopped('replaced');
    return start;
  }

  scheduleClick(atAudioTime: number, kind: ClickKind): void {
    this.scheduleClicks([{ atAudioTime, kind }]);
  }

  scheduleClicks(clicks: readonly ScheduledClick[], endAudioTime?: number): void {
    this.requireStarted();
    if (endAudioTime !== undefined) assertFinite(endAudioTime, 'endAudioTime');
    if (clicks.length === 0 && endAudioTime === undefined) return;
    const payload = clicks.map(({ atAudioTime, kind }) => {
      assertFinite(atAudioTime, 'atAudioTime');
      return { atTimeSec: atAudioTime, kind };
    });
    const batch = {
      clicks: payload,
      ...(endAudioTime === undefined ? {} : { endTimeSec: endAudioTime }),
    };
    // TimelineScheduler issues a synchronous cancel then schedule. Publish them as
    // one native transaction, even when the replacement is an entire measure of rest.
    if (this.pendingCut) {
      this.pendingCut.replacement = { ...batch, replaceFromSec: this.pendingCut.atTimeSec };
      this.pendingCut = null;
    } else {
      this.enqueue(() => this.plugin.scheduleClicks(batch));
    }
  }

  cancelScheduledFrom(atAudioTime: number): void {
    assertFinite(atAudioTime, 'atAudioTime');
    if (!this.started) return;
    const cut: { atTimeSec: number; replacement?: NativeClickBatch } = { atTimeSec: atAudioTime };
    this.pendingCut = cut;
    this.enqueue(() => {
      if (this.pendingCut === cut) this.pendingCut = null;
      return cut.replacement
        ? this.plugin.scheduleClicks(cut.replacement)
        : this.plugin.cancelScheduledFrom(cut);
    });
  }

  now(): number {
    if (!this.started) return 0;
    return (
      this.anchorNativeTimeSec + (this.performanceNow() - this.anchorPerformanceTimeMs) / 1_000
    );
  }

  outputLatency(): number {
    return this.latencySec;
  }

  setVolume(volume: number): void {
    this.volume = normalizeVolume(volume);
    if (this.started) this.enqueue(() => this.plugin.setVolume({ volume: this.volume }));
  }

  stop(): void {
    if (this.output.owner !== this) return;
    const generation = this.output.nextPlaybackId;
    this.release();
    this.output.operations = this.output.operations.then(() => this.stopPlatform(generation));
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    await this.output.operations;
    await (await this.listenerHandle)?.remove();
    this.onStopped = null;
    this.onInterrupted = null;
    if (this.stopError?.generation === this.output.nextPlaybackId) throw this.stopError.error;
  }

  private requireStarted(): void {
    if (!this.started) throw new Error('NativeAudioEngine.start() must finish first.');
  }

  private enqueue(operation: () => Promise<void>): void {
    const playbackId = this.playbackId;
    this.output.operations = this.output.operations
      .then(operation)
      .catch(async (error: unknown) => {
        if (this.playbackId !== playbackId) return;
        this.release();
        console.error('Native playback operation failed.', error);
        this.notifyStopped('scheduleError');
        await this.stopPlatform();
      });
  }

  private release(): void {
    this.started = false;
    this.pendingCut = null;
    this.playbackId = null;
    if (this.output.owner === this) this.output.owner = null;
  }

  private notifyStopped(reason: string): void {
    try {
      if (reason !== 'naturalEnd' && this.onInterrupted) {
        this.onInterrupted(reason);
      } else this.onStopped?.();
    } catch (error) {
      // A detached consumer cannot prevent native cleanup or block the next owner.
      console.error('Playback status could not be delivered.', error);
    }
  }

  private async stopPlatform(generation?: number): Promise<void> {
    try {
      await this.plugin.stop();
    } catch (error) {
      console.error('Native playback could not stop.', error);
      // Startup/scheduling failures already have their own notification. A late
      // stop must not report against a new owner, including a restarted engine.
      if (generation !== this.output.nextPlaybackId) return;
      if (!this.disposed && this.onInterrupted) {
        this.notifyStopped('stopError');
        return;
      }
      this.stopError = {
        generation,
        error:
          error instanceof Error
            ? error
            : new Error('Native audio could not stop.', { cause: error }),
      };
    }
  }
}

export function createNativeAudioEngine(options: Omit<NativeAudioEngineOptions, 'plugin'> = {}) {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('NativeAudio')) return null;
  return new NativeAudioEngine(options);
}

function assertFinite(value: number, label: string): void {
  if (!Number.isFinite(value)) throw new RangeError(`${label} must be finite`);
}

function normalizeVolume(value: number): number {
  assertFinite(value, 'volume');
  if (value < 0 || value > 1) throw new RangeError('volume must be between 0 and 1');
  return value;
}
