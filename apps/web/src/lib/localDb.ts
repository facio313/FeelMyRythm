import { requireConcertAHz } from '@feelmyrythm/audio';
import type { PracticeLoop, TempoMap } from '@feelmyrythm/core';
import {
  restoreScore,
  restoreVersion,
  storeCompanion,
  storeScore,
  writeScoreFiles,
  type StoredScore,
  type StoredPracticeVersion,
} from './scoreFileStorage';
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export interface RemoteCacheScope {
  userId: string;
}

export interface LocalScore {
  id: string;
  repertoireItemId: string;
  name: string;
  kind: 'full' | 'part';
  instrument?: string;
  mimeType: string;
  blob: Blob;
  tempoMapId?: string;
  accompaniment?: { name: string; xml: Blob };
  updatedAt: string;
}

export type LocalScoreSummary = Pick<
  LocalScore,
  'id' | 'repertoireItemId' | 'name' | 'kind' | 'instrument' | 'mimeType' | 'updatedAt'
>;

// Keep id immediately after the range prefix to preserve the existing primary-key order.
const scoreSummaryFields = ['repertoireItemId', 'id', 'name', 'kind', 'mimeType', 'updatedAt'];
const scoreInstrumentFields = ['repertoireItemId', 'id', 'instrument'];
type ScoreSummaryKey = [string, string, string, LocalScore['kind'], string, string];
type ScoreInstrumentKey = [string, string, string];

export interface LocalMeasureMap {
  remoteId?: string;
  scoreId: string;
  measureNumberOffset: number;
  regions: Array<{
    id: string;
    page: number;
    measureNumber: number;
    rect: { x: number; y: number; w: number; h: number };
    noteColumns?: Array<{ quarters: number; x: number }>;
  }>;
  updatedAt: string;
}

export interface PracticeVersionSummary {
  id: string;
  scoreId: string;
  name: string;
  group: string;
  tags: string[];
  instrument?: string;
  kind?: LocalScore['kind'];
  partNames?: string[];
  createdAt: string;
}

export interface PracticeVersion extends PracticeVersionSummary {
  tempoMap: TempoMap;
  measureMap?: LocalMeasureMap;
  accompaniment?: LocalScore['accompaniment'];
  selectedPartIds: string[];
  startMeasure: number;
  withCountIn: boolean;
  withBeatClicks?: boolean;
  practiceSpeedPercent?: number;
  concertAHz?: number;
  practiceLoop?: PracticeLoop;
}

export interface LocalAnnotation {
  id: string;
  scoreId: string;
  scope: 'private' | 'project';
  kind: 'pen' | 'text' | 'stamp';
  page: number;
  measureNumber?: number;
  payload: Record<string, unknown>;
  updatedAt: string;
}

export interface DeviceCalibration {
  id: string;
  deviceFingerprint: string;
  outputLabel: string;
  offsetMs: number;
  samples: number[];
  updatedAt: string;
}

export interface CachedPracticeLog {
  id: string;
  repertoireId: string;
  authorId: string;
  authorName: string;
  content: string;
  anchors: Array<{
    measureNumber?: number;
    scoreId?: string;
    page?: number;
    x?: number;
    y?: number;
    note?: string;
  }>;
  todos?: Array<{
    id: string;
    content: string;
    createdById?: string;
    assigneeId?: string;
    dueDate?: string;
    completed: boolean;
  }>;
  createdAt: string;
  updatedAt: string;
}

type RemoteTempoMap = TempoMap & { cacheOwnerId: string; updatedAt?: string };
type RemoteScore = StoredScore & { cacheOwnerId: string };
type RemoteMeasureMap = LocalMeasureMap & { cacheOwnerId: string };
type RemoteAnnotation = LocalAnnotation & { cacheOwnerId: string };
type RemoteCacheStoreName =
  | 'remoteTempoMaps'
  | 'remoteScores'
  | 'remoteMeasureMaps'
  | 'remoteAnnotations'
  | 'remotePracticeLogs';

const REMOTE_CACHE_STORES: readonly RemoteCacheStoreName[] = [
  'remoteTempoMaps',
  'remoteScores',
  'remoteMeasureMaps',
  'remoteAnnotations',
  'remotePracticeLogs',
];

