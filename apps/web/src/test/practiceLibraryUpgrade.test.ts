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
    try {
      await expect(localDb.listPracticeVersions()).rejects.toThrow('다른 탭');
    } finally {
      old.close();
    }
    await vi.waitFor(async () => expect(await localDb.listPracticeVersions()).toEqual([]));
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
