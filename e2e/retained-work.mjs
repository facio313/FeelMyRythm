// Only invoked by the private, freshly seeded, loopback score rehearsal.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { checkDeletionOutcomes } from './deletion-outcomes.mjs';

export async function checkRetainedWork({
  base,
  accounts,
  song,
  score,
  open,
  ownerPage,
  fixturePassword,
  get,
  setStage,
}) {
  const origin = new URL(base);
  assert.equal(origin.hostname, '127.0.0.1');
  assert.equal(origin.protocol, 'http:');
  assert.equal(process.env.PORTFOLIO_BRANCH, 'dev');
  assert.equal(process.env.PORTFOLIO_AUTH_MODE, 'local');
  const [leader, member, owner] = accounts;
  const api = base + 'api/';
  const path = 'repertoire/' + song;
  const post = async (user, resource, body) => {
    const response = await globalThis.fetch(api + resource, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      headers: { Authorization: 'Bearer ' + user.accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 201);
    return response.json();
  };
  const annotation = (user, scope, text) =>
    post(user, 'scores/' + score + '/annotations', {
      scope,
      data: {
        kind: 'text',
        page: 1,
        measureNumber: 1,
        payload: { x: 0.4, y: 0.4, text, anchorType: 'measure' },
      },
    });
  const task = (user, content, log, assignee) =>
    post(user, path + '/todos', {
      content,
      practiceLogId: log?.id,
      assigneeId: assignee.user.id,
      dueDate: '2030-02-03',
    });
  setStage('seed separate group and private contributions');
  const shared = await annotation(member, 'project', 'Group direction');
  await annotation(member, 'private', 'My draft');
  const own = await annotation(owner, 'project', 'Owner direction');
  const personal = await annotation(owner, 'private', 'Owner draft');
  const outgoing = await post(member, path + '/logs', {
    content: 'Leaving the group',
    anchors: [{ scoreId: score, measureNumber: 8 }],
  });
  const retained = await post(owner, path + '/logs', {
    content: 'Keep this group log',
    anchors: [],
  });
  const expected = [
    [await task(leader, 'Leader assignment', outgoing, member), null, null],
    [await task(owner, 'Owner assignment', outgoing, leader), null, leader.user.id],
    [await task(member, 'Member assignment', outgoing, owner), null, owner.user.id],
    [await task(owner, 'Existing separate task', undefined, owner), null, owner.user.id],
    [await task(leader, 'Attached to another log', retained, leader), retained.id, leader.user.id],
  ];
  const obsolete = await task(leader, 'Previously finished task', outgoing, member);
  const mutateTask = async (method, body) =>
    globalThis.fetch(api + 'todos/' + obsolete.id, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: 'Bearer ' + leader.accessToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  const complete = await mutateTask('PATCH', { expectedUpdatedAt: obsolete.updatedAt, done: true });
  assert.equal(complete.status, 200);
  const finished = await complete.json();
  assert.equal(finished.done, true);
  const check = expect.configure({ timeout: 30000 });
  setStage('save a separate session and disconnect a second profile');
  const signIn = await globalThis.fetch(api + 'auth/login', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: member.user.email, password: fixturePassword }),
  });
  assert.equal(signIn.status, 200);
  const second = await signIn.json();
  assert(second.user.id === member.user.id && second.refreshToken !== member.refreshToken);
  const offline = await open(second);
  const shell = new Map();
  let disconnected = false;
  let shellReads = 0;
  let failedReads = 0;
  // Cache only this test's public shell. Never replay an API response on reload.
  await offline.route(base + '**', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith(api)) {
      if (!disconnected) return route.fallback();
      if (req.method() === 'GET') failedReads++;
      return route.abort('internetdisconnected');
    }
    if (disconnected) {
      const cached = shell.get(url);
      if (cached && req.resourceType() === 'document') shellReads++;
      return cached ? route.fulfill(cached) : route.abort('internetdisconnected');
    }
    const response = await route.fetch({ maxRedirects: 0 });
    if (
      response.ok() &&
      req.method() === 'GET' &&
      ['document', 'script', 'stylesheet', 'font', 'image'].includes(req.resourceType())
    ) {
      shell.set(url, {
        body: await response.body(),
        contentType: response.headers()['content-type'],
      });
    }
    return route.fulfill({ response });
  });
  const leaving = offline.getByText('Leaving the group', { exact: true });
  await offline.goto(base + 'practice/' + song, { waitUntil: 'domcontentloaded' });
  await check(leaving).toBeVisible();
  const logCount = () =>
    offline.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const request = globalThis.indexedDB.open('feelmyrythm');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const count = db
              .transaction('remotePracticeLogs')
              .objectStore('remotePracticeLogs')
              .count();
            count.onerror = () => reject(count.error);
            count.onsuccess = () => {
              db.close();
              resolve(count.result);
            };
          };
        }),
    );
  await check.poll(logCount).toBeGreaterThan(0);
  setStage('check a journal draft across a visit to the linked PDF');
  const editor = offline.getByLabel('오늘의 메모 (Markdown)');
  const measure = offline.getByLabel('연결할 마디 (선택)');
  const assignment = offline.getByRole('button', { name: /^Leader assignment,/ });
  const completed = offline.getByRole('button', { name: /^Previously finished task,/ });
  await check(completed).toHaveAttribute('aria-pressed', 'true');
  await check(assignment).toHaveAttribute('aria-pressed', 'false');
  await check(assignment).toHaveAccessibleName(/2030/);
  await editor.fill('Unsent note');
  await measure.fill('4');
  const markers = offline.waitForResponse((res) => res.url() === api + path + '/logs' && res.ok());
  await offline.getByRole('link', { name: '8마디를 악보에서 보기' }).click();
  await check(offline.locator('.score-canvas').first()).toBeVisible();
  await markers;
  await offline.goBack();
  await check(editor).toHaveValue('Unsent note');
  await check(measure).toHaveValue('4');
  await check(assignment).toHaveAttribute('aria-pressed', 'false');
  await check(assignment).toHaveAccessibleName(/2030/);
  setStage('visit the score again, then return to the offline journal');
  const reread = offline.waitForResponse((res) => res.url() === api + path + '/logs' && res.ok());
  await offline.getByRole('link', { name: '8마디를 악보에서 보기' }).click();
  await check(offline.locator('.score-canvas').first()).toBeVisible();
  await reread;
  disconnected = true;
  await offline.goBack();
  await check(offline.getByText('저장된 오프라인 연습일지를 표시합니다.')).toBeVisible();
  await check(editor).toHaveValue('Unsent note');
  await check(measure).toHaveValue('4');
  await check(assignment).toHaveAttribute('aria-pressed', 'false');
  await check(assignment).toHaveAccessibleName(/2030/);
  await check(assignment).toBeDisabled();
  await check(completed).toHaveAttribute('aria-pressed', 'true');
  await check(completed).toHaveAccessibleName(/담당 .*2030/);
  const cachedTask = await offline.evaluate(
    ({ userId, songId, taskId }) =>
      new Promise((resolve, reject) => {
        const open = globalThis.indexedDB.open('feelmyrythm');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const get = db
            .transaction('remotePracticeLogs')
            .objectStore('remotePracticeLogs')
            .get([userId, songId]);
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            db.close();
            const task = get.result?.logs
              .flatMap((row) => row.todos ?? [])
              .find((item) => item.id === taskId);
            resolve(
              task?.assigneeId === userId &&
                task?.dueDate === '2030-02-03' &&
                task?.completed === false,
            );
          };
        };
      }),
    { userId: member.user.id, songId: song, taskId: expected[0][0].id },
  );
  assert.equal(cachedTask, true);
  setStage('remove a completed task on the server and re-sync the previously offline journal');
  const deletion = await mutateTask('DELETE', { expectedUpdatedAt: finished.updatedAt });
  assert.equal(deletion.status, 204);
  await check(completed).toHaveAttribute('aria-pressed', 'true');
  disconnected = false;
  const taskRefresh = offline.waitForResponse(
    (res) => res.url() === api + path + '/todos' && res.ok(),
  );
  await offline.getByRole('button', { name: '다시 연결', exact: true }).click();
  const refreshed = await (await taskRefresh).json();
  assert.equal(
    refreshed.some((entry) => entry.id === obsolete.id),
    false,
  );
  await check(assignment).toBeEnabled();
  await check(completed).toHaveCount(0);
  await check(editor).toHaveValue('Unsent note');
  await check(measure).toHaveValue('4');
  disconnected = true;
  await offline.context().setOffline(true);
  await check.poll(() => offline.evaluate(() => globalThis.navigator.onLine)).toBe(false);
  await checkDeletionOutcomes({
    base,
    page: await open(member),
    open,
    member,
    song,
    log: outgoing,
    fixturePassword,
    setStage,
    verifyReview: async (review) => {
      await check(review).toContainText('내 개인 필기 1개와 일지 1개를 삭제합니다.');
      await check(review).toContainText(
        '내 공유 주석 1개는 익명으로 남고 할 일 3개는 별도 목록에 남습니다.',
      );
    },
  });
  setStage('reopen the disconnected profile from its public shell and device journal');
  await offline.bringToFront();
  // Firefox and WebKit reject offline top-level navigation before Playwright's
  // route runs. Restore only the system link on a blank page. Every request to
  // the origin is still blocked except for the captured public shell.
  const canNavigateOffline = offline.context().browser().browserType().name() === 'chromium';
  if (!canNavigateOffline) {
    await offline.goto('about:blank');
    await offline.context().setOffline(false);
  }
  failedReads = 0;
  await offline.goto(base + 'practice/' + song, { waitUntil: 'domcontentloaded' });
  setStage('verify the read-only notice after the disconnected navigation');
  await check(offline.getByText('저장된 오프라인 연습일지를 표시합니다.')).toBeVisible();
  assert(shellReads > 0 && failedReads > 0);
  setStage('verify journal content after offline reload');
  await check(leaving).toBeVisible();
  await check(completed).toHaveCount(0);
  await check(assignment).toHaveAttribute('aria-pressed', 'false');
  await check(assignment).toHaveAccessibleName(/담당 .*2030/);
  await check(offline.getByRole('button', { name: '일지 저장' })).toBeDisabled();
  setStage('confirm revocation and clear the second profile on network recovery');
  disconnected = false;
  const rejection = offline.waitForResponse(
    (res) => res.url() === api + 'auth/refresh' && res.status() === 401,
  );
  if (canNavigateOffline) await offline.context().setOffline(false);
  await check.poll(() => offline.evaluate(() => globalThis.navigator.onLine)).toBe(true);
  await rejection;
  setStage('wait for the signed-out journal');
  await check(offline.getByText('로그인 후 팀 일지 열기', { exact: true })).toBeVisible();
  await check(leaving).toHaveCount(0);
  await check.poll(logCount).toBe(0);
  assert(
    await offline.evaluate(() => globalThis.localStorage.getItem('fmr.auth.session.v1') === null),
  );
  await offline.reload({ waitUntil: 'domcontentloaded' });
  await check(offline.getByText('로그인 후 팀 일지 열기', { exact: true })).toBeVisible();
  await check(leaving).toHaveCount(0);
  await offline.context().close();
  console.log(
    'Separate offline profile retained a read-only journal until confirmed revocation, then cleared it.',
  );
  setStage('check surviving group annotations and tasks');
  const notes = await get('scores/' + score + '/annotations');
  assert.deepEqual(new Set(notes.map((row) => row.id)), new Set([shared.id, own.id, personal.id]));
  const kept = notes.find((row) => row.id === shared.id);
  assert.equal(kept.data.payload.text, 'Group direction');
  assert.equal(kept.authorName, 'Deleted user');
  const tasks = await get(path + '/todos');
  assert.equal(tasks.length, expected.length);
  for (const [original, log, assignee] of expected) {
    const current = tasks.find((row) => row.id === original.id);
    assert.equal(current.content, original.content);
    assert.equal(current.practiceLogId, log);
    assert.equal(current.assigneeId, assignee);
    assert.equal(current.dueDate, '2030-02-03');
  }
  setStage('open the remaining owner journal');
  await ownerPage.goto(base + 'practice/' + song, { waitUntil: 'domcontentloaded' });
  const separate = ownerPage
    .locator('.practice-log')
    .filter({ hasText: '일지에 연결되지 않은 할 일' });
  for (const [original, log] of expected) {
    if (log === null)
      await check(separate.getByText(original.content, { exact: true })).toBeVisible();
    else await check(separate.getByText(original.content, { exact: true })).toHaveCount(0);
  }
  await check(ownerPage.getByText('Attached to another log', { exact: true })).toBeVisible();
  await check(ownerPage.getByText('Keep this group log', { exact: true })).toBeVisible();
  await check(ownerPage.getByText('Leaving the group', { exact: true })).toHaveCount(0);
  await checkLateJournalReplies(
    ownerPage,
    api + path + '/logs',
    () => get(path + '/logs'),
    setStage,
  );
}

