export const TUNER_A4_PRESETS = [415, 430, 440, 442, 443] as const;
export type ConcertAPreset = (typeof TUNER_A4_PRESETS)[number];

/** Older score versions and scores without a specified reference use A4 = 440 Hz. */
export function requireConcertAHz(value: unknown = 440): ConcertAPreset {
  const preset = TUNER_A4_PRESETS.find((hz) => hz === value);
  if (preset === undefined)
    throw new RangeError('지원하는 반주 기준음은 415, 430, 440, 442, 443 Hz입니다.');
  return preset;
}
