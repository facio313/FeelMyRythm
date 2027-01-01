// Run only against a disposable dev/local PostgreSQL instance on a private Unix socket.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium, firefox, webkit, expect } from '@playwright/test';

const { PGHOST, PGPORT, PGUSER, PORTFOLIO_BRANCH, PORTFOLIO_AUTH_MODE } = process.env;
assert.equal(PORTFOLIO_BRANCH, 'dev');
assert.equal(PORTFOLIO_AUTH_MODE, 'local');
assert(
  !existsSync('apps/server/.env'),
  'Use an isolated server checkout without local configuration.',
);
assert(PGHOST?.startsWith('/') && PGPORT && PGUSER, 'Supply a private test socket, port and role.');
const engine = process.env.FMR_SCORE_BROWSER ?? 'chromium';
assert(['chromium', 'firefox', 'webkit'].includes(engine));
const check = expect.configure({ timeout: 15_000 });
let stage = 'starting the migration';
let browser;
let mode = 'online';
const service = spawn(
  resolve('apps/server/.venv/bin/python'),
  ['-m', 'tests.browser_legacy_tasks'],
  {
    cwd: resolve('apps/server'),
    env: {
      PATH: process.env.PATH,
      PORTFOLIO_BRANCH,
      PORTFOLIO_AUTH_MODE,
      PGHOST,
      PGPORT,
      PGUSER,
      FMR_BROWSER_TEST_PIPE: '1',
      PYTHONDONTWRITEBYTECODE: '1',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  },
);
const stopped = once(service, 'exit');
service.stderr.resume();
try {
  const lines = createInterface({ input: service.stdout });
  const deadline = setTimeout(() => service.kill('SIGTERM'), 90_000);
  const init = await lines[Symbol.asyncIterator]()
    .next()
    .finally(() => clearTimeout(deadline));
  assert(!init.done);
  const { base, sessions, head, pg } = JSON.parse(init.value);
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/feelmyrythm\/$/);
  console.log(engine, 'PostgreSQL', pg, 'Alembic', head);
  const api = base + 'api/';
  const song = 'r'.repeat(32);
  const root = 'repertoire/' + song;
  const url = base + 'practice/' + song;
  const group = 'groups/' + 'g'.repeat(32) + '/members';
  const owner = sessions.owner.user.id;
  const member = sessions.member.user.id;
  const request = async (resource, method = 'GET', body, status = 200) => {
    const response = await globalThis.fetch(api + resource, {
      method,
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + sessions.owner.tokens.accessToken,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    assert.equal(response.status, status);
    if (status !== 204) return response.json();
  };
  stage = 'four migrated assignments';
  const tasks = await request(root + '/todos');
  assert.equal(tasks.length, 4);
  const before = Object.fromEntries(tasks.map((t) => [t.id, [t.assigneeId, t.legacyAssignee]]));
  assert.deepEqual(before, {
    ['o'.repeat(32)]: [owner, null],
    ambiguous: [null, 'Duplicate'],
    missing: [null, 'Former member'],
    blank: [null, null],
  });
  browser = await { chromium, firefox, webkit }[engine].launch({ headless: true });
  const open = async (session) => {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      serviceWorkers: 'block',
    });
    await ctx.route('**/*', (route) => {
      const uri = route.request().url();
      if (new URL(uri).origin !== new URL(base).origin) return route.abort();
      if (uri.startsWith(api) && mode === 'offline') return route.abort('internetdisconnected');
      if (uri.endsWith('/members') && mode === 'members-unavailable')
        return route.fulfill({ status: 503, json: { detail: 'Unavailable' } });
      return route.continue();
    });
    await ctx.addInitScript(
      (x) => globalThis.localStorage.setItem('fmr.auth.session.v1', JSON.stringify(x)),
      session,
    );
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    return page;
  };
  const view = await open(sessions.owner);
  const row = (content, page = view) => page.locator('.todo-row').filter({ hasText: content });
  const refresh = (page = view) => page.reload({ waitUntil: 'domcontentloaded' });
  const checkCount = async (n, page = view) => check(page.locator('.todo-row')).toHaveCount(n);
  const unlinked = view.getByRole('heading', { name: '일지에 연결되지 않은 할 일' }).locator('..');
  await checkCount(4);
  await check(unlinked.locator('.todo-row')).toHaveCount(4);
  await check(row('Preserved todo')).toContainText('Legacy user');
  await check(row('Task ambiguous')).toContainText('이전 담당 Duplicate · 재지정 필요');
  await check(row('Task missing')).toContainText('이전 담당 Former member · 재지정 필요');
  await check(row('Task blank').locator('small')).toHaveCount(0);
  const assign = async (task, key) => {
    stage = 'reassignment ' + task;
    await view.getByLabel('할 일 수정 · Task ' + task, { exact: true }).click();
    const field = view.getByLabel('담당자 변경');
    await check(field).toBeEnabled();
    await field.selectOption(key);
    const [answer] = await Promise.all([
      view.waitForResponse(
        (r) => r.request().method() === 'PATCH' && r.url() === api + 'todos/' + task,
      ),
      view.getByRole('button', { name: '수정 저장' }).click(),
    ]);
    assert.equal(answer.status(), 200);
    const saved = await answer.json();
    assert.equal(saved.assigneeId, key || null);
    assert.equal(saved.legacyAssignee, null);
    assert.equal(saved.assigneeDisplayName, key === owner ? 'Legacy user' : 'Next member');
    const again = await request('todos/' + task);
    assert.equal(again.assigneeId, key || null);
    assert.equal(again.legacyAssignee, null);
    assert.equal(again.assigneeDisplayName, saved.assigneeDisplayName);
    await checkCount(4);
    await check(row('Task ' + task)).not.toContainText('이전 담당');
  };
  await assign('ambiguous', member);
  await check(row('Task ambiguous')).toContainText('Next member');
  await assign('missing', owner);
  await check(row('Task missing')).toContainText('Legacy user');
  await assign('blank', member);
  await check(row('Task blank')).toContainText('Next member');
  stage = 'reload and linked task';
  const [log] = await request(root + '/logs');
  const linked = await request(
    root + '/todos',
    'POST',
    { content: 'Linked task', assigneeId: member, practiceLogId: log.id },
    201,
  );
  await refresh();
  await checkCount(5);
  await check(unlinked.locator('.todo-row')).toHaveCount(4);
  await check(row('Linked task')).toContainText('Next member');
  await check(row('Task ambiguous')).toContainText('Next member');
  await check(row('Task missing')).toContainText('Legacy user');
  await check(view.getByText(/재지정 필요/)).toHaveCount(0);
  console.log(
    '4 legacy states, 3 assignments via PATCH + GET, 4 independent and 1 linked task after reload passed',
  );
  stage = 'offline names';
  mode = 'offline';
  await refresh();
  await check(view.getByText('저장된 오프라인 연습일지를 표시합니다.')).toBeVisible();
  await checkCount(5);
  await check(view.getByText(/재지정 필요/)).toHaveCount(0);
  await check(row('Task ambiguous')).toBeDisabled();
  await check(view.getByLabel(/할 일 수정 ·/)).toHaveCount(0);
  await check(view.getByText('Next member (저장 당시)', { exact: true })).toHaveCount(3);
  await check(view.getByText('Legacy user (저장 당시)', { exact: true })).toHaveCount(2);
  await check(row('Task ambiguous')).toContainText('Next member');
  await check(row('Task missing')).toContainText('Legacy user');
  await check(row('Linked task')).toContainText('Next member');
  stage = 'member list interrupted';
  mode = 'members-unavailable';
  await refresh();
  await check(view.getByText('그룹 멤버를 불러오지 못했습니다.')).toBeVisible();
  await checkCount(5);
  await check(row('Task ambiguous')).toContainText('담당자 정보 확인 불가');
  await check(view.getByText(/탈퇴한 멤버/)).toHaveCount(0);
  stage = 'membership removed';
  mode = 'online';
  const other = await open(sessions.member);
  await checkCount(5, other);
  await check(row('Task ambiguous', other)).toContainText('Next member');
  await request('todos/' + linked.id, 'PATCH', { done: true });
  await request(group + '/' + member, 'DELETE', undefined, 204);
  await refresh();
  await check(row('Linked task')).toContainText('탈퇴한 멤버');
  await check(row('Task ambiguous').locator('small')).toHaveCount(0);
  const reviewed = await request(root + '/todos');
  assert.equal(reviewed.length, 5);
  assert.equal(reviewed.find((t) => t.id === 'ambiguous').assigneeId, null);
  assert.equal(reviewed.find((t) => t.id === linked.id).assigneeId, member);
  assert(!JSON.stringify(reviewed).includes('Next member'));
  assert.equal((await request('todos/' + linked.id)).assigneeDisplayName, null);
  stage = 'rejected reader';
  const [denial] = await Promise.all([
    other.waitForResponse((response) => response.url() === api + root + '/todos'),
    refresh(other),
  ]);
  assert.equal(denial.status(), 403);
  await check(other.getByText('연습일지를 불러오지 못했습니다.')).toBeVisible();
  await checkCount(0, other);
  mode = 'offline';
  await refresh(other);
  await check(other.getByText('연습일지를 불러오지 못했습니다.')).toBeVisible();
  await checkCount(0, other);
  stage = 'owner after removal';
  await refresh();
  await checkCount(5);
  await check(view.getByText(/Next member|재지정 필요/)).toHaveCount(0);
  await check(row('Task missing')).toContainText('Legacy user');
  stage = 'readmitted member';
  mode = 'online';
  await request(group, 'POST', { email: sessions.member.user.email, role: 'member' }, 201);
  await refresh(other);
  await checkCount(5, other);
  await check(row('Linked task', other)).toContainText('Next member');
  await check(row('Task ambiguous', other).locator('small')).toHaveCount(0);
  const cleared = await request('todos/missing', 'PATCH', { assigneeId: null });
  assert.equal(cleared.assigneeDisplayName, null);
  assert.equal(cleared.legacyAssignee, null);
  await refresh();
  await checkCount(5);
  await check(row('Task missing').locator('small')).toHaveCount(0);
  mode = 'offline';
  await refresh();
  await checkCount(5);
  await check(row('Task missing').locator('small')).toHaveCount(0);
  await check(row('Linked task')).toContainText('Next member (저장 당시)');
  console.log(
    'Read-only names, failed roster, removed assignee, HTTP 403, offline denial, readmission and clearing passed',
  );
} catch (error) {
  console.error('Legacy task exercise failed at', stage, error.name);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (service.exitCode === null && service.signalCode === null) service.kill('SIGTERM');
  const [code, signal] = await stopped;
  assert(code === 0 && !signal, 'Temporary PostgreSQL exercise did not stop normally');
}
