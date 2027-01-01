import { describe, expect, it, vi } from 'vitest';

import { NativeAudioEngine, type NativeAudioPluginContract } from './nativeAudio';

function pluginFixture() {
  const start = vi.fn(async (_options: { volume: number; playbackId: number }) => ({
    nativeTimeSec: 100,
    outputLatencySec: 0.014,
  }));
  const scheduleClicks = vi.fn(async () => undefined);
  const cancelScheduledFrom = vi.fn(async () => undefined);
  const setVolume = vi.fn(async () => undefined);
  const stop = vi.fn(async () => undefined);
  const stoppedListeners = new Set<(event: { reason: string; playbackId: number }) => void>();
  const removeListener = vi.fn(async () => undefined);
  const addListener = vi.fn(
    async (
      _eventName: 'stopped',
      listener: (event: { reason: string; playbackId: number }) => void,
    ) => {
      stoppedListeners.add(listener);
      return { remove: removeListener };
    },
  );
  const plugin: NativeAudioPluginContract = {
    start,
    scheduleClicks,
    cancelScheduledFrom,
    setVolume,
    stop,
    addListener,
  };
  return {
    plugin,
    start,
    scheduleClicks,
    cancelScheduledFrom,
    setVolume,
    stop,
    removeListener,
    emitStopped: (
      reason = 'mediaControl',
      playbackId = start.mock.lastCall?.[0].playbackId ?? -1,
    ) => {
      for (const listener of stoppedListeners) listener({ reason, playbackId });
    },
  };
}

