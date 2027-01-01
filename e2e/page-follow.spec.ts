import { setScoreTools } from './score-tools';
import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

async function openStudy(page: Page, splitBar = false) {
  await page.goto('/feelmyrythm/scores');
  await page
    .getByLabel('가져올 악보 파일')
    .setInputFiles(fileURLToPath(new URL('./fixtures/two-page-study.pdf', import.meta.url)));
  await expect(page.getByRole('button', { name: '다음 페이지' })).toBeEnabled();
  const scoreUrl = page.url();
  const scoreId = new URL(scoreUrl).pathname.split('/').at(-1)!;
  // Install the saved mapping of this printed study exactly as a returning player would have it.
  await page.evaluate(
    async ({ scoreId, splitBar }) => {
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
            regions: [
              ...Array.from({ length: 32 }, (_, i) => {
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
              ...(splitBar
                ? [
                    {
                      id: 'bar-sixteen-continuation',
                      page: 2,
                      measureNumber: 16,
                      rect: { x: 0.12, y: 0.08, w: 0.26, h: 0.05 },
                    },
                  ]
                : []),
            ],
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
    },
    { scoreId, splitBar },
  );
  await page.reload();
}

test('uses saved measures before the first PDF read resolves and paints the selected page', async ({
  page,
}) => {
  await openStudy(page);
  await page.addInitScript(() => {
    // Keep the original implementation and call it on each intercepted Blob.
    const read = Reflect.get(Blob.prototype, 'arrayBuffer');
    const ready = new Promise<void>((resolve) => {
      window.addEventListener('allow-pdf-read', () => resolve(), { once: true });
    });
    Blob.prototype.arrayBuffer = async function () {
      if (this.type === 'application/pdf') {
        document.documentElement.dataset.heldPdf = 'true';
        await ready;
      }
      return read.call(this);
    };
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-held-pdf', 'true');
  const surface = page.locator('.score-page-surface');
  const last = page.getByRole('button', { name: '32마디', exact: true });
  await expect(page.getByRole('button', { name: '1마디', exact: true })).toBeVisible();
  await surface.press('End');
  await expect(last).toHaveAttribute('aria-current', 'true');
  await surface.press('Home');
  await expect(page.getByRole('button', { name: '1마디', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await surface.press('End');
  await expect(last).toHaveAttribute('aria-current', 'true');
  await page.evaluate(() => window.dispatchEvent(new Event('allow-pdf-read')));
  const second = page.getByLabel('PDF 2페이지', { exact: true });
  await expect(second).toBeVisible();
  await expect(second).not.toHaveAttribute('data-render-pending');
  await expect(last).toHaveAttribute('aria-current', 'true');
  await expect(
    page
      .locator('.score-canvas')
      .evaluate((canvas: HTMLCanvasElement) => canvas.height / canvas.width),
  ).resolves.toBeGreaterThan(2);
});

test('a system stays attached to the page it was drawn on when navigating by number', async ({
  page,
}) => {
  await page.goto('/feelmyrythm/scores');
  await page
    .getByLabel('가져올 악보 파일')
    .setInputFiles(fileURLToPath(new URL('./fixtures/two-page-study.pdf', import.meta.url)));
  const firstCanvas = page.getByLabel('PDF 1페이지', { exact: true });
  await expect(firstCanvas).toBeVisible();
  await expect(firstCanvas).not.toHaveAttribute('data-render-pending');
  await setScoreTools(page, true);
  await page.getByRole('button', { name: '마디 매핑' }).click();
  await setScoreTools(page, false);
  const surface = page.locator('.score-page-surface');
  await surface.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  const rect = await surface.boundingBox();
  if (!rect) throw new Error('First page did not render');
  await page.mouse.move(rect.x + rect.width * 0.1, rect.y + rect.height * 0.44);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * 0.8, rect.y + rect.height * 0.55, { steps: 3 });
  await page.mouse.up();
  await expect(page.locator('.system-selection')).toHaveCount(1);
  const target = page.getByLabel('페이지 바로 이동');
  await target.fill('1.5');
  await expect(target).toHaveAttribute('aria-invalid', 'true');
  await target.fill('2');
  await target.press('Enter');
  await expect(page.getByText('1쪽에 지정 중인 영역이 있습니다.')).toBeVisible();
  await expect(page.getByLabel('PDF 1페이지', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '이동 취소' }).click();
  await expect(page.locator('.system-selection')).toHaveCount(1);
  await setScoreTools(page, false);
  await page.getByRole('button', { name: '다음 페이지' }).click();
  await page.getByRole('button', { name: '시스템 완료' }).click();
  await expect(page.getByLabel('PDF 2페이지', { exact: true })).toBeVisible();
  await expect(page.locator('.system-selection, .measure-region')).toHaveCount(0);
  await setScoreTools(page, false);
  await target.fill('1');
  await target.press('Enter');
  await expect(page.locator('.measure-region')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('.measure-region')).toHaveCount(1);
});

test('a pen stroke across bars sixteen and seventeen stays on its original page', async ({
  page,
}) => {
  await openStudy(page);
  await page.getByRole('button', { name: '16마디', exact: true }).click();
  await setScoreTools(page, true);
  await page.getByRole('button', { name: '펜', exact: true }).click();
  await setScoreTools(page, false);
  await page.getByRole('button', { name: '이 마디부터 재생' }).click();
  const surface = page.locator('.score-page-surface');
  await surface.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  const rect = await surface.boundingBox();
  if (!rect) throw new Error('First page did not render');
  const x = rect.x + rect.width * 0.25;
  const y = rect.y + rect.height * 0.5;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 20, y + 20, { steps: 4 });
  await expect(page.getByLabel('현재 마디')).toHaveValue('17');
  await expect(page.getByLabel('PDF 1페이지', { exact: true })).toBeVisible();
  await page.mouse.move(x + 70, y + 10, { steps: 5 });
  await page.mouse.up();
  await page.getByRole('button', { name: '악보 재생 정지' }).click();
  await page.reload();
  await expect(page.locator('.annotation-pen--private')).toHaveCount(1);
  await setScoreTools(page, true);
  await page.getByRole('button', { name: '펜', exact: true }).click();
  await expect(
    page.getByRole('button', { name: /악보에서 강조 펜 스트로크.*1쪽 · 16마디/ }),
  ).toBeVisible();
  await setScoreTools(page, false);
  await page.getByRole('button', { name: '다음 페이지' }).click();
  await expect(page.getByLabel('PDF 2페이지', { exact: true })).toBeVisible();
  await expect(page.locator('.annotation-pen--private')).toHaveCount(0);
});

test('keeps adjacent symbols and two notes in one bar independent on a PDF at 200%', async ({
  page,
}) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await openStudy(page);
  await button('1마디').click();
  for (let step = 0; step < 4; step++) await button('악보 확대').click();
  await expect(button('악보 확대')).toBeDisabled();
  const canvas = page.getByLabel('PDF 1페이지', { exact: true });
  await expect(canvas).toBeVisible();
  await expect(canvas).not.toHaveAttribute('data-render-pending');
  const surface = page.locator('.score-page-surface');
  const stamps = surface.locator('.annotation-stamp');
  const contents = (value: string[]) =>
    expect.poll(async () => (await stamps.allTextContents()).sort()).toEqual(value);

  await setScoreTools(page, true);
  await button('기호').click();
  for (const [symbol, offset] of [
    ['p', 0],
    ['f', 20],
  ] as const) {
    await button(symbol).click();
    await setScoreTools(page, false);
    await surface.evaluate((node) => node.scrollIntoView({ block: 'center', inline: 'center' }));
    const point = await page.locator('.score-stage').evaluate((el, dx) => {
      const bounds = el.getBoundingClientRect();
      return {
        x: bounds.left + bounds.width / 2 + dx,
        y: (Math.max(0, bounds.top) + Math.min(bounds.bottom, innerHeight)) / 2,
      };
    }, offset);
    await expect
      .poll(() =>
        surface.evaluate((el, pos) => el.contains(document.elementFromPoint(pos.x, pos.y)), point),
      )
      .toBe(true);
    await page.mouse.click(point.x, point.y);
    await expect(stamps.filter({ hasText: new RegExp('^' + symbol + '$') })).toHaveCount(1);
    await setScoreTools(page, true);
  }
  await contents(['f', 'p']);
  const separation = await stamps.evaluateAll((nodes) => {
    // WebKit can return a shared bounding box for adjacent SVG text runs.
    // Measure their individual text origins, independent of glyph bearings.
    const [a, b] = nodes.map((node) => {
      const stamp = node as SVGTextElement;
      const matrix = stamp.getScreenCTM();
      return matrix ? stamp.getStartPositionOfChar(0).matrixTransform(matrix) : null;
    });
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : Infinity;
  });
  expect(separation).toBeGreaterThan(16);
  expect(separation).toBeLessThan(24);
  const revise = async (from: string, to: string) => {
    await page.getByRole('button', { name: new RegExp('^내용 수정 ' + from + ' ·') }).click();
    await page.getByLabel('수정할 필기 내용').fill(to);
    await button('내용 저장').click();
    await expect(
      page.getByRole('button', { name: new RegExp('^내용 수정 ' + to + ' ·') }),
    ).toBeVisible();
  };
  await revise('f', 'ff');
  await contents(['ff', 'p']);
  await button('텍스트').click();
  for (const label of ['First', 'Second']) {
    await page.getByLabel('필기 내용', { exact: true }).fill(label);
    await button('현재 마디 중앙에 추가').click();
    await expect(
      page.getByRole('button', { name: new RegExp('^내용 수정 ' + label + ' ·') }),
    ).toBeVisible();
  }
  await revise('Second', 'Updated');
  await page.reload();
  await contents(['ff', 'p']);
  const list = page
    .locator('details')
    .filter({ has: page.getByText('1마디 필기 2개', { exact: true }) });
  await list.locator('summary').click();
  await expect(list.getByText('First', { exact: true })).toBeVisible();
  await expect(list.getByText('Updated', { exact: true })).toBeVisible();
  await expect(list.getByText('Second', { exact: true })).toHaveCount(0);
});

test('rejects a decimal measure inserted in one edit and plays from the corrected bar', async ({
  page,
}) => {
  await openStudy(page);
  const playback = page.locator('.score-playback__status');
  await expect(playback).toContainText('32마디');
  await setScoreTools(page, true);
  const field = page.getByLabel('현재 마디');
  await field.fill('5');
  await expect(playback).toContainText('5 / 32마디');
  await field.selectText();
  // One insertion, without writing to the operating system clipboard.
  await page.keyboard.insertText('1.5');
  await expect(field).toHaveValue('1.5');
  const issue = page.getByText('마디는 1 이상의 정수로 입력해 주세요.', { exact: true });
  for (const value of ['1.5', '', '0']) {
    if (value !== '1.5') await field.fill(value);
    await field.press('Enter');
    await expect(issue).toBeVisible();
    await expect(playback).toContainText('5 / 32마디');
    await expect(page.getByLabel('PDF 1페이지', { exact: true })).toBeVisible();
  }
  await field.fill('2');
  await expect(issue).toHaveCount(0);
  await expect(playback).toContainText('2 / 32마디');
  await setScoreTools(page, false);
  await page.getByRole('button', { name: '이 마디부터 재생' }).click();
  await expect(page.getByRole('button', { name: '악보 재생 정지' })).toBeVisible();
  await expect(playback).toContainText('2 / 32마디');
  await page.getByRole('button', { name: '악보 재생 정지' }).click();
});

test('keeps both score settings and bar numbers after either offline store rejects a write', async ({
  page,
}) => {
  await openStudy(page);
  const saveSettings = async (instrument: string, offset: number) => {
    await setScoreTools(page, true);
    await page.getByText('악보 정보 · 번호 보정').click();
    await page.getByLabel('악보 종류').selectOption('part');
    await page.getByLabel('악기', { exact: true }).fill(instrument);
    await page.getByLabel('공통 마디 번호 오프셋').fill(String(offset));
    await page.getByRole('button', { name: '정보 저장' }).click();
  };
  const verify = async (instrument: string, first: number) => {
    await expect(page.getByRole('tab', { name: instrument, exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.locator('.measure-region')).toHaveCount(16);
    await expect(page.locator('[data-score-measure]').first()).toHaveAttribute(
      'data-score-measure',
      String(first),
    );
    await expect(page.getByLabel('PDF 1페이지', { exact: true })).toBeVisible();
  };
  await expect(page.locator('.measure-region')).toHaveCount(16);
  await saveSettings('Piano', 1);
  await verify('Piano', 2);
  await page.reload();
  for (const store of ['scores', 'measureMaps']) {
    await verify('Piano', 2);
    await page.evaluate((target) => {
      const descriptor: TypedPropertyDescriptor<IDBObjectStore['put']> | undefined =
        Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, 'put');
      if (!descriptor?.value) throw new Error('Cannot intercept the object store write');
      const put = descriptor.value;
      IDBObjectStore.prototype.put = function (...args) {
        if (
          this.name === target &&
          this.transaction.objectStoreNames.contains('measureMaps') &&
          this.transaction.objectStoreNames.contains('scores')
        ) {
          IDBObjectStore.prototype.put = put;
          document.documentElement.dataset.quotaAt = this.name;
          throw new DOMException('Test quota exhausted', 'QuotaExceededError');
        }
        return put.apply(this, args);
      };
    }, store);
    await saveSettings('Flute', 3);
    await expect(page.locator('html')).toHaveAttribute('data-quota-at', store);
    await expect(
      page.getByText('악보 정보를 저장하지 못했습니다.', { exact: true }).first(),
    ).toBeVisible();
    await page.reload();
    await verify('Piano', 2);
  }
  await saveSettings('Flute', 3);
  await verify('Flute', 4);
  await page.reload();
  await verify('Flute', 4);
});

test('keeps old local scores separate until the player explicitly groups their parts', async ({
  page,
}) => {
  await openStudy(page);
  const a = page.url();
  const rootId = new URL(a).pathname.split('/').at(-1)!;
  const scoreUrl = (name: string) => new URL(name, a).href;
  await expect(page.locator('.measure-region')).toHaveCount(16);
  await page.evaluate(async (rootId) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('feelmyrythm');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error ?? new Error('Cannot read stored score'));
    });
    try {
      const tx = db.transaction(['scores', 'measureMaps'], 'readwrite');
      const scores = tx.objectStore('scores');
      const maps = tx.objectStore('measureMaps');
      const saved = scores.get(rootId);
      saved.onsuccess = () => {
        const original: unknown = saved.result;
        if (!original || typeof original !== 'object') return tx.abort();
        for (const [id, name, instrument, kind] of [
          [rootId, 'Study A', 'Piano', 'full'],
          ['cello-a', 'Cello sheet', 'Cello', 'part'],
          ['study-b', 'Study B', 'Organ', 'full'],
        ] as const)
          scores.put({ ...original, id, name, instrument, kind, repertoireItemId: 'local' });
      };
      const map = maps.get(rootId);
      map.onsuccess = () => {
        const original: unknown = map.result;
        if (!original || typeof original !== 'object') return tx.abort();
        for (const scoreId of ['cello-a', 'study-b']) maps.put({ ...original, scoreId });
      };
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () =>
          reject(tx.error ?? new Error('Cannot preserve the old local file layout'));
      });
    } finally {
      db.close();
    }
  }, rootId);
  await page.reload();
  const tabs = page.getByRole('tab');
  const label = page.locator('.annotation-transferred');
  await expect(tabs).toHaveText(['Piano']);
  await setScoreTools(page, true);
  await page.getByRole('button', { name: '텍스트', exact: true }).click();
  await page.getByLabel('필기 내용', { exact: true }).fill('Only study A');
  await page.getByRole('button', { name: '현재 마디 중앙에 추가' }).click();
  await expect(label).toHaveText(['Only study A']);
  await page.goto(scoreUrl('cello-a'));
  await expect(tabs).toHaveText(['Cello']);
  await expect(page.locator('.measure-region')).toHaveCount(16);
  await expect(label).toHaveCount(0);
  await setScoreTools(page, true);
  await page.getByText('악보 정보 · 번호 보정').click();
  await page.getByLabel('개인 보관함의 곡 연결').selectOption({ label: 'Study A와 같은 곡' });
  await page.getByRole('button', { name: '정보 저장' }).click();
  await expect(tabs).toHaveCount(2);
  await expect(label).toHaveText(['Only study A']);
  await page.reload();
  await expect(tabs).toHaveCount(2);
  await expect(label).toHaveText(['Only study A']);
  await page.goto(scoreUrl('study-b'));
  await expect(tabs).toHaveText(['Organ']);
  await expect(page.locator('.measure-region')).toHaveCount(16);
  await expect(label).toHaveCount(0);
  await page.goto(scoreUrl('cello-a'));
  await expect(label).toHaveText(['Only study A']);
  await setScoreTools(page, true);
  await page.getByText('악보 정보 · 번호 보정').click();
  await page.getByLabel('개인 보관함의 곡 연결').selectOption({ label: '별도 곡으로 분리' });
  await page.getByRole('button', { name: '정보 저장' }).click();
  await expect(tabs).toHaveText(['Cello']);
  await expect(label).toHaveCount(0);
  await page.reload();
  await expect(tabs).toHaveText(['Cello']);
  await expect(page.locator('.measure-region')).toHaveCount(16);
  await expect(label).toHaveCount(0);
  await page.goto(a);
  await expect(tabs).toHaveText(['Piano']);
  await expect(label).toHaveText(['Only study A']);
});

