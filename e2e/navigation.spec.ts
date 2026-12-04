import { expect, test } from '@playwright/test';

test('React Router keeps navigation and deep reloads under /feelmyrythm', async ({ page }) => {
  await page.goto('/feelmyrythm/');

  await expect(page).toHaveURL(/\/feelmyrythm\/$/);
  await expect(page).toHaveTitle('메트로놈 · FeelMyRythm');
  await expect(page.getByText('개인 연습', { exact: true })).toBeVisible();

  const editorLink = page.getByRole('link', { name: '템포맵', exact: true }).first();
  await expect(editorLink).toHaveAttribute('href', '/feelmyrythm/editor');
  await editorLink.click();
  await expect(page).toHaveURL(/\/feelmyrythm\/editor$/);
  await expect(page.getByRole('heading', { name: '템포맵 편집기' })).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(/\/feelmyrythm\/editor$/);
  await expect(page.getByRole('heading', { name: '템포맵 편집기' })).toBeVisible();
});

test('returning from a shorter route restores the previous reading position and main focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 620 });
  await page.goto('/feelmyrythm/settings');
  await expect(page.getByRole('heading', { name: '설정', level: 1 })).toBeFocused();
  const main = page.getByRole('main');
  await main.evaluate((element) => {
    element.scrollTop = 300;
  });
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(300);
  await page
    .getByRole('navigation', { name: '모바일 주요 메뉴' })
    .getByRole('link', { name: '메트로놈' })
    .click();
  await expect(page.getByRole('heading', { name: '메트로놈', level: 1 })).toBeFocused();
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(0);
  await page.goBack();
  await expect(page.getByRole('heading', { name: '설정', level: 1 })).toBeVisible();
  await expect(main).toBeFocused();
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(300);
});
