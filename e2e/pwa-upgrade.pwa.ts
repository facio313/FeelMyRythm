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

for (const result of ['removed', 'retained', 'denied'] as const) {
  test(`two open tabs verify a concurrent legacy cache deletion (${result})`, async ({
    context,
    page,
  }) => {
    await page.goto('/feelmyrythm/');
    await expect(page.getByRole('heading', { name: '메트로놈' })).toBeVisible();
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      await caches.open('fmr-api');
    });
    const tabs = [page, await context.newPage()] as const;
    for (const tab of tabs) {
      await tab.addInitScript((outcome) => {
        const remove = caches.delete.bind(caches);
        Object.defineProperty(caches, 'delete', {
          value: async (key: string) => {
            if (key !== 'fmr-api') return remove(key);
            const root = document.documentElement;
            root.dataset.pendingDelete = 'true';
            await new Promise<void>((done) =>
              document.addEventListener('release-test-cache', () => done(), { once: true }),
            );
            if (outcome === 'denied') throw new DOMException('denied', 'NotAllowedError');
            const deleted = outcome === 'removed' && (await remove(key));
            root.dataset.deleted = String(deleted);
            return deleted;
          },
        });
      }, result);
    }
    await Promise.all(tabs.map((tab) => tab.goto('/feelmyrythm/login')));
    for (const tab of tabs) {
      await expect(tab.locator('html')).toHaveAttribute('data-pending-delete', 'true');
      await expect(tab.getByRole('heading', { name: '다시 연습을 시작하세요' })).toHaveCount(0);
    }
    for (const tab of tabs) {
      await tab.evaluate(() => document.dispatchEvent(new Event('release-test-cache')));
      const login = tab.getByRole('heading', { name: '다시 연습을 시작하세요' });
      if (result === 'removed') {
        await expect(tab.locator('html')).toHaveAttribute('data-deleted', String(tab === page));
        await expect(login).toBeVisible();
        expect(await tab.evaluate(() => caches.keys())).not.toContain('fmr-api');
      } else {
        await expect(tab.getByRole('alert')).toContainText('저장소 사용 권한');
        await expect(login).toHaveCount(0);
        expect(await tab.evaluate(() => caches.keys())).toContain('fmr-api');
      }
    }
  });
}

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

test('keeps local practice available through offline navigation, reload, restart and recovery', async ({
  context,
  page,
}) => {
  await page.goto('/feelmyrythm/settings');
  await expect(page.getByText(/실행 파일을 모두 확인/)).toBeVisible();
  await expect(page.getByText(/중앙 로그인 확인을 위해 인터넷/)).toHaveCount(0);
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  await page.getByRole('link', { name: '튜너', exact: true }).click();
  const pitch = page.getByRole('radio', { name: '442', exact: true });
  await pitch.click();
  await expect(pitch).toBeChecked();
  await page.reload();
  await expect(pitch).toBeChecked();
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto('/feelmyrythm/tuner');
  await expect(reopened.getByRole('radio', { name: '442', exact: true })).toBeChecked();
  await context.setOffline(false);
  await expect.poll(() => reopened.evaluate(() => navigator.onLine)).toBe(true);
  const source = await reopened.evaluate(async () => {
    const response = await fetch('/feelmyrythm/api/pwa-probe');
    return ((await response.json()) as { source: string }).source;
  });
  expect(source).toBe('network-user-b');
  await expect(reopened.getByRole('radio', { name: '442', exact: true })).toBeChecked();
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

test('keeps a keyboard retry in the HTML until the entry script loads', async ({ page }) => {
  await page.route('**/assets/index-*.js', (route) => route.abort());
  await page.goto('/feelmyrythm/settings');
  const retry = page.getByRole('link', { name: '앱 다시 열기' });
  await expect(retry).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('앱을 열고 있습니다.');
  await page.unroute('**/assets/index-*.js');
  await page.keyboard.press('Tab');
  await expect(retry).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: '오프라인 데이터' })).toBeVisible();
  await expect(retry).toHaveCount(0);
});

test('explains the required browser setting with scripting disabled', async ({
  browser,
  baseURL,
}) => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  try {
    await page.goto(new URL('/feelmyrythm/', baseURL).href);
    await expect(page.getByText(/자바스크립트가 필요합니다/)).toBeVisible();
    await expect(page.getByRole('link', { name: '앱 다시 열기' })).toBeVisible();
  } finally {
    await page.close();
  }
});

