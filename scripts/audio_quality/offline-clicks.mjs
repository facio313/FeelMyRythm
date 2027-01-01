// Uses the public scheduler and the actual native bridge. No microphone, output
// device, browser, network, or test score files are needed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { argv, stdout } from 'node:process';
import { buildCountIn, expandTimeline } from '../../packages/core/dist/index.js';
import { TimelineTransport, WebAudioEngine } from '../../packages/audio/dist/index.js';
import { NativeAudioEngine } from '../../apps/mobile/src/nativeAudio.ts';

const sampleRate = 44100;
const lead = 0.1;
const [android, ios] = argv.slice(2);
assert(
  android,
  'Pass the compiled NativeClickMixerTest and optionally NativeClickRenderTest binaries.',
);
const silent = [2, 0, 1, 0];
const cases = [
  { name: 'muted', pattern: silent, countIn: true, split: 1, count: 20 },
  { name: 'default', countIn: true, split: 1, count: 36 },
  { name: 'subdivision', pattern: silent, countIn: true, split: 2, count: 52 },
  { name: 'no-count-in', pattern: silent, countIn: false, split: 1, count: 16 },
  { name: 'silent', pattern: [0, 0, 0, 0], countIn: false, split: 1, count: 0 },
];

function scheduleFor({ pattern, countIn, split }) {
  const map = {
    id: 'test-map',
    repertoireItemId: 'test-item',
    revision: 1,
    totalMeasures: 8,
    sections: [
      {
        id: 'a',
        label: 'A',
        startMeasure: 1,
        endMeasure: 8,
        timeSignature: { num: 4, denom: 4 },
        bpm: 120,
        beatUnit: 'quarter',
        ...(pattern ? { accentPattern: pattern } : {}),
        subdivision: split,
      },
    ],
    jumps: [],
    countIn: { measures: 1, useSectionMeter: true },
  };
  const timeline = expandTimeline(map);
  assert.equal(timeline.totalDurationSec, 16);
  return {
    timeline,
    countIn: countIn ? buildCountIn(map, 0, timeline) : [],
    anchorAudioTime: lead + (countIn ? 2 : 0),
    anchorTimelineTimeSec: 0,
  };
}

// Compute the expected onsets from the meter, independently of the timeline.
function expected({ pattern = [2, 1, 1, 1], countIn, split }) {
  const clicks = [];
  if (countIn)
    for (let i = 0; i < 4; i++) clicks.push({ atTimeSec: lead + i * 0.5, kind: 'countIn' });
  for (let i = 0; i < 32; i++) {
    const atTimeSec = lead + (countIn ? 2 : 0) + i * 0.5;
    const accent = pattern[i % 4];
    if (accent) clicks.push({ atTimeSec, kind: accent === 2 ? 'downbeat' : 'beat' });
    if (split === 2) clicks.push({ atTimeSec: atTimeSec + 0.25, kind: 'sub' });
  }
  return clicks;
}

async function submit(engine, schedule, scenario) {
  const transport = new TimelineTransport(engine, {
    timer: { start() {}, stop() {} },
    lookaheadSec: 20,
  });
  await transport.start(schedule);
  const marks = transport.beatQueue.snapshot();
  assert.equal(marks.length, schedule.countIn.length + 32 * scenario.split);
  assert.equal(marks.filter((beat) => beat.isCountIn).length, schedule.countIn.length);
  const primary = marks.filter((beat) => !beat.isCountIn && !beat.isSubdivision);
  assert.equal(primary.length, 32);
  for (const [i, beat] of primary.entries()) {
    assert.equal(beat.measureNumber, 1 + Math.floor(i / 4));
    assert.equal(beat.audioTime, schedule.anchorAudioTime + i / 2);
    assert.equal(Boolean(beat.muted), scenario.pattern?.[i % 4] === 0);
  }
  transport.stop();
  await engine.dispose();
  return marks.length;
}