describe('NativeAudioEngine', () => {
  it('maps performance time to the native monotonic clock and exposes latency', async () => {
    const { plugin, start } = pluginFixture();
    const times = [2_000, 2_010, 2_110];
    const engine = new NativeAudioEngine({
      plugin,
      volume: 0.7,
      performanceNow: () => times.shift() ?? 2_110,
    });

    await engine.start();

    expect(start).toHaveBeenCalledWith({ volume: 0.7, playbackId: 1 });
    expect(engine.now()).toBeCloseTo(100.105, 6);
    expect(engine.outputLatency()).toBe(0.014);
    expect(engine.schedulingStrategy).toBe('entireTimeline');
  });

  it('transfers clicks in a batch and preserves cancel/stop ordering', async () => {
    const { plugin, scheduleClicks, cancelScheduledFrom, setVolume, stop } = pluginFixture();
    const engine = new NativeAudioEngine({ plugin, performanceNow: () => 1_000 });
    await engine.start();

    engine.scheduleClicks([
      { atAudioTime: 4, kind: 'downbeat' },
      { atAudioTime: 4.5, kind: 'sub' },
    ]);
    engine.cancelScheduledFrom(5);
    engine.setVolume(0.4);
    engine.stop();
    await engine.dispose();

    expect(scheduleClicks).toHaveBeenCalledWith({
      clicks: [
        { atTimeSec: 4, kind: 'downbeat' },
        { atTimeSec: 4.5, kind: 'sub' },
      ],
    });
    expect(cancelScheduledFrom).toHaveBeenCalledWith({ atTimeSec: 5 });
    expect(setVolume).toHaveBeenCalledWith({ volume: 0.4 });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('transfers the end of a long last beat and a completely silent replacement', async () => {
    const { plugin, scheduleClicks, cancelScheduledFrom } = pluginFixture();
    const engine = new NativeAudioEngine({ plugin });
    await engine.start();
    engine.scheduleClicks([{ atAudioTime: 12, kind: 'beat' }], 24);
    engine.cancelScheduledFrom(12);
    engine.scheduleClicks([], 29);
    expect(() => engine.scheduleClicks([], Number.NaN)).toThrow(/finite/);
    await engine.dispose();
    expect(scheduleClicks.mock.calls).toEqual([
      [{ clicks: [{ atTimeSec: 12, kind: 'beat' }], endTimeSec: 24 }],
      [{ clicks: [], endTimeSec: 29, replaceFromSec: 12 }],
    ]);
    expect(cancelScheduledFrom).not.toHaveBeenCalled();
  });

  it('excludes device setup time from the clock round trip', async () => {
    const { plugin, start } = pluginFixture();
    start.mockImplementationOnce(async () => ({
      startTimeSec: 85,
      nativeTimeSec: 85.5,
      outputLatencySec: 0.02,
    }));
    const times = [500, 1_010, 1_110];
    const engine = new NativeAudioEngine({ plugin, performanceNow: () => times.shift() ?? 1_110 });
    await engine.start();
    expect(engine.now()).toBeCloseTo(85.605, 6);
    await engine.dispose();
  });

  it('serializes ownership so a retiring engine or its stale event cannot stop the new one', async () => {
    const { plugin, start, emitStopped, stop } = pluginFixture();
    const first = new NativeAudioEngine({ plugin });
    const second = new NativeAudioEngine({ plugin });
    const onStopped = vi.fn();
    second.onStopped = onStopped;
    await first.start();
    await second.start();
    await first.dispose();
    emitStopped('naturalEnd', 1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[1]!);
    expect(second.now()).toBeGreaterThan(0);
    expect(onStopped).not.toHaveBeenCalled();
    await second.dispose();
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it('cannot resume after a system stop during native startup', async () => {
    const { plugin, start, emitStopped } = pluginFixture();
    const engine = new NativeAudioEngine({ plugin });
    start.mockImplementationOnce(async () => {
      emitStopped();
      return { nativeTimeSec: 100, outputLatencySec: 0.01 };
    });
    await expect(engine.start()).rejects.toMatchObject({ name: 'AbortError' });
    expect(engine.now()).toBe(0);
    await engine.dispose();
  });

  it('stops immediately on a rejected native queue and allows a clean retry', async () => {
    const { plugin, scheduleClicks, stop } = pluginFixture();
    const engine = new NativeAudioEngine({ plugin });
    const interrupted = new Promise<void>((resolve) => {
      engine.onInterrupted = () => resolve();
    });
    await engine.start();
    scheduleClicks.mockRejectedValueOnce(new Error('Stream disappeared'));
    engine.scheduleClick(101, 'beat');
    await interrupted;
    expect(engine.now()).toBe(0);
    await engine.start();
    expect(stop).toHaveBeenCalledTimes(1);
    await engine.dispose();
  });

  it('reports a rejected cancellation to its owner and stops before the next start', async () => {
    const { plugin, cancelScheduledFrom, stop, start } = pluginFixture();
    const engine = new NativeAudioEngine({ plugin });
    const interrupted = vi.fn();
    engine.onInterrupted = interrupted;
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await engine.start();
      cancelScheduledFrom.mockRejectedValueOnce(new Error('Cutoff rejected'));
      engine.cancelScheduledFrom(103);
      await vi.waitFor(() => expect(interrupted).toHaveBeenCalledWith('scheduleError'));
      expect(engine.now()).toBe(0);
      await engine.start();
      expect(stop.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[1]!);
      expect(interrupted).toHaveBeenCalledTimes(1);
      expect(engine.now()).toBeGreaterThan(0);
    } finally {
      log.mockRestore();
      await engine.dispose();
    }
  });

  it('reports a rejected manual stop once, without replaying it on later disposal', async () => {
    const { plugin, stop } = pluginFixture();
    const engine = new NativeAudioEngine({ plugin });
    const interrupted = vi.fn();
    engine.onInterrupted = interrupted;
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await engine.start();
      stop.mockRejectedValueOnce(new Error('Could not stop'));
      engine.stop();
      await vi.waitFor(() => expect(log).toHaveBeenCalled());
      expect(interrupted).toHaveBeenCalledWith('stopError');
      expect(engine.now()).toBe(0);
      await engine.start();
      expect(engine.now()).toBeGreaterThan(0);
      await expect(engine.dispose()).resolves.toBeUndefined();
      expect(interrupted).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
    }
  });

  it('does not report a late stop rejection against a replacement owner', async () => {
    const { plugin, stop } = pluginFixture();
    const outgoing = new NativeAudioEngine({ plugin });
    const incoming = new NativeAudioEngine({ plugin });
    const interrupted = vi.fn();
    outgoing.onInterrupted = interrupted;
    incoming.onInterrupted = interrupted;
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await outgoing.start();
      stop.mockRejectedValueOnce(new Error('Old stop rejected'));
      outgoing.stop();
      await incoming.start();
      expect(interrupted).not.toHaveBeenCalled();
      await expect(outgoing.dispose()).resolves.toBeUndefined();
      expect(incoming.now()).toBeGreaterThan(0);
    } finally {
      log.mockRestore();
      await incoming.dispose();
    }
  });

  it('keeps a same-engine restart clear of a stop failure that arrives after retry', async () => {
    const { plugin, stop } = pluginFixture();
    const engine = new NativeAudioEngine({ plugin });
    const interrupted = vi.fn();
    engine.onInterrupted = interrupted;
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await engine.start();
      stop.mockRejectedValueOnce(new Error('Previous stop failed'));
      engine.stop();
      await engine.start();
      expect(engine.now()).toBeGreaterThan(0);
      expect(interrupted).not.toHaveBeenCalled();
      await expect(engine.dispose()).resolves.toBeUndefined();
    } finally {
      log.mockRestore();
    }
  });

  it('does not duplicate a scheduling interruption when its cleanup also fails', async () => {
    const { plugin, scheduleClicks, stop } = pluginFixture();
    const engine = new NativeAudioEngine({ plugin });
    const interrupted = vi.fn();
    engine.onInterrupted = interrupted;
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await engine.start();
      scheduleClicks.mockRejectedValueOnce(new Error('Schedule rejected'));
      stop.mockRejectedValueOnce(new Error('Cleanup failed'));
      engine.scheduleClick(101, 'beat');
      await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
      await engine.start();
      expect(interrupted).toHaveBeenCalledTimes(1);
      expect(interrupted).toHaveBeenCalledWith('scheduleError');
      expect(engine.now()).toBeGreaterThan(0);
    } finally {
      log.mockRestore();
      await engine.dispose();
    }
  });

  it('rejects the current disposal if releasing a detached output failed', async () => {
    const { plugin, stop, removeListener } = pluginFixture();
    const engine = new NativeAudioEngine({ plugin });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await engine.start();
      stop.mockRejectedValueOnce(new Error('Release failed'));
      engine.stop();
      await expect(engine.dispose()).rejects.toThrow('Release failed');
      expect(removeListener).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });

  it('releases the stream when a failed scheduler notifies a detached consumer', async () => {
    const { plugin, scheduleClicks, stop } = pluginFixture();
    const engine = new NativeAudioEngine({ plugin });
    engine.onInterrupted = () => {
      throw new Error('Detached');
    };
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await engine.start();
      scheduleClicks.mockRejectedValueOnce(new Error('Stream disappeared'));
      engine.scheduleClick(101, 'beat');
      await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
      expect(log).toHaveBeenCalledWith(
        'Playback status could not be delivered.',
        expect.any(Error),
      );
      await engine.start();
      expect(engine.now()).toBeGreaterThan(0);
    } finally {
      log.mockRestore();
      await engine.dispose();
    }
  });

  it.each(['streamError', 'routeChanged', 'resumeFailed'])(
    'reports %s as an interruption',
    async (reason) => {
      const { plugin, emitStopped } = pluginFixture();
      const engine = new NativeAudioEngine({ plugin });
      engine.onInterrupted = vi.fn();
      await engine.start();
      emitStopped(reason);
      expect(engine.onInterrupted).toHaveBeenCalledTimes(1);
      expect(engine.now()).toBe(0);
      await engine.dispose();
    },
  );

  it('rejects scheduling before start and invalid volume', () => {
    const engine = new NativeAudioEngine({
      plugin: pluginFixture().plugin,
      performanceNow: () => 0,
    });
    expect(() => engine.scheduleClick(1, 'beat')).toThrow(/start/);
    expect(() => engine.setVolume(2)).toThrow(/between 0 and 1/);
  });

  it('treats Android focus loss as local rejoin while a room is listening for interruptions', async () => {
    const fixture = pluginFixture();
    const engine = new NativeAudioEngine({ plugin: fixture.plugin });
    const onInterrupted = vi.fn();
    const onStopped = vi.fn();
    engine.onInterrupted = onInterrupted;
    engine.onStopped = onStopped;
    await engine.start();
    fixture.emitStopped('audioFocusLoss');
    fixture.emitStopped('audioFocusLoss');
    expect(onInterrupted).toHaveBeenCalledTimes(1);
    expect(onStopped).not.toHaveBeenCalled();
    expect(engine.now()).toBe(0);

    await engine.start();
    fixture.emitStopped('naturalEnd');
    await engine.start();
    fixture.emitStopped('mediaControl');
    // Lock-screen commands are local to this device, including on the room leader.
    expect(onInterrupted).toHaveBeenCalledTimes(2);
    expect(onInterrupted).toHaveBeenLastCalledWith('mediaControl');
    expect(onStopped).toHaveBeenCalledTimes(1);

    engine.onInterrupted = null;
    await engine.start();
    fixture.emitStopped('audioFocusLoss');
    expect(onStopped).toHaveBeenCalledTimes(2);
    await engine.dispose();
  });

  it('surfaces native media-control and natural stops to the owner', async () => {
    const fixture = pluginFixture();
    const engine = new NativeAudioEngine({ plugin: fixture.plugin, performanceNow: () => 0 });
    const onStopped = vi.fn();
    engine.onStopped = onStopped;
    await engine.start();

    fixture.emitStopped();

    expect(onStopped).toHaveBeenCalledTimes(1);
    expect(engine.now()).toBe(0);
    await engine.dispose();
    expect(fixture.removeListener).toHaveBeenCalledTimes(1);
  });
});
