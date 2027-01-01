export const CLICK_KINDS = ['downbeat', 'beat', 'sub', 'countIn'] as const;

export type ClickKind = (typeof CLICK_KINDS)[number];

/** Two readings for the same frame at the output device. */
export interface AudioOutputTimestamp {
  readonly audioTimeSec: number;
  readonly performanceTimeMs: number;
}

/** Platform adapter from DESIGN.md §5.1. All times and latencies are seconds. */
export interface AudioEngine {
  /**
   * Native adapters can retain an entire deterministic timeline themselves. This lets
   * playback continue when a WebView suspends its Worker after entering the background.
   */
  readonly schedulingStrategy?: 'lookahead' | 'entireTimeline';
  /** Reserve a click at an absolute audio-clock time. */
  scheduleClick(atAudioTime: number, kind: ClickKind): void;
  /** Pitched foreground score playback, on the same clock as clicks when supported. */
  scheduleTone?(
    atAudioTime: number,
    durationSec: number,
    midi: number,
    velocity?: number,
    concertAHz?: number,
  ): void;
  /** Prepare selected drum timbres before the first lookahead tick. */
  preparePercussion?(keys: ReadonlySet<number>): void;
  /** A GM kit hit, possibly entering an already decaying hit after a seek or late wakeup. */
  schedulePercussion?(
    atAudioTime: number,
    durationSec: number,
    midi: number,
    velocity?: number,
    offsetSec?: number,
  ): void;
  /** Current monotonic audio-clock time in seconds. */
  now(): number;
  /** Estimated graph + output-device latency in seconds. */
  outputLatency(): number;
  /** Latest valid frame at the output device, when the platform exposes it. */
  outputTimestamp?(): AudioOutputTimestamp | undefined;
  /** Allow a newly started output to produce its first frame before a future audible start. */
  waitForOutputTimestamp?(
    startPerformanceTimeMs: number,
    isCurrent: () => boolean,
  ): Promise<AudioOutputTimestamp | undefined>;
  /** Resume/prepare the platform audio system. Call from a user gesture. */
  start(): Promise<void>;
  /** Stop pending output and suspend the platform audio system. */
  stop(): void;
}

/** Optional capability used to replace an already-looked-ahead timeline safely. */
export interface CancellableAudioEngine extends AudioEngine {
  cancelScheduledFrom(atAudioTime: number): void;
}

export interface ScheduledClick {
  readonly atAudioTime: number;
  readonly kind: ClickKind;
}

/** Optional bridge optimization used to transfer a whole native timeline in one call. */
export interface BatchAudioEngine extends AudioEngine {
  scheduleClicks(clicks: readonly ScheduledClick[], endAudioTime?: number): void;
}

export function canCancelScheduledAudio(engine: AudioEngine): engine is CancellableAudioEngine {
  return 'cancelScheduledFrom' in engine && typeof engine.cancelScheduledFrom === 'function';
}

export function canScheduleAudioBatch(engine: AudioEngine): engine is BatchAudioEngine {
  return 'scheduleClicks' in engine && typeof engine.scheduleClicks === 'function';
}
