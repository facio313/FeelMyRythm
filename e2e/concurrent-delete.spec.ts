import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const base = '/feelmyrythm';
const song = '/repertoire/study';
const group = '/groups/quartet';
const project = '/projects/recital';
const graphic =
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="440"><rect width="100%" height="100%" fill="white"/></svg>';
const createdAt = '2026-12-01T00:00:00Z';

async function directory(
  context: BrowserContext,
  beforeFile?: (page: Page) => Promise<void>,
  partIds = ['a', 'b', 'c'],
) {
  const gone = new Set<string>();
  const deleted: string[] = [];
  const opened: string[] = [];
  const scores = partIds.map((id) => ({
    id,
    repertoireId: 'study',
    filename: id + '.svg',
    kind: 'part',
    instrument: id.toUpperCase(),
    contentType: 'image/svg+xml',
    uploadStatus: 'ready',
    sizeBytes: graphic.length,
    createdAt,
    updatedAt: createdAt,
  }));
  await context.addInitScript(
    (state) => {
      if (!localStorage.getItem('fmr.auth.session.v1'))
        localStorage.setItem('fmr.auth.session.v1', JSON.stringify(state));
    },
    {
      tokens: { accessToken: 'ops-owner', refreshToken: 'ops-refresh', tokenType: 'bearer' },
      user: {
        id: 'owner',
        displayName: 'Owner',
        email: 'owner@example.test',
        hasPassword: true,
        emailVerifiedAt: createdAt,
      },
    },
  );
  await context.routeWebSocket('**/ws/repertoires/**', (socket) => {
    socket.onMessage((raw) => {
      if ((JSON.parse(String(raw)) as { type: string }).type !== 'JOIN_ANNOTATIONS') return;
      socket.send(
        JSON.stringify({
          type: 'ANNOTATION_JOINED',
          payload: { repertoireId: 'study', userId: 'owner' },
        }),
      );
      socket.send(
        JSON.stringify({
          type: 'ANNOTATION_SNAPSHOT',
          payload: { repertoireId: 'study', annotations: [] },
        }),
      );
    });
  });
  await context.route('**/test-score.svg', async (route) => {
    await beforeFile?.(route.request().frame().page());
    await route.fulfill({ contentType: 'image/svg+xml', body: graphic });
  });
  await context.route('**/feelmyrythm/api/**', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.slice(base.length + 4);
    const json = (value: unknown) => route.fulfill({ json: value });
    const missing = () => route.fulfill({ status: 404, json: { detail: 'Item no longer exists' } });
    const lostProject = gone.has(project) || gone.has(group);
    const lostSong = gone.has(song) || lostProject;
    if (request.method() === 'DELETE') {
      deleted.push(path);
      if (gone.has(path) || (lostSong && path.startsWith('/scores/'))) return missing();
      gone.add(path);
      return route.fulfill({ status: 204 });
    }
    if (path === '/groups')
      return json(
        gone.has(group)
          ? []
          : [
              {
                id: 'quartet',
                name: '사중주단',
                description: '',
                myRole: 'owner',
                createdAt,
                updatedAt: createdAt,
              },
            ],
      );
    if (path === group + '/projects')
      return json(
        lostProject
          ? []
          : [
              {
                id: 'recital',
                groupId: 'quartet',
                name: '발표회',
                description: '',
                createdAt,
                updatedAt: createdAt,
              },
            ],
      );
    if (path === project + '/repertoire')
      return json(
        lostSong
          ? []
          : [
              {
                id: 'study',
                projectId: 'recital',
                title: '연습곡',
                notes: '',
                composer: '',
                currentTempoMapRevision: null,
                scoreCount: scores.length,
                openTodoCount: 0,
                createdAt,
                updatedAt: createdAt,
              },
            ],
      );
    if (lostSong && path.startsWith(song + '/')) return missing();
    if (path === song + '/access') return json({ role: 'owner' });
    if (path === song + '/scores')
      return json(scores.filter((score) => !gone.has('/scores/' + score.id)));
    if (path === song + '/tempomap')
      return route.fulfill({ status: 404, json: { detail: 'Tempo map not found' } });
    const score = scores.find(
      (item) => path === '/scores/' + item.id || path.startsWith('/scores/' + item.id + '/'),
    );
    if (score) {
      if (path.endsWith('/settings')) opened.push(score.id);
      if (lostSong || gone.has('/scores/' + score.id)) return missing();
      if (path === '/scores/' + score.id) return json(score);
      if (path.endsWith('/settings')) return json({ score, measureMap: null, omrEnabled: false });
      if (path.endsWith('/download'))
        return json({ url: url.origin + '/test-score.svg', expiresAt: '2099-12-01T00:00:00Z' });
      if (path.endsWith('/accompaniment/status'))
        return json({ draftJobId: null, approvedJobId: null });
      if (path.endsWith('/latest'))
        return route.fulfill({ contentType: 'application/json', body: 'null' });
    }
    return json([]);
  });
  return { deleted, opened };
}

