export interface PracticeDefaults {
  countInMeasures: 1 | 2 | null;
  tapMode: 'classic' | 'full-range';
  volume: number;
  visualOffsetMs: number;
  /** Older installations already vibrated on main beats. */
  beatHaptics?: boolean;
}

export const PRACTICE_DEFAULTS_KEY = 'fmr.practiceDefaults.v1';

function numberSetting(raw: unknown, min: number, max: number, fallback: number): number {
  const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value
    : fallback;
}

function normalize(values: Record<string, unknown>): PracticeDefaults {
  const beats = numberSetting(values.countInMeasures, 1, 2, 0);
  return {
    countInMeasures: beats === 1 || beats === 2 ? beats : null,
    tapMode: values.tapMode === 'classic' ? 'classic' : 'full-range',
    volume: numberSetting(values.volume, 0, 1, 0.75),
    visualOffsetMs: numberSetting(values.visualOffsetMs, -100, 100, 0),
    ...(typeof values.beatHaptics === 'boolean' ? { beatHaptics: values.beatHaptics } : {}),
  };
}

export function readPracticeDefaults(storage?: Pick<Storage, 'getItem'>): PracticeDefaults {
  try {
    const source = storage ?? window.localStorage;
    const raw = source.getItem(PRACTICE_DEFAULTS_KEY);
    if (raw) {
      try {
        const saved: unknown = JSON.parse(raw);
        if (saved && !Array.isArray(saved) && typeof saved === 'object') {
          return normalize(saved as Record<string, unknown>);
        }
      } catch {
        // Keep the last readable legacy values when the envelope is damaged.
      }
    }
    return normalize({
      countInMeasures: source.getItem('fmr.countInMeasures'),
      tapMode: source.getItem('fmr.tapTempoMode'),
      volume: source.getItem('fmr.volume'),
      visualOffsetMs: source.getItem('fmr.visualOffsetMs'),
    });
  } catch {
    return normalize({});
  }
}

// An individual setItem is atomic. Leave legacy keys untouched for a failed
// migration and always prefer the complete envelope once it is present.
export function savePracticeDefaults(value: PracticeDefaults, storage?: Pick<Storage, 'setItem'>) {
  const valid = normalize({ ...value });
  if (
    valid.volume !== value.volume ||
    valid.countInMeasures !== value.countInMeasures ||
    valid.visualOffsetMs !== value.visualOffsetMs ||
    valid.tapMode !== value.tapMode
  ) {
    throw new RangeError('Invalid practice defaults');
  }
  (storage ?? window.localStorage).setItem(PRACTICE_DEFAULTS_KEY, JSON.stringify(valid));
}