interface FmrDb extends DBSchema {
  tempoMaps: {
    key: string;
    value: TempoMap & { updatedAt?: string };
    indexes: { repertoireItemId: string };
  };
  scores: {
    key: string;
    value: StoredScore;
    indexes: {
      repertoireItemId: string;
      scoreSummary: ScoreSummaryKey;
      scoreInstrument: ScoreInstrumentKey;
    };
  };
  measureMaps: {
    key: string;
    value: LocalMeasureMap;
  };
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
  practiceVersionSummaries: {
    key: string;
    value: PracticeVersionSummary;
    indexes: { scoreId: string };
  };
  practiceVersions: { key: string; value: StoredPracticeVersion };
  remoteTempoMaps: {
    key: [string, string];
    value: RemoteTempoMap;
    indexes: {
      cacheOwnerId: string;
      ownerRepertoire: [string, string];
    };
  };
  remoteScores: {
    key: [string, string];
    value: RemoteScore;
    indexes: {
      ownerRepertoire: [string, string];
      scoreSummary: [string, ...ScoreSummaryKey];
      scoreInstrument: [string, ...ScoreInstrumentKey];
    };
  };
  remoteMeasureMaps: {
    key: [string, string];
    value: RemoteMeasureMap;
  };
  remoteAnnotations: {
    key: [string, string];
    value: RemoteAnnotation;
    indexes: { ownerScore: [string, string] };
  };
  remotePracticeLogs: {
    key: [string, string];
    value: {
      cacheOwnerId: string;
      repertoireItemId: string;
      logs: CachedPracticeLog[];
      updatedAt: string;
    };
  };
}

let databasePromise: Promise<IDBPDatabase<FmrDb>> | null = null;

