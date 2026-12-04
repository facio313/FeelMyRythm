import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { argv, stdout } from 'node:process';
import { TunerEngine } from '../../packages/audio/dist/tuner.js';
import { measureBackgrounds, measureBackgroundTone } from './tuner-backgrounds.mjs';

function readRecording(path) {
  const wav = readFileSync(path);
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE')
    throw new Error('Expected a RIFF/WAVE recording.');
  let rate;
  let pcm;
  for (let cursor = 12; cursor + 8 <= wav.length;) {
    const name = wav.toString('ascii', cursor, cursor + 4);
    const size = wav.readUInt32LE(cursor + 4);
    cursor += 8;
    if (cursor + size > wav.length) throw new Error('Incomplete WAV chunk.');
    if (name === 'fmt ') {
      if (
        size < 16 ||
        wav.readUInt16LE(cursor) !== 1 ||
        wav.readUInt16LE(cursor + 2) !== 1 ||
        wav.readUInt16LE(cursor + 14) !== 16
      )
        throw new Error('Use uncompressed mono 16-bit PCM WAV.');
      rate = wav.readUInt32LE(cursor + 4);
    }
    if (name === 'data') pcm = wav.subarray(cursor, cursor + size);
    cursor += size + (size % 2);
  }
  if (!pcm?.length || pcm.length % 2 || ![44_100, 48_000].includes(rate))
    throw new Error('Use a nonempty 44.1 or 48 kHz recording.');
  const samples = Float32Array.from(
    { length: pcm.length / 2 },
    (_, i) => pcm.readInt16LE(2 * i) / 32768,
  );
  return { rate, samples };
}

function measure(midi, path) {
  const { rate, samples } = readRecording(path);
  const tuner = new TunerEngine();
  const referenceHz = 440 * 2 ** ((midi - 69) / 12);
  let onset;
  let active = 0;
  let correct = 0;
  let octaveErrors = 0;
  let otherErrors = 0;
  let steady = 0;
  const cents = [];
  for (let start = 0; start + 4096 <= samples.length; start += 2048) {
    const frame = samples.subarray(start, start + 4096);
    const rms = Math.sqrt(frame.reduce((sum, value) => sum + value * value, 0) / frame.length);
    const time = (start + 2048) / rate;
    const reading = tuner.processFrame(frame, rate);
    if (rms >= 0.01) {
      onset ??= time;
      active++;
      if (reading?.midi === midi) correct++;
      else if (reading && (reading.midi - midi) % 12 === 0) octaveErrors++;
      else if (reading) otherErrors++;
    }
    if (onset === undefined || time - onset < 0.2 || time - onset > 0.8) continue;
    steady++;
    if (reading) cents.push(1200 * Math.log2(reading.frequency / referenceHz));
  }
  cents.sort((a, b) => a - b);
  const mid = Math.floor(cents.length / 2);
  const median = cents.length ? (cents[(cents.length - 1) >> 1] + cents[mid]) / 2 : null;
  return {
    file: basename(path),
    midi,
    active,
    correct,
    octaveErrors,
    otherErrors,
    unvoiced: active - correct - octaveErrors - otherErrors,
    steady,
    steadyReadings: cents.length,
    medianCentsFromLabel: median === null ? null : Number(median.toFixed(1)),
  };
}

// Build direct transitions from recordings rather than synthesizing octave-shifted copies.
function sustainedExcerpt({ samples, rate }) {
  for (let start = 0; start + 4096 <= samples.length; start += 2048) {
    const frame = samples.subarray(start, start + 4096);
    const energy = frame.reduce((sum, value) => sum + value * value, 0) / frame.length;
    if (energy < 0.01 ** 2) continue;
    const from = start + 2048 + Math.round(rate * 0.25);
    const duration = Math.round(rate * 0.75);
    if (from + duration > samples.length) break;
    return samples.subarray(from, from + duration);
  }
  throw new Error('Recording does not contain the required 0.75 second excerpt.');
}

function measureTransition(from, to, secondGain) {
  const first = readRecording(from.path);
  const second = readRecording(to.path);
  if (first.rate !== second.rate)
    throw new Error('Both recordings must have the same sample rate.');
  const before = sustainedExcerpt(first);
  const after = sustainedExcerpt(second);
  const samples = new Float32Array(before.length + after.length);
  samples.set(before);
  for (let i = 0; i < after.length; i++) samples[before.length + i] = after[i] * secondGain;
  const tuner = new TunerEngine();
  let firstCorrectMs = null;
  let priorEstablished = false;
  let priorAtBoundary = false;
  let consecutiveCorrect = 0;
  let confirmedMs = null;
  for (let start = 0; start + 4096 <= samples.length; start += 2048) {
    const end = start + 4096;
    const reading = tuner.processFrame(samples.subarray(start, end), first.rate);
    if (end <= before.length) {
      priorAtBoundary = reading?.midi === from.midi;
      priorEstablished ||= priorAtBoundary;
      continue;
    }
    const ms = Math.round((1000 * (end - before.length)) / first.rate);
    consecutiveCorrect = reading?.midi === to.midi ? consecutiveCorrect + 1 : 0;
    if (consecutiveCorrect && firstCorrectMs === null) firstCorrectMs = ms;
    if (consecutiveCorrect >= 2 && confirmedMs === null) confirmedMs = ms;
  }
  return {
    from: basename(from.path),
    to: basename(to.path),
    secondGain,
    priorEstablished,
    priorAtBoundary,
    firstCorrectMs,
    confirmedMs,
  };
}

const args = argv.slice(2);
const transitions = args[0] === '--transitions';
const backgrounds = args[0] === '--backgrounds';
if (transitions || backgrounds) args.shift();
if (!args.length || args.length % (transitions ? 4 : 2) !== 0)
  throw new Error('Provide MIDI/path pairs, grouped by two for --transitions.');
const recordings = [];
for (let i = 0; i < args.length; i += 2) {
  const midi = Number(args[i]);
  if (!Number.isInteger(midi) || midi < 0 || midi > 127)
    throw new Error('MIDI note must be 0–127.');
  recordings.push({ midi, path: args[i + 1] });
}
const rows = [];
if (transitions) {
  for (let i = 0; i < recordings.length; i += 2) {
    const pair = recordings.slice(i, i + 2);
    for (const [from, to] of [pair, [...pair].reverse()]) {
      for (const gain of [1, 0.5]) rows.push(measureTransition(from, to, gain));
    }
  }
} else if (backgrounds) {
  for (const { midi, path } of recordings)
    rows.push(...measureBackgrounds(readRecording(path), midi, basename(path)));
  rows.push(measureBackgroundTone());
} else {
  for (const { midi, path } of recordings) rows.push(measure(midi, path));
}
stdout.write(JSON.stringify(rows, null, 2) + '\n');
