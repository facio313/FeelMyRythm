import { describe, expect, it, vi } from 'vitest';
import {
  PRACTICE_DEFAULTS_KEY,
  readPracticeDefaults,
  savePracticeDefaults,
} from './practiceDefaults';

describe('practice preferences', () => {
  it('reads old keys and replaces all four fields in one successful operation', () => {
    const legacy = new Map([
      ['fmr.countInMeasures', '2'],
      ['fmr.visualOffsetMs', '14.5'],
      ['fmr.volume', '0'],
      ['fmr.tapTempoMode', 'classic'],
    ]);
    const storage = {
      getItem: (key: string) => legacy.get(key) ?? null,
      setItem: vi.fn((key: string, value: string) => {
        legacy.set(key, value);
      }),
    };
    const before = readPracticeDefaults(storage);
    expect(before).toEqual({
      countInMeasures: 2,
      tapMode: 'classic',
      volume: 0,
      visualOffsetMs: 14.5,
    });
    const next = {
      countInMeasures: 1,
      tapMode: 'full-range',
      volume: 0.4,
      visualOffsetMs: -30.1,
    } as const;
    storage.setItem.mockImplementationOnce(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    expect(() => savePracticeDefaults(next, storage)).toThrow();
    expect(readPracticeDefaults(storage)).toEqual(before);
    savePracticeDefaults(next, storage);
    expect(storage.setItem).toHaveBeenCalledTimes(2);
    expect(storage.setItem).toHaveBeenLastCalledWith(PRACTICE_DEFAULTS_KEY, JSON.stringify(next));
    expect(readPracticeDefaults(storage)).toEqual(next);
  });
  it('keeps map count-in defaults and rejects invalid updates', () => {
    const base = readPracticeDefaults({ getItem: () => null });
    expect(base.countInMeasures).toBeNull();
    const storage = { setItem: vi.fn() };
    for (const invalid of [NaN, Infinity, -1, 1.1])
      expect(() => savePracticeDefaults({ ...base, volume: invalid }, storage)).toThrow();
    expect(storage.setItem).not.toHaveBeenCalled();
  });
});