async function open(page: Page, path: string) {
  await page.setViewportSize({ width: 1280, height: 820 });
  page.on('dialog', (dialog) => void dialog.accept());
  await page.goto(base + path);
}
async function removeScore(page: Page) {
  const settings = page.locator('details.score-metadata').filter({ hasText: '이 악보 삭제' });
  if (!(await settings.evaluate((node) => (node as HTMLDetailsElement).open)))
    await settings.locator('summary').click();
  await settings.getByRole('button', { name: '이 악보 삭제' }).click();
}

for (const [path, button, after] of [
  [group, '그룹 삭제', '첫 그룹을 만드세요'],
  [project, '발표회 삭제', '첫 프로젝트 만들기'],
  [song, '연습곡 삭제', '발표회'],
] as const) {
  test(
    'refreshes a stale workspace after another tab deletes ' + path,
    async ({ context, page }) => {
      test.setTimeout(60000);
      const { deleted } = await directory(context);
      const stale = await context.newPage();
      for (const tab of [page, stale]) {
        await open(tab, '/dashboard');
        await expect(tab.getByText('연습곡', { exact: true })).toBeVisible();
        if (path === group) await tab.getByRole('button', { name: '그룹 설정' }).click();
      }
      const remove = (tab: Page) => tab.getByRole('button', { name: button, exact: true }).click();
      await remove(page);
      await expect(page.getByText('연습곡', { exact: true })).toHaveCount(0);
      await remove(stale);
      await expect(
        stale.getByText(/^‘사중주단.*’ 항목을 찾을 수 없습니다\. 목록을 다시 확인합니다\.$/),
      ).toBeVisible();
      await expect(stale.getByText(after, { exact: true })).toBeVisible();
      await expect(stale.getByRole('dialog')).toHaveCount(0);
      await expect(stale.getByText('연습곡', { exact: true })).toHaveCount(0);
      expect(deleted).toEqual([path, path]);
    },
  );
}

test('skips stale neighbouring parts when the same score is deleted in a second tab', async ({
  context,
  page,
}) => {
  test.setTimeout(60000);
  const { deleted, opened } = await directory(context);
  const stale = await context.newPage();
  for (const tab of [page, stale]) {
    await open(tab, song + '/scores/a');
    await expect(tab.getByRole('img', { name: 'a.svg' })).toBeVisible();
  }
  await removeScore(page);
  await expect(page.getByRole('img', { name: 'b.svg' })).toBeVisible();
  await removeScore(page);
  await expect(page.getByRole('img', { name: 'c.svg' })).toBeVisible();
  const before = opened.length;
  await removeScore(stale);
  await expect(stale.getByRole('img', { name: 'c.svg' })).toBeVisible();
  await expect(stale.getByRole('tab')).toHaveCount(1);
  await expect(stale).toHaveURL(/\/repertoire\/study\/scores\/c$/);
  expect(opened.slice(before)).toEqual(['c']);
  expect(deleted).toEqual(['/scores/a', '/scores/b', '/scores/a']);
});