// A successful request reaches the temporary server before its response is released.
// For the failure condition no request reaches the database.
async function checkLateJournalReplies(page, url, read, setStage) {
  const check = expect.configure({ timeout: 30000 });
  const editor = page.getByLabel('오늘의 메모 (Markdown)');
  const measure = page.getByLabel('연결할 마디 (선택)');
  const save = page.getByRole('button', { name: '일지 저장', exact: true });
  for (const success of [true, false]) {
    for (const change of ['text', 'measure', 'both']) {
      const name = 'Journal ' + change + ' ' + (success ? 'committed' : 'rejected');
      setStage('delay ' + name);
      const next = change === 'measure' ? name : name + ' revised';
      const bar = change === 'text' ? '3' : '6';
      let status;
      let attempts = 0;
      let resume;
      const release = new Promise((resolve) => {
        resume = resolve;
      });
      const intercept = async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        attempts++;
        if (attempts > 1) return route.abort();
        const reply = success ? await route.fetch({ maxRedirects: 0 }) : null;
        status = reply?.status() ?? 503;
        await release;
        return reply
          ? route.fulfill({ response: reply })
          : route.fulfill({ status: 503, json: { detail: 'temporary failure' } });
      };
      await check(save).toBeEnabled();
      await editor.fill(name);
      await measure.fill('3');
      await page.route(url, intercept);
      try {
        await save.click();
        await check.poll(() => status).toBe(success ? 201 : 503);
        if (next !== name) await editor.fill(next);
        if (bar !== '3') await measure.fill(bar);
        await check(page.locator('.practice-form button[type=submit]')).toBeDisabled();
      } finally {
        resume();
      }
      await check(save).toBeEnabled();
      await page.unroute(url, intercept);
      assert.equal(attempts, 1);
      await check(editor).toHaveValue(next);
      await check(measure).toHaveValue(bar);
      setStage('save the revised entry after ' + name);
      await save.click();
      await check(editor).toHaveValue('');
      await check(measure).toHaveValue('');
      await check(save).toBeEnabled();
      const rows = (await read()).filter((row) => row.content.startsWith(name));
      assert.equal(rows.length, success ? 2 : 1);
      const has = (text, number) =>
        rows.some(
          (row) =>
            row.content === text &&
            row.anchors.length === 1 &&
            row.anchors[0].measureNumber === number,
        );
      assert.equal(has(name, 3), success);
      assert(has(next, Number(bar)));
    }
  }
  console.log('Delayed journal replies preserved each edit and the subsequent independent save.');
}
