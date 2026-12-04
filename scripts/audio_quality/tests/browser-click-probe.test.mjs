import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { setImmediate } from 'node:timers/promises';

const { URL, performance, Blob } = globalThis;

const source = await readFile(new URL('../browser-click-probe.js', import.meta.url), 'utf8');

test('recording caps report truncation and stopping preserves the master output', async () => {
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
  const env = { GainNode, AudioBufferSourceNode, AudioWorkletNode, performance, Blob, URL };
  vm.runInNewContext(source, env);
  const bus = new GainNode();
  bus.connect(ctx.destination);
  await setImmediate();
  const probeNode = [...bus.connections].find((node) => node instanceof AudioWorkletNode);
  assert.ok(probeNode);
  assert.equal(env.garakClickProbe.status().state, 'ready');
  assert.equal(Object.hasOwn(GainNode.prototype, 'connect'), false);
  const buffer = new AudioBufferSourceNode();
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
