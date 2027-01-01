import type { Page } from '@playwright/test';

export const repertoireId = '44444444-4444-4444-8444-444444444444';
export const timestamp = '2026-08-14T12:00:00Z';

export const authState = {
  tokens: {
    accessToken: 'editor-e2e-access',
    refreshToken: 'editor-e2e-refresh',
    tokenType: 'bearer',
  },
  user: {
    id: 'leader-1',
    email: 'leader@example.test',
    displayName: 'Editor Leader',
    emailVerifiedAt: timestamp,
    hasPassword: true,
  },
};

export async function installAuthSession(page: Page) {
  await page.addInitScript((session) => {
    localStorage.setItem('fmr.auth.session.v1', JSON.stringify(session));
  }, authState);
}

export function tempoMap(revision: number, bpm: number, id = 'server-map') {
  return {
    id,
    repertoireItemId: repertoireId,
    revision,
    totalMeasures: 100,
    sections: [
      {
        id: `${id}-section`,
        label: 'A',
        startMeasure: 1,
        endMeasure: 100,
        timeSignature: { num: 4, denom: 4 },
        bpm,
        beatUnit: 'quarter',
        accentPattern: [2, 1, 1, 1],
        subdivision: 1,
      },
    ],
    jumps: [],
    countIn: { measures: 1, useSectionMeter: true },
  };
}

export function serverTempoMap(data: ReturnType<typeof tempoMap>) {
  return {
    id: data.id,
    repertoireId,
    revision: data.revision,
    data,
    createdById: authState.user.id,
    createdAt: timestamp,
  };
}

export async function readCachedTempoMaps(page: Page, cacheOwnerId?: string) {
  return page.evaluate(
    ({ ownerId }) =>
      new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
        const openRequest = indexedDB.open('feelmyrythm');
        openRequest.onerror = () =>
          reject(openRequest.error ?? new Error('Failed to open the E2E IndexedDB database'));
        openRequest.onsuccess = () => {
          const database = openRequest.result;
          try {
            const storeName = ownerId ? 'remoteTempoMaps' : 'tempoMaps';
            const transaction = database.transaction(storeName, 'readonly');
            const request = transaction.objectStore(storeName).getAll();
            request.onerror = () =>
              reject(request.error ?? new Error('Failed to read the saved E2E tempo maps'));
            request.onsuccess = () => {
              const records = request.result as Array<Record<string, unknown>>;
              resolve(
                ownerId ? records.filter((record) => record.cacheOwnerId === ownerId) : records,
              );
            };
            transaction.oncomplete = () => database.close();
          } catch (error) {
            database.close();
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        };
      }),
    { ownerId: cacheOwnerId },
  );
}

export async function seedCachedTempoMap(
  page: Page,
  cached: ReturnType<typeof tempoMap> & { updatedAt?: string },
  cacheOwnerId?: string,
) {
  await page.evaluate(
    ({ ownerId, value }) =>
      new Promise<void>((resolve, reject) => {
        const openRequest = indexedDB.open('feelmyrythm');
        openRequest.onerror = () =>
          reject(openRequest.error ?? new Error('Failed to open the E2E IndexedDB database'));
        openRequest.onsuccess = () => {
          const database = openRequest.result;
          try {
            const storeName = ownerId ? 'remoteTempoMaps' : 'tempoMaps';
            const transaction = database.transaction(storeName, 'readwrite');
            transaction.objectStore(storeName).put(
              ownerId
                ? {
                    ...value,
                    cacheOwnerId: ownerId,
                  }
                : value,
            );
            transaction.oncomplete = () => {
              database.close();
              resolve();
            };
            transaction.onerror = () =>
              reject(transaction.error ?? new Error('Failed to seed the E2E IndexedDB database'));
          } catch (error) {
            database.close();
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        };
      }),
    { ownerId: cacheOwnerId, value: cached },
  );
}
