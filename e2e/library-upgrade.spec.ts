import { expect, test } from '@playwright/test';

test('opens an existing musician’s score after an older tab releases the library upgrade', async ({
  context,
  page,
  browserName,
}) => {
  const olderTab = await context.newPage();
  await olderTab.route('**/previous-library', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Previous library</title>' }),
  );
  await olderTab.goto('/feelmyrythm/previous-library');
  await olderTab.evaluate(
    async (previousVersion) => {
      const canvas = document.createElement('canvas');
      const image = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No fixture image')))),
      );
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('feelmyrythm', previousVersion);
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore('scores', { keyPath: 'id' }).createIndex(
            'repertoireItemId',
            'repertoireItemId',
          );
          db.createObjectStore('remoteScores', { keyPath: ['cacheOwnerId', 'id'] }).createIndex(
            'ownerRepertoire',
            ['cacheOwnerId', 'repertoireItemId'],
          );
          if (previousVersion === 4) {
            db.createObjectStore('practiceVersionSummaries', { keyPath: 'id' }).createIndex(
              'scoreId',
              'scoreId',
            );
            db.createObjectStore('practiceVersions', { keyPath: 'id' });
          }
          db.createObjectStore('measureMaps', { keyPath: 'scoreId' });
          db.createObjectStore('annotations', { keyPath: 'id' }).createIndex('scoreId', 'scoreId');
          db.createObjectStore('tempoMaps', { keyPath: 'id' }).createIndex(
            'repertoireItemId',
            'repertoireItemId',
          );
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Cannot open old library'));
      });
      // Private WebKit profiles use the byte representation supported by v4.
      const blob =
        previousVersion === 4 ? { fileBytes: await image.arrayBuffer(), type: image.type } : image;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('scores', 'readwrite');
        tx.objectStore('scores').put({
          id: 'quartet',
          repertoireItemId: 'local',
          kind: 'part',
          name: 'Quartet',
          instrument: 'Viola',
          mimeType: 'image/png',
          blob,
          updatedAt: new Date().toISOString(),
        });
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('Cannot seed old score'));
      });
      window.addEventListener('pagehide', () => db.close(), { once: true });
    },
    browserName === 'webkit' ? 4 : 3,
  );
  await page.goto('/feelmyrythm/scores');
  const panel = page.locator('.score-data-message').filter({ hasText: '다른 탭' });
  await expect(panel).toBeVisible();
  await olderTab.close();
  await panel.getByRole('button', { name: /다시/ }).click();
  await expect(page.getByRole('tab', { name: 'Viola' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('내 연습 라이브러리', { exact: true })).toBeVisible();
});
