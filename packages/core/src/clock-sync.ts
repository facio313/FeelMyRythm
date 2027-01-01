import {
  calibratedAudioScheduleTime,
  calibratedVisualTimeMs,
  type PlaybackCalibration,
} from './calibration.js';

export interface ClockSyncSample {
  /** Client monotonic timestamp sent in PING. */
  clientSendTimeMs: number;
  /** Server epoch timestamp recorded when PING is received. */
  serverTimeMs: number;
  /** Server epoch timestamp just before PONG is sent. Absent on older servers. */
  serverSendTimeMs?: number;
  /** Client monotonic timestamp when PONG is received. */
  clientReceiveTimeMs: number;
}

export interface ClockOffsetEstimate {
  /** serverTimeMs - clientMonotonicTimeMs */
  offsetMs: number;
  rttMs: number;
  clientMidpointTimeMs: number;
  sample: ClockSyncSample;
}

export interface ClockSyncEstimatorOptions {
  /** Design default: ten samples immediately after joining. */
  initialBurstSize?: number;
  /** Weight assigned to a newly accepted periodic offset. */
  emaAlpha?: number;
  /** A periodic RTT above both outlier bounds is rejected. */
  rttOutlierFactor?: number;
  rttOutlierSlackMs?: number;
}

export interface ClockSyncState {
  offsetMs: number;
  latestRttMs: number;
  /** Minimum network round trip in the recent filter window. */
  minRttMs: number;
  observedSamples: number;
  acceptedSamples: number;
}

export interface ClockSyncObservation {
  accepted: boolean;
  reason: 'accepted' | 'rtt-outlier';
  estimate: ClockOffsetEstimate;
  state: ClockSyncState;
}

const DEFAULT_OPTIONS = Object.freeze({
  initialBurstSize: 10,
  emaAlpha: 0.2,
  rttOutlierFactor: 2.5,
  rttOutlierSlackMs: 10,
});

const RTT_WINDOW_SIZE = 8;

function assertFinite(value: number, label: string): void {
  if (!Number.isFinite(value)) throw new RangeError(`${label} must be finite`);
}

export function estimateClockSample(sample: ClockSyncSample): ClockOffsetEstimate {
  assertFinite(sample.clientSendTimeMs, 'clientSendTimeMs');
  assertFinite(sample.serverTimeMs, 'serverTimeMs');
  assertFinite(sample.clientReceiveTimeMs, 'clientReceiveTimeMs');
  const elapsedMs = sample.clientReceiveTimeMs - sample.clientSendTimeMs;
  assertFinite(elapsedMs, 'client elapsed time');
  if (elapsedMs < 0) throw new RangeError('clientReceiveTimeMs must not precede clientSendTimeMs');

  let processingMs = 0;
  if (sample.serverSendTimeMs !== undefined) {
    assertFinite(sample.serverSendTimeMs, 'serverSendTimeMs');
    processingMs = sample.serverSendTimeMs - sample.serverTimeMs;
    if (processingMs < 0) throw new RangeError('serverSendTimeMs must not precede serverTimeMs');
  }
  const rttMs = elapsedMs - processingMs;
  // A negative interval, even from clock quantization, cannot rank as the best network path.
  if (rttMs < 0) throw new RangeError('server processing time exceeds client round trip');
  // At server receipt the client has advanced by an estimated half of the network round trip.
  const offsetMs = sample.serverTimeMs - (sample.clientSendTimeMs + rttMs / 2);
  assertFinite(offsetMs, 'clock offset');
  return {
    offsetMs,
    rttMs,
    clientMidpointTimeMs: sample.clientSendTimeMs + elapsedMs / 2,
    sample: { ...sample },
  };
}

/** Selects the offset from the minimum-RTT sample (first sample wins a tie). */
export function estimateClockOffset(samples: readonly ClockSyncSample[]): ClockOffsetEstimate {
  if (samples.length === 0) throw new RangeError('samples must not be empty');
  let best: ClockOffsetEstimate | undefined;
  for (const sample of samples) {
    const estimate = estimateClockSample(sample);
    if (best === undefined || estimate.rttMs < best.rttMs) best = estimate;
  }
  if (best === undefined) throw new RangeError('samples must not be empty');
  return best;
}

