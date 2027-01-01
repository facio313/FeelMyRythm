import { afterEach, describe, expect, it, vi } from 'vitest';
import { localDb } from './localDb';
import {
  cacheScoreAnnotations,
  invalidateScoreAccess,
  readScoreAnnotations,
  scoreAccessRevoked,
} from './scoreAnnotationCache';
import type { VersionedAnnotation } from './scoreApi';

const scope = { userId: 'viewer' };
const note: VersionedAnnotation = {
  id: 'note',
  scoreId: 'cello',
  scope: 'project',
  kind: 'text',
  page: 1,
  measureNumber: 1,
  payload: { text: 'piano' },
  revision: 1,
  updatedAt: '2026-09-11',
};

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('score annotation snapshots', () => {
  it('reads notes across parts without their originals and isolates accounts and works', async () => {
    await cacheScoreAnnotations('duet', scope, [note], true);
    expect(await localDb.listCachedScoreIds('duet', scope)).toEqual([]);
    expect(await readScoreAnnotations('duet', scope)).toEqual([note]);
    expect(await readScoreAnnotations('other', scope)).toBeUndefined();
    expect(await readScoreAnnotations('duet', { userId: 'other' })).toBeUndefined();
    await invalidateScoreAccess('duet', scope);
    expect(scoreAccessRevoked('duet', scope)).toBe(true);
    expect(await readScoreAnnotations('duet', scope)).toBeUndefined();
    expect(await localDb.listAnnotations(note.scoreId, scope)).toEqual([]);
  });

  it('keeps withdrawn copies unavailable after two write failures and a restart', async () => {
    await cacheScoreAnnotations('work', scope, [note], true);
    const replace = vi
      .spyOn(localDb, 'replaceAnnotations')
      .mockRejectedValue(new Error('disk full'));
    await expect(cacheScoreAnnotations('work', scope, [])).rejects.toThrow('disk full');
    expect(replace).toHaveBeenCalledTimes(2);
    replace.mockRestore();
    vi.resetModules();
    const reloaded = await import('./scoreAnnotationCache');
    expect(await reloaded.readScoreAnnotations('work', scope)).toBeUndefined();
    await reloaded.cacheScoreAnnotations('work', scope, [], true);
    expect(await reloaded.readScoreAnnotations('work', scope)).toEqual([]);
    expect(await reloaded.readScoreAnnotationSnapshot('work', scope)).toEqual({
      notes: [],
      savedAt: expect.any(String),
    });
    expect(await localDb.listAnnotations(note.scoreId, scope)).toEqual([]);
  });

  it('does not publish an older in-flight snapshot after a newer delete', async () => {
    let resume: () => void = () => undefined;
    const write = localDb.replaceAnnotations.bind(localDb);
    const delay = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const replace = vi
      .spyOn(localDb, 'replaceAnnotations')
      .mockImplementationOnce(async (...args) => {
        await delay;
        await write(...args);
      });
    const first = cacheScoreAnnotations('delayed', scope, [note], true);
    await vi.waitFor(() => expect(replace).toHaveBeenCalled());
    const second = cacheScoreAnnotations('delayed', scope, []);
    expect(await readScoreAnnotations('delayed', scope)).toBeUndefined();
    resume();
    await Promise.all([first, second]);
    expect(await readScoreAnnotations('delayed', scope)).toEqual([]);
    expect(await localDb.listAnnotations(note.scoreId, scope)).toEqual([]);
  });

  it.each(['delayed write', 'retry'])(
    'does not restore a revoked mark during another tab’s %s',
    async (mode) => {
      const remaining: VersionedAnnotation = { ...note, id: 'visible' };
      const marks = [note, remaining];
      const song = 'duet-' + mode;
      await cacheScoreAnnotations(song, scope, marks, true);
      vi.resetModules();
      const other = await import('./scoreAnnotationCache');
      expect(await other.readScoreAnnotations(song, scope)).toHaveLength(2);
      let resume: () => void = () => undefined;
      const delay = new Promise<void>((resolve) => {
        resume = resolve;
      });
      const write = localDb.replaceAnnotations.bind(localDb);
      const replace = vi
        .spyOn(localDb, 'replaceAnnotations')
        .mockImplementationOnce(async (...args) => {
          await delay;
          if (mode === 'retry') throw new Error('storage busy');
          await write(...args);
        });
      const earlier = cacheScoreAnnotations(song, scope, marks, true);
      await vi.waitFor(() => expect(replace).toHaveBeenCalled());
      try {
        await other.cacheScoreAnnotations(song, scope, [remaining]);
        expect(await other.readScoreAnnotations(song, scope)).toEqual([remaining]);
      } finally {
        resume();
        await earlier;
      }
      vi.resetModules();
      const afterRestart = await import('./scoreAnnotationCache');
      expect(await afterRestart.readScoreAnnotations(song, scope)).toEqual([remaining]);
      expect(await localDb.listAnnotations(note.scoreId, scope)).toEqual([remaining]);
    },
  );

  it('rejects a copy whose rows differ from its index generation, then accepts a new sync', async () => {
    const song = 'trio';
    const remaining: VersionedAnnotation = { ...note, id: 'visible' };
    await cacheScoreAnnotations(song, scope, [note, remaining], true);
    await cacheScoreAnnotations(song, scope, [remaining]);
    // Another tab still has the old in-memory index, as can happen across processes.
    await localDb.replaceAnnotations(note.scoreId, [note, remaining], scope, {
      generation: 'old',
      isCurrent: () => true,
    });
    await expect(readScoreAnnotations(song, scope)).rejects.toThrow('목록과 사본');
    await cacheScoreAnnotations(song, scope, [remaining], true);
    expect(await readScoreAnnotations(song, scope)).toEqual([remaining]);
  });
});
