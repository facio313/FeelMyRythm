import { openDB } from 'idb';
import { expect, it, vi } from 'vitest';
import { localDb, type LocalScore } from '../lib/localDb';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';

it('recovers an upgrade held by an older tab and preserves private scores, scoped caches and practice snapshots', async () => {
  const old = await openDB('feelmyrythm', 3, {
    upgrade(db) {
      db.createObjectStore('scores', { keyPath: 'id' }).createIndex(
        'repertoireItemId',
        'repertoireItemId',
      );
      db.createObjectStore('remoteScores', { keyPath: ['cacheOwnerId', 'id'] }).createIndex(
        'ownerRepertoire',
        ['cacheOwnerId', 'repertoireItemId'],
      );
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
  expect(await localDb.getScore(score.id)).toMatchObject({ name: score.name });
  expect(await localDb.getScore('group-quartet', { userId: 'musician-a' })).toMatchObject({
    name: score.name,
  });
  expect(await localDb.getScore('group-quartet', { userId: 'musician-b' })).toBeUndefined();
  const version = {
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
  await localDb.createPracticeVersion(version);
  const labels = { name: 'First rehearsal', group: 'Quartet', tags: ['slow'] };
  await localDb.organizePracticeVersion(version.id, labels);
  expect(await localDb.getPracticeVersion(version.id)).toEqual({ ...version, ...labels });
  expect(await localDb.listPracticeVersions()).toMatchObject([{ id: version.id, ...labels }]);
  await localDb.deleteScore(score.id);
  expect(await localDb.listPracticeVersions()).toEqual([]);
  expect(await localDb.getPracticeVersion(version.id)).toBeUndefined();
});