test('drops a signed original deleted in another tab during download and keeps keyboard navigation', async ({
  context,
  page,
}) => {
  test.setTimeout(60000);
  const reader = await context.newPage();
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { deleted } = await directory(context, async (target) => {
    if (target === reader) await waiting;
  });
  await open(page, song + '/scores/a');
  await expect(page.getByRole('img', { name: 'a.svg' })).toBeVisible();
  const started = reader.waitForRequest('**/test-score.svg');
  try {
    await open(reader, song + '/scores/a');
    await started;
    await removeScore(page);
    await expect(page.getByRole('img', { name: 'b.svg' })).toBeVisible();
  } finally {
    release();
  }
  await expect(reader.getByText('선택한 악보를 열지 못했습니다.')).toBeVisible();
  await expect(reader.getByRole('tab')).toHaveCount(2);
  await expect(reader.getByRole('tab', { selected: true })).toHaveCount(0);
  await expect(reader.getByRole('img', { name: 'a.svg' })).toHaveCount(0);
  await expect(reader.getByRole('button', { name: '마디 매핑' })).toHaveCount(0);
  await reader.locator('[role=tab][tabindex="0"]').press('ArrowRight');
  await expect(reader.getByRole('img', { name: 'c.svg' })).toBeVisible();
  expect(deleted).toEqual(['/scores/a']);
});

test('keeps the main scroll offset and exposes the focused part in a narrow tablist', async ({
  context,
  page,
}) => {
  test.setTimeout(60000);
  await directory(context, undefined, Array.from('abcdefghijklm'));
  await page.setViewportSize({ width: 390, height: 812 });
  await page.goto(base + song + '/scores/a');
  await expect(page.getByRole('img', { name: 'a.svg' })).toBeVisible();
  const tablist = page.getByRole('tablist', { name: '총보와 파트보' });
  const active = page.getByRole('tab', { selected: true });
  const main = page.getByRole('main');
  await tablist.evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await active.focus();
  const top = await main.evaluate((el) => el.scrollTop);
  expect(top).toBeGreaterThan(40);
  expect(await tablist.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  for (const [key, id] of [
    ['End', 'm'],
    ['Home', 'a'],
    ['ArrowLeft', 'm'],
    ['ArrowRight', 'a'],
  ] as const) {
    await page.keyboard.press(key);
    await expect(active).toHaveAttribute('id', 'score-part-tab-' + id);
    await expect(page.getByRole('img', { name: id + '.svg' })).toBeVisible();
    await expect(active).toBeFocused();
    await expect
      .poll(() =>
        active.evaluate((el) => {
          const rect = el.getBoundingClientRect(),
            list = el.parentElement!.getBoundingClientRect();
          return rect.left >= list.left - 1 && rect.right <= list.right + 1;
        }),
      )
      .toBe(true);
    await expect
      .poll(() => main.evaluate((el, y) => Math.abs(el.scrollTop - y), top))
      .toBeLessThanOrEqual(1);
  }
});

test('clears all score actions after the parent song disappears in another tab', async ({
  page,
  context,
}) => {
  test.setTimeout(60000);
  const { deleted } = await directory(context);
  const other = await context.newPage();
  await open(page, song + '/scores/a');
  await expect(page.getByRole('img', { name: 'a.svg' })).toBeVisible();
  await open(other, '/dashboard');
  await other.getByRole('button', { name: '연습곡 삭제' }).click();
  await expect(other.getByText('연습곡', { exact: true })).toHaveCount(0);
  await removeScore(page);
  await expect(page.getByText('이 곡에 접근할 권한이 없거나 곡이 삭제되었습니다.')).toBeVisible();
  await expect(page.getByText('이 악보 삭제')).toHaveCount(0);
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page).toHaveURL(/\/repertoire\/study\/scores$/);
  await page.getByRole('link', { name: '그룹 목록' }).click();
  await expect(page.getByText('발표회', { exact: true })).toBeVisible();
  await expect(page.getByText('연습곡', { exact: true })).toHaveCount(0);
  expect(deleted).toEqual([song, '/scores/a']);
});

