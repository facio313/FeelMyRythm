import { TUNER_A4_PRESETS, type ConcertAPreset } from '@feelmyrythm/audio';

export const tunerA4StorageKey = 'fmr.tuner.a4';

export function readTunerA4(): ConcertAPreset {
  try {
    const stored = Number(localStorage.getItem(tunerA4StorageKey));
    return TUNER_A4_PRESETS.find((preset) => preset === stored) ?? 440;
  } catch {
    return 440;
  }
}
