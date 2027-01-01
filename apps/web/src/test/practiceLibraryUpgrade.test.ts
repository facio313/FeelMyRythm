import { act, renderHook, waitFor } from '@testing-library/react';
import { useAsync } from '../lib/useAsync';
import { DatabaseUpgradeBlocked } from '../lib/databaseUpgrade';
import { Blob as NodeBlob } from 'node:buffer';
import { deleteDB, openDB } from 'idb';
import { expect, it, vi } from 'vitest';
import { localDb, type LocalScore } from '../lib/localDb';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';

it.each([3, 4])(
  'upgrades a v%i library held by an older tab and preserves private scores, scoped caches and practice snapshots',
  async (version) => {
    await deleteDB('feelmyrythm');
    const old = await openDB('feelmyrythm', version, {
      upgrade(db) {
        db.createObjectStore('scores', { keyPath: 'id' }).createIndex(
          'repertoireItemId',
          'repertoireItemId',
        );
        db.createObjectStore('remoteScores', { keyPath: ['cacheOwnerId', 'id'] }).createIndex(
          'ownerRepertoire',
          ['cacheOwnerId', 'repertoireItemId'],
        );
        if (version === 4) {
          db.createObjectStore('practiceVersionSummaries', { keyPath: 'id' }).createIndex(
            'scoreId',
            'scoreId',
          );
          db.createObjectStore('practiceVersions', { keyPath: 'id' });
        }
        db.createObjectStore('annotations', { keyPath: 'id' }).createIndex('scoreId', 'scoreId');
        db.createObjectStore('measureMaps', { keyPath: 'scoreId' });
      },
    });
    const score: LocalScore = {
      id: 'local-quartet',
      repertoireItemId: 'local',
      name: 'Quartet.pdf',
      kind: 'full',
      mimeType: 'application/pdf',
      blob: new Blob(['quartet']),
      updatedAt: '2026-11-01',
    };
    await old.put('scores', score);
    const fileBytes = new Uint8Array([1, 2, 3]).buffer;
    await old.put('scores', {
      ...score,
      id: 'a-first',
      instrument: '',
      name: 'Quartet.pdf',
      blob: { fileBytes, type: 'application/pdf' },
      accompaniment: { name: 'duet.xml', xml: { fileBytes, type: 'application/xml' } },
    });
    await old.put('remoteScores', {
      ...score,
      id: 'group-quartet',
      cacheOwnerId: 'musician-a',
      repertoireItemId: 'group-piece',
    });
    const originals = [score.id, 'a-first'].map((scoreId, i) => ({
      id: 'previous-' + i,
      scoreId,
      name: 'Old ' + i,
      group: 'Group',
      tags: ['1, 2악장'],
      createdAt: '2026-10-0' + (i + 1),
    }));
    if (version === 4) {
      // Seed both stores before upgrading. Older Firefox/Chromium stored Blobs, while
      // WebKit private browsing used the ArrayBuffer-backed representation.
      for (const [i, summary] of originals.entries()) {
        await old.put('practiceVersionSummaries', summary);
        await old.put('practiceVersions', {
          ...summary,
          tempoMap: createDefaultTempoMap(),
          startMeasure: 2 + i,
          practiceSpeedPercent: 65 + i,
          selectedPartIds: ['P1'],
          withCountIn: false,
          accompaniment: {
            name: 'duet.xml',
            xml:
              i === 0
                ? new NodeBlob([new Uint8Array([3, 2, 1])], { type: 'application/xml' })
                : { fileBytes, type: 'application/xml' },
          },
        });
      }
    }
    try {
      await expect(localDb.listPracticeVersions()).rejects.toThrow('다른 탭');
    } finally {
      old.close();
    }
    // One retry immediately after the old tab closes must wait for the same migration.
    await expect(localDb.listPracticeVersions()).resolves.toEqual(
      version === 4 ? [...originals].reverse() : [],
    );
    if (version === 4) {
      const put = Reflect.get(IDBObjectStore.prototype, 'put');
      let full = false;
      const guard = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
        this: IDBObjectStore,
        value: unknown,
        key?: IDBValidKey,
      ) {
        if (this.name === 'practiceVersions')
          throw new DOMException('Error preparing Blob/File data', 'UnknownError');
        if (full && this.name === 'practiceVersionSummaries')
          throw new DOMException('Out of space', 'QuotaExceededError');
        return put.call(this, value, key);
      });
      try {
        for (const [i, summary] of originals.entries()) {
          const edited = { name: 'Updated ' + i, tags: ['1, 2악장', 'solo'], group: summary.group };
          await localDb.organizePracticeVersion(summary.id, edited, summary);
          const restored = await localDb.getPracticeVersion(summary.id);
          expect(restored).toMatchObject({
            ...summary,
            ...edited,
            startMeasure: 2 + i,
            practiceSpeedPercent: 65 + i,
            selectedPartIds: ['P1'],
            withCountIn: false,
            concertAHz: 440,
          });
          expect(restored?.accompaniment?.xml.size).toBe(3);
          expect(restored?.accompaniment?.xml.type).toBe('application/xml');
          const bytes = new Uint8Array(await restored!.accompaniment!.xml.arrayBuffer());
          expect([...bytes]).toEqual(i === 0 ? [3, 2, 1] : [1, 2, 3]);
        }
        expect(guard).toHaveBeenCalledTimes(2);
        full = true;
        const before = (await localDb.listPracticeVersions())[0]!;
        await expect(
          localDb.organizePracticeVersion(before.id, { ...before, name: 'Incomplete' }, before),
        ).rejects.toMatchObject({ name: 'QuotaExceededError' });
        expect((await localDb.listPracticeVersions())[0]).toEqual(before);
        expect(await localDb.getPracticeVersion(before.id)).toMatchObject(before);
      } finally {
        guard.mockRestore();
      }
      const first = originals[0]!;
      const second = originals[1]!;
      const labels = { ...first, name: 'Updated 0', tags: ['1, 2악장', 'solo'] };
      // Independent edits are merged in one transaction. Overlapping names
      // return a choice, never a silent last writer.
      await localDb.organizePracticeVersion(first.id, { ...labels, name: 'First writer' }, labels);
      await localDb.organizePracticeVersion(first.id, { ...labels, tags: ['other'] }, labels);
      const latest = { name: 'First writer', tags: ['other'], group: first.group };
      expect(await localDb.getPracticeVersion(first.id)).toMatchObject(latest);
      await expect(
        localDb.organizePracticeVersion(first.id, { ...labels, name: 'Conflict' }, labels),
      ).rejects.toMatchObject({
        conflicts: ['name'],
        latest: expect.objectContaining(latest),
        merged: { ...latest, name: 'Conflict' },
      });
      const cancelled = new AbortController();
      cancelled.abort();
      await expect(
        localDb.organizePracticeVersion(first.id, labels, latest, cancelled.signal),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(await localDb.listPracticeVersions()).toEqual(
        expect.arrayContaining([expect.objectContaining(latest)]),
      );
      await localDb.deletePracticeVersion(first.id);
      expect(await localDb.getPracticeVersion(first.id)).toBeUndefined();
      expect((await localDb.listPracticeVersions()).map((v) => v.id)).toEqual([second.id]);
      const retained = await localDb.getPracticeVersion(second.id);
      expect(retained).toMatchObject({
        scoreId: second.scoreId,
        name: 'Updated 1',
        tags: ['1, 2악장', 'solo'],
        startMeasure: 3,
        practiceSpeedPercent: 66,
      });
      expect(retained?.accompaniment?.xml.size).toBe(3);
      const bytes = new Uint8Array(await retained!.accompaniment!.xml.arrayBuffer());
      expect([...bytes]).toEqual([1, 2, 3]);
      await localDb.deletePracticeVersion(second.id);
    }
    const [first, second] = await localDb.listScoreSummaries();
    expect(first).toEqual({
      id: 'a-first',
      repertoireItemId: 'local',
      kind: 'full',
      name: 'Quartet.pdf',
      instrument: '',
      mimeType: 'application/pdf',
      updatedAt: '2026-11-01',
    });
    expect(second).toEqual({
      id: score.id,
      repertoireItemId: 'local',
      kind: 'full',
      name: 'Quartet.pdf',
      mimeType: 'application/pdf',
      updatedAt: '2026-11-01',
    });
    const restored = await localDb.getScore('a-first');
    expect(restored?.blob.size).toBe(3);
    expect(restored?.accompaniment?.xml.size).toBe(3);
    expect(await localDb.listScoreSummaries('group-piece', { userId: 'musician-a' })).toMatchObject(
      [{ id: 'group-quartet' }],
    );
    expect(await localDb.listScoreSummaries('group-piece', { userId: 'musician-b' })).toEqual([]);
    expect(await localDb.getScore(score.id)).toMatchObject({ name: score.name });
    expect(await localDb.getScore('group-quartet', { userId: 'musician-a' })).toMatchObject({
      name: score.name,
    });
    expect(await localDb.getScore('group-quartet', { userId: 'musician-b' })).toBeUndefined();
    const snapshot = {
      id: 'quartet-version',
      scoreId: score.id,
      name: 'Original',
      group: '',
      tags: [],
      createdAt: '2026-11-02',
      tempoMap: createDefaultTempoMap(),
      selectedPartIds: ['P2'],
      startMeasure: 1,
      withCountIn: false,
    };
    await localDb.createPracticeVersion(snapshot);
    const raw = await openDB('feelmyrythm');
    try {
      // Existing versions on disk predate the tuning field.
      await raw.put('practiceVersions', snapshot);
    } finally {
      raw.close();
    }
    await expect(
      localDb.createPracticeVersion({ ...snapshot, id: 'invalid-tuning', concertAHz: 441 }),
    ).rejects.toThrow('반주 기준음');
    const labels = { name: 'First rehearsal', group: 'Quartet', tags: ['slow'] };
    await localDb.organizePracticeVersion(snapshot.id, labels);
    expect(await localDb.getPracticeVersion(snapshot.id)).toEqual({
      ...snapshot,
      ...labels,
      concertAHz: 440,
    });
    expect(await localDb.listPracticeVersions()).toMatchObject([{ id: snapshot.id, ...labels }]);
    await localDb.deleteScore(score.id);
    expect(await localDb.listPracticeVersions()).toEqual([]);
    expect(await localDb.getPracticeVersion(snapshot.id)).toBeUndefined();
  },
);

it('automatically resumes only the blocked list that still owns the request', async () => {
  let release!: () => void;
  const resumed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const loader = vi.fn<(value: string) => Promise<string>>();
  loader
    .mockRejectedValueOnce(new DatabaseUpgradeBlocked(resumed))
    .mockRejectedValueOnce(new DatabaseUpgradeBlocked(resumed))
    .mockImplementation((value) => Promise.resolve(value));
  const mount = () =>
    renderHook(({ id }) => useAsync(() => loader(id), [id]), { initialProps: { id: 'held' } });
  const first = mount();
  const second = mount();
  await waitFor(() => expect(first.result.current.error).toBeInstanceOf(DatabaseUpgradeBlocked));
  await waitFor(() => expect(second.result.current.error).toBeInstanceOf(DatabaseUpgradeBlocked));
  second.rerender({ id: 'selected' });
  await waitFor(() => expect(second.result.current.data).toBe('selected'));
  await act(async () => release());
  await waitFor(() => expect(first.result.current.data).toBe('held'));
  expect(loader.mock.calls).toEqual([['held'], ['held'], ['selected'], ['held']]);
  first.unmount();
  second.unmount();
});
