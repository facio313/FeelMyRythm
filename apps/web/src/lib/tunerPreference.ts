import { TUNER_A4_PRESETS, type ConcertAPreset } from '@feelmyrythm/audio';

export const tunerA4StorageKey = 'fmr.tuner.a4';

// A missing or obsolete preference uses concert A. A blocked read also needs a visible warning.
export function readTunerA4Preference(): ConcertAPreset | null {
  try {
    const stored = Number(localStorage.getItem(tunerA4StorageKey));
    return TUNER_A4_PRESETS.find((preset) => preset === stored) ?? 440;
  } catch {
    return null;
  }
}

export function readTunerA4(): ConcertAPreset {
  return readTunerA4Preference() ?? 440;
}
