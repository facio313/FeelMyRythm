import { requireConcertAHz } from '@feelmyrythm/audio';
import { DatabaseUpgradeBlocked } from './databaseUpgrade';
import { mergePracticeLabels, type PracticeLabels } from './practiceLabels';
import { LocalTempoMapConflict } from './tempoMapMerge';
import { assertPlayableTempoMap, type PracticeLoop, type TempoMap } from '@feelmyrythm/core';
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
  tempoWarnings?: string[];
  accompanimentRevision?: string;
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
  unmappedNumbers?: number[];
  scoreId: string;
  measureNumberOffset: number;
  regions: Array<{
    id: string;
    page: number;
    measureNumber: number;
    rect: { x: number; y: number; w: number; h: number };
    noteColumns?: Array<{ quarters: number; x: number }>;
    layout?: 'fixed-960' | null;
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
  startMeasure?: number;
  practiceSpeedPercent?: number;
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
  /** Undefined only for pre-account installations. */
  ownerId?: string | null;
  outputLatencySec?: number;
  pendingSync?: boolean;
  serverCalibrationId?: string;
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
    assigneeDisplayName?: string;
    legacyAssignee?: string;
    updatedAt?: string;
    dueDate?: string;
    completed: boolean;
  }>;
  createdAt: string;
  updatedAt: string;
}

export type CachedTask = NonNullable<CachedPracticeLog['todos']>[number];

export type LocalTempoMap = TempoMap & { updatedAt?: string; name?: string; sourceId?: string };
type RemoteTempoMap = TempoMap & { cacheOwnerId: string; updatedAt?: string };
type RemoteScore = StoredScore & { cacheOwnerId: string; emptyMapSavedAt?: string };
type RemoteMeasureMap = LocalMeasureMap & { cacheOwnerId: string; mapSavedAt?: string };
type RemoteAnnotation = LocalAnnotation & { cacheOwnerId: string; cacheGeneration?: string };
type RemoteCacheStoreName =
  | 'remoteTempoMaps'
  | 'remoteScores'
  | 'remoteMeasureMaps'
  | 'remoteAnnotations'
  | 'remotePracticeLogs';

interface RecoveryEntry {
  kind: 'scores' | 'tempoMaps' | 'annotations' | 'measureMaps';
  data: unknown;
}

interface FmrDb extends DBSchema {
  legacyRecovery: { key: number; value: RecoveryEntry };

  tempoMaps: {
    key: string;
    value: LocalTempoMap;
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
    value: {
      repertoireItemId: string;
      logs: CachedPracticeLog[];
      updatedAt: string;
      personalJournal?: string;
    };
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
      unlinkedTodos?: CachedTask[];
      updatedAt: string;
    };
  };
}

let databasePromise: Promise<IDBPDatabase<FmrDb>> | null = null;
let retryBlockedOpening: (() => Promise<IDBPDatabase<FmrDb>>) | undefined;

