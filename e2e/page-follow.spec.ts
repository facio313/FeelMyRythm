import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

for (const viewport of [
  { width: 375, height: 667 },
  { width: 667, height: 375 },
]) {
  test.describe(`PDF practice at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });
    test('follows a two-page PDF after the count-in and resumes from manual browsing on a phone', async ({
      page,
    }) => {
      await page.goto('/feelmyrythm/scores');
      await page
        .getByLabel('가져올 악보 파일')
        .setInputFiles(fileURLToPath(new URL('./fixtures/two-page-study.pdf', import.meta.url)));
      await expect(page.getByRole('button', { name: '다음 페이지' })).toBeEnabled();
      const scoreUrl = page.url();
      const scoreId = new URL(scoreUrl).pathname.split('/').at(-1)!;
      // Install the saved mapping of this printed study exactly as a returning player would have it.
      await page.evaluate(async (scoreId) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const open = indexedDB.open('feelmyrythm');
          open.onsuccess = () => resolve(open.result);
          open.onerror = () =>
            reject(open.error ?? new Error('Could not open the local score database'));
        });
        try {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(['scores', 'measureMaps', 'tempoMaps'], 'readwrite');
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error ?? new Error('Could not save the mapped score'));
            const scores = tx.objectStore('scores');
            const read = scores.get(scoreId);
            const tempoMapId = 'two-page-tempo';
            read.onsuccess = () => scores.put({ ...read.result, tempoMapId });
            tx.objectStore('measureMaps').put({
              scoreId,
              measureNumberOffset: 0,
              updatedAt: new Date().toISOString(),
              regions: Array.from({ length: 32 }, (_, i) => {
                const height = i < 16 ? 780 : 1230;
                return {
                  id: 'printed-bar-' + i,
                  page: Math.floor(i / 16) + 1,
                  measureNumber: i + 1,
                  rect: {
                    x: 0.08 + (i % 4) * 0.21,
                    w: 0.21,
                    y: 0.22 + Math.floor((i % 16) / 4) * 0.21 - 20 / height,
                    h: 42 / height,
                  },
                };
              }),
            });
            tx.objectStore('tempoMaps').put({
              id: tempoMapId,
              repertoireItemId: 'local',
              revision: 1,
              totalMeasures: 32,
              sections: [
                {
                  id: 'study',
                  label: 'Study',
                  startMeasure: 1,
                  endMeasure: 32,
                  timeSignature: { num: 2, denom: 4 },
                  bpm: 120,
                  beatUnit: 'quarter',
                },
              ],
              jumps: [],
              countIn: { measures: 1, useSectionMeter: true },
            });
          });
        } finally {
          db.close();
        }
      }, scoreId);
      await page.reload();
      const firstPage = page.getByRole('navigation', { name: '1페이지 마디 선택' });
      const secondPage = page.getByRole('navigation', { name: '2페이지 마디 선택' });
      const surface = page.locator('.score-page-surface');
      const playback = page.locator('.score-playback');
      // A long page has nine numbered targets plus direct entry. A keyboard can cross pages.
      await expect(firstPage.getByRole('button', { name: /^\d+마디$/ })).toHaveCount(9);
      await firstPage.getByRole('spinbutton', { name: '마디 바로 찾기' }).fill('15');
      await firstPage.getByRole('button', { name: '이동' }).click();
      await expect(firstPage.getByRole('button', { name: '15마디', exact: true })).toHaveAttribute(
        'aria-current',
        'true',
      );
      await surface.focus();
      await surface.press('End');
      await expect(secondPage.getByRole('button', { name: '32마디', exact: true })).toHaveAttribute(
        'aria-current',
        'true',
      );
      await surface.press('Home');
      await expect(firstPage.getByRole('button', { name: '1마디', exact: true })).toHaveAttribute(
        'aria-current',
        'true',
      );
      await firstPage.getByRole('button', { name: '16마디', exact: true }).click();
      // Previewing a different page while stopped must not disable the following practice run.
      await page.getByRole('button', { name: '다음 페이지' }).click();
      await expect(secondPage).toBeVisible();
      await playback.getByRole('button', { name: '이 마디부터 재생' }).click();
      await expect(playback.locator('.score-playback__status')).toContainText('예비박');
      await expect(page.locator('.score-beat-guide')).toHaveCount(0);
      await expect(page.getByLabel('PDF 1페이지', { exact: true })).toBeVisible();
      await expect(page.locator('.score-beat-guide')).toHaveCount(1);
      await expect(secondPage).toBeVisible();
      // PDF.js renders a substantially taller second page; measure placement must use its new size.
      await expect
        .poll(() =>
          page
            .locator('.score-canvas')
            .evaluate((canvas: HTMLCanvasElement) => canvas.height / canvas.width),
        )
        .toBeGreaterThan(2);
      const currentIsReadable = () =>
        page.locator('.measure-region--current').evaluate((bar) => {
          const rect = bar.getBoundingClientRect();
          const header = document.querySelector('.score-playback')!.getBoundingClientRect();
          const toolbar = document.querySelector('.score-toolbar')!.getBoundingClientRect();
          return rect.top >= header.bottom && rect.bottom <= toolbar.top;
        });
      await expect.poll(currentIsReadable).toBe(true);
      const activeBar = await page.locator('.measure-region--current').boundingBox();
      expect(activeBar).toBeTruthy();
      await page.mouse.move(
        activeBar!.x + activeBar!.width / 2,
        activeBar!.y + activeBar!.height / 2,
      );
      await page.mouse.wheel(0, 1600);
      await expect(playback.getByRole('button', { name: '재생 위치로 돌아가기' })).toBeVisible();
      await page.getByRole('button', { name: '이전 페이지' }).click();
      await expect(firstPage).toBeVisible();
      const atPause = await playback.locator('strong').innerText();
      await expect(playback.locator('strong')).not.toHaveText(atPause);
      await expect(firstPage).toBeVisible();
      const resume = page.getByRole('button', { name: '재생 위치로 돌아가기' });
      // The player must be able to tap it from the bottom of the manually viewed page.
      await expect
        .poll(() =>
          resume.evaluate((button) => {
            const rect = button.getBoundingClientRect();
            return button.contains(
              document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
            );
          }),
        )
        .toBe(true);
      await resume.click();
      await expect(secondPage).toBeVisible();
      await expect.poll(currentIsReadable).toBe(true);
      await expect(resume).toHaveCount(0);
      await expect(surface).toBeFocused();
      await playback.getByRole('button', { name: '악보 재생 정지' }).click();
      await expect(page.locator('.score-beat-guide')).toHaveCount(0);
    });
  });
}
