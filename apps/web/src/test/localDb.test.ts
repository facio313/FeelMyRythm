import type { TempoMap } from '@feelmyrythm/core';
import { deleteDB, openDB, type DBSchema } from 'idb';
import { describe, expect, it, vi } from 'vitest';
import {
  localDb,
  listDownloads,
  clearDownloads,
  storageEstimate,
  type CachedPracticeLog,
  type DeviceCalibration,
  type LocalAnnotation,
  type LocalMeasureMap,
  type LocalScore,
} from '../lib/localDb';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';

interface LegacyFmrDb extends DBSchema {
  tempoMaps: {
    key: string;
    value: TempoMap & { updatedAt?: string };
    indexes: { repertoireItemId: string };
  };
  scores: {
    key: string;
    value: LocalScore;
    indexes: { repertoireItemId: string };
  };
  measureMaps: { key: string; value: LocalMeasureMap };
  annotations: {
    key: string;
    value: LocalAnnotation;
    indexes: { scoreId: string };
  };
  practiceLogs: {
    key: string;
    value: { repertoireItemId: string; logs: CachedPracticeLog[]; updatedAt: string };
  };
  calibrations: {
    key: string;
    value: DeviceCalibration;
    indexes: { deviceFingerprint: string };
  };
}

const DB_NAME = 'feelmyrythm';
const USER_A = { userId: 'cache-user-a' } as const;
const USER_B = { userId: 'cache-user-b' } as const;

function openLegacyDatabase() {
  return openDB<LegacyFmrDb>(DB_NAME, 2, {
    upgrade(db) {
      const tempoMaps = db.createObjectStore('tempoMaps', { keyPath: 'id' });
      tempoMaps.createIndex('repertoireItemId', 'repertoireItemId');
      const scores = db.createObjectStore('scores', { keyPath: 'id' });
      scores.createIndex('repertoireItemId', 'repertoireItemId');
      db.createObjectStore('measureMaps', { keyPath: 'scoreId' });
      const annotations = db.createObjectStore('annotations', { keyPath: 'id' });
      annotations.createIndex('scoreId', 'scoreId');
      const calibrations = db.createObjectStore('calibrations', { keyPath: 'id' });
      calibrations.createIndex('deviceFingerprint', 'deviceFingerprint');
      db.createObjectStore('practiceLogs', { keyPath: 'repertoireItemId' });
    },
  });
}

