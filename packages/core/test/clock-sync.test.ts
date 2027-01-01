import { describe, expect, it } from 'vitest';

import {
  ClockMapper,
  ClockSyncEstimator,
  estimateClockOffset,
  estimateClockSample,
  type ClockSyncSample,
} from '../src/index.js';

function symmetricSample(t0: number, rttMs: number, offsetMs: number): ClockSyncSample {
  return {
    clientSendTimeMs: t0,
    serverTimeMs: t0 + rttMs / 2 + offsetMs,
    clientReceiveTimeMs: t0 + rttMs,
  };
}

describe('clock offset estimation', () => {
  it.each([
    { forward: 8, processing: 40, back: 8, expectedError: 0 },
    { forward: 18, processing: 40, back: 6, expectedError: 6 },
    { forward: 3, processing: 0, back: 9, expectedError: -3 },
  ])('removes server processing time for $forward ms up and $back ms down', (path) => {
    const offset = 1_700_000_000_000;
    const send = 123.25;
    const serverReceive = offset + send + path.forward;
    const estimate = estimateClockSample({
      clientSendTimeMs: send,
      serverTimeMs: serverReceive,
      serverSendTimeMs: serverReceive + path.processing,
      clientReceiveTimeMs: send + path.forward + path.processing + path.back,
    });

    expect(estimate.rttMs).toBe(path.forward + path.back);
    expect(estimate.offsetMs - offset).toBe(path.expectedError);
  });

  it('allows a full half-RTT on either side of an identical four-timestamp midpoint', () => {
    // Identical wire times can result from any of these clock offsets and one-way paths.
    const observation = {
      clientSendTimeMs: 1000,
      serverTimeMs: 2100,
      serverSendTimeMs: 2140,
      clientReceiveTimeMs: 1220,
    };
    const result = estimateClockSample(observation);
    expect(result.rttMs).toBe(180);
    expect(result.offsetMs).toBe(1010);
    for (const upload of [0, 9, 90, 165, 180]) {
      const download = 180 - upload;
      const trueOffset = observation.serverTimeMs - observation.clientSendTimeMs - upload;
      expect(observation.serverSendTimeMs - trueOffset + download).toBe(
        observation.clientReceiveTimeMs,
      );
      expect(Math.abs(trueOffset - result.offsetMs)).toBeLessThanOrEqual(result.rttMs / 2);
    }
    expect(result.offsetMs - result.rttMs / 2).toBe(
      observation.serverSendTimeMs - observation.clientReceiveTimeMs,
    );
    expect(result.offsetMs + result.rttMs / 2).toBe(
      observation.serverTimeMs - observation.clientSendTimeMs,
    );
  });

  it('ranks four-timestamp samples by network round trip alongside legacy samples', () => {
    const best = {
      clientSendTimeMs: 0,
      serverTimeMs: 1_003,
      serverSendTimeMs: 1_043,
      clientReceiveTimeMs: 46,
    };
    const result = estimateClockOffset([symmetricSample(100, 10, 1_002), best]);
    expect(result).toMatchObject({ offsetMs: 1_000, rttMs: 6, sample: best });
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, 1_007, 1_016.001])(
    'rejects unmeasurable server intervals without changing the filter (%s)',
    (serverSendTimeMs) => {
      const estimator = new ClockSyncEstimator({ initialBurstSize: 1 });
      const before = estimator.initialize([symmetricSample(0, 16, 1_000)]);
      expect(() =>
        estimator.observe({
          clientSendTimeMs: 100,
          clientReceiveTimeMs: 108,
          serverTimeMs: 1_008,
          serverSendTimeMs,
        }),
      ).toThrow(RangeError);
      expect(estimator.state).toEqual(before);
    },
  );

  it('selects the minimum-RTT offset from a burst', () => {
    const samples = [
      symmetricSample(0, 40, 1_002),
      symmetricSample(100, 4, 1_000),
      symmetricSample(200, 20, 999),
    ];

    expect(estimateClockOffset(samples)).toMatchObject({ offsetMs: 1_000, rttMs: 4 });
  });

  it('recovers the true offset from a jittered NTP-like simulation', () => {
    const trueOffset = 1_700_000_000_000;
    const paths = [
      { forward: 12, back: 20 },
      { forward: 3, back: 3 },
      { forward: 30, back: 10 },
      { forward: 8, back: 9 },
    ];
    const samples = paths.map(({ forward, back }, index): ClockSyncSample => {
      const clientSendTimeMs = index * 100;
      return {
        clientSendTimeMs,
        serverTimeMs: clientSendTimeMs + forward + trueOffset,
        clientReceiveTimeMs: clientSendTimeMs + forward + back,
      };
    });

    expect(estimateClockOffset(samples).offsetMs).toBe(trueOffset);
  });

  it('uses EMA for accepted drift samples and rejects RTT outliers', () => {
    const estimator = new ClockSyncEstimator({
      initialBurstSize: 3,
      emaAlpha: 0.2,
      rttOutlierFactor: 2,
      rttOutlierSlackMs: 5,
    });
    estimator.initialize([
      symmetricSample(0, 20, 1_005),
      symmetricSample(100, 4, 1_000),
      symmetricSample(200, 10, 1_002),
    ]);

    const accepted = estimator.observe(symmetricSample(300, 5, 1_010));
    expect(accepted.accepted).toBe(true);
    expect(accepted.state.offsetMs).toBeCloseTo(1_002, 12);

    const rejected = estimator.observe(symmetricSample(400, 100, 2_000));
    expect(rejected).toMatchObject({ accepted: false, reason: 'rtt-outlier' });
    expect(rejected.state.offsetMs).toBeCloseTo(1_002, 12);
    expect(rejected.state.observedSamples).toBe(5);
    expect(rejected.state.acceptedSamples).toBe(2);
  });

  it('counts a second slow probe as part of the same interval without weighting it twice', () => {
    const estimator = new ClockSyncEstimator({ initialBurstSize: 1 });
    estimator.initialize([symmetricSample(0, 4, 1000)]);
    for (let period = 1; period < 8; period++) {
      const sentAt = period * 10_000;
      expect(estimator.observe(symmetricSample(sentAt, 90, 1200)).accepted).toBe(false);
      const delayed = estimator.observe(symmetricSample(sentAt + 390, 80, 1200), {
        retryOfLastInterval: true,
      });
      expect(delayed).toMatchObject({ accepted: false, state: { minRttMs: 4, offsetMs: 1000 } });
    }
    expect(estimator.observe(symmetricSample(80_000, 90, 1005))).toMatchObject({
      accepted: true,
      state: { offsetMs: 1001, minRttMs: 80, acceptedSamples: 2 },
    });
  });

  it('rejects isolated delay spikes and recovers after a sustained switch to a slower link', () => {
    const estimator = new ClockSyncEstimator({ initialBurstSize: 1 });
    estimator.initialize([symmetricSample(0, 4, 1_000)]);
    expect(estimator.observe(symmetricSample(100, 130, 4_000)).accepted).toBe(false);
    expect(estimator.observe(symmetricSample(200, 5, 1_000)).state.offsetMs).toBe(1_000);

    const slowerLink = Array.from({ length: 8 }, (_, i) =>
      estimator.observe(symmetricSample(1_000 + 1_000 * i, 80, 1_002)),
    );
    expect(slowerLink[0]?.accepted).toBe(false);
    expect(slowerLink.at(-1)).toMatchObject({ accepted: true, state: { minRttMs: 80 } });
    expect(estimator.state.offsetMs).toBeGreaterThan(1_000);
    expect(estimator.observe(symmetricSample(10_000, 400, 6_000)).accepted).toBe(false);
  });
});

describe('ClockMapper', () => {
  it('maps server, performance, and audio clocks in both directions', () => {
    const mapper = new ClockMapper({
      serverOffsetMs: 1_700_000_000_000,
      performanceTimeMs: 1_000,
      audioTimeSec: 10,
    });
    const serverTarget = 1_700_000_002_500;

    expect(mapper.serverToPerformanceTime(serverTarget)).toBe(2_500);
    expect(mapper.serverToAudioTime(serverTarget)).toBeCloseTo(11.5, 12);
    expect(mapper.audioToServerTime(11.5)).toBe(serverTarget);
  });

  it('applies automatic, manual, and visual calibration independently', () => {
    const mapper = new ClockMapper({
      serverOffsetMs: 10_000,
      performanceTimeMs: 1_000,
      audioTimeSec: 5,
    });
    const calibration = {
      outputLatencySec: 0.1,
      manualOffsetMs: 20,
      visualOffsetMs: 16,
    };

    expect(mapper.serverToCalibratedAudioTime(12_500, calibration)).toBeCloseTo(6.38, 12);
    expect(mapper.serverToCalibratedVisualTime(12_500, calibration)).toBe(2_484);
  });
});
