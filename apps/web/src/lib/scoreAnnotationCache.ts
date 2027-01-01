import { localDb, type RemoteCacheScope } from './localDb';
import type { VersionedAnnotation } from './scoreApi';

type Index = {
  state: 'ready' | 'writing' | 'revoked';
  ids: string[];
  generation: string;
  tagged?: true;
  savedAt?: string;
};

function indexKey(repertoireId: string, scope: RemoteCacheScope) {
  return 'fmr.score-notes.v1.' + JSON.stringify([scope.userId, repertoireId]);
}

const pending = new Map<string, Promise<void>>();
const blocked = new Set<string>();

function readIndex(key: string): Index | undefined {
  const raw = localStorage.getItem(key);
  if (!raw) return;
  const parsed = JSON.parse(raw) as Index;
  if (!Array.isArray(parsed.ids) || parsed.ids.some((id) => typeof id !== 'string')) {
    throw new Error('기기의 필기 목록을 확인하지 못했습니다.');
  }
  return parsed;
}

function writeIndex(key: string, index: Index) {
  try {
    localStorage.setItem(key, JSON.stringify(index));
  } catch (reason) {
    // A previously successful snapshot must not become readable after a failed withdrawal.
    blocked.add(key);
    localStorage.removeItem(key);
    throw reason;
  }
}

export function scoreAccessRevoked(repertoireId: string, scope: RemoteCacheScope): boolean {
  return readIndex(indexKey(repertoireId, scope))?.state === 'revoked';
}

export async function invalidateScoreAccess(repertoireId: string, scope: RemoteCacheScope) {
  const key = indexKey(repertoireId, scope);
  blocked.add(key);
  let indexError: Error | undefined;
  let ids: string[] = [];
  try {
    ids = readIndex(key)?.ids ?? [];
    writeIndex(key, { state: 'revoked', ids, generation: crypto.randomUUID() });
  } catch (error) {
    indexError =
      error instanceof Error
        ? error
        : new Error('기기의 필기 목록을 갱신하지 못했습니다.', { cause: error });
  }
  await pending.get(key)?.catch(() => undefined);
  const originals = await localDb.listCachedScoreIds(repertoireId, scope);
  await Promise.all(
    [...new Set([...ids, ...originals])].map((id) => localDb.deleteScore(id, scope)),
  );
  if (indexError) throw indexError;
}

export async function readScoreAnnotations(repertoireId: string, scope: RemoteCacheScope) {
  return (await readScoreAnnotationSnapshot(repertoireId, scope))?.notes;
}

export async function readScoreAnnotationSnapshot(repertoireId: string, scope: RemoteCacheScope) {
  const key = indexKey(repertoireId, scope);
  const index = readIndex(key);
  if (blocked.has(key) || index?.state !== 'ready') return;
  const notes = (
    await Promise.all(
      index.ids.map((id) =>
        localDb.listAnnotations(id, scope, index.tagged ? index.generation : undefined),
      ),
    )
  ).flat();
  if (blocked.has(key) || readIndex(key)?.generation !== index.generation) return;
  return { notes, savedAt: index.savedAt };
}

// A full list includes measure anchors on parts whose originals were never downloaded.
// Mark it unavailable before the first async write, including across a tab restart.
export async function cacheScoreAnnotations(
  repertoireId: string,
  scope: RemoteCacheScope,
  notes: VersionedAnnotation[],
  fullSync = false,
): Promise<void> {
  const key = indexKey(repertoireId, scope);
  const previous = readIndex(key);
  if (previous?.state === 'revoked' && !fullSync) return;
  const ids = [...new Set(notes.map((note) => note.scoreId))];
  const touched = [...new Set([...ids, ...(previous?.ids ?? [])])];
  const generation = crypto.randomUUID();
  const marker: Index = { state: 'writing', ids: touched, generation };
  const snapshot = { generation, isCurrent: () => readIndex(key)?.generation === generation };
  writeIndex(key, marker);
  const predecessor = pending.get(key);
  const operation = (async () => {
    await predecessor?.catch(() => undefined);
    if (!snapshot.isCurrent()) return;
    const groups = new Map<string, VersionedAnnotation[]>();
    for (const note of notes) {
      const group = groups.get(note.scoreId) ?? [];
      group.push(note);
      groups.set(note.scoreId, group);
    }
    for (const id of touched) {
      if (!snapshot.isCurrent()) return;
      const replace = () => localDb.replaceAnnotations(id, groups.get(id) ?? [], scope, snapshot);
      try {
        await replace();
      } catch {
        if (!snapshot.isCurrent()) return;
        await replace();
      }
    }
    if (snapshot.isCurrent()) {
      writeIndex(key, {
        state: 'ready',
        ids,
        generation,
        tagged: true,
        savedAt: new Date().toISOString(),
      });
      blocked.delete(key);
    }
  })();
  pending.set(key, operation);
  try {
    await operation;
  } finally {
    if (pending.get(key) === operation) pending.delete(key);
  }
}