for (const viewport of [
  { width: 375, height: 667 },
  { width: 667, height: 375 },
  { width: 667, height: 320 },
  { width: 740, height: 360 },
  { width: 1024, height: 600 },
  { width: 1366, height: 768 },
]) {
  test.describe(`PDF practice at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });
    test('follows a two-page PDF after the count-in and resumes from manual browsing', async ({
      page,
      hasTouch,
    }) => {
      await openStudy(page);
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
      // A slow Playwright round trip can outlast the entire count-in. Observe the
      // two expected visual states locally, including the absence of an early guide.
      await playback.evaluate((controls) => {
        const initial = controls as HTMLElement;
        const inspect = () => {
          const status = controls.querySelector('.score-playback__status')?.textContent;
          const guideCount = document.querySelectorAll('.score-beat-guide').length;
          const pdf = document.querySelector('[aria-label="PDF 1페이지"]')?.getBoundingClientRect();
          if (status?.includes('예비박')) {
            if (guideCount > 0) {
              initial.dataset.playbackEvidence = 'premature-guide';
              return;
            }
            if (pdf && pdf.width > 0 && pdf.height > 0)
              initial.dataset.playbackEvidence = 'count-in';
          } else if (
            initial.dataset.playbackEvidence === 'count-in' &&
            guideCount === 1 &&
            pdf &&
            pdf.height > 0
          ) {
            initial.dataset.playbackEvidence = 'guide';
            return;
          }
          requestAnimationFrame(inspect);
        };
        requestAnimationFrame(inspect);
      });
      await playback.getByRole('button', { name: '이 마디부터 재생' }).click();
      await expect(playback).toHaveAttribute('data-playback-evidence', 'guide');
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
          const toolbar = document.querySelector('.score-toolbar')!;
          const bottom =
            getComputedStyle(toolbar).position === 'fixed'
              ? toolbar.getBoundingClientRect().top
              : document.querySelector('.app-content')!.getBoundingClientRect().bottom;
          return rect.top >= header.bottom && rect.bottom <= bottom;
        });
      await expect.poll(currentIsReadable).toBe(true);
      if (viewport.width >= 1024) {
        await expect
          .poll(() =>
            page.getByRole('button', { name: '보기', exact: true }).evaluate((button) => {
              const rect = button.getBoundingClientRect();
              return button.contains(
                document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
              );
            }),
          )
          .toBe(true);
      }
      const activeBar = await page.locator('.measure-region--current').boundingBox();
      expect(activeBar).toBeTruthy();
      if (hasTouch) {
        // Mobile WebKit has no Playwright wheel. Simulate the touch events and
        // scroll the real viewport, since untrusted events alone cannot pan it.
        const moved = await page.locator('.measure-region--current').evaluate((bar) => {
          const viewport = bar.closest<HTMLElement>('.app-content')!;
          const before = viewport.scrollTop;
          bar.dispatchEvent(new Event('touchstart', { bubbles: true }));
          bar.dispatchEvent(new Event('touchmove', { bubbles: true }));
          viewport.scrollTop += 1600;
          if (before === viewport.scrollTop) viewport.scrollTop -= 1600;
          bar.dispatchEvent(new Event('touchend', { bubbles: true }));
          return before !== viewport.scrollTop;
        });
        expect(moved).toBe(true);
      } else {
        await page.mouse.move(
          activeBar!.x + activeBar!.width / 2,
          activeBar!.y + activeBar!.height / 2,
        );
        await page.mouse.wheel(0, 1600);
      }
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

test('keeps a stopped selection inside the unobstructed PDF at 200 percent after keys and numeric jumps', async ({
  page,
}) => {
  await openStudy(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('1마디').click();
  for (let i = 0; i < 4; i++) await button('악보 확대').click();
  await expect(button('악보 확대')).toBeDisabled();
  const surface = page.locator('.score-page-surface');
  const check = async (n: number) => {
    const pdf = page.getByLabel(n <= 16 ? 'PDF 1페이지' : 'PDF 2페이지', { exact: true });
    await expect(pdf).toBeVisible();
    await expect(pdf).not.toHaveAttribute('data-render-pending');
    await expect(button(n + '마디')).toHaveAttribute('aria-current', 'true');
    const region = surface.locator('[data-score-measure="' + n + '"]');
    await expect
      .poll(() =>
        region.evaluate((el) => {
          const measure = el.getBoundingClientRect();
          const stage = el.closest('.score-stage')!.getBoundingClientRect();
          const content = el.closest('.app-content')!.getBoundingClientRect();
          const toolbar = document.querySelector('.score-toolbar')!;
          const bottom =
            getComputedStyle(toolbar).position === 'fixed'
              ? Math.min(content.bottom, toolbar.getBoundingClientRect().top)
              : content.bottom;
          return {
            height: measure.height > 0,
            horizontal: measure.left >= stage.left - 1 && measure.right <= stage.right + 1,
            vertical: measure.top >= content.top - 1 && measure.bottom <= bottom + 1,
            visible: Boolean(
              document
                .elementFromPoint(
                  measure.left + measure.width / 2,
                  measure.top + measure.height / 2,
                )
                ?.closest('.score-page-surface'),
            ),
          };
        }),
      )
      .toEqual({ height: true, horizontal: true, vertical: true, visible: true });
  };
  for (const [width, height] of [
    [375, 667],
    [667, 320],
    [1366, 768],
  ] as const) {
    await test.step(width + ' by ' + height, async () => {
      await page.setViewportSize({ width, height });
      await surface.focus();
      await surface.press('End');
      await check(32);
      await surface.press('ArrowLeft');
      await check(31);
      await surface.press('Home');
      await check(1);
      await surface.press('ArrowRight');
      await check(2);
      const index = page.getByRole('navigation', { name: '1페이지 마디 선택' });
      await index.getByRole('spinbutton', { name: '마디 바로 찾기' }).fill('15');
      await index.getByRole('button', { name: '이동' }).click();
      await check(15);
    });
  }
});

test('edits one half of a split measure and locates its note from either page after reopening', async ({
  page,
}) => {
  test.setTimeout(60000);
  await openStudy(page, true);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const measure = (number: number) => page.locator('[data-score-measure="' + number + '"]');
  const note = page.locator('.annotation-transferred').filter({ hasText: 'Bridge' });
  const sheet = async (n: number) => {
    const canvas = page.getByLabel('PDF ' + n + '페이지', { exact: true });
    await expect(canvas).toBeVisible();
    await expect(canvas).not.toHaveAttribute('data-render-pending');
  };
  const select = async (n: number) => {
    const nav = page.getByRole('navigation', { name: n + '페이지 마디 선택' });
    const split = nav.getByRole('button', { name: '16마디', exact: true });
    const other = nav.getByRole('button', { name: n === 1 ? '1마디' : '32마디', exact: true });
    await split.click();
    await expect(split).toHaveAttribute('aria-current', 'true');
    await other.click();
    await expect(other).toHaveAttribute('aria-current', 'true');
    const input = nav.getByLabel('마디 바로 찾기');
    await input.fill('16');
    await input.press('Enter');
    await expect(split).toHaveAttribute('aria-current', 'true');
    await expect(measure(16)).toHaveClass(/measure-region--current/);
    await sheet(n);
  };
  const position = async () => {
    await expect(note).toHaveCount(1);
    const box = await measure(16).evaluate((el) =>
      ['x', 'y', 'width', 'height'].map((a) => Number(el.getAttribute(a))),
    );
    const [x, y, w, h] = box as [number, number, number, number];
    expect(Number(await note.getAttribute('x'))).toBeCloseTo(x + w / 2, 4);
    expect(Number(await note.getAttribute('y'))).toBeCloseTo(y + h / 2, 4);
    return box;
  };
  await sheet(1);
  await select(1);
  await setScoreTools(page, true);
  await button('텍스트').click();
  await page.getByLabel('필기 내용', { exact: true }).fill('Bridge');
  await button('현재 마디 중앙에 추가').click();
  const old = await position();
  await button('마디 매핑').click();
  await setScoreTools(page, false);
  const surface = page.locator('.score-page-surface');
  await surface.evaluate((el) =>
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }),
  );
  const box = await surface.boundingBox();
  if (!box) throw new Error('Missing first score page');
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x - 72, y - 32);
  await page.mouse.down();
  await page.mouse.move(x + 72, y + 32, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('.system-selection')).toHaveCount(1);
  await setScoreTools(page, true);
  const first = page.getByLabel('첫 마디 번호', { exact: true });
  const save = button('시스템 완료');
  for (const bad of ['', '-1', '0', '1.5']) {
    await first.fill(bad);
    await expect(save).toBeDisabled();
    await expect(page.getByText('마디 번호를 1 이상의 정수로 입력해 주세요.')).toBeVisible();
  }
  await first.fill('16');
  await save.click();
  await expect(page.locator('.system-selection')).toHaveCount(0);
  await expect(measure(16)).toHaveCount(1);
  await expect(page.locator('.measure-region')).toHaveCount(16);
  const changed = await position();
  expect(changed).not.toEqual(old);
  await page.reload();
  await sheet(1);
  await select(1);
  expect(await position()).toEqual(changed);
  await button('다음 페이지').click();
  await sheet(2);
  await select(2);
  await expect(page.locator('.measure-region')).toHaveCount(17);
  expect(await position()).toEqual([0.12, 0.08, 0.26, 0.05]);
});