function database(): Promise<IDBPDatabase<FmrDb>> {
  if (retryBlockedOpening) return retryBlockedOpening();
  if (databasePromise) return databasePromise;
  let signalUpgrade: () => void;
  const resumed = new Promise<void>((resolve) => {
    signalUpgrade = resolve;
  });
  function resumeOpening() {
    if (databasePromise === ready) {
      retryBlockedOpening = undefined;
      databasePromise = opening;
    }
    signalUpgrade();
  }
  let reportBlocked: (error: Error) => void;
  const blocked = new Promise<never>((_resolve, reject) => {
    reportBlocked = reject;
  });
  function forgetConnection() {
    if (databasePromise === ready || databasePromise === opening) {
      retryBlockedOpening = undefined;
      databasePromise = null;
    }
    signalUpgrade();
  }
  const opening = openDB<FmrDb>('feelmyrythm', 6, {
    blocked() {
      const error = new DatabaseUpgradeBlocked(resumed);
      // A close in another tab may be queued behind this retry. Only bound the wait for
      // 'upgradeneeded'. Rebuilding a large library after that may legitimately take time.
      retryBlockedOpening = () =>
        new Promise((resolve, reject) => {
          const timer = globalThis.setTimeout(() => reject(error), 1500);
          void resumed.then(() => {
            globalThis.clearTimeout(timer);
            resolve(opening);
          });
        });
      reportBlocked(error);
    },
    blocking(_currentVersion, _nextVersion, event) {
      (event.target as IDBDatabase).close();
      forgetConnection();
    },
    terminated: forgetConnection,
    upgrade(db, oldVersion, _newVersion, transaction) {
      resumeOpening();
      if (oldVersion < 6) db.createObjectStore('legacyRecovery', { autoIncrement: true });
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
          const recoverableIds = new Set<unknown>();
          const recovery = transaction.objectStore('legacyRecovery');
          const legacyScores = transaction.objectStore('scores');
          let scoreCursor = await legacyScores.openCursor();
          while (scoreCursor) {
            const score = scoreCursor.value;
            const local = score.repertoireItemId === 'local';
            if (
              local &&
              typeof score.id === 'string' &&
              score.id.trim() &&
              typeof score.name === 'string' &&
              typeof score.mimeType === 'string' &&
              typeof score.updatedAt === 'string' &&
              (score.kind === 'part' || score.kind === 'full') &&
              score.blob &&
              typeof score.blob === 'object'
            ) {
              localScoreIds.add(score.id);
            } else {
              if (local) {
                recoverableIds.add(score.id);
                await recovery.add({ kind: 'scores', data: score });
              }
              // Never retain or reassign an old row of unknown ownership.
              await scoreCursor.delete();
            }
            scoreCursor = await scoreCursor.continue();
          }

          const legacyTempoMaps = transaction.objectStore('tempoMaps');
          let tempoCursor = await legacyTempoMaps.openCursor();
          while (tempoCursor) {
            const map = tempoCursor.value;
            if (map.repertoireItemId !== 'local') await tempoCursor.delete();
            else if (
              typeof map.id !== 'string' ||
              !map.id.trim() ||
              !Array.isArray(map.sections) ||
              !map.sections.length
            ) {
              await recovery.add({ kind: 'tempoMaps', data: map });
              await tempoCursor.delete();
            }
            tempoCursor = await tempoCursor.continue();
          }

          const legacyMeasureMaps = transaction.objectStore('measureMaps');
          let measureCursor = await legacyMeasureMaps.openCursor();
          while (measureCursor) {
            const map = measureCursor.value;
            if (!localScoreIds.has(map.scoreId) || !Array.isArray(map.regions)) {
              if (recoverableIds.has(map.scoreId) || localScoreIds.has(map.scoreId))
                await recovery.add({ kind: 'measureMaps', data: map });
              await measureCursor.delete();
            }
            measureCursor = await measureCursor.continue();
          }

          const legacyAnnotations = transaction.objectStore('annotations');
          let annotationCursor = await legacyAnnotations.openCursor();
          while (annotationCursor) {
            const note = annotationCursor.value;
            if (
              !localScoreIds.has(note.scoreId) ||
              typeof note.id !== 'string' ||
              !note.payload ||
              typeof note.payload !== 'object'
            ) {
              if (recoverableIds.has(note.scoreId) || localScoreIds.has(note.scoreId))
                await recovery.add({ kind: 'annotations', data: note });
              await annotationCursor.delete();
            }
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
  void opening.then(resumeOpening, forgetConnection);
  return ready;
}

function cacheOwner(scope: RemoteCacheScope): string {
  if (!scope.userId.trim()) throw new Error('remote cache requires a user id');
  return scope.userId;
}

function withoutOwnerPrefix<T extends string[]>([, ...fields]: [string, ...T]): T {
  return fields;
}

function withoutCacheOwner<T>(
  value: T & { cacheOwnerId: string; emptyMapSavedAt?: string; mapSavedAt?: string },
): T {
  const { cacheOwnerId, emptyMapSavedAt, mapSavedAt, ...record } = value;
  void emptyMapSavedAt;
  void mapSavedAt;
  void cacheOwnerId;
  return record as T;
}

export type DownloadGroup = 'scores' | 'tempoMaps' | 'logs';
const DOWNLOAD_STORES: Record<DownloadGroup, RemoteCacheStoreName[]> = {
  scores: ['remoteScores', 'remoteMeasureMaps', 'remoteAnnotations'],
  tempoMaps: ['remoteTempoMaps'],
  logs: ['remotePracticeLogs'],
};

function ownerKeys(owner: string): IDBKeyRange {
  return IDBKeyRange.bound([owner], [owner, []], false, true);
}

export async function clearDownloads(scope: RemoteCacheScope, groups: readonly DownloadGroup[]) {
  const owner = cacheOwner(scope);
  const names = [...new Set(groups.flatMap((group) => DOWNLOAD_STORES[group]))];
  if (!names.length) return;
  const db = await database();
  // Every remote primary key starts with the account. One failed delete rolls
  // back the complete selection without reading any score blobs or local rows.
  const tx = db.transaction(names, 'readwrite');
  try {
    await Promise.all(names.map((name) => tx.objectStore(name).delete(ownerKeys(owner))));
    await tx.done;
  } catch (error) {
    try {
      tx.abort();
    } catch {
      /* Already aborted by the failed request. */
    }
    await tx.done.catch(() => undefined);
    throw error;
  }
}

export interface OfflinePiece {
  id: string;
  tempo?: string;
  scores: string[];
  journal: boolean;
}

export async function listDownloads(scope: RemoteCacheScope): Promise<OfflinePiece[]> {
  const owner = cacheOwner(scope);
  const db = await database();
  const tx = db.transaction(['remoteTempoMaps', 'remoteScores', 'remotePracticeLogs']);
  const result = new Map<string, OfflinePiece>();
  function piece(id: string) {
    const item: OfflinePiece = result.get(id) ?? { id, scores: [], journal: false };
    result.set(id, item);
    return item;
  }
  const range = ownerKeys(owner);
  // Use only index keys for scores. Fetching all score bodies can exhaust
  // memory before the user has a chance to clear the cache.
  let cursor = await tx.objectStore('remoteScores').index('scoreSummary').openKeyCursor(range);
  while (cursor) {
    const [, id, , name] = cursor.key;
    piece(id).scores.push(name);
    cursor = await cursor.continue();
  }
  let map = await tx.objectStore('remoteTempoMaps').index('cacheOwnerId').openCursor(owner);
  while (map) {
    const entry = map.value;
    piece(entry.repertoireItemId).tempo = entry.sections[0]?.label?.trim() || '템포맵';
    map = await map.continue();
  }
  for (const [, id] of await tx.objectStore('remotePracticeLogs').getAllKeys(range))
    piece(id).journal = true;
  await tx.done;
  return [...result.values()].filter((item) => item.id && item.id !== 'local');
}

export async function recoveryCount(): Promise<number> {
  return (await database()).count('legacyRecovery');
}

export async function exportLocalRecovery(): Promise<Blob> {
  const entries = await (await database()).getAll('legacyRecovery');
  // Preserve binary data even on WebKit, where IndexedDB uses byte containers.
  async function encode(value: unknown): Promise<unknown> {
    if (value instanceof Blob || value instanceof ArrayBuffer) {
      const bytes = new Uint8Array(value instanceof Blob ? await value.arrayBuffer() : value);
      const parts: string[] = [];
      for (let i = 0; i < bytes.length; i += 24_576) {
        parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24_576))));
      }
      return {
        type: value instanceof Blob ? value.type : 'application/octet-stream',
        base64: parts.join(''),
      };
    }
    if (Array.isArray(value)) return Promise.all(value.map(encode));
    if (value && typeof value === 'object') {
      const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const [key, item] of Object.entries(value)) result[key] = await encode(item);
      return result;
    }
    return value;
  }
  return new Blob([JSON.stringify({ version: 1, entries: await encode(entries) })], {
    type: 'application/json',
  });
}