function database(): Promise<IDBPDatabase<FmrDb>> {
  if (databasePromise) return databasePromise;
  let reportBlocked: (error: Error) => void;
  const blocked = new Promise<never>((_resolve, reject) => {
    reportBlocked = reject;
  });
  function forgetConnection() {
    if (databasePromise === ready || databasePromise === opening) databasePromise = null;
  }
  const opening = openDB<FmrDb>('feelmyrythm', 5, {
    blocked() {
      reportBlocked(
        new Error(
          '이전 버전의 앱이 저장소를 사용 중입니다. 다른 탭이나 앱 창을 닫은 뒤 다시 시도하세요.',
        ),
      );
    },
    blocking(_currentVersion, _nextVersion, event) {
      (event.target as IDBDatabase).close();
      forgetConnection();
    },
    terminated: forgetConnection,
    upgrade(db, oldVersion, _newVersion, transaction) {
      if (oldVersion < 1) {
        const tempoMaps = db.createObjectStore('tempoMaps', { keyPath: 'id' });
        tempoMaps.createIndex('repertoireItemId', 'repertoireItemId');
        const scores = db.createObjectStore('scores', { keyPath: 'id' });
        scores.createIndex('repertoireItemId', 'repertoireItemId');
        db.createObjectStore('measureMaps', { keyPath: 'scoreId' });
        const annotations = db.createObjectStore('annotations', { keyPath: 'id' });
        annotations.createIndex('scoreId', 'scoreId');
        const calibrations = db.createObjectStore('calibrations', { keyPath: 'id' });
        calibrations.createIndex('deviceFingerprint', 'deviceFingerprint');
      }
      if (oldVersion < 2) {
        db.createObjectStore('practiceLogs', { keyPath: 'repertoireItemId' });
      }
      if (oldVersion < 4) {
        db.createObjectStore('practiceVersionSummaries', { keyPath: 'id' }).createIndex(
          'scoreId',
          'scoreId',
        );
        db.createObjectStore('practiceVersions', { keyPath: 'id' });
      }
      if (oldVersion < 3) {
        const remoteTempoMaps = db.createObjectStore('remoteTempoMaps', {
          keyPath: ['cacheOwnerId', 'id'],
        });
        remoteTempoMaps.createIndex('cacheOwnerId', 'cacheOwnerId');
        remoteTempoMaps.createIndex('ownerRepertoire', ['cacheOwnerId', 'repertoireItemId']);

        const remoteScores = db.createObjectStore('remoteScores', {
          keyPath: ['cacheOwnerId', 'id'],
        });
        remoteScores.createIndex('ownerRepertoire', ['cacheOwnerId', 'repertoireItemId']);
        db.createObjectStore('remoteMeasureMaps', {
          keyPath: ['cacheOwnerId', 'scoreId'],
        });
        const remoteAnnotations = db.createObjectStore('remoteAnnotations', {
          keyPath: ['cacheOwnerId', 'id'],
        });
        remoteAnnotations.createIndex('ownerScore', ['cacheOwnerId', 'scoreId']);
        db.createObjectStore('remotePracticeLogs', {
          keyPath: ['cacheOwnerId', 'repertoireItemId'],
        });

        // v1/v2 mixed local data and authenticated server snapshots in the same
        // stores. Remote rows had no owner marker, so they cannot be attributed
        // safely after an account switch. Preserve the explicitly local rows and
        // discard every unscoped remote snapshot before the v3 stores are used.
        void (async () => {
          const localScoreIds = new Set<string>();
          const legacyScores = transaction.objectStore('scores');
          let scoreCursor = await legacyScores.openCursor();
          while (scoreCursor) {
            if (
              typeof scoreCursor.value.id !== 'string' ||
              typeof scoreCursor.value.repertoireItemId !== 'string'
            ) {
              throw new Error('legacy score cache row is invalid');
            }
            if (scoreCursor.value.repertoireItemId === 'local') {
              localScoreIds.add(scoreCursor.value.id);
            } else {
              await scoreCursor.delete();
            }
            scoreCursor = await scoreCursor.continue();
          }

          const legacyTempoMaps = transaction.objectStore('tempoMaps');
          let tempoCursor = await legacyTempoMaps.openCursor();
          while (tempoCursor) {
            if (
              typeof tempoCursor.value.id !== 'string' ||
              typeof tempoCursor.value.repertoireItemId !== 'string'
            ) {
              throw new Error('legacy tempo-map cache row is invalid');
            }
            if (tempoCursor.value.repertoireItemId !== 'local') await tempoCursor.delete();
            tempoCursor = await tempoCursor.continue();
          }

          const legacyMeasureMaps = transaction.objectStore('measureMaps');
          let measureCursor = await legacyMeasureMaps.openCursor();
          while (measureCursor) {
            if (!localScoreIds.has(measureCursor.value.scoreId)) await measureCursor.delete();
            measureCursor = await measureCursor.continue();
          }

          const legacyAnnotations = transaction.objectStore('annotations');
          let annotationCursor = await legacyAnnotations.openCursor();
          while (annotationCursor) {
            if (!localScoreIds.has(annotationCursor.value.scoreId)) await annotationCursor.delete();
            annotationCursor = await annotationCursor.continue();
          }

          // The v2 practice-log store was only populated from authenticated REST
          // responses; anonymous practice data lives in localStorage.
          await transaction.objectStore('practiceLogs').clear();
        })().catch(() => {
          void transaction.done.catch(() => undefined);
          transaction.abort();
        });
      }
      if (oldVersion < 5) {
        const local = transaction.objectStore('scores');
        local.createIndex('scoreSummary', scoreSummaryFields);
        local.createIndex('scoreInstrument', scoreInstrumentFields);
        const remote = transaction.objectStore('remoteScores');
        remote.createIndex('scoreSummary', ['cacheOwnerId', ...scoreSummaryFields]);
        remote.createIndex('scoreInstrument', ['cacheOwnerId', ...scoreInstrumentFields]);
      }
    },
  });
  const ready = Promise.race([opening, blocked]);
  databasePromise = ready;
  // A blocked upgrade resumes once the old tab closes. Retain that one request for retries.
  void opening.then(() => {
    if (databasePromise === ready) databasePromise = opening;
  }, forgetConnection);
  return ready;
}

function cacheOwner(scope: RemoteCacheScope): string {
  if (!scope.userId.trim()) throw new Error('remote cache requires a user id');
  return scope.userId;
}

function withoutOwnerPrefix<T extends string[]>([, ...fields]: [string, ...T]): T {
  return fields;
}

function withoutCacheOwner<T>(value: T & { cacheOwnerId: string }): T {
  const { cacheOwnerId, ...record } = value;
  void cacheOwnerId;
  return record as T;
}

async function deleteRemoteStoreRows(
  db: IDBPDatabase<FmrDb>,
  storeName: RemoteCacheStoreName,
  ownerId: string,
): Promise<void> {
  const transaction = db.transaction(storeName, 'readwrite');
  let cursor = await transaction.store.openCursor();
  while (cursor) {
    const row = cursor.value as { cacheOwnerId: string };
    if (row.cacheOwnerId === ownerId) await cursor.delete();
    cursor = await cursor.continue();
  }
  await transaction.done;
}