test('new group returns focus on Escape, close and outside dismissal', async ({
  context,
  page,
}) => {
  await directory(context);
  await open(page, '/dashboard');
  const trigger = page.getByRole('button', { name: '새 그룹', exact: true });
  const dialog = page.getByRole('dialog', { name: '새 그룹', exact: true });
  for (const how of ['escape', 'close', 'outside']) {
    await test.step(how, async () => {
      if (how === 'outside') await trigger.click();
      else await trigger.press('Enter');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('textbox', { name: '그룹 이름' })).toBeFocused();
      if (how === 'escape') await page.keyboard.press('Escape');
      if (how === 'close') await dialog.getByRole('button', { name: '닫기', exact: true }).click();
      if (how === 'outside')
        await page.locator('.fmr-dialog__overlay').click({ position: { x: 6, y: 6 } });
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
    });
  }
});

test('a failed group or project save remains actionable when the toast has expired', async ({
  page,
  context,
}) => {
  await directory(context);
  await page.clock.install();
  const attempts = new Map<string, unknown[]>();
  await page.route('**/feelmyrythm/api/**', (route) => {
    const request = route.request();
    if (!['POST', 'PATCH'].includes(request.method())) return route.fallback();
    const path = new URL(request.url()).pathname.slice(base.length + 4);
    const calls = attempts.get(path) ?? [];
    calls.push(request.postDataJSON());
    attempts.set(path, calls);
    if (calls.length === 1)
      return route.fulfill({ status: 503, json: { detail: 'Temporary failure' } });
    return route.fulfill({
      status: request.method() === 'PATCH' ? 200 : 201,
      json: { id: 'saved' },
    });
  });
  await open(page, '/dashboard');
  for (const [path, trigger, field, action] of [
    ['/groups', '새 그룹', '그룹 이름', '만들기'],
    [project, '발표회 설정', '이름', '저장'],
  ] as const) {
    await page.getByRole('button', { name: trigger, exact: true }).press('Enter');
    const dialog = page.getByRole('dialog');
    const input = dialog.getByRole('textbox', { name: field, exact: true });
    await input.fill('정기 연주회');
    const memo = dialog.getByRole('textbox', { name: '설명 / 메모' });
    if (path === project) await memo.fill('봄 공연');
    const submit = dialog.getByRole('button', { name: action, exact: true });
    await submit.click();
    const error = dialog.getByRole('alert');
    await expect(error).toContainText('서버');
    await page.clock.fastForward(6000);
    await expect(error).toBeVisible();
    await expect(input).toHaveValue('정기 연주회');
    await expect(input).toHaveAccessibleDescription(/다시/);
    if (path === project) {
      await expect(memo).toHaveValue('봄 공연');
      await expect(memo).toHaveAccessibleDescription(/다시/);
    }
    expect(attempts.get(path)).toHaveLength(1);
    await submit.click();
    await expect(dialog).toBeHidden();
    const payload =
      path === project ? { name: '정기 연주회', description: '봄 공연' } : { name: '정기 연주회' };
    expect(attempts.get(path)).toEqual([payload, payload]);
  }
});