export const localDb = {
  async deleteRemoteCache(scope: RemoteCacheScope): Promise<void> {
    return clearDownloads(scope, ['scores', 'tempoMaps', 'logs']);
  },
  async listTempoMaps(scope?: RemoteCacheScope): Promise<LocalTempoMap[]> {
    if (scope) {
      const rows = await (
        await database()
      ).getAllFromIndex('remoteTempoMaps', 'cacheOwnerId', cacheOwner(scope));
      return rows.map((row) => withoutCacheOwner<TempoMap & { updatedAt?: string }>(row));
    }
    return (await database()).getAll('tempoMaps');
  },
  async listLocalTempoLibrary() {
    const tx = (await database()).transaction(['scores', 'tempoMaps'], 'readonly');
    const maps = await tx.objectStore('tempoMaps').getAll();
    const titles = new Map<string, string[]>();
    let cursor = await tx.objectStore('scores').openCursor();
    while (cursor) {
      const { tempoMapId, name } = cursor.value;
      if (tempoMapId) {
        const linked = titles.get(tempoMapId) ?? [];
        linked.push(name);
        titles.set(tempoMapId, linked);
      }
      cursor = await cursor.continue();
    }
    await tx.done;
    return maps
      .filter((map) => map.repertoireItemId === 'local')
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
      .map((map) => ({ map, linked: titles.get(map.id) ?? [] }));
  },
  async deleteUnlinkedTempoMap(id: string, expectedRevision: number) {
    const tx = (await database()).transaction(['scores', 'tempoMaps'], 'readwrite');
    const maps = tx.objectStore('tempoMaps');
    const map = await maps.get(id);
    if (map?.revision !== expectedRevision || map.repertoireItemId !== 'local') {
      await tx.done;
      throw new LocalTempoMapConflict(map);
    }
    let cursor = await tx.objectStore('scores').openCursor();
    while (cursor) {
      if (cursor.value.tempoMapId === id) {
        const title = cursor.value.name;
        await tx.done;
        throw new Error(title + ' 악보의 템포맵 연결을 먼저 해제하세요.');
      }
      cursor = await cursor.continue();
    }
    await Promise.all([maps.delete(id), tx.done]);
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
  async putTempoMap(
    map: LocalTempoMap,
    scope?: RemoteCacheScope,
    expectedRevision?: number | null,
  ): Promise<void> {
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
    const transaction = (await database()).transaction('tempoMaps', 'readwrite');
    const current = await transaction.store.get(map.id);
    if (expectedRevision !== undefined) {
      if ((current?.revision ?? null) !== expectedRevision) {
        await transaction.done;
        throw new LocalTempoMapConflict(current);
      }
    }
    await Promise.all([
      transaction.store.put({
        ...(current?.name ? { name: current.name } : {}),
        ...(current?.sourceId ? { sourceId: current.sourceId } : {}),
        ...map,
        updatedAt: new Date().toISOString(),
      }),
      transaction.done,
    ]);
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
    const range =
      !scope && repertoireItemId === 'local'
        ? IDBKeyRange.bound(['local'], ['local;'], false, true)
        : IDBKeyRange.bound(prefix, [...prefix, []], false, true);
    const items = new Map<string, LocalScoreSummary>();
    let cursor = await tx.store.index('scoreSummary').openKeyCursor(range);
    while (cursor) {
      const key = cursor.key;
      const [repertoire, id, name, kind, mimeType, updatedAt] =
        key.length === 7 ? withoutOwnerPrefix(key) : key;
      if (
        scope ||
        repertoire === repertoireItemId ||
        (repertoireItemId === 'local' && repertoire.startsWith('local:'))
      ) {
        items.set(id, { id, repertoireItemId: repertoire, name, kind, mimeType, updatedAt });
      }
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
  async getScoreSettings(id: string, scope?: RemoteCacheScope) {
    const db = await database();
    if (scope) {
      const owner = cacheOwner(scope);
      const tx = db.transaction(['remoteScores', 'remoteMeasureMaps']);
      const [record, map] = await Promise.all([
        tx.objectStore('remoteScores').get([owner, id]),
        tx.objectStore('remoteMeasureMaps').get([owner, id]),
        tx.done,
      ]);
      return {
        score: record && restoreScore(withoutCacheOwner<StoredScore>(record)),
        map: map && withoutCacheOwner<LocalMeasureMap>(map),
        mapSavedAt: map ? map.mapSavedAt : record?.emptyMapSavedAt,
      };
    }
    const tx = db.transaction(['scores', 'measureMaps']);
    const [record, map] = await Promise.all([
      tx.objectStore('scores').get(id),
      tx.objectStore('measureMaps').get(id),
      tx.done,
    ]);
    return { score: record && restoreScore(record), map };
  },
  async putScoreSettings(
    score: LocalScore,
    map: LocalMeasureMap | undefined,
    scope?: RemoteCacheScope,
  ): Promise<void> {
    if (map && map.scoreId !== score.id)
      throw new Error('악보와 마디 맵의 ID가 일치하지 않습니다.');
    const db = await database();
    await writeScoreFiles(async (bytes) => {
      const record = await storeScore(score, bytes);
      const tx = db.transaction(
        scope ? ['remoteScores', 'remoteMeasureMaps'] : ['scores', 'measureMaps'],
        'readwrite',
      );
      try {
        if (scope) {
          const owner = cacheOwner(scope);
          const mapSavedAt = new Date().toISOString();
          // A confirmed empty map has no row of its own. Record it with this exact original.
          await tx.objectStore('remoteScores').put({
            ...record,
            cacheOwnerId: owner,
            ...(map ? {} : { emptyMapSavedAt: mapSavedAt }),
          });
          if (map)
            await tx
              .objectStore('remoteMeasureMaps')
              .put({ ...map, cacheOwnerId: owner, mapSavedAt });
          else await tx.objectStore('remoteMeasureMaps').delete([owner, score.id]);
        } else {
          await tx.objectStore('scores').put(record);
          if (map) await tx.objectStore('measureMaps').put(map);
          else await tx.objectStore('measureMaps').delete(score.id);
        }
        await tx.done;
      } catch (error) {
        // DataCloneError can be thrown before a request exists, leaving the first write pending.
        if (!tx.error) {
          try {
            tx.abort();
          } catch (abortError) {
            if (!(abortError instanceof DOMException && abortError.name === 'InvalidStateError'))
              throw abortError;
          }
        }
        await tx.done.catch(() => undefined);
        throw error;
      }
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
    // The summary owns mutable labels. Keep immutable settings and large files untouched
    // when organizing a version, even on devices that no longer allow Blob writes.
    const tx = (await database()).transaction(['practiceVersionSummaries', 'practiceVersions']);
    const [summary, row] = await Promise.all([
      tx.objectStore('practiceVersionSummaries').get(id),
      tx.objectStore('practiceVersions').get(id),
      tx.done,
    ]);
    if (!row || !summary || row.scoreId !== summary.scoreId) return undefined;
    const { name, group, tags } = summary;
    return restoreVersion({ ...row, name, group, tags });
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
          startMeasure: version.startMeasure,
          practiceSpeedPercent: version.practiceSpeedPercent ?? 100,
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
    labels: PracticeLabels,
    original?: PracticeLabels,
    signal?: AbortSignal,
  ): Promise<void> {
    const db = await database();
    if (signal?.aborted) throw new DOMException('정리를 중지했습니다.', 'AbortError');
    const tx = db.transaction(['practiceVersionSummaries', 'practiceVersions'], 'readwrite');
    const cancel = () => {
      try {
        tx.abort();
      } catch (error) {
        // It may already have committed. In that case tx.done below is authoritative.
        if (!(error instanceof DOMException && error.name === 'InvalidStateError')) throw error;
      }
    };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      const summaries = tx.objectStore('practiceVersionSummaries');
      const [summary, versionKey] = await Promise.all([
        summaries.get(id),
        tx.objectStore('practiceVersions').getKey(id),
      ]);
      if (!summary || !versionKey)
        throw new Error('정리할 연습 버전을 찾지 못했습니다. 다른 창에서 삭제했을 수 있습니다.');
      const merged = mergePracticeLabels(summary, labels, original ?? summary);
      if (
        summary.name !== merged.name ||
        summary.group !== merged.group ||
        JSON.stringify(summary.tags) !== JSON.stringify(merged.tags)
      ) {
        await summaries.put({ ...summary, ...merged });
      }
    } finally {
      try {
        await tx.done;
      } finally {
        signal?.removeEventListener('abort', cancel);
      }
    }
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
  async connectLocalScoreTempo(
    scoreId: string,
    expected: string | undefined,
    target: string | TempoMap | undefined,
  ): Promise<LocalScore> {
    const db = await database();
    const tx = db.transaction(['scores', 'tempoMaps'], 'readwrite');
    const scores = tx.objectStore('scores');
    const maps = tx.objectStore('tempoMaps');
    const score = await scores.get(scoreId);
    if (!score) throw new Error('연결할 악보를 찾지 못했습니다.');
    if (score.tempoMapId !== expected)
      throw new Error('다른 창에서 템포맵 연결이 변경되었습니다. 새로고침한 후 다시 선택하세요.');
    if (target) {
      const map = typeof target === 'string' ? await maps.get(target) : target;
      if (!map) throw new Error('연결할 템포맵을 찾지 못했습니다.');
      assertPlayableTempoMap(map);
      score.tempoMapId = map.id;
    } else delete score.tempoMapId;
    score.updatedAt = new Date().toISOString();
    await Promise.all([
      typeof target === 'object' ? maps.add({ ...target, updatedAt: score.updatedAt }) : undefined,
      scores.put(score),
      tx.done,
    ]);
    return restoreScore(score);
  },
  async setLocalScoreAccompaniment(
    scoreId: string,
    source: LocalScore['accompaniment'],
    suggestedMap?: TempoMap,
    expected?: Pick<LocalScore, 'accompanimentRevision' | 'tempoMapId'>,
  ): Promise<LocalScore> {
    const db = await database();
    return writeScoreFiles(async (bytes) => {
      const companion = source && (await storeCompanion(source, bytes));
      const tx = db.transaction(['scores', 'tempoMaps'], 'readwrite');
      const scores = tx.objectStore('scores');
      const score = await scores.get(scoreId);
      if (!score) throw new Error('연결할 악보를 찾지 못했습니다.');
      if (
        expected &&
        (score.accompanimentRevision !== expected.accompanimentRevision ||
          (score.tempoMapId !== expected.tempoMapId &&
            !score.tempoMapId &&
            source &&
            !suggestedMap))
      )
        throw new Error('다른 창에서 연결이 변경되었습니다. 악보를 새로고침하고 다시 선택하세요.');
      score.accompanimentRevision = crypto.randomUUID();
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
      ).put('remoteMeasureMaps', {
        ...map,
        cacheOwnerId: cacheOwner(scope),
        mapSavedAt: new Date().toISOString(),
      });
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
  async listAnnotations(
    scoreId: string,
    scope?: RemoteCacheScope,
    expectedGeneration?: string,
  ): Promise<LocalAnnotation[]> {
    if (scope) {
      const rows = await (
        await database()
      ).getAllFromIndex('remoteAnnotations', 'ownerScore', [cacheOwner(scope), scoreId]);
      if (
        expectedGeneration !== undefined &&
        (!rows.length || rows.some((row) => row.cacheGeneration !== expectedGeneration))
      ) {
        throw new Error('필기 목록과 사본의 저장 시점이 다릅니다. 연결 후 다시 동기화하세요.');
      }
      return rows.map(({ cacheGeneration, ...row }) => {
        void cacheGeneration;
        return withoutCacheOwner<LocalAnnotation>(row);
      });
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
    snapshot?: { generation: string; isCurrent: () => boolean },
  ): Promise<void> {
    const db = await database();
    if (scope) {
      const owner = cacheOwner(scope);
      const transaction = db.transaction('remoteAnnotations', 'readwrite');
      const existingKeys = await transaction.store.index('ownerScore').getAllKeys([owner, scoreId]);
      // An older tab can acquire this transaction after a newer withdrawal committed.
      // Check ownership once the write lock is held, before deleting any rows.
      if (snapshot && !snapshot.isCurrent()) {
        await transaction.done;
        return;
      }
      await Promise.all(existingKeys.map((key) => transaction.store.delete(key)));
      await Promise.all(
        annotations.map((annotation) =>
          transaction.store.put({
            ...annotation,
            cacheOwnerId: owner,
            ...(snapshot ? { cacheGeneration: snapshot.generation } : {}),
          }),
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
  async readPersonalJournal(id: string): Promise<string | undefined> {
    return (await localDb.readPersonalJournalSnapshot(id))?.personalJournal;
  },
  async readPersonalJournalSnapshot(id: string) {
    return (await database()).get('practiceLogs', 'personal:' + id);
  },
  async updatePersonalJournal(id: string, change: (current: string | undefined) => string) {
    // A Web Lock cannot force another WebKit process to see a just-written
    // localStorage value. Read and replace the authoritative record in one transaction.
    const key = 'personal:' + id;
    const db = await database();
    const tx = db.transaction('practiceLogs', 'readwrite');
    try {
      const latest = await tx.store.get(key);
      if (latest && typeof latest.personalJournal !== 'string')
        throw new Error('기존 일지의 형식을 확인해 주세요.');
      const next = change(latest?.personalJournal);
      await tx.store.put({
        repertoireItemId: key,
        logs: [],
        personalJournal: next,
        // A save followed by a delete in the same clock tick must still
        // invalidate any interrupted draft based on the earlier journal.
        updatedAt: new Date(
          Math.max(Date.now(), (Date.parse(latest?.updatedAt ?? '') || 0) + 1),
        ).toISOString(),
      });
      await tx.done;
    } catch (error) {
      await tx.done.catch(() => undefined);
      throw error;
    }
  },
  async putPracticeLogs(
    repertoireItemId: string,
    logs: CachedPracticeLog[],
    scope: RemoteCacheScope,
    unlinkedTodos?: CachedTask[],
    guard?: { previousAt: string | undefined; signal: AbortSignal },
  ): Promise<void> {
    const owner = cacheOwner(scope);
    const tx = (await database()).transaction('remotePracticeLogs', 'readwrite');
    const previous = await tx.store.get([owner, repertoireItemId]);
    if (guard && (guard.signal.aborted || previous?.updatedAt !== guard.previousAt)) {
      await tx.done;
      return;
    }
    // A score marker request does not include task data. An explicit empty
    // task list from the journal, on the other hand, replaces the old list.
    const byId = new Map(previous?.logs.map((log) => [log.id, log.todos]));
    await tx.store.put({
      cacheOwnerId: owner,
      repertoireItemId,
      logs: logs.map((log) => {
        const tasks = log.todos ?? byId.get(log.id);
        return tasks ? { ...log, todos: tasks } : log;
      }),
      unlinkedTodos: unlinkedTodos ?? previous?.unlinkedTodos ?? [],
      // Two tabs can finish within the same clock tick. A late denial must not remove a newer copy.
      updatedAt: new Date(
        Math.max(Date.now(), (Date.parse(previous?.updatedAt ?? '') || 0) + 1),
      ).toISOString(),
    });
    await tx.done;
  },
  async deletePracticeLogSnapshot(
    repertoireItemId: string,
    scope: RemoteCacheScope,
    previousAt: string,
    signal: AbortSignal,
  ): Promise<void> {
    const key: [string, string] = [cacheOwner(scope), repertoireItemId];
    const tx = (await database()).transaction('remotePracticeLogs', 'readwrite');
    const current = await tx.store.get(key);
    if (!signal.aborted && current?.updatedAt === previousAt) await tx.store.delete(key);
    await tx.done;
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
  ): Promise<
    { logs: CachedPracticeLog[]; unlinkedTodos: CachedTask[]; updatedAt: string } | undefined
  > {
    const snapshot = await (
      await database()
    ).get('remotePracticeLogs', [cacheOwner(scope), repertoireItemId]);
    return snapshot
      ? {
          logs: snapshot.logs,
          unlinkedTodos: snapshot.unlinkedTodos ?? [],
          updatedAt: snapshot.updatedAt,
        }
      : undefined;
  },
  async putCalibration(
    calibration: DeviceCalibration,
    options?: { source: 'refresh' | 'ack'; expectedAt?: string },
  ): Promise<void> {
    const tx = (await database()).transaction('calibrations', 'readwrite');
    const existing = await tx.store.get(calibration.id);
    if (options?.source === 'ack' && existing?.updatedAt !== options.expectedAt) {
      await tx.done;
      return;
    }
    if (
      options?.source === 'refresh' &&
      existing &&
      (existing.pendingSync || Date.parse(existing.updatedAt) >= Date.parse(calibration.updatedAt))
    ) {
      await tx.done;
      return;
    }
    await tx.store.put(calibration);
    await tx.done;
  },
  async listCalibrations(deviceFingerprint?: string): Promise<DeviceCalibration[]> {
    if (deviceFingerprint === undefined) return (await database()).getAll('calibrations');
    return (await database()).getAllFromIndex(
      'calibrations',
      'deviceFingerprint',
      deviceFingerprint,
    );
  },
};

export async function storageEstimate(): Promise<{
  usage: number | null;
  quota: number | null;
} | null> {
  if (typeof navigator.storage?.estimate !== 'function') return null;
  const result = await navigator.storage.estimate();
  const available = (n?: number) =>
    typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
  return { usage: available(result?.usage), quota: available(result?.quota) };
}
