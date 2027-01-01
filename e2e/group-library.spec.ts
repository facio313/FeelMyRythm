import { expect, test, type Page } from '@playwright/test';

const createdAt = '2026-05-01T14:30:00Z';
const user = {
  id: 'organizer',
  displayName: '주연',
  email: 'organizer@example.test',
  hasPassword: true,
  emailVerifiedAt: createdAt,
};
const base = '/feelmyrythm';
const group = '/groups/chamber';

async function signIn(page: Page) {
  await page.addInitScript((account) => {
    localStorage.setItem(
      'fmr.auth.session.v1',
      JSON.stringify({
        tokens: { accessToken: 'mock-access', refreshToken: 'mock-refresh', tokenType: 'bearer' },
        user: account,
      }),
    );
  }, user);
  await page.route('**/api/users/me', (route) => route.fulfill({ json: user }));
}

test('ownership and exit confirmations protect the right group and refresh permissions', async ({
  page,
}) => {
  await signIn(page);
  let role: 'owner' | 'leader' | 'left' = 'owner';
  const calls: string[] = [];
  await page.route(/\/api\/groups(?:\/|$)/, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(base.length + 4);
    const json = (value: unknown) => route.fulfill({ json: value });
    if (request.method() !== 'GET') {
      calls.push(request.method() + ' ' + path);
      if (path === group + '/ownership' && request.method() === 'POST') {
        expect(request.postDataJSON()).toEqual({ newOwnerId: 'next' });
        role = 'leader';
        return json({ myRole: role });
      }
      if (path === group + '/membership' && request.method() === 'DELETE') {
        role = 'left';
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({ status: 404 });
    }
    if (path === '/groups') {
      const shared = { createdAt, updatedAt: createdAt, description: '' };
      return json([
        ...(role === 'left' ? [] : [{ ...shared, id: 'chamber', name: '실내악', myRole: role }]),
        { ...shared, id: 'orchestra', name: '오케스트라', myRole: 'owner' },
      ]);
    }
    if (path === group + '/members')
      return json([
        {
          userId: user.id,
          displayName: user.displayName,
          email: user.email,
          role,
          joinedAt: createdAt,
        },
        {
          userId: 'next',
          displayName: '지후',
          email: 'next@example.test',
          role: role === 'owner' ? 'member' : 'owner',
          joinedAt: createdAt,
        },
      ]);
    if (path === '/groups/orchestra/members')
      return json([
        {
          userId: user.id,
          displayName: user.displayName,
          email: user.email,
          role: 'owner',
          joinedAt: createdAt,
        },
      ]);
    if (path.endsWith('/projects')) return json([]);
    return route.fulfill({ status: 404 });
  });
  let accept = false;
  const prompts: string[] = [];
  page.on('dialog', (dialog) => {
    prompts.push(dialog.message());
    void (accept ? dialog.accept() : dialog.dismiss());
  });
  await page.goto(base + '/dashboard');
  const section = (name: string) =>
    page
      .locator('.group-section')
      .filter({ has: page.getByRole('heading', { name, exact: true }) });
  const chamber = section('실내악');
  const other = section('오케스트라');
  const manage = chamber.getByRole('button', { name: '멤버 관리' });
  await manage.click();
  const transfer = page.getByRole('button', { name: '지후에게 소유권 이전' });
  await transfer.click();
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toMatch(/실내악.*지후.*next@example\.test.*\n.*리더.*되돌릴 수 없습니다/);
  await expect(transfer).toBeEnabled();
  expect(calls).toEqual([]);
  accept = true;
  await transfer.click();
  const leave = chamber.getByRole('button', { name: '그룹 나가기' });
  await expect(leave).toBeEnabled();
  await expect(chamber.getByText('leader', { exact: true })).toBeVisible();
  await expect(manage).toHaveCount(0);
  await expect(chamber.getByRole('button', { name: '그룹 설정' })).toHaveCount(0);
  accept = false;
  await leave.click();
  expect(prompts[2]).toMatch(/실내악.*\n.*공유 자료는 그룹에 남습니다/);
  expect(calls).toEqual(['POST ' + group + '/ownership']);
  await expect(leave).toBeEnabled();
  accept = true;
  await leave.click();
  await expect(chamber).toHaveCount(0);
  await expect(other.getByRole('button', { name: '멤버 관리' })).toBeEnabled();
  await expect(other.getByText('owner', { exact: true })).toBeVisible();
  expect(calls).toEqual(['POST ' + group + '/ownership', 'DELETE ' + group + '/membership']);
});

