import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

test('migrates a seeded legacy API cache before mounting App', async ({ page, request }) => {
  await page.goto('/feelmyrythm/pwa/legacy-setup.html');
  await expect(page.getByRole('status')).toHaveText('ready');
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? ''))
    .toContain('/feelmyrythm/pwa/legacy-sw.js');
  await expect.poll(() => page.evaluate(async () => await caches.keys())).toContain('fmr-api');

  expect((await request.post('/__pwa/block-worker')).ok()).toBe(true);
  await page.goto('/feelmyrythm/login');

  await expect(page.getByRole('status', { name: '보안 업데이트 확인 중' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '다시 연습을 시작하세요' })).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => await caches.keys())).not.toContain('fmr-api');

  // Simulate a final in-flight legacy handler writing after the initial purge.
  await page.evaluate(async () => {
    const cache = await caches.open('fmr-api');
    await cache.put(
      '/feelmyrythm/api/pwa-probe',
      new Response(JSON.stringify({ source: 'legacy-user-a' }), {
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });
  await expect.poll(() => page.evaluate(async () => await caches.keys())).toContain('fmr-api');

  expect((await request.post('/__pwa/release-worker')).ok()).toBe(true);
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? ''))
    .toContain('/feelmyrythm/sw.js?fmr-safety=v1');
  await expect(page.getByRole('heading', { name: '다시 연습을 시작하세요' })).toBeVisible();

  const probe = await page.evaluate(async () => {
    const response = await fetch('/feelmyrythm/api/pwa-probe');
    return (await response.json()) as { source: string };
  });
  expect(probe).toEqual({ source: 'network-user-b' });

  const cacheState = await page.evaluate(async () => {
    const names = await caches.keys();
    const apiRequests: string[] = [];
    for (const name of names) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        if (new URL(request.url).pathname.startsWith('/feelmyrythm/api/')) {
          apiRequests.push(request.url);
        }
      }
    }
    return { names, apiRequests };
  });
  expect(cacheState.names).not.toContain('fmr-api');
  expect(cacheState.apiRequests).toEqual([]);
});

test('ships split any and maskable PNG manifest icons', async ({ request }) => {
  const manifestResponse = await request.get('/feelmyrythm/manifest.webmanifest');
  expect(manifestResponse.ok()).toBe(true);
  const manifest = (await manifestResponse.json()) as {
    icons: Array<{ src: string; sizes: string; type: string; purpose: string }>;
  };

  expect(manifest.icons).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        src: 'icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      }),
      expect.objectContaining({
        src: 'icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      }),
      expect.objectContaining({
        src: 'icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      }),
    ]),
  );
  expect(manifest.icons.some((icon) => icon.purpose.includes('any maskable'))).toBe(false);

  for (const icon of manifest.icons) {
    const response = await request.get(`/feelmyrythm/${icon.src}`);
    expect(response.ok()).toBe(true);
    expect(response.headers()['content-type']).toBe('image/png');
  }
});

test('opens a first PDF and saves and reopens a MusicXML practice version without a network', async ({
  context,
  page,
}) => {
  await page.goto('/feelmyrythm/');
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL))
    .toContain('/feelmyrythm/sw.js?fmr-safety=v1');
  const cachedPaths = await page.evaluate(async () => {
    const names = await caches.keys();
    const requests = await Promise.all(names.map(async (name) => (await caches.open(name)).keys()));
    return requests.flat().map((request) => new URL(request.url).pathname);
  });
  for (const renderer of [
    /\/pdf-[^/]+\.js$/,
    /\/pdf\.worker\.min-[^/]+\.mjs$/,
    /\/opensheetmusicdisplay[^/]+\.js$/,
  ]) {
    expect(cachedPaths.some((path) => renderer.test(path))).toBe(true);
  }
  await page.close();
  await context.setOffline(true);
  const offlinePage = await context.newPage();
  await offlinePage.goto('/feelmyrythm/scores');
  const upload = offlinePage.getByLabel('가져올 악보 파일');
  await upload.setInputFiles(fileURLToPath(new URL('./fixtures/duet.pdf', import.meta.url)));
  const canvas = offlinePage.locator('.score-canvas');
  await expect
    .poll(() =>
      canvas.evaluate((node) => {
        if (!(node instanceof HTMLCanvasElement)) return false;
        const image = node.getContext('2d')?.getImageData(0, 0, node.width, node.height);
        return image?.data.some(
          (channel, index, data) => index % 4 === 0 && channel < 180 && data[index + 3]! > 220,
        );
      }),
    )
    .toBe(true);

  await upload.setInputFiles(fileURLToPath(new URL('./fixtures/duet.mxl', import.meta.url)));
  await expect(offlinePage.locator('.musicxml-sheet svg').first()).toBeVisible();
  await offlinePage.getByText('반주 파트 · 클릭만', { exact: true }).click();
  await offlinePage.getByRole('checkbox', { name: 'Piano', exact: true }).check();
  const library = offlinePage.locator('.practice-library');
  await library.locator('summary').click();
  await library.getByLabel('연습 버전 이름').fill('오프라인 이중주');
  await library.getByRole('button', { name: '현재 설정을 버전으로 저장' }).click();
  await library.getByRole('button', { name: '오프라인 이중주 버전 열기' }).click();
  await offlinePage.reload();
  await expect(offlinePage.locator('.musicxml-sheet svg').first()).toBeVisible();
  await expect(offlinePage.getByRole('button', { name: '원래 악보 설정으로' })).toBeVisible();
  const tones = await offlinePage.evaluateHandle(() => {
    const times: number[] = [];
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Forward to the original oscillator.
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (at = 0) {
      times.push(at);
      start.call(this, at);
    };
    return times;
  });
  await offlinePage.getByRole('button', { name: '이 마디부터 재생' }).click();
  await expect(offlinePage.getByRole('button', { name: '악보 재생 정지' })).toBeVisible();
  await expect
    .poll(() => tones.evaluate((at) => (at.at(-1) ?? 0) - (at[0] ?? 0)))
    .toBeGreaterThan(1);
  await tones.dispose();
  await offlinePage.getByRole('button', { name: '악보 재생 정지' }).click();
});