test('opens overlapping practice notes from the score and keeps their keyboard alternatives on the right part', async ({
  context,
  page,
}) => {
  await directory(context);
  await page.setViewportSize({ width: 390, height: 812 });
  await page.route('**/repertoire/study/logs', (route) =>
    route.fulfill({
      json: [
        {
          id: 'journal',
          repertoireId: 'study',
          authorId: 'writer',
          authorName: '단원',
          content: '공통 마디 메모',
          createdAt,
          updatedAt: createdAt,
          anchors: [
            { measureNumber: 1 },
            { scoreId: 'a', page: 1, x: 0.42, y: 0.5, note: '호흡 확인' },
            { scoreId: 'a', page: 1, x: 0.42, y: 0.5, measureNumber: 4, note: '네 번째 마디 확인' },
            { scoreId: 'b', page: 1, x: 0.2, y: 0.4, note: '다른 파트에서만 확인' },
          ],
        },
      ],
    }),
  );
  await page.goto(base + song + '/scores/a');
  await expect(page.getByRole('img', { name: 'a.svg' })).toBeVisible();
  const first = page.getByText('1번 위치 · 단원', { exact: true });
  const second = page.getByText('2번 위치 · 4마디 · 단원', { exact: true });
  await expect(page.getByText('공통 마디 메모', { exact: true })).toBeVisible();
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
  const minimum = await page.evaluate(() =>
    matchMedia('(any-pointer: coarse)').matches ? 48 : 44,
  );
  expect((await first.boundingBox())?.height).toBeGreaterThanOrEqual(minimum);
  const marker = page.locator('.practice-marker circle').last();
  if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await marker.tap();
  else await marker.click();
  await expect(first).toBeFocused();
  await expect(page.getByText('호흡 확인', { exact: true })).toBeVisible();
  await expect(page.getByText('네 번째 마디 확인', { exact: true })).toBeVisible();
  await second.press('Enter');
  await expect(page.getByText('네 번째 마디 확인', { exact: true })).toBeHidden();
  await second.press('Space');
  await expect(page.getByText('네 번째 마디 확인', { exact: true })).toBeVisible();
  await expect(page.getByText('다른 파트에서만 확인')).toHaveCount(0);
  await page.getByRole('tab', { name: /B/ }).click();
  await expect(page.getByRole('img', { name: 'b.svg' })).toBeVisible();
  await expect(page.getByText('호흡 확인', { exact: true })).toHaveCount(0);
  await expect(page.getByText('공통 마디 메모', { exact: true })).toBeVisible();
  await page.getByText('1번 위치 · 단원', { exact: true }).press('Enter');
  await expect(page.getByText('다른 파트에서만 확인', { exact: true })).toBeVisible();
});

test('keeps the active part on cancel or failure, then rechecks a rejected leader action', async ({
  context,
  page,
}) => {
  const { deleted } = await directory(context);
  let role = 'leader',
    attempts = 0;
  const roles: string[] = [];
  await page.route('**/api/repertoire/study/access', (r) => {
    roles.push(role);
    return r.fulfill({ json: { role } });
  });
  await page.route('**/api/scores/a', (r) => {
    if (r.request().method() !== 'DELETE') return r.fallback();
    attempts++;
    return r.fulfill({
      status: role === 'leader' ? 500 : 403,
      json: { detail: 'Request rejected' },
    });
  });
  await page.goto(base + song + '/scores/a');
  const image = page.getByRole('img', { name: 'a.svg' });
  const remove = page.getByRole('button', { name: '이 악보 삭제' });
  await expect(image).toBeVisible();
  page.once('dialog', (d) => void d.dismiss());
  await removeScore(page);
  await expect(image).toBeVisible();
  expect(attempts).toBe(0);
  page.on('dialog', (d) => void d.accept());
  await removeScore(page);
  await expect(
    page.getByText('악보를 삭제하지 못했습니다.', { exact: true }).first(),
  ).toBeVisible();
  await expect(remove).toBeEnabled();
  expect(attempts).toBe(1);
  await expect(image).toBeVisible();
  role = 'member';
  await removeScore(page);
  await expect.poll(() => roles).toContain('member');
  await expect(remove).toHaveCount(0);
  expect(attempts).toBe(2);
  expect(deleted).toEqual([]);
  await expect(page.getByRole('button', { name: '정보 저장', exact: true })).toBeDisabled();
  await expect(page).toHaveURL(/\/scores\/a$/);
  await expect(image).toBeVisible();
});

test('leaves the project score detail after deleting the last remaining part', async ({
  context,
  page,
}) => {
  const { deleted } = await directory(context, undefined, ['a']);
  await open(page, song + '/scores/a');
  await expect(page.getByRole('img', { name: 'a.svg' })).toBeVisible();
  await removeScore(page);
  await expect(page).toHaveURL(/\/repertoire\/study\/scores$/);
  await expect(page.getByRole('img', { name: 'a.svg' })).toHaveCount(0);
  await expect(page.getByRole('tab')).toHaveCount(0);
  expect(deleted).toEqual(['/scores/a']);
  await page.reload();
  await expect(page.getByLabel('가져올 악보 파일')).toBeAttached();
  await expect(page.getByRole('img', { name: 'a.svg' })).toHaveCount(0);
});

