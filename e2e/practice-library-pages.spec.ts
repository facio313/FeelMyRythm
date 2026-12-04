import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

test('pages through saved local versions, searches all pages and opens the selected snapshot', async ({
  page,
}) => {
  await page.goto('/feelmyrythm/scores');
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles(fileURLToPath(new URL('./fixtures/duet.mxl', import.meta.url)));
  const library = page.locator('.practice-library');
  await library.locator('summary').click();
  await library.getByLabel('연습 버전 이름').fill('원래 연습');
  await library.getByRole('button', { name: '현재 설정을 버전으로 저장' }).click();
  await expect(library.getByRole('button', { name: '원래 연습 버전 열기' })).toBeVisible();
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('feelmyrythm');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error('Cannot open the practice library'));
    });
    try {
      const stores = ['practiceVersions', 'practiceVersionSummaries'];
      const tx = db.transaction(stores, 'readwrite');
      for (const key of stores) {
        const store = tx.objectStore(key);
        const request = store.openCursor();
        request.onsuccess = () => {
          const first: unknown = request.result?.value;
          if (
            !first ||
            typeof first !== 'object' ||
            !('createdAt' in first) ||
            typeof first.createdAt !== 'string'
          ) {
            tx.abort();
            return;
          }
          for (let i = 1; i <= 26; i++) {
            store.add({
              ...first,
              id: 'rehearsal-' + i,
              name: '합주 ' + i,
              createdAt: new Date(Date.parse(first.createdAt) + i * 1000).toISOString(),
              group: i % 2 ? '목요일' : '토요일',
              tags: [i % 2 ? '현악' : '관악'],
            });
          }
        };
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('Cannot create the fixture versions'));
      });
    } finally {
      db.close();
    }
  });
  await page.reload();
  await library.locator('summary').click();
  const rows = library.locator('.practice-library__versions > li');
  const next = library.getByRole('button', { name: '다음 결과' });
  await expect(rows).toHaveCount(25);
  await next.click();
  await expect(rows).toHaveCount(2);
  await expect(library.getByRole('status')).toContainText('26–27');
  await library.getByRole('searchbox', { name: '연습 버전 검색' }).fill('합주 26');
  await expect(rows).toHaveCount(1);
  await library.getByRole('searchbox', { name: '연습 버전 검색' }).fill('');
  await expect(rows.first()).toContainText('합주 26');
  await next.click();
  await library.getByLabel('그룹 선택').selectOption('목요일');
  await expect(rows).toHaveCount(13);
  await library.getByLabel('그룹 선택').selectOption('');
  await next.click();
  await library.getByRole('tab', { name: '#관악' }).click();
  await expect(rows).toHaveCount(13);
  await library.getByRole('tab', { name: '전체' }).click();
  await next.click();
  await library.getByRole('button', { name: '합주 1 버전 열기' }).click();
  await expect(page.getByRole('button', { name: '원래 악보 설정으로' })).toBeVisible();
  await expect(library.getByRole('button', { name: '합주 1 버전 열기' })).toBeDisabled();
});