describe('offline storage', () => {
  it('recovers a mixed v2 database in place, isolating only positively identified local damage', async () => {
    await deleteDB(DB_NAME);
    const legacy = await openLegacyDatabase();
    await legacy.put('scores', { id: 'broken-cache-row' } as unknown as LocalScore);
    await legacy.put('scores', {
      id: 'broken-private',
      repertoireItemId: 'local',
      name: 'violin.pdf',
    } as LocalScore);
    await legacy.put('tempoMaps', { id: 'broken-unknown' } as unknown as TempoMap);
    const localMap = createDefaultTempoMap();
    const remoteMap = {
      ...createDefaultTempoMap('legacy-remote-repertoire'),
      id: 'legacy-remote-map',
    };
    const localScore: LocalScore = {
      id: 'legacy-local-score',
      repertoireItemId: 'local',
      name: 'local.pdf',
      kind: 'full',
      mimeType: 'application/pdf',
      blob: new Blob(['local']),
      updatedAt: new Date().toISOString(),
    };
    const remoteScore: LocalScore = {
      ...localScore,
      id: 'legacy-remote-score',
      repertoireItemId: 'legacy-remote-repertoire',
      name: 'remote.pdf',
      blob: new Blob(['remote']),
    };
    const localMeasureMap: LocalMeasureMap = {
      scoreId: localScore.id,
      measureNumberOffset: 0,
      regions: [],
      updatedAt: new Date().toISOString(),
    };
    const remoteMeasureMap = { ...localMeasureMap, scoreId: remoteScore.id };
    const localAnnotation: LocalAnnotation = {
      id: 'legacy-local-annotation',
      scoreId: localScore.id,
      scope: 'private',
      kind: 'text',
      page: 1,
      payload: { text: 'local' },
      updatedAt: new Date().toISOString(),
    };
    const remoteAnnotation: LocalAnnotation = {
      ...localAnnotation,
      id: 'legacy-remote-annotation',
      scoreId: remoteScore.id,
      payload: { text: 'remote' },
    };
    await Promise.all([
      legacy.put('tempoMaps', localMap),
      legacy.put('tempoMaps', remoteMap),
      legacy.put('scores', localScore),
      legacy.put('scores', remoteScore),
      legacy.put('measureMaps', localMeasureMap),
      legacy.put('measureMaps', remoteMeasureMap),
      legacy.put('annotations', localAnnotation),
      legacy.put('annotations', remoteAnnotation),
      legacy.put('practiceLogs', {
        repertoireItemId: remoteScore.repertoireItemId,
        logs: [],
        updatedAt: new Date().toISOString(),
      }),
    ]);
    legacy.close();

    await expect(localDb.getTempoMap(localMap.id)).resolves.toMatchObject({ id: localMap.id });
    await expect(localDb.getScore(localScore.id)).resolves.toMatchObject({ id: localScore.id });
    await expect(localDb.getMeasureMap(localScore.id)).resolves.toEqual(localMeasureMap);
    await expect(localDb.listAnnotations(localScore.id)).resolves.toEqual([localAnnotation]);
    await expect(localDb.getTempoMap(remoteMap.id)).resolves.toBeUndefined();
    await expect(localDb.getScore(remoteScore.id)).resolves.toBeUndefined();
    const recovered = await openDB(DB_NAME);
    expect(recovered.version).toBe(6);
    expect(await recovered.getAll('legacyRecovery')).toEqual([
      {
        kind: 'scores',
        data: { id: 'broken-private', repertoireItemId: 'local', name: 'violin.pdf' },
      },
    ]);
    recovered.close();
    for (const scope of [undefined, USER_A, USER_B]) {
      expect(await localDb.getScore('broken-cache-row', scope)).toBeUndefined();
      expect(await localDb.getTempoMap('broken-unknown', scope)).toBeUndefined();
      expect(await localDb.getScore(remoteScore.id, scope)).toBeUndefined();
    }
    await expect(localDb.getMeasureMap(remoteScore.id)).resolves.toBeUndefined();
    await expect(localDb.listAnnotations(remoteScore.id)).resolves.toEqual([]);
    await expect(
      localDb.getPracticeLogSnapshot(remoteScore.repertoireItemId, USER_A),
    ).resolves.toBeUndefined();
  });

  it.each([undefined, USER_A])(
    'updates the original and its measure offsets atomically for %j',
    async (scope) => {
      const score: LocalScore = {
        id: 'atomic-local-settings',
        repertoireItemId: scope ? 'song-id' : 'local:atomic-local-settings',
        name: 'piano.pdf',
        kind: 'part',
        instrument: 'Piano',
        mimeType: 'application/pdf',
        blob: new Blob(['data']),
        updatedAt: new Date().toISOString(),
      };
      const map: LocalMeasureMap = {
        scoreId: score.id,
        regions: [],
        measureNumberOffset: 1,
        updatedAt: score.updatedAt,
      };
      await localDb.putScoreSettings(score, map, scope);
      const changed = { ...score, instrument: 'Flute' };
      const changedMap = { ...map, measureNumberOffset: 3 };
      for (const failed of ['score', 'map']) {
        const unclonable = { badValue: () => undefined };
        await expect(
          localDb.putScoreSettings(
            failed === 'score' ? { ...changed, ...unclonable } : changed,
            failed === 'map' ? { ...changedMap, ...unclonable } : changedMap,
            scope,
          ),
        ).rejects.toMatchObject({ name: 'DataCloneError' });
        await expect(localDb.getScoreSettings(score.id, scope)).resolves.toMatchObject({
          score: { instrument: 'Piano' },
          map: { measureNumberOffset: 1 },
        });
      }
      await localDb.putScoreSettings(changed, changedMap, scope);
      await expect(localDb.getScoreSettings(score.id, scope)).resolves.toMatchObject({
        score: { instrument: 'Flute' },
        map: { measureNumberOffset: 3 },
      });
      if (!scope)
        expect((await localDb.listScoreSummaries()).some((row) => row.id === score.id)).toBe(true);
      await localDb.putScoreSettings(score, undefined, scope);
      const empty = await localDb.getScoreSettings(score.id, scope);
      expect(empty.map).toBeUndefined();
      if (scope) {
        expect(empty.mapSavedAt).toEqual(expect.any(String));
        expect(empty.score).not.toHaveProperty('emptyMapSavedAt');
        await localDb.putScoreSettings(changed, changedMap, scope);
        const full = await localDb.getScoreSettings(score.id, scope);
        expect(full.mapSavedAt).toEqual(expect.any(String));
        expect(full.map).not.toHaveProperty('mapSavedAt');
        await localDb.putScoreSettings(score, undefined, scope);
        await localDb.putScore(score, scope);
        expect((await localDb.getScoreSettings(score.id, scope)).mapSavedAt).toBeUndefined();
      }
      await localDb.deleteScore(score.id, scope);
    },
  );

  it('round-trips a tempo map through IndexedDB', async () => {
    const map = createDefaultTempoMap();
    await localDb.putTempoMap(map);
    await expect(localDb.getTempoMap(map.id)).resolves.toMatchObject({
      id: map.id,
      revision: map.revision,
      totalMeasures: 64,
    });
  });

  it('returns the newest cached map for a repertoire item', async () => {
    const older = {
      ...createDefaultTempoMap('repertoire-cache'),
      id: crypto.randomUUID(),
      revision: 2,
    };
    const newer = { ...older, id: crypto.randomUUID(), revision: 4 };
    await localDb.putTempoMap(newer, USER_A);
    await localDb.putTempoMap(older, USER_A);
    await expect(
      localDb.getTempoMapForRepertoire('repertoire-cache', USER_A),
    ).resolves.toMatchObject({ id: newer.id, revision: 4 });
    await expect(
      localDb.getTempoMapForRepertoire('repertoire-cache', USER_B),
    ).resolves.toBeUndefined();
    await expect(localDb.listTempoMaps(USER_B)).resolves.not.toContainEqual(
      expect.objectContaining({ id: newer.id }),
    );
  });

  it('isolates remote score data and destructive operations by user', async () => {
    const scoreId = 'shared-remote-score-id';
    const repertoireItemId = 'shared-remote-repertoire-id';
    const scoreA: LocalScore = {
      id: scoreId,
      repertoireItemId,
      name: 'user-a.pdf',
      kind: 'full',
      mimeType: 'application/pdf',
      blob: new Blob(['user-a']),
      updatedAt: new Date().toISOString(),
    };
    const scoreB = { ...scoreA, name: 'user-b.pdf', blob: new Blob(['user-b']) };
    const mapA: LocalMeasureMap = {
      scoreId,
      measureNumberOffset: 1,
      regions: [],
      updatedAt: new Date().toISOString(),
    };
    const mapB = { ...mapA, measureNumberOffset: 2 };
    const annotationA: LocalAnnotation = {
      id: 'shared-remote-annotation-id',
      scoreId,
      scope: 'private',
      kind: 'text',
      page: 1,
      payload: { text: 'user-a' },
      updatedAt: new Date().toISOString(),
    };
    const annotationB = { ...annotationA, payload: { text: 'user-b' } };

    await Promise.all([
      localDb.putScore(scoreA, USER_A),
      localDb.putScore(scoreB, USER_B),
      localDb.putMeasureMap(mapA, USER_A),
      localDb.putMeasureMap(mapB, USER_B),
      localDb.putAnnotation(annotationA, USER_A),
      localDb.putAnnotation(annotationB, USER_B),
    ]);

    await expect(localDb.listScores(repertoireItemId, USER_A)).resolves.toMatchObject([
      { name: 'user-a.pdf' },
    ]);
    await expect(localDb.listScores(repertoireItemId, USER_B)).resolves.toMatchObject([
      { name: 'user-b.pdf' },
    ]);
    await expect(localDb.getMeasureMap(scoreId, USER_A)).resolves.toMatchObject({
      measureNumberOffset: 1,
    });
    await expect(localDb.getMeasureMap(scoreId, USER_B)).resolves.toMatchObject({
      measureNumberOffset: 2,
    });

    const replacementB = {
      ...annotationB,
      id: 'user-b-replacement-annotation',
      payload: { text: 'user-b-replaced' },
    };
    await localDb.replaceAnnotations(scoreId, [replacementB], USER_B);
    await expect(localDb.listAnnotations(scoreId, USER_A)).resolves.toEqual([annotationA]);
    await expect(localDb.listAnnotations(scoreId, USER_B)).resolves.toEqual([replacementB]);

    await localDb.deleteAnnotation(replacementB.id, USER_B);
    await expect(localDb.listAnnotations(scoreId, USER_B)).resolves.toEqual([]);
    await expect(localDb.listAnnotations(scoreId, USER_A)).resolves.toEqual([annotationA]);
    await localDb.putAnnotation(replacementB, USER_B);

    await localDb.deleteScore(scoreId, USER_B);
    await expect(localDb.getScore(scoreId, USER_B)).resolves.toBeUndefined();
    await expect(localDb.getMeasureMap(scoreId, USER_B)).resolves.toBeUndefined();
    await expect(localDb.listAnnotations(scoreId, USER_B)).resolves.toEqual([]);
    await expect(localDb.getScore(scoreId, USER_A)).resolves.toMatchObject({ name: 'user-a.pdf' });
    await expect(localDb.getMeasureMap(scoreId, USER_A)).resolves.toEqual(mapA);
    await expect(localDb.listAnnotations(scoreId, USER_A)).resolves.toEqual([annotationA]);
  });

  it('lists only scoped metadata keys in id order and follows changes to optional instruments', async () => {
    const repertoireItemId = 'metadata-piece';
    const base: LocalScore = {
      id: '둘',
      repertoireItemId,
      kind: 'part',
      mimeType: 'application/pdf',
      name: 'First.pdf',
      updatedAt: '2026-11-20',
      blob: new Blob(['pdf']),
      accompaniment: { name: 'practice.xml', xml: new Blob(['xml']) },
    };
    const second = { ...base, id: 'a', name: 'Second.pdf', instrument: 'Violin' };
    await localDb.putScore(base, USER_A);
    await localDb.putScore(second, USER_A);
    await localDb.putScore({ ...base, instrument: 'Bass' }, USER_B);
    await localDb.putScore(
      { ...base, id: 'other-piece', repertoireItemId: repertoireItemId + '-extra' },
      USER_A,
    );
    await localDb.putScore(base);
    const indexRead = vi.spyOn(IDBIndex.prototype, 'getAll');
    const rowCursor = vi.spyOn(IDBIndex.prototype, 'openCursor');
    const rowRead = vi.spyOn(IDBObjectStore.prototype, 'get');
    const keyCursor = vi.spyOn(IDBIndex.prototype, 'openKeyCursor');
    try {
      const result = await localDb.listScoreSummaries(repertoireItemId, USER_A);
      expect(result.map((row) => [row.id, row.instrument])).toEqual([
        ['a', 'Violin'],
        ['둘', undefined],
      ]);
      expect(
        result.every(
          (row) => !('blob' in row) && !('accompaniment' in row) && !('cacheOwnerId' in row),
        ),
      ).toBe(true);
      expect(await localDb.listScoreSummaries(repertoireItemId)).toMatchObject([{ id: '둘' }]);
      expect(await localDb.listCachedScoreIds(repertoireItemId, USER_A)).toEqual(['a', '둘']);
      expect(await localDb.listScoreSummaries(repertoireItemId, USER_B)).toMatchObject([
        { instrument: 'Bass' },
      ]);
      expect(keyCursor).toHaveBeenCalled();
      expect(indexRead).not.toHaveBeenCalled();
      expect(rowCursor).not.toHaveBeenCalled();
      expect(rowRead).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
    await localDb.putScore({ ...base, id: second.id, updatedAt: '2026-12-04' }, USER_A);
    const renamed = (await localDb.listScoreSummaries(repertoireItemId, USER_A))[0];
    expect(renamed).toMatchObject({ id: 'a', name: 'First.pdf', updatedAt: '2026-12-04' });
    expect(renamed).not.toHaveProperty('instrument');
    await localDb.deleteScore(base.id, USER_A);
    expect(await localDb.listCachedScoreIds(repertoireItemId, USER_A)).toEqual(['a']);
    expect(await localDb.listScoreSummaries(repertoireItemId, USER_B)).toMatchObject([
      { instrument: 'Bass' },
    ]);
  });

  it('purges one account remote snapshots without touching another account or local data', async () => {
    const localMap = createDefaultTempoMap();
    const remoteMap = {
      ...createDefaultTempoMap('account-repertoire'),
      id: 'account-tempo-map',
    };
    const score: LocalScore = {
      id: 'account-score',
      repertoireItemId: 'account-repertoire',
      name: 'account.pdf',
      kind: 'full',
      mimeType: 'application/pdf',
      blob: new Blob(['score']),
      updatedAt: new Date().toISOString(),
    };
    const measureMap: LocalMeasureMap = {
      scoreId: score.id,
      measureNumberOffset: 0,
      regions: [],
      updatedAt: new Date().toISOString(),
    };
    const annotation: LocalAnnotation = {
      id: 'account-annotation',
      scoreId: score.id,
      scope: 'private',
      kind: 'text',
      page: 1,
      payload: { text: 'private account note' },
      updatedAt: new Date().toISOString(),
    };
    const practiceLog: CachedPracticeLog = {
      id: 'account-log',
      repertoireId: score.repertoireItemId,
      authorId: USER_A.userId,
      authorName: 'Account A',
      content: 'private practice note',
      anchors: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const calibration: DeviceCalibration = {
      id: 'local-calibration',
      deviceFingerprint: 'local-device',
      outputLabel: 'Built-in output',
      offsetMs: 0,
      samples: [0],
      updatedAt: new Date().toISOString(),
    };

    await Promise.all([
      localDb.putTempoMap(localMap),
      localDb.putCalibration(calibration),
      localDb.putTempoMap(remoteMap, USER_A),
      localDb.putTempoMap(remoteMap, USER_B),
      localDb.putScore(score, USER_A),
      localDb.putScore(score, USER_B),
      localDb.putMeasureMap(measureMap, USER_A),
      localDb.putMeasureMap(measureMap, USER_B),
      localDb.putAnnotation(annotation, USER_A),
      localDb.putAnnotation(annotation, USER_B),
      localDb.putPracticeLogs(score.repertoireItemId, [practiceLog], USER_A),
      localDb.putPracticeLogs(score.repertoireItemId, [practiceLog], USER_B),
    ]);

    const target = score.repertoireItemId;
    expect(await listDownloads(USER_A)).toContainEqual(
      expect.objectContaining({ id: target, scores: [score.name], journal: true }),
    );
    await clearDownloads(USER_A, ['logs']);
    await expect(localDb.getPracticeLogSnapshot(target, USER_A)).resolves.toBeUndefined();
    await expect(localDb.getPracticeLogSnapshot(target, USER_B)).resolves.toBeDefined();
    await expect(localDb.getScore(score.id, USER_A)).resolves.toBeDefined();
    await localDb.putPracticeLogs(target, [practiceLog], USER_A);
    await localDb.deleteRemoteCache(USER_A);

    await expect(localDb.getTempoMap(remoteMap.id, USER_A)).resolves.toBeUndefined();
    await expect(localDb.getScore(score.id, USER_A)).resolves.toBeUndefined();
    await expect(localDb.getMeasureMap(score.id, USER_A)).resolves.toBeUndefined();
    await expect(localDb.listAnnotations(score.id, USER_A)).resolves.toEqual([]);
    await expect(
      localDb.getPracticeLogSnapshot(score.repertoireItemId, USER_A),
    ).resolves.toBeUndefined();
    await expect(localDb.getTempoMap(remoteMap.id, USER_B)).resolves.toMatchObject({
      id: remoteMap.id,
    });
    await expect(localDb.getScore(score.id, USER_B)).resolves.toMatchObject({ id: score.id });
    await expect(localDb.getMeasureMap(score.id, USER_B)).resolves.toEqual(measureMap);
    await expect(localDb.listAnnotations(score.id, USER_B)).resolves.toEqual([annotation]);
    await expect(
      localDb.getPracticeLogSnapshot(score.repertoireItemId, USER_B),
    ).resolves.toMatchObject({ logs: [practiceLog] });
    await expect(localDb.getTempoMap(localMap.id)).resolves.toMatchObject({ id: localMap.id });
    await expect(localDb.listCalibrations(calibration.deviceFingerprint)).resolves.toEqual([
      calibration,
    ]);
  });

  it('replaces stale score annotations and removes stale measure maps', async () => {
    const scoreId = crypto.randomUUID();
    await localDb.putMeasureMap({
      scoreId,
      measureNumberOffset: 0,
      regions: [],
      updatedAt: new Date().toISOString(),
    });
    await localDb.putAnnotation({
      id: crypto.randomUUID(),
      scoreId,
      scope: 'private',
      kind: 'text',
      page: 1,
      payload: { text: 'stale' },
      updatedAt: new Date().toISOString(),
    });
    const replacement = {
      id: crypto.randomUUID(),
      scoreId,
      scope: 'project' as const,
      kind: 'stamp' as const,
      page: 2,
      payload: { text: 'new' },
      updatedAt: new Date().toISOString(),
    };

    await localDb.replaceAnnotations(scoreId, [replacement]);
    await localDb.deleteMeasureMap(scoreId);

    await expect(localDb.listAnnotations(scoreId)).resolves.toEqual([replacement]);
    await expect(localDb.getMeasureMap(scoreId)).resolves.toBeUndefined();
  });

  it('deletes a cached score together with its dependent offline data', async () => {
    const scoreId = crypto.randomUUID();
    const annotationId = crypto.randomUUID();
    await localDb.putScore({
      id: scoreId,
      repertoireItemId: 'repertoire-delete',
      name: 'part.pdf',
      kind: 'part',
      mimeType: 'application/pdf',
      blob: new Blob(['pdf']),
      updatedAt: new Date().toISOString(),
    });
    await localDb.putMeasureMap({
      scoreId,
      measureNumberOffset: 0,
      regions: [],
      updatedAt: new Date().toISOString(),
    });
    await localDb.putAnnotation({
      id: annotationId,
      scoreId,
      scope: 'private',
      kind: 'text',
      page: 1,
      payload: {},
      updatedAt: new Date().toISOString(),
    });

    await localDb.deleteScore(scoreId);

    await expect(localDb.getScore(scoreId)).resolves.toBeUndefined();
    await expect(localDb.getMeasureMap(scoreId)).resolves.toBeUndefined();
    await expect(localDb.listAnnotations(scoreId)).resolves.toEqual([]);
  });

  it('distinguishes an empty practice snapshot from no offline snapshot', async () => {
    await expect(localDb.getPracticeLogSnapshot('practice-empty', USER_A)).resolves.toBeUndefined();
    await expect(localDb.getPracticeLogSnapshot('practice-empty', USER_B)).resolves.toBeUndefined();

    await localDb.putPracticeLogs('practice-empty', [], USER_A);

    await expect(localDb.getPracticeLogSnapshot('practice-empty', USER_A)).resolves.toMatchObject({
      logs: [],
      updatedAt: expect.any(String),
    });
    await expect(localDb.getPracticeLogSnapshot('practice-empty', USER_B)).resolves.toBeUndefined();
  });
});

it('commits only one competing local edit to the same revision', async () => {
  const map = createDefaultTempoMap();
  await localDb.putTempoMap(map, undefined, null);
  const versions = [111, 150].map((bpm) => ({
    ...map,
    revision: map.revision + 1,
    sections: [{ ...map.sections[0]!, bpm }],
  }));
  const writes = await Promise.allSettled(
    versions.map((next) => localDb.putTempoMap(next, undefined, map.revision)),
  );
  expect(writes.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  const saved = await localDb.getTempoMap(map.id);
  expect(saved).toMatchObject(
    versions[writes.findIndex((result) => result.status === 'fulfilled')]!,
  );
  await expect(localDb.putTempoMap(map, undefined, null)).rejects.toMatchObject({ latest: saved });
  await localDb.deleteTempoMap(map.id);
  await expect(localDb.putTempoMap(map, undefined, map.revision)).rejects.toThrow(/삭제/);
  expect(await localDb.getTempoMap(map.id)).toBeUndefined();
});

it('changes only the requested link, preserves newer companion bytes and rejects stale edits across tabs', async () => {
  const score: LocalScore = {
    id: 'multi-window',
    repertoireItemId: 'local',
    name: 'duet',
    kind: 'full',
    mimeType: 'application/pdf',
    blob: new Blob(['score']),
    updatedAt: new Date().toISOString(),
  };
  const map = createDefaultTempoMap();
  await localDb.putScore(score);
  const companion = await localDb.setLocalScoreAccompaniment(
    score.id,
    { name: 'strings', xml: new Blob(['notes']) },
    undefined,
    score,
  );
  const linked = await localDb.connectLocalScoreTempo(score.id, undefined, map);
  expect(linked.accompaniment?.name).toBe('strings');
  await expect(localDb.connectLocalScoreTempo(score.id, undefined, undefined)).rejects.toThrow(
    '다른 창',
  );
  await expect(
    localDb.setLocalScoreAccompaniment(score.id, undefined, undefined, score),
  ).rejects.toThrow('다른 창');
  const detached = await localDb.setLocalScoreAccompaniment(
    score.id,
    undefined,
    undefined,
    companion,
  );
  expect(detached.tempoMapId).toBe(map.id);
  await localDb.connectLocalScoreTempo(score.id, map.id, undefined);
  const restored = await localDb.getScore(score.id);
  expect(restored?.accompaniment).toBeUndefined();
  expect(restored?.tempoMapId).toBeUndefined();
  expect((await localDb.getTempoMap(map.id))?.id).toBe(map.id);
});

it('checks the latest score links and map version atomically before library deletion', async () => {
  const map = { ...createDefaultTempoMap(), name: '독주' };
  const score: LocalScore = {
    id: 'tempo-linked',
    repertoireItemId: 'local',
    name: '개인 악보',
    kind: 'full',
    mimeType: 'application/pdf',
    blob: new Blob(['score']),
    updatedAt: new Date().toISOString(),
    tempoMapId: map.id,
  };
  await localDb.putTempoMap(map);
  await localDb.putScore(score);
  expect(
    (await localDb.listLocalTempoLibrary()).find(({ map: item }) => item.id === map.id)?.linked,
  ).toEqual([score.name]);
  await expect(localDb.deleteUnlinkedTempoMap(map.id, map.revision)).rejects.toThrow(
    '연결을 먼저 해제',
  );
  await localDb.deleteScore(score.id);
  await localDb.putTempoMap({ ...map, revision: map.revision + 1 }, undefined, map.revision);
  await expect(localDb.deleteUnlinkedTempoMap(map.id, map.revision)).rejects.toThrow('다른 창');
  await localDb.deleteUnlinkedTempoMap(map.id, map.revision + 1);
  expect(await localDb.getTempoMap(map.id)).toBeUndefined();
});

it('returns only known quota and usage measures and propagates temporary estimate errors', async () => {
  try {
    vi.stubGlobal('navigator', { storage: {} });
    await expect(storageEstimate()).resolves.toBeNull();
    const estimate = vi
      .fn()
      .mockResolvedValueOnce({ quota: 0 })
      .mockResolvedValueOnce({ usage: 0 })
      .mockRejectedValueOnce(new Error('denied'));
    vi.stubGlobal('navigator', { storage: { estimate } });
    await expect(storageEstimate()).resolves.toEqual({ usage: null, quota: 0 });
    await expect(storageEstimate()).resolves.toEqual({ usage: 0, quota: null });
    await expect(storageEstimate()).rejects.toThrow('denied');
  } finally {
    vi.unstubAllGlobals();
  }
});
