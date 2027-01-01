import { readFile } from 'node:fs/promises';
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
        const stores =
          previousVersion === 4
            ? ['scores', 'practiceVersions', 'practiceVersionSummaries']
            : ['scores'];
        const tx = db.transaction([...stores, 'remoteScores'], 'readwrite');
        // Building both new indexes must not abort when the previous catalog is large.
        const remote = tx.objectStore('remoteScores');
        for (let i = 0; i < 2048; i++) {
          remote.put({
            cacheOwnerId: 'existing-member',
            id: 'part-' + i,
            repertoireItemId: 'piece-' + Math.floor(i / 8),
            name: 'Study ' + i,
            instrument: 'Cello',
            kind: 'part',
            mimeType: 'image/png',
            updatedAt: '2026-01-01T00:00:00.000Z',
            blob,
          });
        }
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
        if (previousVersion === 4) {
          const summary = {
            id: 'legacy',
            scoreId: 'quartet',
            name: '이전 연습',
            group: '모임',
            tags: ['1, 2악장'],
            createdAt: '2026-11-01T11:00:00Z',
          };
          tx.objectStore('practiceVersionSummaries').add(summary);
          tx.objectStore('practiceVersions').add({
            ...summary,
            startMeasure: 3,
            withCountIn: false,
            practiceSpeedPercent: 65,
            selectedPartIds: [],
            tempoMap: {
              id: 'saved-map',
              repertoireItemId: 'local',
              revision: 1,
              totalMeasures: 8,
              jumps: [],
              countIn: { measures: 1, useSectionMeter: true },
              sections: [
                {
                  id: 'piece',
                  startMeasure: 1,
                  endMeasure: 8,
                  timeSignature: { num: 4, denom: 4 },
                  bpm: 100,
                  beatUnit: 'quarter',
                },
              ],
            },
            accompaniment: {
              name: 'duet.xml',
              xml: {
                type: 'application/vnd.recordare.musicxml+xml',
                fileBytes: new TextEncoder().encode('<score-partwise><part-list/></score-partwise>')
                  .buffer,
              },
            },
          });
        }
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('Cannot seed old score'));
      });
      window.addEventListener('pagehide', () => db.close(), { once: true });
    },
    browserName === 'webkit' ? 4 : 3,
  );
  const lastReader = await context.newPage();
  await lastReader.route('**/last-reader', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Last reader</title>' }),
  );
  await lastReader.goto('/feelmyrythm/last-reader');
  await lastReader.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('feelmyrythm');
        open.onerror = () => reject(open.error ?? new Error('Could not open the last reader'));
        open.onsuccess = () => {
          const db = open.result;
          db.onversionchange = () => {
            document.title = 'Waiting to close';
          };
          window.addEventListener('pagehide', () => db.close(), { once: true });
          resolve();
        };
      }),
  );
  await page.goto('/feelmyrythm/scores');
  const panel = page.locator('.score-data-message').filter({ hasText: '다른 탭' });
  await expect(panel).toBeVisible();
  await expect(lastReader).toHaveTitle('Waiting to close');
  await olderTab.close();
  await expect(panel).toBeVisible();
  // The last reader can still be closing when the user retries. No second click is needed.
  await panel.getByRole('button', { name: /다시/ }).click();
  await lastReader.close();
  await expect(page.getByRole('tab', { name: 'Viola' })).toHaveAttribute('aria-selected', 'true');
  await expect(panel).toHaveCount(0);
  const counts = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('feelmyrythm');
      open.onerror = () => reject(open.error ?? new Error('Could not reopen the upgraded library'));
      open.onsuccess = () => resolve(open.result);
    });
    try {
      const store = db.transaction('remoteScores').objectStore('remoteScores');
      return await Promise.all(
        ['scoreSummary', 'scoreInstrument'].map(
          (name) =>
            new Promise<number>((resolve, reject) => {
              const request = store.index(name).count();
              request.onsuccess = () => resolve(request.result);
              request.onerror = () =>
                reject(request.error ?? new Error('Could not count migrated scores'));
            }),
        ),
      );
    } finally {
      db.close();
    }
  });
  expect(counts).toEqual([2048, 2048]);
  const library = page.getByText('내 연습 라이브러리', { exact: true });
  await expect(library).toBeVisible();
  if (browserName === 'webkit') {
    await library.click();
    await page.getByRole('searchbox', { name: '연습 버전 검색' }).fill('#1, 2악장');
    await page.getByRole('button', { name: '이전 연습 버전 열기' }).click();
    await expect(page.getByText('연습 버전 · 이전 연습', { exact: true })).toBeVisible();
    await expect(page.getByText('연습 속도 · 65%', { exact: true })).toBeVisible();
    await expect(page.getByLabel('시작 전 예비박')).not.toBeChecked();
    await page.getByRole('button', { name: '이전 연습 버전 정리' }).click();
    await expect(page.getByRole('textbox', { name: '바꿀 태그' })).toHaveValue('"1, 2악장"');
    await page.getByRole('textbox', { name: '바꿀 버전 이름' }).fill('새 이름');
    await page.getByRole('button', { name: '분류 저장' }).click();
    await expect(page.getByRole('button', { name: '새 이름 버전 열기' })).toBeDisabled();
    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: /새 이름 버전 삭제/ }).click();
    await expect(page).not.toHaveURL(/practiceVersion/);
    await expect(page.getByRole('tab', { name: 'Viola' })).toHaveAttribute('aria-selected', 'true');
  }
});