test('closes the score after losing membership while saving its settings', async ({
  page,
  context,
}) => {
  await directory(context);
  let revoked = false;
  await page.route('**/api/repertoire/study/access', (r) =>
    revoked ? r.fulfill({ status: 404, json: { detail: 'No longer available' } }) : r.fallback(),
  );
  await page.route('**/api/scores/a/settings', (r) => {
    if (r.request().method() !== 'PUT') return r.fallback();
    revoked = true;
    return r.fulfill({ status: 403, json: { detail: 'Forbidden' } });
  });
  await open(page, song + '/scores/a');
  await expect(page.getByRole('img', { name: 'a.svg' })).toBeVisible();
  const info = page.locator('details.score-metadata').filter({ hasText: '악보 정보 · 번호 보정' });
  if (!(await info.evaluate((el) => (el as HTMLDetailsElement).open)))
    await info.locator('summary').click();
  await page.getByLabel('악기', { exact: true }).fill('Violin');
  await page.getByRole('button', { name: '정보 저장', exact: true }).click();
  await expect(page.getByText('이 곡에 접근할 권한이 없거나 곡이 삭제되었습니다.')).toBeVisible();
  await expect(page.getByRole('img', { name: 'a.svg' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '이 악보 삭제' })).toHaveCount(0);
});

test('returns to reading after a denied measure edit confirms a demotion', async ({
  page,
  context,
}) => {
  await directory(context);
  let demoted = false;
  await page.route('**/api/repertoire/study/access', (r) =>
    r.fulfill({ json: { role: demoted ? 'member' : 'leader' } }),
  );
  await page.route('**/api/scores/a/measure-map', (r) => {
    if (r.request().method() !== 'PUT') return r.fallback();
    demoted = true;
    return r.fulfill({ status: 403, json: { detail: 'Forbidden' } });
  });
  await open(page, song + '/scores/a');
  await expect(page.getByRole('img', { name: 'a.svg' })).toBeVisible();
  const map = page.getByRole('button', { name: '마디 매핑', exact: true });
  await map.click();
  await page.getByText('키보드로 마디 영역 추가').click();
  await page.getByRole('button', { name: '영역 추가', exact: true }).click();
  await expect(page.getByText(/프로젝트 멤버는 악보를 읽고/)).toBeVisible();
  await expect(page.getByRole('button', { name: '보기', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(map).toBeDisabled();
  await expect(page.locator('.measure-region')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '영역 추가', exact: true })).toHaveCount(0);
});

test('a late frame from the previous part cannot reclaim keyboard focus', async ({
  page,
  context,
}) => {
  await directory(context);
  await open(page, song + '/scores/b');
  await expect(page.getByRole('img', { name: 'b.svg' })).toBeVisible();
  const tabs = page.getByRole('tab');
  await tabs.nth(1).focus();
  await page.evaluate(() => {
    const frames = new Map<number, FrameRequestCallback>();
    const request = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    let next = 0;
    window.requestAnimationFrame = (cb) => {
      frames.set(--next, cb);
      return next;
    };
    window.cancelAnimationFrame = (id) => {
      if (id < 0) frames.delete(id);
      else cancel(id);
    };
    window.addEventListener(
      'flush-part-frame',
      () => {
        window.requestAnimationFrame = request;
        window.cancelAnimationFrame = cancel;
        frames.forEach((cb) => cb(performance.now()));
      },
      { once: true },
    );
  });
  await page.keyboard.press('Home');
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('img', { name: 'a.svg' })).toBeAttached();
  await tabs.first().evaluate((tab) => {
    tab.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }),
    );
    window.dispatchEvent(new Event('flush-part-frame'));
  });
  await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('img', { name: 'c.svg' })).toBeVisible();
  await expect(tabs.last()).toBeFocused();
});
