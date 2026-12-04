type DrumFamily = 'kick' | 'stick' | 'snare' | 'tom' | 'metal' | 'bell';

// GM kit keys select a timbre. These frequencies and decay lengths describe our synthetic kit.
const voices = new Map<number, readonly [DrumFamily, number, number]>([
  [35, ['kick', 48, 0.3]],
  [36, ['kick', 58, 0.22]],
  [37, ['stick', 750, 0.065]],
  [38, ['snare', 178, 0.2]],
  [40, ['snare', 215, 0.16]],
  [41, ['tom', 78, 0.34]],
  [43, ['tom', 94, 0.32]],
  [45, ['tom', 115, 0.29]],
  [47, ['tom', 137, 0.27]],
  [48, ['tom', 162, 0.25]],
  [50, ['tom', 194, 0.23]],
  [42, ['metal', 3400, 0.08]],
  [44, ['metal', 2900, 0.11]],
  [46, ['metal', 3100, 0.34]],
  [49, ['metal', 2050, 0.64]],
  [51, ['metal', 2600, 0.54]],
  [52, ['metal', 1580, 0.52]],
  [53, ['bell', 1100, 0.36]],
  [55, ['metal', 3480, 0.31]],
  [56, ['bell', 550, 0.25]],
  [57, ['metal', 1860, 0.59]],
  [59, ['metal', 2320, 0.56]],
]);

export function isSupportedPercussionKey(midi: number): boolean {
  return voices.has(midi);
}

/** Deterministic, mono, single-hit PCM. Web Audio resamples it to the output device's rate. */
export function createPercussionBuffer(context: BaseAudioContext, midi: number): AudioBuffer {
  const voice = voices.get(midi);
  if (!voice) throw new RangeError('Unsupported percussion key.');
  const [family, frequency, seconds] = voice;
  const rate = 24_000;
  const buffer = context.createBuffer(1, Math.ceil(seconds * rate), rate);
  const data = buffer.getChannelData(0);
  let seed = 0x4d504300 + midi;
  let previousNoise = 0;
  let phase = 0;
  for (let i = 0; i < data.length; i++) {
    const t = i / rate;
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    const noise = (seed >>> 0) / 2 ** 31 - 1;
    const bright = (noise - previousNoise) / 2;
    previousNoise = noise;
    const sweep =
      family === 'kick'
        ? 2.4 * Math.exp(-t / 0.025)
        : family === 'tom'
          ? 0.42 * Math.exp(-t / 0.05)
          : 0;
    phase += (2 * Math.PI * frequency * (1 + sweep)) / rate;
    const tone = Math.sin(phase);
    let sample: number;
    switch (family) {
      case 'kick':
        sample = 0.9 * tone + 0.1 * bright * Math.exp(-t / 0.005);
        break;
      case 'tom':
        sample = 0.79 * tone + 0.21 * Math.sin(1.54 * phase);
        break;
      case 'stick':
        sample = 0.52 * tone + 0.35 * Math.sin(1.73 * phase) + 0.13 * bright;
        break;
      case 'snare':
        sample = 0.35 * tone + 0.65 * noise;
        break;
      case 'metal':
        sample = 0.72 * bright + 0.16 * tone + 0.12 * Math.sin(1.69 * phase);
        break;
      case 'bell':
        sample = 0.62 * tone + 0.38 * Math.sin(1.47 * phase);
        break;
    }
    const attack = Math.min(1, t / 0.001);
    const end = Math.min(1, (data.length - 1 - i) / (rate * 0.004));
    data[i] = sample * attack * Math.exp((-5 * t) / seconds) * end;
  }
  return buffer;
}