// Collect the PCM produced by WebAudioEngine's built-in click synthesizer.
// This is an in-memory unity-gain sink, not a browser audio graph.
function webBuffers(frames) {
  const pcm = new Float32Array(frames);
  const context = {
    state: 'running',
    currentTime: 0,
    sampleRate,
    createBuffer: (_channels, length) => {
      const data = new Float32Array(length);
      return { getChannelData: () => data };
    },
    createGain: () => ({ gain: {}, connect() {}, disconnect() {} }),
    createBufferSource: () => ({
      connect() {},
      stop() {},
      start(time) {
        const start = Math.round(time * sampleRate);
        const channel = this.buffer.getChannelData(0);
        for (let i = 0; i < channel.length; i++) pcm[start + i] += channel[i];
      },
    }),
    suspend() {},
    removeEventListener() {},
  };
  return { engine: new WebAudioEngine({ context, volume: 1 }), pcm };
}

function nativeOutput(program, input) {
  const result = spawnSync(program, ['--batch'], { input, maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr.toString());
  return new Float32Array(
    result.stdout.buffer,
    result.stdout.byteOffset,
    result.stdout.byteLength / 4,
  );
}

function detect(name, pcm, frames, clicks) {
  assert.equal(pcm.length, frames, name);
  const starts = [];
  let last = -sampleRate;
  for (let i = 0; i < pcm.length; i++) {
    assert(Number.isFinite(pcm[i]), name);
    if (Math.abs(pcm[i]) < 0.00001) continue;
    if (i - last > sampleRate * 0.04) starts.push(i);
    last = i;
  }
  assert.equal(starts.length, clicks.length, name);
  for (const [i, frame] of starts.entries()) {
    const error = frame - Math.round(clicks[i].atTimeSec * sampleRate);
    assert(error >= 0 && error <= 2, name + ' onset ' + i + ' shifted ' + error + ' frames');
  }
  return name + '=' + starts.length;
}

for (const scenario of cases) {
  const schedule = scheduleFor(scenario);
  const clicks = expected(scenario);
  assert.equal(clicks.length, scenario.count);
  const endTimeSec = schedule.anchorAudioTime + 16;
  const frames = Math.round(endTimeSec * sampleRate);
  const batches = [];
  const engine = new NativeAudioEngine({
    performanceNow: () => 0,
    plugin: {
      start: async () => ({ nativeTimeSec: 0, outputLatencySec: 0 }),
      scheduleClicks: async (batch) => {
        batches.push(batch);
      },
      stop: async () => {},
    },
  });
  const markers = await submit(engine, schedule, scenario);
  assert.equal(batches.length, 1);
  const batch = batches[0];
  assert.equal(batch.endTimeSec, endTimeSec);
  assert.equal(batch.clicks.length, clicks.length);
  for (const [i, click] of batch.clicks.entries()) {
    assert.equal(click.kind, clicks[i].kind);
    assert(Math.abs(click.atTimeSec - clicks[i].atTimeSec) < 1e-9, 'wrong native onset');
  }
  const web = webBuffers(frames);
  assert.equal(await submit(web.engine, schedule, scenario), markers);
  const report = [detect('web buffers', web.pcm, frames, clicks)];
  const kinds = ['downbeat', 'beat', 'sub', 'countIn'];
  const data = [
    sampleRate,
    batch.endTimeSec,
    batch.clicks.length,
    ...batch.clicks.flatMap((click) => [click.atTimeSec, kinds.indexOf(click.kind)]),
  ];
  report.push(detect('Android', nativeOutput(android, data.join(' ')), frames, clicks));
  if (ios)
    report.push(
      detect('iOS', nativeOutput(ios, JSON.stringify({ sampleRate, ...batch })), frames, clicks),
    );
  stdout.write(
    [
      scenario.name,
      sampleRate + ' Hz',
      markers + ' visual marks',
      endTimeSec - lead + 's',
      batch.clicks.length + ' scheduled',
      ...report,
    ].join(', ') + '\n',
  );
}