export class ClockSyncEstimator {
  readonly initialBurstSize: number;
  readonly emaAlpha: number;
  readonly rttOutlierFactor: number;
  readonly rttOutlierSlackMs: number;

  private currentState: ClockSyncState | undefined;
  private recentRttsMs: number[] = [];

  constructor(options: ClockSyncEstimatorOptions = {}) {
    this.initialBurstSize = options.initialBurstSize ?? DEFAULT_OPTIONS.initialBurstSize;
    this.emaAlpha = options.emaAlpha ?? DEFAULT_OPTIONS.emaAlpha;
    this.rttOutlierFactor = options.rttOutlierFactor ?? DEFAULT_OPTIONS.rttOutlierFactor;
    this.rttOutlierSlackMs = options.rttOutlierSlackMs ?? DEFAULT_OPTIONS.rttOutlierSlackMs;

    if (!Number.isInteger(this.initialBurstSize) || this.initialBurstSize <= 0) {
      throw new RangeError('initialBurstSize must be a positive integer');
    }
    if (!Number.isFinite(this.emaAlpha) || this.emaAlpha <= 0 || this.emaAlpha > 1) {
      throw new RangeError('emaAlpha must be in (0, 1]');
    }
    if (!Number.isFinite(this.rttOutlierFactor) || this.rttOutlierFactor < 1) {
      throw new RangeError('rttOutlierFactor must be at least 1');
    }
    if (!Number.isFinite(this.rttOutlierSlackMs) || this.rttOutlierSlackMs < 0) {
      throw new RangeError('rttOutlierSlackMs must not be negative');
    }
  }

  initialize(samples: readonly ClockSyncSample[]): ClockSyncState {
    if (samples.length < this.initialBurstSize) {
      throw new RangeError(
        `initial burst requires at least ${String(this.initialBurstSize)} samples`,
      );
    }
    const estimate = estimateClockOffset(samples);
    this.recentRttsMs = [estimate.rttMs];
    this.currentState = {
      offsetMs: estimate.offsetMs,
      latestRttMs: estimate.rttMs,
      minRttMs: estimate.rttMs,
      observedSamples: samples.length,
      acceptedSamples: 1,
    };
    return this.state;
  }

  observe(
    sample: ClockSyncSample,
    options: { retryOfLastInterval?: boolean } = {},
  ): ClockSyncObservation {
    const estimate = estimateClockSample(sample);
    // A follow-up to a rejected sample shares its interval. Two slow replies
    // cannot evict two good measurements from the rolling minimum.
    const last = this.recentRttsMs.length - 1;
    if (options.retryOfLastInterval && last >= 0) {
      this.recentRttsMs[last] = Math.min(this.recentRttsMs[last]!, estimate.rttMs);
    } else {
      this.recentRttsMs.push(estimate.rttMs);
      if (this.recentRttsMs.length > RTT_WINDOW_SIZE) this.recentRttsMs.shift();
    }
    const minRttMs = Math.min(...this.recentRttsMs);
    if (this.currentState === undefined) {
      this.currentState = {
        offsetMs: estimate.offsetMs,
        latestRttMs: estimate.rttMs,
        minRttMs,
        observedSamples: 1,
        acceptedSamples: 1,
      };
      return { accepted: true, reason: 'accepted', estimate, state: this.state };
    }

    const previous = this.currentState;
    const observedSamples = previous.observedSamples + 1;
    const outlierThreshold = Math.max(
      minRttMs * this.rttOutlierFactor,
      minRttMs + this.rttOutlierSlackMs,
    );
    if (estimate.rttMs > outlierThreshold) {
      this.currentState = { ...previous, minRttMs, observedSamples };
      return { accepted: false, reason: 'rtt-outlier', estimate, state: this.state };
    }

    this.currentState = {
      offsetMs: previous.offsetMs * (1 - this.emaAlpha) + estimate.offsetMs * this.emaAlpha,
      latestRttMs: estimate.rttMs,
      minRttMs,
      observedSamples,
      acceptedSamples: previous.acceptedSamples + 1,
    };
    return { accepted: true, reason: 'accepted', estimate, state: this.state };
  }

