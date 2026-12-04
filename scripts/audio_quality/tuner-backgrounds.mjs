import { TunerEngine } from '../../packages/audio/dist/tuner.js';

const windowSize = 4096;
const hop = 2048;
const instrumentRms = 0.05;
const conditions = [
  ['clean', null],
  ['quiet-broadband', 30],
  ['band-noise', 12],
  ['band-noise', 0],
  ['hum-50', 12],
  ['hum-50', 0],
  ['hum-60', 12],
  ['hum-60', 0],
];

function rms(values) {
  return Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length);
}

function quantile(values, q) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const pos = q * (ordered.length - 1);
  const value =
    ordered[Math.floor(pos)] + (pos % 1) * (ordered[Math.ceil(pos)] - ordered[Math.floor(pos)]);
  return Number(value.toFixed(2));
}

function excerpt(samples, rate) {
  const block = Math.round(rate * 0.02);
  for (let offset = 0; offset + block <= samples.length; offset += block) {
    if (rms(samples.subarray(offset, offset + block)) < 0.01) continue;
    const start = Math.max(0, offset - block);
    const length = Math.round(rate * 0.85);
    if (start + length > samples.length)
      throw new Error('Recording too short for the fixed excerpt.');
    const note = samples.slice(start, start + length);
    const fade = Math.round(rate * 0.01);
    for (let i = 0; i < fade; i++) {
      note[note.length - fade + i] *= (1 + Math.cos((Math.PI * i) / (fade - 1))) / 2;
    }
    const originalRms = rms(note);
    return { note: note.map((value) => (value * instrumentRms) / originalRms), originalRms, start };
  }
  throw new Error('No 20 ms block reached the clean onset threshold.');
}

function background(kind, length, rate) {
  const samples = new Float32Array(length);
  if (kind === 'clean') return samples;
  if (kind.startsWith('hum-')) {
    const hz = Number(kind.slice(4));
    return samples.map((_, index) => {
      const phase = (2 * Math.PI * hz * index) / rate;
      return Math.sin(phase) + 0.35 * Math.sin(2 * phase) + 0.15 * Math.sin(3 * phase);
    });
  }
  const broad = kind === 'quiet-broadband';
  const hp = 1 - Math.exp((-2 * Math.PI * (broad ? 40 : 200)) / rate);
  const lp = 1 - Math.exp((-2 * Math.PI * (broad ? 8000 : 2000)) / rate);
  let seed = 0x4752414b,
    low = 0,
    band = 0;
  return samples.map(() => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    const white = (seed >>> 0) / 2 ** 31 - 1;
    low += hp * (white - low);
    band += lp * (white - low - band);
    return band;
  });
}

function readings(signal, rate) {
  const tuner = new TunerEngine();
  const result = [];
  for (let start = 0; start + windowSize <= signal.length; start += hop) {
    const end = start + windowSize;
    result.push({ start, end, pitch: tuner.processFrame(signal.subarray(start, end), rate) });
  }
  return result;
}

function isInTune(pitch, midi) {
  return pitch !== null && Math.abs(pitch.cents + (pitch.midi - midi) * 100) <= 3;
}

export function measureBackgrounds({ samples, rate }, midi, file) {
  const { note, originalRms, start: sourceStart } = excerpt(samples, rate);
  const begin = rate,
    stop = begin + note.length;
  const clean = new Float32Array(stop + rate);
  clean.set(note, begin);
  const control = readings(clean, rate);
  return conditions.map(([kind, snrDb]) => {
    const noise = background(kind, clean.length, rate);
    const gain =
      snrDb === null ? 0 : rms(note) / (rms(noise.subarray(begin, stop)) * 10 ** (snrDb / 20));
    const mixture = clean.map((value, i) => value + gain * noise[i]);
    if (mixture.some((value) => Math.abs(value) >= 1)) throw new Error('Mixed signal clips.');
    const noiseRms = rms(mixture.subarray(begin, stop).map((value, i) => value - note[i]));
    const measuredSnrDb = snrDb === null ? null : 20 * Math.log10(rms(note) / noiseRms);
    if (measuredSnrDb !== null && Math.abs(measuredSnrDb - snrDb) > 0.01)
      throw new Error('SNR mismatch.');

    const frames = snrDb === null ? control : readings(mixture, rate);
    const active = frames.filter(({ start, end }) => start >= begin && end <= stop);
    const counts = { correct: 0, wrongOctave: 0, wrongName: 0, held: 0 };
    const cents = [],
      pairedError = [];
    for (const { start, pitch } of active) {
      if (!pitch) {
        counts.held++;
        continue;
      }
      if (pitch.midi !== midi) {
        if ((pitch.midi - midi) % 12 === 0) counts.wrongOctave++;
        else counts.wrongName++;
        continue;
      }
      counts.correct++;
      cents.push(pitch.cents);
      const baseline = control[start / hop].pitch;
      if (baseline?.midi === midi)
        pairedError.push(Math.abs(1200 * Math.log2(pitch.frequency / baseline.frequency)));
    }
    const fromStart = frames.filter(({ end }) => end > begin && end <= stop);
    const firstMs = (frame) => (frame ? Math.round((1000 * (frame.end - begin)) / rate) : null);
    const pre = frames.filter(({ end }) => end <= begin);
    const post = frames.filter(({ start }) => start >= stop);
    const last = frames.findLast(({ end, pitch }) => end > stop && pitch);
    const tailNotes = [
      ...new Set(post.flatMap(({ pitch }) => (pitch ? [pitch.name + pitch.octave] : []))),
    ];
    return {
      file,
      midi,
      kind,
      snrDb,
      measuredSnrDb,
      originalRms,
      sourceStart,
      ...counts,
      nominalMedianCents: quantile(cents, 0.5),
      pairedCount: pairedError.length,
      cleanDifferenceP90Cents: quantile(pairedError, 0.9),
      firstDisplayMs: firstMs(fromStart.find((f) => f.pitch)),
      firstCorrectMs: firstMs(fromStart.find((f) => f.pitch?.midi === midi)),
      preFrames: pre.length,
      preDisplayed: pre.filter((f) => f.pitch).length,
      postFrames: post.length,
      postDisplayed: post.filter((f) => f.pitch).length,
      postFixedInTune: post.filter((f) => isInTune(f.pitch, midi)).length,
      tailNotes,
      lastPostDisplayMs: last ? Math.round((1000 * (last.end - stop)) / rate) : null,
    };
  });
}

export function measureBackgroundTone() {
  const rate = 44_100;
  const samples = Float32Array.from(
    { length: rate },
    (_, i) => Math.SQRT2 * 0.02 * Math.sin((2 * Math.PI * 110 * i) / rate),
  );
  const frames = readings(samples, rate);
  return {
    kind: 'no-player-fixed-A2',
    totalFrames: frames.length,
    inTuneFrames: frames.filter(({ pitch }) => isInTune(pitch, 45)).length,
  };
}