test('group search commits live filters with tags, drops the cursor and refreshes identical queries once', async ({
  page,
}) => {
  await signIn(page);
  const path = group + '/practice-versions';
  const calls: Record<string, string>[] = [];
  let latest = '';
  let denied = false;
  await page.route('**/api' + path + '*', (route) => {
    const params = Object.fromEntries(new URL(route.request().url()).searchParams);
    calls.push(params);
    if (denied) return route.fulfill({ status: 403, json: { detail: 'Membership revoked' } });
    const first = params.tag === '합주';
    const name = first ? (params.cursor ? '둘째 연습' : '첫 연습') : latest;
    const tags = first ? ['합주', '야간'] : ['야간', latest];
    const row = {
      id: 'saved',
      name,
      createdAt,
      startMeasure: 1,
      practiceLoop: null,
      practiceSpeedPercent: 90,
      projectName: '발표회',
      repertoireTitle: '봄',
      repertoireId: 'piece',
      scoreId: 'score',
      scoreFilename: '봄.pdf',
      kind: params.kind,
      instrument: '피아노',
      hasSavedScoreMetadata: true,
      tags,
      selectedPartIds: [],
      selectedPartNames: {},
    };
    return route.fulfill({
      json: {
        groupName: '실내악',
        versions: name ? [row] : [],
        availableTags: latest ? ['합주', '야간', latest] : ['합주', '야간'],
        nextCursor: first && !params.cursor ? 'second' : null,
      },
    });
  });
  await page.goto(base + '/dashboard' + path);
  const query = page.getByRole('searchbox', { name: '검색어' });
  const kind = page.getByLabel('악보 구분');
  const open = (name: string) => page.getByRole('link', { name: name + ' 연습 버전 열기' });
  const lookup = page.getByRole('button', { name: '검색', exact: true });
  const tag = (name: string) => page.getByRole('tab', { name: '#' + name, exact: true });
  await expect(tag('합주')).toBeVisible();
  await query.fill('피아노');
  await kind.selectOption('part');
  expect(calls).toEqual([{}]);
  await tag('합주').click();
  await expect(open('첫 연습')).toBeVisible();
  const first = { q: '피아노', kind: 'part', tag: '합주' };
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual(first);
  await page.getByRole('button', { name: '다음 결과' }).click();
  await expect(open('둘째 연습')).toBeVisible();
  await kind.selectOption('full');
  await query.fill('봄');
  await page.getByRole('button', { name: '야간 태그로 찾기' }).click();
  const empty = page.getByText('검색 조건에 맞는 연습 버전이 없습니다.');
  await expect(empty).toBeVisible();
  const next = { q: '봄', kind: 'full', tag: '야간' };
  const previous = { ...first, cursor: 'second' };
  expect(calls).toEqual([{}, first, previous, next]);
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual(next);
  await expect(kind).toHaveValue('full');
  await expect(query).toHaveValue('봄');
  await expect(tag('야간')).toHaveAttribute('aria-selected', 'true');
  for (const name of ['새 연습', '수정 연습', '']) {
    const stale = latest;
    latest = name;
    await lookup.click();
    if (name) {
      await expect(open(name)).toBeVisible();
      await expect(tag(name)).toBeVisible();
    } else await expect(empty).toBeVisible();
    if (stale) {
      await expect(open(stale)).toHaveCount(0);
      await expect(tag(stale)).toHaveCount(0);
    }
  }
  expect(calls).toEqual([{}, first, previous, next, next, next, next]);
  await page.goBack();
  await expect(open('둘째 연습')).toBeVisible();
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual(previous);
  await expect(query).toHaveValue('피아노');
  await expect(kind).toHaveValue('part');
  denied = true;
  await lookup.click();
  await expect(page.getByText('이 그룹의 연습 버전을 열 수 없습니다.')).toBeVisible();
  await expect(open('둘째 연습')).toHaveCount(0);
  await expect(tag('야간')).toHaveCount(0);
});

test('returns to a late project list without overriding the reader or scrolling past a shorter result', async ({
  page,
}) => {
  await signIn(page);
  await page.setViewportSize({ width: 1100, height: 620 });
  let count = 12;
  let hold = false;
  let resume: (() => void) | undefined;
  await page.route(/\/api\/groups(?:\/|$)/, async (route) => {
    if (new URL(route.request().url()).pathname.endsWith('/groups')) {
      if (hold)
        await new Promise<void>((release) => {
          resume = release;
        });
      return route.fulfill({
        json: Array.from({ length: count }, (_, id) => ({
          id: 'team-' + id,
          name: '합주단 ' + id,
          myRole: 'member',
          description: '',
          createdAt,
          updatedAt: createdAt,
        })),
      });
    }
    return route.fulfill({ json: [] });
  });
  const main = page.getByRole('main');
  const ready = async () => {
    await expect(
      page.getByRole('heading', { name: '합주단 ' + (count - 1), exact: true }),
    ).toBeVisible();
    await expect(page.locator('.dashboard-groups')).toHaveAttribute('aria-busy', 'false');
  };
  const position = () => main.evaluate((el) => el.scrollTop);
  const waitForList = async () => {
    await expect.poll(() => Boolean(resume)).toBe(true);
    await expect(
      main.getByRole('status').filter({ hasText: '프로젝트를 불러오는 중' }),
    ).toBeVisible();
  };
  const finish = async () => {
    resume!();
    resume = undefined;
    await ready();
  };
  await page.goto(base + '/dashboard');
  await ready();
  const leave = async () => {
    await main.evaluate(async (el) => {
      el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) * 0.8);
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
    const target = await position();
    expect(target).toBeGreaterThan(800);
    await page
      .getByRole('navigation', { name: '주요 메뉴', exact: true })
      .getByRole('link', { name: '메트로놈' })
      .click();
    await expect(main.getByRole('heading', { level: 1 })).toHaveText('메트로놈');
    hold = true;
    await page.goBack();
    await waitForList();
    return target;
  };
  const target = await leave();
  await finish();
  await expect.poll(position).toBe(target);
  await page.goForward();
  await expect(main.getByRole('heading', { level: 1 })).toHaveText('메트로놈');
  await expect(main).toBeFocused();
  await page.goBack();
  await waitForList();
  await main.dispatchEvent('wheel', { deltaY: -100 });
  await finish();
  await expect.poll(position).toBe(0);
  await leave();
  count = 2;
  await finish();
  await expect
    .poll(() => main.evaluate((el) => Math.abs(el.scrollTop + el.clientHeight - el.scrollHeight)))
    .toBeLessThan(2);
  await expect(page.getByRole('heading', { name: '합주단 11', exact: true })).toHaveCount(0);
});
