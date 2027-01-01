import { expect, test } from '@playwright/test';

const server = 'http://127.0.0.1:46171';
const control = { headers: { 'X-FMR-Drill': 'local-test' } };

interface State {
  ready: string[];
  pending: number;
  objects: number;
  unfinished: number;
  events: { browserPost?: number; copy?: number; browserGet?: number; delete?: number };
}

for (const scenario of ['none', 'copy', 'download'] as const) {
  test('direct S3 browser flow with failure at ' + scenario, async ({ page, request, baseURL }) => {
    if (!baseURL?.startsWith('http://127.0.0.1:')) throw new Error('Loopback preview required');
    const init = await request.post(server + '/_drill/start/' + scenario, control);
    expect(init.status()).toBe(200);
    const session = await init.text();
    const state = async (cleanup = false): Promise<State> => {
      const result = await request.post(server + '/_drill/status?cleanup=' + cleanup, control);
      expect(result.status()).toBe(200);
      return result.json() as Promise<State>;
    };
    const api = new URL('api/', baseURL).href;
    const completions: number[] = [];
    let downloads = 0;
    try {
      await page.addInitScript(
        (value) => localStorage.setItem('fmr.auth.session.v1', value),
        session,
      );
      await page.routeWebSocket('**/*', (socket) => socket.onMessage(() => {}));
      await page.route('**/*', async (route) => {
        const url = route.request().url();
        if (url.startsWith(server + '/drill-scores')) return route.continue();
        if (url.startsWith(api)) {
          // Only the same-origin API is proxied. The browser handles the cross-origin S3 transfer.
          const response = await route.fetch({
            url: server + '/api/' + url.slice(api.length),
            maxRedirects: 0,
          });
          if (url.endsWith('/complete')) completions.push(response.status());
          return route.fulfill({ response });
        }
        if (url.startsWith(baseURL) && route.request().method() === 'GET') return route.continue();
        await route.abort();
      });
      page.on('response', (response) => {
        if (
          response.url().startsWith(server + '/drill-scores/scores/') &&
          response.request().method() === 'GET' &&
          response.status() === 200
        )
          downloads += 1;
      });
      await page.goto('repertoire/piece/scores');
      await expect(page.getByRole('button', { name: '악보 가져오기' })).toBeEnabled();
      const original = Buffer.from(
        await page.evaluate(() => {
          const canvas = document.createElement('canvas');
          canvas.width = 240;
          canvas.height = 300;
          const context = canvas.getContext('2d')!;
          for (let row = 0; row < 5; row++) context.fillRect(12, 50 + row * 8, 216, 1);
          return canvas.toDataURL('image/png').split(',')[1]!;
        }),
        'base64',
      );
      await page.getByLabel('가져올 악보 파일').setInputFiles({
        name: 'drill.png',
        mimeType: 'image/png',
        buffer: original,
      });
      if (scenario === 'copy') {
        await expect.poll(() => completions.length).toBe(2);
        expect(completions).toEqual([503, 503]);
        const report = await state();
        expect(report).toMatchObject({
          ready: [],
          pending: 1,
          objects: 1,
          events: { browserPost: 1, copy: 2 },
        });
        expect(report.events.browserGet ?? 0).toBe(0);
        await expect(page.getByText(/등록 결과를 확인하지 못했습니다/).first()).toBeVisible();
      } else {
        await expect.poll(async () => (await state()).events.browserGet ?? 0).toBeGreaterThan(0);
        expect(completions).toEqual([200]);
        const report = await state();
        expect(report.ready).toHaveLength(1);
        expect(report).toMatchObject({ pending: 0, events: { browserPost: 1, copy: 1 } });
        if (scenario === 'download') {
          await expect(page.getByText('선택한 악보를 열지 못했습니다.')).toBeVisible();
          expect(downloads).toBe(0);
        } else {
          const tools = page.getByText('악보 정보 · 번호 보정', { exact: true });
          const verifyRenderedFile = async () => {
            const image = page.locator('img.score-image');
            await expect(image).toBeVisible();
            const bytes = await image.evaluate(async (element) => {
              if (!(element instanceof HTMLImageElement)) throw new Error('No displayed image');
              await element.decode();
              const response = await fetch(element.src);
              return Array.from(new Uint8Array(await response.arrayBuffer()));
            });
            expect(Buffer.from(bytes).equals(original), 'rendered score differs from upload').toBe(
              true,
            );
          };
          await expect(tools).toBeVisible();
          await verifyRenderedFile();
          const initialDownloads = downloads;
          expect(initialDownloads).toBeGreaterThan(0);
          await page.reload();
          await expect(tools).toBeVisible();
          await verifyRenderedFile();
          expect(downloads).toBeGreaterThan(initialDownloads);
          await tools.click();
          page.once('dialog', (dialog) => dialog.accept());
          await page.getByRole('button', { name: '이 악보 삭제' }).click();
          await expect.poll(async () => (await state()).ready).toEqual([]);
          expect((await state()).unfinished).toBeGreaterThan(0);
        }
      }
    } finally {
      await test.step('verify deletion of fixture rows, staging and final objects', async () => {
        await page.close();
        const { tokens } = JSON.parse(session) as { tokens: { accessToken: string } };
        for (const id of (await state()).ready) {
          const deleted = await request.delete(server + '/api/scores/' + encodeURIComponent(id), {
            headers: { Authorization: 'Bearer ' + tokens.accessToken },
          });
          expect(deleted.status()).toBe(204);
        }
        const final = await state(true);
        expect(final).toMatchObject({ ready: [], pending: 0, unfinished: 0, objects: 0 });
        expect(final.events.delete).toBeGreaterThan(0);
      });
    }
  });
}