test('keeps a readable v2 score and exports only identifiable damaged personal rows', async ({
  page,
  browserName,
}) => {
  await page.route('**/before-v2-upgrade', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Old device</title>' }),
  );
  await page.goto('/feelmyrythm/before-v2-upgrade');
  const bytes = [0, 1, 2, 10, 254, 255];
  await page.evaluate(
    async ({ binary, useBytes }) => {
      const canvas = document.createElement('canvas');
      const image = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No image')))),
      );
      const blob = useBytes ? { fileBytes: await image.arrayBuffer(), type: image.type } : image;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('feelmyrythm', 2);
        req.onupgradeneeded = () => {
          for (const name of ['scores', 'tempoMaps']) {
            req.result
              .createObjectStore(name, { keyPath: 'id' })
              .createIndex('repertoireItemId', 'repertoireItemId');
          }
          req.result
            .createObjectStore('annotations', { keyPath: 'id' })
            .createIndex('scoreId', 'scoreId');
          req.result.createObjectStore('measureMaps', { keyPath: 'scoreId' });
          req.result.createObjectStore('practiceLogs', { keyPath: 'repertoireItemId' });
          req.result
            .createObjectStore('calibrations', { keyPath: 'id' })
            .createIndex('deviceFingerprint', 'deviceFingerprint');
        };
        req.onerror = () => reject(req.error ?? new Error('Cannot prepare v2'));
        req.onsuccess = () => resolve(req.result);
      });
      try {
        const tx = db.transaction(
          ['scores', 'tempoMaps', 'measureMaps', 'annotations', 'practiceLogs'],
          'readwrite',
        );
        const scores = tx.objectStore('scores');
        const updatedAt = '2026-03-04T05:06:07.000Z';
        const score = {
          id: 'visible-study',
          repertoireItemId: 'local',
          name: 'Local study',
          instrument: 'Viola',
          kind: 'part',
          mimeType: 'image/png',
          updatedAt,
          blob,
        };
        scores.put(score);
        const content = new Uint8Array(binary);
        const damaged = useBytes
          ? { fileBytes: content.buffer, type: image.type }
          : new Blob([content], { type: image.type });
        scores.put({ ...score, id: 'damaged-local', name: undefined, blob: damaged });
        scores.put({ ...score, id: 'remote-old', repertoireItemId: 'other-library' });
        scores.put({ id: 'unknown-origin', name: 'Unknown owner' });
        const tempos = tx.objectStore('tempoMaps');
        tempos.put({ id: 'damaged-map', repertoireItemId: 'local', sections: [] });
        tempos.put({ id: 'unknown-map' });
        for (const [scoreId, text] of [
          ['visible-study', 'Local ink'],
          ['damaged-local', 'Recover ink'],
          ['remote-old', 'Remote ink'],
          ['unknown-origin', 'Unattributed'],
        ] as const) {
          tx.objectStore('measureMaps').put({
            scoreId,
            measureNumberOffset: 0,
            regions: [],
            updatedAt,
          });
          tx.objectStore('annotations').put({
            id: 'note-' + scoreId,
            scoreId,
            scope: 'private',
            kind: 'text',
            page: 1,
            updatedAt,
            payload: { x: 0.2, y: 0.3, text, anchorType: 'page' },
          });
        }
        tx.objectStore('practiceLogs').put({
          repertoireItemId: 'other-library',
          logs: [{ content: 'Remote journal' }],
          updatedAt,
        });
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error ?? new Error('Cannot populate v2'));
        });
      } finally {
        db.close();
      }
    },
    { binary: bytes, useBytes: browserName === 'webkit' },
  );
  await page.goto('/feelmyrythm/scores');
  const local = page.locator('.annotation-text');
  await expect(page.getByRole('tab', { name: 'Viola' })).toHaveCount(1);
  await expect(local).toHaveText(['Local ink']);
  const scoreUrl = page.url();
  const keys = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('feelmyrythm');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error ?? new Error('Cannot read upgraded keys'));
    });
    try {
      const stores = [
        'scores',
        'annotations',
        'measureMaps',
        'practiceLogs',
        'tempoMaps',
        'remoteScores',
        'remoteAnnotations',
        'remoteMeasureMaps',
        'remotePracticeLogs',
        'remoteTempoMaps',
      ];
      const tx = db.transaction(stores, 'readonly');
      return await Promise.all(
        stores.map(
          (name) =>
            new Promise<IDBValidKey[]>((resolve, reject) => {
              const req = tx.objectStore(name).getAllKeys();
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(req.error ?? new Error('Cannot inspect migrated store'));
            }),
        ),
      );
    } finally {
      db.close();
    }
  });
  expect(keys).toEqual([
    ['visible-study'],
    ['note-visible-study'],
    ['visible-study'],
    [],
    [],
    [],
    [],
    [],
    [],
    [],
  ]);
  await page.goto('/feelmyrythm/settings');
  await expect(page.getByText(/이전 개인 자료 4건/)).toBeVisible();
  const ready = page.waitForEvent('download');
  await page.getByRole('button', { name: '이전 개인 자료 복구 파일 저장' }).click();
  const file = await ready;
  expect(file.suggestedFilename()).toBe('FeelMyRythm-recovery.json');
  const raw = await readFile(await file.path(), 'utf8');
  const exported: unknown = JSON.parse(raw);
  expect(exported).toEqual({
    version: 1,
    entries: expect.arrayContaining([
      { kind: 'scores', data: expect.objectContaining({ id: 'damaged-local' }) },
      { kind: 'tempoMaps', data: expect.objectContaining({ id: 'damaged-map' }) },
      { kind: 'annotations', data: expect.objectContaining({ scoreId: 'damaged-local' }) },
      { kind: 'measureMaps', data: expect.objectContaining({ scoreId: 'damaged-local' }) },
    ]),
  });
  expect(raw).toContain(Buffer.from(bytes).toString('base64'));
  expect(raw).toContain('Recover ink');
  expect(raw).not.toMatch(
    /visible-study|unknown-|remote-old|other-library|Remote ink|Remote journal|Unattributed/,
  );
  await page.goto(scoreUrl);
  await expect(local).toHaveText(['Local ink']);
});
