import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { setImmediate } from 'node:timers/promises';

const { URL, performance, Blob } = globalThis;

const source = await readFile(new URL('../browser-click-probe.js', import.meta.url), 'utf8');

async function startProbe(overrides = {}) {
  const ctx = {
    sampleRate: 48_000,
    currentTime: 1,
    destination: {},
    audioWorklet: { addModule: async () => {} },
  };
  class AudioNode {
    connections = new Set();
    connect(to) {
      this.connections.add(to);
      return to;
    }
    disconnect(to) {
      if (to) this.connections.delete(to);
      else this.connections.clear();
    }
  }
  class GainNode extends AudioNode {
    context = ctx;
  }
  class AudioBufferSourceNode {
    context = ctx;
    start() {}
  }
  class AudioWorkletNode extends AudioNode {
    port = { postMessage() {}, close() {} };
  }
  const env = {
    GainNode,
    AudioBufferSourceNode,
    AudioWorkletNode,
    performance,
    Blob,
    URL,
    ...overrides,
  };
  vm.runInNewContext(source, env);
  const bus = new GainNode();
  bus.connect(ctx.destination);
  await setImmediate();
  const probeNode = [...bus.connections].find((node) => node instanceof AudioWorkletNode);
  assert.ok(probeNode);
  assert.equal(env.garakClickProbe.status().state, 'ready');
  assert.equal(Object.hasOwn(GainNode.prototype, 'connect'), false);
  const buffer = new AudioBufferSourceNode();
  return { ctx, bus, probeNode, buffer, env };
}
test('recording caps report truncation and stopping preserves the master output', async () => {
  const { ctx, bus, probeNode, buffer, env } = await startProbe();
  for (let i = 0; i < 32_770; i++) {
    buffer.start(i / 2);
    probeNode.port.onmessage({ data: i * 24_000 });
  }
  env.garakClickProbe.stop();
  const data = env.garakClickProbe.export();
  assert.deepEqual([...bus.connections], [ctx.destination]);
  assert.equal(data.truncated, true);
  assert.equal(data.clickCount, 32_768);
  assert.equal(data.scheduleCount, 32_768);
  assert.equal(data.clicks[0].outputContextTimeSec, null);
  assert.equal(data.clicks.at(-1).frame, 32_767 * 24_000);
  assert.equal(data.schedules.at(-1).audioTimeSec, 32_767 / 2);
});

test('renderer gaps, stale timestamp reads, and skipped schedules are independent', async () => {
  let now = 1000;
  const listeners = new Map();
  let nextFrame;
  const { ctx, probeNode, buffer, env } = await startProbe({
    performance: { now: () => now, timeOrigin: 50000 },
    requestAnimationFrame: (cb) => {
      nextFrame = cb;
      return 7;
    },
    cancelAnimationFrame: (id) => {
      assert.equal(id, 7);
      nextFrame = null;
    },
    addEventListener: (key, callback) => listeners.set(key, callback),
    removeEventListener: (key, callback) => {
      assert.equal(listeners.get(key), callback);
      listeners.delete(key);
    },
  });
  ctx.getOutputTimestamp = () => ({ performanceTime: 975, contextTime: 0.975 });
  buffer.start(1.5);
  probeNode.port.onmessage({ data: 48_000 });
  now += 1260;
  ctx.currentTime += 1.26;
  nextFrame();
  probeNode.port.onmessage({ data: 72_000 });
  probeNode.port.onmessage({ data: 96_000 });
  const uninterrupted = env.garakClickProbe.export();
  assert.equal(uninterrupted.frameGaps[0].endMs - uninterrupted.frameGaps[0].startMs, 1260);
  assert.equal(uninterrupted.clickCount, 3);
  assert.equal(uninterrupted.missedClickCount, 0);
  assert.equal(uninterrupted.schedules[0].leadMs, 500);
  assert.equal(uninterrupted.clicks[0].estimatedOutputEpochMs, 51_000);
  assert.equal(uninterrupted.clicks[1].outputTimestampAgeMs, 1285);
  assert.ok(Math.abs(uninterrupted.clicks[1].frameAgeMs - 760) < 1e-6);
  assert.equal(uninterrupted.clicks[1].repeatedOutputTimestamp, true);
  listeners.get('fmr:missed-click')({
    detail: { audioTimeSec: 2.5, observedAudioTimeSec: 2.88, measure: 3, beatIndex: 0 },
  });
  assert.equal(env.garakClickProbe.export().missedClicks[0].measure, 3);
  env.garakClickProbe.stop();
  assert.equal(listeners.size, 0);
  assert.equal(nextFrame, null);
});