export const localDb = {
  async deleteRemoteCache(scope: RemoteCacheScope): Promise<void> {
    const ownerId = cacheOwner(scope);
    const db = await database();
    await Promise.all(
      REMOTE_CACHE_STORES.map((storeName) => deleteRemoteStoreRows(db, storeName, ownerId)),
    );
  },
  async listTempoMaps(scope?: RemoteCacheScope): Promise<TempoMap[]> {
    if (scope) {
      const rows = await (
        await database()
      ).getAllFromIndex('remoteTempoMaps', 'cacheOwnerId', cacheOwner(scope));
      return rows.map((row) => withoutCacheOwner<TempoMap & { updatedAt?: string }>(row));
    }
    return (await database()).getAll('tempoMaps');
  },
  async getTempoMap(id: string, scope?: RemoteCacheScope): Promise<TempoMap | undefined> {
    if (scope) {
      const row = await (await database()).get('remoteTempoMaps', [cacheOwner(scope), id]);
      return row ? withoutCacheOwner<TempoMap & { updatedAt?: string }>(row) : undefined;
    }
    return (await database()).get('tempoMaps', id);
  },
  async getTempoMapForRepertoire(
    repertoireItemId: string,
    scope?: RemoteCacheScope,
  ): Promise<TempoMap | undefined> {
    const maps = scope
      ? (
          await (
            await database()
          ).getAllFromIndex('remoteTempoMaps', 'ownerRepertoire', [
            cacheOwner(scope),
            repertoireItemId,
          ])
        ).map((row) => withoutCacheOwner<TempoMap & { updatedAt?: string }>(row))
      : await (await database()).getAllFromIndex('tempoMaps', 'repertoireItemId', repertoireItemId);
    return maps.sort((left, right) => right.revision - left.revision)[0];
  },
  async putTempoMap(map: TempoMap, scope?: RemoteCacheScope): Promise<void> {
    if (scope) {
      await (
        await database()
      ).put('remoteTempoMaps', {
        ...map,
        cacheOwnerId: cacheOwner(scope),
        updatedAt: new Date().toISOString(),
      });
      return;
    }
    await (
      await database()
    ).put('tempoMaps', {
      ...map,
      updatedAt: new Date().toISOString(),
    });
  },
  async deleteTempoMap(id: string, scope?: RemoteCacheScope): Promise<void> {
    if (scope) {
      await (await database()).delete('remoteTempoMaps', [cacheOwner(scope), id]);
      return;
    }
    await (await database()).delete('tempoMaps', id);
  },
  async listCachedScoreIds(repertoireItemId: string, scope: RemoteCacheScope): Promise<string[]> {
    const keys = await (
      await database()
    ).getAllKeysFromIndex('remoteScores', 'ownerRepertoire', [cacheOwner(scope), repertoireItemId]);
    return keys.map(([, id]) => id);
  },
  async listScoreSummaries(
    repertoireItemId = 'local',
    scope?: RemoteCacheScope,
  ): Promise<LocalScoreSummary[]> {
    const db = await database();
    const tx = db.transaction(scope ? 'remoteScores' : 'scores');
    const prefix = scope ? [cacheOwner(scope), repertoireItemId] : [repertoireItemId];
    // The next component is a string id. An array sorts after every string, including non-ASCII ids.
    const range = IDBKeyRange.bound(prefix, [...prefix, []], false, true);
    const items = new Map<string, LocalScoreSummary>();
    let cursor = await tx.store.index('scoreSummary').openKeyCursor(range);
    while (cursor) {
      const key = cursor.key;
      const [repertoire, id, name, kind, mimeType, updatedAt] =
        key.length === 7 ? withoutOwnerPrefix(key) : key;
      items.set(id, { id, repertoireItemId: repertoire, name, kind, mimeType, updatedAt });
      cursor = await cursor.continue();
    }
    // Optional key paths produce no index entry. Scores without an instrument remain in the base list.
    let instrumentCursor = await tx.store.index('scoreInstrument').openKeyCursor(range);
    while (instrumentCursor) {
      const key = instrumentCursor.key;
      const [, id, instrument] = key.length === 4 ? withoutOwnerPrefix(key) : key;
      const score = items.get(id);
      if (score) score.instrument = instrument;
      instrumentCursor = await instrumentCursor.continue();
    }
    await tx.done;
    return [...items.values()];
  },
  async listScores(repertoireItemId = 'local', scope?: RemoteCacheScope): Promise<LocalScore[]> {
    if (scope) {
      const rows = await (
        await database()
      ).getAllFromIndex('remoteScores', 'ownerRepertoire', [cacheOwner(scope), repertoireItemId]);
      return rows.map((row) => restoreScore(withoutCacheOwner<StoredScore>(row)));
    }
    const rows = await (
      await database()
    ).getAllFromIndex('scores', 'repertoireItemId', repertoireItemId);
    return rows.map(restoreScore);
  },
  async putScore(score: LocalScore, scope?: RemoteCacheScope): Promise<void> {
    const db = await database();
    await writeScoreFiles(async (bytes) => {
      const record = await storeScore(score, bytes);
      if (scope) await db.put('remoteScores', { ...record, cacheOwnerId: cacheOwner(scope) });
      else await db.put('scores', record);
    });
  },
  async importLocalScore(score: LocalScore, map?: TempoMap): Promise<void> {
    const db = await database();
    await writeScoreFiles(async (bytes) => {
      const record = await storeScore(score, bytes);
      const tx = db.transaction(['scores', 'tempoMaps'], 'readwrite');
      await Promise.all([
        tx.objectStore('scores').add(record),
        ...(map ? [tx.objectStore('tempoMaps').add({ ...map, updatedAt: score.updatedAt })] : []),
        tx.done,
      ]);
    });
  },
  async listPracticeVersions(): Promise<PracticeVersionSummary[]> {
    // Browsing a library must not read the MusicXML/measure-map attachment for every version.
    return (await (await database()).getAll('practiceVersionSummaries')).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  },
  async getPracticeVersion(id: string): Promise<PracticeVersion | undefined> {
    const row = await (await database()).get('practiceVersions', id);
    return row && restoreVersion(row);
  },
  async createPracticeVersion(version: PracticeVersion): Promise<void> {
    const db = await database();
    await writeScoreFiles(async (bytes) => {
      const { accompaniment, ...metadata } = version;
      const record: StoredPracticeVersion = {
        ...metadata,
        concertAHz: requireConcertAHz(metadata.concertAHz),
        ...(accompaniment ? { accompaniment: await storeCompanion(accompaniment, bytes) } : {}),
      };
      const tx = db.transaction(
        ['scores', 'practiceVersionSummaries', 'practiceVersions'],
        'readwrite',
      );
      if (!(await tx.objectStore('scores').getKey(version.scoreId)))
        throw new Error('저장할 악보를 찾지 못했습니다.');
      const { id, scoreId, name, group, tags, partNames, instrument, kind, createdAt } = version;
      await Promise.all([
        tx.objectStore('practiceVersions').add(record),
        tx.objectStore('practiceVersionSummaries').add({
          id,
          scoreId,
          name,
          group,
          tags,
          createdAt,
          ...(instrument !== undefined ? { instrument } : {}),
          ...(kind ? { kind } : {}),
          ...(partNames ? { partNames } : {}),
        }),
        tx.done,
      ]);
    });
  },
  async organizePracticeVersion(
    id: string,
    labels: Pick<PracticeVersionSummary, 'name' | 'group' | 'tags'>,
  ): Promise<void> {
    const tx = (await database()).transaction(
      ['practiceVersionSummaries', 'practiceVersions'],
      'readwrite',
    );
    const summaryStore = tx.objectStore('practiceVersionSummaries');
    const versionStore = tx.objectStore('practiceVersions');
    const [summary, version] = await Promise.all([summaryStore.get(id), versionStore.get(id)]);
    if (!summary || !version) throw new Error('정리할 연습 버전을 찾지 못했습니다.');
    await Promise.all([
      summaryStore.put({ ...summary, ...labels }),
      versionStore.put({ ...version, ...labels }),
      tx.done,
    ]);
  },
  async deletePracticeVersion(id: string): Promise<void> {
    const tx = (await database()).transaction(
      ['practiceVersions', 'practiceVersionSummaries'],
      'readwrite',
    );
    await Promise.all([
      tx.objectStore('practiceVersions').delete(id),
      tx.objectStore('practiceVersionSummaries').delete(id),
      tx.done,
    ]);
  },
  async setLocalScoreAccompaniment(
    scoreId: string,
    source: LocalScore['accompaniment'],
    suggestedMap?: TempoMap,
  ): Promise<LocalScore> {
    const db = await database();
    return writeScoreFiles(async (bytes) => {
      const companion = source && (await storeCompanion(source, bytes));
      const tx = db.transaction(['scores', 'tempoMaps'], 'readwrite');
      const scores = tx.objectStore('scores');
      const score = await scores.get(scoreId);
      if (!score) throw new Error('연결할 악보를 찾지 못했습니다.');
      if (companion) score.accompaniment = companion;
      else delete score.accompaniment;
      score.updatedAt = new Date().toISOString();
      // Keep a previously edited or linked practice map. On first attachment save both sides together.
      const map = suggestedMap && source && !score.tempoMapId ? suggestedMap : undefined;
      if (map) score.tempoMapId = map.id;
      await Promise.all([
        scores.put(score),
        tx.done,
        ...(map ? [tx.objectStore('tempoMaps').put({ ...map, updatedAt: score.updatedAt })] : []),
      ]);
      return restoreScore(score);
    });
  },
  async getScore(id: string, scope?: RemoteCacheScope): Promise<LocalScore | undefined> {
    if (scope) {
      const row = await (await database()).get('remoteScores', [cacheOwner(scope), id]);
      return row && restoreScore(withoutCacheOwner<StoredScore>(row));
    }
    const row = await (await database()).get('scores', id);
    return row && restoreScore(row);
  },
  async deleteScore(id: string, scope?: RemoteCacheScope): Promise<void> {
    const db = await database();
    if (scope) {
      const owner = cacheOwner(scope);
      const transaction = db.transaction(
        ['remoteScores', 'remoteMeasureMaps', 'remoteAnnotations'],
        'readwrite',
      );
      const annotationKeys = await transaction
        .objectStore('remoteAnnotations')
        .index('ownerScore')
        .getAllKeys([owner, id]);
      await Promise.all(
        annotationKeys.map((key) => transaction.objectStore('remoteAnnotations').delete(key)),
      );
      await Promise.all([
        transaction.objectStore('remoteScores').delete([owner, id]),
        transaction.objectStore('remoteMeasureMaps').delete([owner, id]),
      ]);
      await transaction.done;
      return;
    }
    const transaction = db.transaction(
      ['scores', 'measureMaps', 'annotations', 'practiceVersions', 'practiceVersionSummaries'],
      'readwrite',
    );
    const versionIds = await transaction
      .objectStore('practiceVersionSummaries')
      .index('scoreId')
      .getAllKeys(id);
    await Promise.all(
      versionIds.flatMap((key) => [
        transaction.objectStore('practiceVersions').delete(key),
        transaction.objectStore('practiceVersionSummaries').delete(key),
      ]),
    );
    const annotationKeys = await transaction
      .objectStore('annotations')
      .index('scoreId')
      .getAllKeys(id);
    await Promise.all(
      annotationKeys.map((key) => transaction.objectStore('annotations').delete(key)),
    );
    await Promise.all([
      transaction.objectStore('scores').delete(id),
      transaction.objectStore('measureMaps').delete(id),
    ]);
    await transaction.done;
  },
  async putMeasureMap(map: LocalMeasureMap, scope?: RemoteCacheScope): Promise<void> {
    if (scope) {
      await (
        await database()
      ).put('remoteMeasureMaps', { ...map, cacheOwnerId: cacheOwner(scope) });
      return;
    }
    await (await database()).put('measureMaps', map);
  },
  async getMeasureMap(
    scoreId: string,
    scope?: RemoteCacheScope,
  ): Promise<LocalMeasureMap | undefined> {
    if (scope) {
      const row = await (await database()).get('remoteMeasureMaps', [cacheOwner(scope), scoreId]);
      return row ? withoutCacheOwner<LocalMeasureMap>(row) : undefined;
    }
    return (await database()).get('measureMaps', scoreId);
  },
  async deleteMeasureMap(scoreId: string, scope?: RemoteCacheScope): Promise<void> {
    if (scope) {
      await (await database()).delete('remoteMeasureMaps', [cacheOwner(scope), scoreId]);
      return;
    }
    await (await database()).delete('measureMaps', scoreId);
  },
  async listAnnotations(scoreId: string, scope?: RemoteCacheScope): Promise<LocalAnnotation[]> {
    if (scope) {
      const rows = await (
        await database()
      ).getAllFromIndex('remoteAnnotations', 'ownerScore', [cacheOwner(scope), scoreId]);
      return rows.map((row) => withoutCacheOwner<LocalAnnotation>(row));
    }
    return (await database()).getAllFromIndex('annotations', 'scoreId', scoreId);
  },
  async putAnnotation(annotation: LocalAnnotation, scope?: RemoteCacheScope): Promise<void> {
    if (scope) {
      await (
        await database()
      ).put('remoteAnnotations', { ...annotation, cacheOwnerId: cacheOwner(scope) });
      return;
    }
    await (await database()).put('annotations', annotation);
  },
  async setLocalAnnotationScope(
    id: string,
    scope: LocalAnnotation['scope'],
  ): Promise<LocalAnnotation> {
    const transaction = (await database()).transaction('annotations', 'readwrite');
    const current = await transaction.store.get(id);
    if (!current) throw new Error('이미 삭제된 필기입니다.');
    const updated = { ...current, scope, updatedAt: new Date().toISOString() };
    await transaction.store.put(updated);
    await transaction.done;
    return updated;
  },
  async deleteAnnotation(id: string, scope?: RemoteCacheScope): Promise<void> {
    if (scope) {
      await (await database()).delete('remoteAnnotations', [cacheOwner(scope), id]);
      return;
    }
    await (await database()).delete('annotations', id);
  },
  async replaceAnnotations(
    scoreId: string,
    annotations: LocalAnnotation[],
    scope?: RemoteCacheScope,
  ): Promise<void> {
    const db = await database();
    if (scope) {
      const owner = cacheOwner(scope);
      const transaction = db.transaction('remoteAnnotations', 'readwrite');
      const existingKeys = await transaction.store.index('ownerScore').getAllKeys([owner, scoreId]);
      await Promise.all(existingKeys.map((key) => transaction.store.delete(key)));
      await Promise.all(
        annotations.map((annotation) =>
          transaction.store.put({ ...annotation, cacheOwnerId: owner }),
        ),
      );
      await transaction.done;
      return;
    }
    const transaction = db.transaction('annotations', 'readwrite');
    const existingKeys = await transaction.store.index('scoreId').getAllKeys(scoreId);
    await Promise.all(existingKeys.map((key) => transaction.store.delete(key)));
    await Promise.all(annotations.map((annotation) => transaction.store.put(annotation)));
    await transaction.done;
  },
  async putPracticeLogs(
    repertoireItemId: string,
    logs: CachedPracticeLog[],
    scope: RemoteCacheScope,
  ): Promise<void> {
    await (
      await database()
    ).put('remotePracticeLogs', {
      cacheOwnerId: cacheOwner(scope),
      repertoireItemId,
      logs,
      updatedAt: new Date().toISOString(),
    });
  },
  async getPracticeLogs(
    repertoireItemId: string,
    scope: RemoteCacheScope,
  ): Promise<CachedPracticeLog[]> {
    return (
      (await (await database()).get('remotePracticeLogs', [cacheOwner(scope), repertoireItemId]))
        ?.logs ?? []
    );
  },
  async getPracticeLogSnapshot(
    repertoireItemId: string,
    scope: RemoteCacheScope,
  ): Promise<{ logs: CachedPracticeLog[]; updatedAt: string } | undefined> {
    const snapshot = await (
      await database()
    ).get('remotePracticeLogs', [cacheOwner(scope), repertoireItemId]);
    return snapshot ? { logs: snapshot.logs, updatedAt: snapshot.updatedAt } : undefined;
  },
  async putCalibration(calibration: DeviceCalibration): Promise<void> {
    await (await database()).put('calibrations', calibration);
  },
  async listCalibrations(deviceFingerprint: string): Promise<DeviceCalibration[]> {
    return (await database()).getAllFromIndex(
      'calibrations',
      'deviceFingerprint',
      deviceFingerprint,
    );
  },
};

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  const result = await navigator.storage?.estimate();
  if (!result?.quota) return null;
  return { usage: result.usage ?? 0, quota: result.quota };
}