test('isolates cache access refusal and sizes its retry for mixed input at 200%', async ({
  browser,
  baseURL,
}) => {
  for (const hasTouch of [false, true]) {
    const page = await browser.newPage({ hasTouch, viewport: { width: 320, height: 480 } });
    try {
      await page.addInitScript(() => {
        Object.defineProperty(window.caches, 'keys', {
          value: () => Promise.reject(new DOMException('Not available', 'NotAllowedError')),
        });
      });
      await page.goto(new URL('/feelmyrythm/', baseURL).href);
      const error = page.getByRole('alert');
      await expect(error).toContainText('저장소 사용 권한');
      const retry = error.getByRole('button', { name: '다시 확인' });
      const target = await page.evaluate(() =>
        matchMedia('(any-pointer: coarse)').matches ? 48 : 44,
      );
      if (hasTouch) expect(target).toBe(48);
      expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(target);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      await retry.focus();
      await expect(retry).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    } finally {
      await page.close();
    }
  }
});

test('preserves local data when randomUUID is unavailable on first visit, home and a score link', async ({
  context,
  page,
}) => {
  const blocked = async (route: string) => {
    const tab = await context.newPage();
    await tab.addInitScript(() => {
      Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
    });
    try {
      await tab.goto(route);
      await expect(tab.getByRole('alert')).toContainText('기존 악보를 지우지 마세요');
      await expect(tab.getByRole('heading', { name: '메트로놈' })).toHaveCount(0);
    } finally {
      await tab.close();
    }
  };
  await blocked('/feelmyrythm/');
  await page.goto('/feelmyrythm/scores');
  await page
    .getByLabel('가져올 악보 파일')
    .setInputFiles(fileURLToPath(new URL('./fixtures/duet.pdf', import.meta.url)));
  await expect(page.locator('.score-canvas').first()).toBeVisible();
  await expect(page).toHaveURL(/\/scores\/[^/]+/);
  const existing = page.url();
  await blocked('/feelmyrythm/');
  await blocked(existing);
  await page.reload();
  await expect(page.locator('.score-canvas').first()).toBeVisible();
  expect(page.url()).toBe(existing);
});

test('reports only the verified app files and detects a missing asset on demand', async ({
  page,
}) => {
  await page.goto('/feelmyrythm/settings');
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL))
    .toContain('fmr-safety=v1');
  const review = page.getByRole('button', { name: '앱 파일 다시 확인' });
  await review.click();
  await expect(page.getByText(/실행 파일을 모두 확인/)).toBeVisible();
  const removed = await page.evaluate(async () => {
    const key = (await caches.keys()).find((name) => name.startsWith('workbox-precache-'));
    if (!key) return false;
    const cache = await caches.open(key);
    const asset = (await cache.keys()).find((item) => item.url.includes('TunerPage-'));
    return Boolean(asset && (await cache.delete(asset)));
  });
  expect(removed).toBe(true);
  await review.click();
  await expect(page.getByText(/앱 파일이 일부 없습니다/)).toBeVisible();
  await expect(page.getByText(/실행 파일을 모두 확인/)).toHaveCount(0);
});

test('retains current work across activation and recovers when an old route goes missing', async ({
  page,
  request,
}) => {
  await page.goto('/feelmyrythm/');
  await expect(page.getByRole('heading', { name: '메트로놈' })).toBeVisible();
  const prior = page.url();
  await page.getByRole('button', { name: /현재 BPM/ }).click();
  const draft = page.getByRole('dialog').getByLabel('BPM', { exact: true });
  await draft.fill('111');
  expect((await request.post('/__pwa/replace')).ok()).toBe(true);
  try {
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      const next = new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), {
          once: true,
        });
      });
      await reg.update();
      await next;
    });
    await expect(draft).toHaveValue('111');
    expect(page.url()).toBe(prior);
    await page.getByRole('dialog').getByRole('button', { name: '적용' }).click();
    await expect(page.getByText('새 앱 버전이 준비되었습니다.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /현재 BPM 111/ })).toBeVisible();
    await page.getByRole('link', { name: '설정', exact: true }).click();
    await expect(
      page.getByRole('alert', { name: '화면 파일을 불러오지 못했습니다' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: '메트로놈으로 돌아가기' })).toBeVisible();
    await expect(page).toHaveURL(/\/settings$/);
  } finally {
    expect((await request.post('/__pwa/restore')).ok()).toBe(true);
  }
  await page.getByRole('button', { name: '이 화면 다시 열기' }).click();
  await expect(page.getByRole('heading', { name: '오프라인 데이터' })).toBeVisible();
  await expect(page).toHaveURL(/\/settings$/);
});
