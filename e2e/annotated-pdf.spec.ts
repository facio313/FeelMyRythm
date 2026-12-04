import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('./fixtures/rotated-crop-score.pdf', import.meta.url));

async function surfacePoint(page: Page, x: number, y: number) {
  const surface = page.locator('.score-page-surface');
  await surface.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const box = await surface.boundingBox();
  if (!box) throw new Error('The score page is missing');
  return { x: box.x + x * box.width, y: box.y + y * box.height };
}

async function pixels(page: Page, rect: [number, number, number, number], color: 'red' | 'blue') {
  return page.locator('.score-canvas').evaluate(
    (el, { rect, color }) => {
      const canvas = el as HTMLCanvasElement;
      const ctx = canvas.getContext('2d');
      if (!ctx) return 0;
      const [x, y, w, h] = rect;
      const data = ctx.getImageData(
        Math.floor(x * canvas.width),
        Math.floor(y * canvas.height),
        Math.max(1, Math.floor(w * canvas.width)),
        Math.max(1, Math.floor(h * canvas.height)),
      ).data;
      let total = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i] ?? 0,
          g = data[i + 1] ?? 0,
          b = data[i + 2] ?? 0;
        if (color === 'red' ? r - g > 55 && r - b > 55 : b - r > 60 && b - g > 35) total++;
      }
      return total;
    },
    { rect, color },
  );
}

test('exports only selected private marks and keeps them aligned on differently cropped, rotated PDF pages', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1220, height: 1200 });
  await page.goto('/feelmyrythm/scores');
  const upload = page.getByLabel('가져올 악보 파일');
  await upload.setInputFiles(source);
  await expect(page.getByRole('button', { name: '다음 페이지' })).toBeEnabled();

  // The raster scale is capped, but the PDF must still fill its annotation surface.
  const zoomIn = page.getByRole('button', { name: '악보 확대' });
  const zoomOut = page.getByRole('button', { name: '악보 축소' });
  for (let step = 0; step < 3; step++) await zoomIn.click();
  await expect
    .poll(() =>
      page
        .locator('.score-canvas')
        .evaluate((el) =>
          Math.abs(el.getBoundingClientRect().width - (el.parentElement?.clientWidth ?? 0)),
        ),
    )
    .toBeLessThan(2);
  for (let step = 0; step < 3; step++) await zoomOut.click();
  await page.getByRole('button', { name: '펜', exact: true }).click();
  await page.getByLabel('프로젝트 공유').check();
  const start = await surfacePoint(page, 0.2, 0.5),
    end = await surfacePoint(page, 0.48, 0.5);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('.annotation-pen--project')).toHaveCount(1);
  await page.getByRole('button', { name: '텍스트', exact: true }).click();
  await page.getByLabel('나만 보기').check();
  await page.getByLabel('필기 내용', { exact: true }).fill('손을 가볍게');
  const label = await surfacePoint(page, 0.26, 0.62);
  await page.mouse.click(label.x, label.y);
  await expect(page.locator('.score-overlay').getByText('손을 가볍게')).toBeVisible();
  await page.getByRole('button', { name: '다음 페이지' }).click();
  await page.getByRole('button', { name: '기호', exact: true }).click();
  await page.getByLabel('프로젝트 공유').check();
  await page.getByLabel('기호', { exact: true }).fill('마침');
  const stamp = await surfacePoint(page, 0.3, 0.48);
  await page.mouse.click(stamp.x, stamp.y);
  await expect(page.locator('.score-overlay').getByText('마침')).toBeVisible();

  await page.getByRole('button', { name: '이전 페이지' }).click();
  const privateText = page.getByRole('checkbox', {
    name: '공유 PDF에 포함: 손을 가볍게',
    exact: true,
  });
  const publicPen = page.getByRole('checkbox', {
    name: '공유 PDF에 포함: 펜 스트로크',
    exact: true,
  });
  await expect(privateText).not.toBeChecked();
  await expect(publicPen).toBeChecked();
  await page.getByText('표시한 PDF 내보내기', { exact: true }).click();
  await expect(page.getByLabel('내 비공개 표시 포함')).not.toBeChecked();
  const save = async (file: string) => {
    const waiting = page.waitForEvent('download');
    await page.getByRole('button', { name: '표시한 PDF 다운로드' }).click();
    const download = await waiting;
    expect(download.suggestedFilename()).toBe('rotated-crop-score-표시.pdf');
    const path = info.outputPath(file);
    await download.saveAs(path);
    return path;
  };
  const shared = await save('public.pdf');
  await expect(page.getByText('표시 2개를 담은 PDF를 만들었습니다.')).toBeVisible();
  await page.getByLabel('내 비공개 표시 포함').check();
  const own = await save('private.pdf');
  await expect(page.getByText('표시 3개를 담은 PDF를 만들었습니다.')).toBeVisible();
  await page.getByLabel('내 비공개 표시 포함').uncheck();
  await privateText.click();
  await expect(privateText).toBeChecked();
  await expect(publicPen).toBeChecked();
  const selectedMark = await save('one-selected-mark.pdf');
  await expect(page.getByText('표시 3개를 담은 PDF를 만들었습니다.')).toBeVisible();
  await privateText.click();
  await expect(privateText).not.toBeChecked();
  await expect(page.getByRole('link', { name: '만든 PDF 다시 다운로드' })).toHaveCount(0);
  await expect(publicPen).toBeChecked();
  for (const [path, privateIncluded] of [
    [shared, false],
    [selectedMark, true],
    [own, true],
  ] as const) {
    await upload.setInputFiles(path);
    await expect.poll(() => pixels(page, [0.19, 0.49, 0.3, 0.025], 'blue')).toBeGreaterThan(15);
    if (privateIncluded)
      await expect.poll(() => pixels(page, [0.25, 0.582, 0.22, 0.055], 'red')).toBeGreaterThan(15);
    else expect(await pixels(page, [0.25, 0.582, 0.22, 0.055], 'red')).toBe(0);
    await page.getByRole('button', { name: '다음 페이지' }).click();
    await expect.poll(() => pixels(page, [0.29, 0.43, 0.15, 0.065], 'blue')).toBeGreaterThan(15);
  }
});