  get initialized(): boolean {
    return this.currentState !== undefined;
  }

  get state(): ClockSyncState {
    if (this.currentState === undefined) {
      throw new Error('ClockSyncEstimator has not been initialized');
    }
    return { ...this.currentState };
  }

  reset(): void {
    this.currentState = undefined;
    this.recentRttsMs = [];
  }
}

export interface ClockMappingSnapshot {
  /** server epoch time minus performance monotonic time. */
  serverOffsetMs: number;
  /** A simultaneous performance.now() sample. */
  performanceTimeMs: number;
  /** A simultaneous platform audio-clock sample in seconds. */
  audioTimeSec: number;
}

/** Pure affine mapping among server epoch, performance, and audio clocks. */
export class ClockMapper {
  private snapshot: ClockMappingSnapshot;

  constructor(snapshot: ClockMappingSnapshot) {
    ClockMapper.assertSnapshot(snapshot);
    this.snapshot = { ...snapshot };
  }

  updateServerOffset(serverOffsetMs: number): void {
    assertFinite(serverOffsetMs, 'serverOffsetMs');
    this.snapshot = { ...this.snapshot, serverOffsetMs };
  }

  sampleAudioClock(performanceTimeMs: number, audioTimeSec: number): void {
    assertFinite(performanceTimeMs, 'performanceTimeMs');
    assertFinite(audioTimeSec, 'audioTimeSec');
    this.snapshot = { ...this.snapshot, performanceTimeMs, audioTimeSec };
  }

  get currentSnapshot(): ClockMappingSnapshot {
    return { ...this.snapshot };
  }

  serverToPerformanceTime(serverTimeMs: number): number {
    assertFinite(serverTimeMs, 'serverTimeMs');
    return serverTimeMs - this.snapshot.serverOffsetMs;
  }

  performanceToServerTime(performanceTimeMs: number): number {
    assertFinite(performanceTimeMs, 'performanceTimeMs');
    return performanceTimeMs + this.snapshot.serverOffsetMs;
  }

  performanceToAudioTime(performanceTimeMs: number): number {
    assertFinite(performanceTimeMs, 'performanceTimeMs');
    return (
      this.snapshot.audioTimeSec + (performanceTimeMs - this.snapshot.performanceTimeMs) / 1_000
    );
  }

  audioToPerformanceTime(audioTimeSec: number): number {
    assertFinite(audioTimeSec, 'audioTimeSec');
    return this.snapshot.performanceTimeMs + (audioTimeSec - this.snapshot.audioTimeSec) * 1_000;
  }

  serverToAudioTime(serverTimeMs: number): number {
    return this.performanceToAudioTime(this.serverToPerformanceTime(serverTimeMs));
  }

  audioToServerTime(audioTimeSec: number): number {
    return this.performanceToServerTime(this.audioToPerformanceTime(audioTimeSec));
  }

  serverToCalibratedAudioTime(serverTimeMs: number, calibration: PlaybackCalibration): number {
    return calibratedAudioScheduleTime(this.serverToAudioTime(serverTimeMs), calibration);
  }

  serverToCalibratedVisualTime(serverTimeMs: number, calibration: PlaybackCalibration): number {
    return calibratedVisualTimeMs(this.serverToPerformanceTime(serverTimeMs), calibration);
  }

  private static assertSnapshot(snapshot: ClockMappingSnapshot): void {
    assertFinite(snapshot.serverOffsetMs, 'serverOffsetMs');
    assertFinite(snapshot.performanceTimeMs, 'performanceTimeMs');
    assertFinite(snapshot.audioTimeSec, 'audioTimeSec');
  }
}
