import { expect, test } from '@playwright/test';

test.use({ javaScriptEnabled: false, serviceWorkers: 'block' });
test('opens both store notices without an app, cookies or script', async ({ page, context }) => {
  await context.clearCookies();
  const requests: string[] = [];
  page.on('request', (request) => requests.push(new URL(request.url()).pathname));
  const response = await page.goto('/feelmyrythm/legal/privacy.html');
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: '개인정보 처리 안내' })).toBeVisible();
  await page.getByRole('link', { name: '계정 삭제 절차와 보존 범위 확인' }).click();
  await expect(page.getByRole('heading', { name: '계정과 데이터 삭제 요청' })).toBeVisible();
  await expect(page.getByRole('link', { name: /삭제 요청 메일 쓰기/ })).toHaveAttribute(
    'href',
    /^mailto:privacy@bonifacio\.work/,
  );
  expect(requests.filter((path) => path.includes('/api/') || path.includes('/sso/'))).toHaveLength(
    0,
  );
  expect(await context.cookies()).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});
