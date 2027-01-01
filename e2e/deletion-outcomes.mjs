// Only called with an account from the loopback rehearsal's private fixture pipe.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

export async function checkDeletionOutcomes({
  base,
  page,
  open,
  member,
  song,
  log,
  fixturePassword,
  setStage,
  verifyReview,
}) {
  const url = new URL(base);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.protocol, 'http:');
  assert.equal(process.env.PORTFOLIO_BRANCH, 'dev');
  assert.equal(process.env.PORTFOLIO_AUTH_MODE, 'local');
  const api = base + 'api/';
  const check = expect.configure({ timeout: 30000 });
  const read = (path) =>
    globalThis.fetch(api + path, {
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + member.accessToken },
      signal: AbortSignal.timeout(30000),
    });
  const snapshot = () =>
    page.evaluate(
      ({ userId, songId, logId }) =>
        new Promise((resolve, reject) => {
          const request = globalThis.indexedDB.open('feelmyrythm');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const entry = db
              .transaction('remotePracticeLogs')
              .objectStore('remotePracticeLogs')
              .get([userId, songId]);
            entry.onerror = () => reject(entry.error);
            entry.onsuccess = () => {
              db.close();
              const storage = globalThis.localStorage;
              const pending = JSON.parse(storage.getItem('fmr.auth.deletion-pending.v1'));
              const session = JSON.parse(storage.getItem('fmr.auth.session.v1'));
              resolve({
                journal: entry.result?.logs.some((row) => row.id === logId) ?? false,
                session:
                  session === null ? 'absent' : session?.user?.id === userId ? 'own' : 'other',
                pending:
                  pending === null
                    ? 'absent'
                    : pending?.userId === userId &&
                        Object.keys(pending).sort().join() === 'reviewId,userId' &&
                        /^[a-f0-9]{64}$/.test(pending.reviewId)
                      ? 'own'
                      : 'invalid',
              });
            };
          };
        }),
      { userId: member.user.id, songId: song, logId: log.id },
    );
  const intact = async (pending = false) => {
    await check.poll(snapshot).toEqual({
      journal: true,
      session: 'own',
      pending: pending ? 'own' : 'absent',
    });
    const me = await read('users/me');
    assert.equal(me.status, 200);
    assert.equal((await me.json()).id, member.user.id);
    const journal = await read('logs/' + log.id);
    assert.equal(journal.status, 200);
    assert.equal((await journal.json()).content, log.content);
  };

  setStage('open the departing account journal and save its offline copy');
  await page.goto(base + 'practice/' + song, { waitUntil: 'domcontentloaded' });
  await check(page.getByText(log.content, { exact: true })).toBeVisible();
  await intact();
  const remove = page.getByRole('button', { name: '계정 삭제', exact: true });
  const confirm = page.getByRole('button', { name: '계정 영구 삭제', exact: true });
  const password = page.getByLabel('현재 비밀번호', { exact: true });
  const begin = async () => {
    await remove.click();
    const review = page.getByRole('region', { name: '계정 삭제 영향' });
    await check(review).toContainText('Quartet');
    await verifyReview(review);
    await page.getByLabel('계정 이메일 확인').fill(member.user.email);
    await password.fill(fixturePassword);
  };

  let step = 'before';
  const attempts = [];
  const resolutions = [];
  const serverReplies = [];
  const gate = Promise.withResolvers();
  const intercept = async (tab) => {
    await tab.route(api + 'users/me', async (route) => {
      if (route.request().method() !== 'DELETE') return route.continue();
      const action = step;
      attempts.push(action);
      if (attempts.filter((value) => value === action).length > 1) return route.abort();
      if (['before', 'offline', 'replaced'].includes(action))
        return route.abort('internetdisconnected');
      if (action !== 'reject' && action !== 'commit') return route.abort();
      const reply = await route.fetch({ maxRedirects: 0 });
      serverReplies.push(reply.status());
      if (action === 'commit' && reply.status() === 204) return route.abort('failed');
      return route.fulfill({ response: reply });
    });
    await tab.route(api + 'users/deletion-resolution', async (route) => {
      if (step === 'offline' || step === 'replaced') return route.abort('internetdisconnected');
      if (step === 'before') await gate.promise;
      const response = await route.fetch({ maxRedirects: 0 });
      resolutions.push(response.ok() ? (await response.json()).state : 'error');
      return route.fulfill({ response });
    });
  };
  await intercept(page);
  await page.goto(base + 'settings', { waitUntil: 'domcontentloaded' });
  setStage('drop DELETE before arrival and lock controls until the cancellation is confirmed');
  await begin();
  try {
    await Promise.all([page.waitForRequest(api + 'users/deletion-resolution'), confirm.click()]);
    await check(page.getByRole('button', { name: '삭제 중…' })).toBeDisabled();
    await check(page.getByRole('button', { name: '취소', exact: true })).toBeDisabled();
    await intact(true);
  } finally {
    gate.resolve();
  }
  await check(page.getByText(/앞선 요청을 취소했습니다/)).toBeVisible();
  await check(page.getByRole('region', { name: '계정 삭제 영향' })).toContainText('Quartet');
  assert.deepEqual(attempts, ['before']);
  assert.deepEqual(resolutions, ['cancelled']);
  await intact();

  setStage('reject incorrect confirmation on the server and keep the account and copies');
  step = 'reject';
  await password.fill('incorrect-' + fixturePassword);
  await confirm.click();
  await check(page.getByText(/현재 비밀번호를 확인한 뒤 다시 입력/)).toBeVisible();
  await check(password).toHaveValue('');
  await check(confirm).toBeDisabled();
  assert.deepEqual(serverReplies, [400]);
  assert.deepEqual(resolutions, ['cancelled']);
  await intact();

  setStage('keep an unresolved request across reload and a new tab without sending another DELETE');
  const blocked = (tab) => tab.getByRole('button', { name: '처리 결과 다시 확인' });
  const resident = await page.context().newPage();
  try {
    await intercept(resident);
    await resident.goto(base + 'settings', { waitUntil: 'domcontentloaded' });
    const otherDelete = resident.getByRole('button', { name: '계정 삭제', exact: true });
    await check(otherDelete).toBeEnabled();
    await page.bringToFront();
    step = 'offline';
    await password.fill(fixturePassword);
    await confirm.click();
    await check(blocked(page)).toBeVisible();
    await check(remove).toHaveCount(0);
    await check(page.getByText(/삭제 요청을 다시 보내지 않습니다/)).toBeVisible();
    await resident.bringToFront();
    await otherDelete.click();
    await check(resident.getByText(/앞선 삭제 요청의 처리 결과/)).toBeVisible();
    await check(resident.getByRole('button', { name: '계정 영구 삭제' })).toBeDisabled();
  } finally {
    await resident.close();
    await page.bringToFront();
  }
  await intact(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await check(blocked(page)).toBeVisible();
  await intact(true);
  const second = await page.context().newPage();
  try {
    await intercept(second);
    await second.goto(base + 'settings', { waitUntil: 'domcontentloaded' });
    await check(blocked(second)).toBeVisible();
    await check(second.getByRole('button', { name: '계정 삭제', exact: true })).toHaveCount(0);
  } finally {
    await second.close();
  }
  setStage('verify only the cancelled receipt after reconnect and restore access');
  step = 'recover';
  await blocked(page).click();
  await check(page.getByText(/이전 요청이 취소됐습니다/)).toBeVisible();
  await check(remove).toBeEnabled();
  assert.deepEqual(resolutions, ['cancelled', 'cancelled']);
  assert.deepEqual(attempts, ['before', 'reject', 'offline']);
  await intact();

  setStage('recheck the account when another signed-in profile replaces the receipt');
  step = 'replaced';
  await begin();
  await confirm.click();
  await check(blocked(page)).toBeVisible();
  const signIn = await globalThis.fetch(api + 'auth/login', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: member.user.email, password: fixturePassword }),
  });
  assert.equal(signIn.status, 200);
  const identity = await signIn.json();
  assert(identity.user.id === member.user.id && identity.refreshToken !== member.refreshToken);
  const device = await open(identity);
  try {
    await device.goto(base + 'settings', { waitUntil: 'domcontentloaded' });
    await device.getByRole('button', { name: '계정 삭제', exact: true }).click();
    await check(device.getByRole('region', { name: '계정 삭제 영향' })).toContainText('Quartet');
  } finally {
    await device.context().close();
  }
  await page.bringToFront();
  await intact(true);
  step = 'verify-owner';
  const [identityReply] = await Promise.all([
    page.waitForResponse(
      (response) => response.url() === api + 'users/me' && response.request().method() === 'GET',
    ),
    blocked(page).click(),
  ]);
  assert.equal(identityReply.status(), 200);
  await check(page.getByText(/현재 계정은 유지/)).toBeVisible();
  assert.deepEqual(resolutions, ['cancelled', 'cancelled', 'unknown']);
  await intact();

  setStage('lose the committed deletion reply and resolve once');
  step = 'commit';
  await begin();
  await confirm.click();
  await page.waitForURL(base + 'login');
  assert.deepEqual(attempts, ['before', 'reject', 'offline', 'replaced', 'commit']);
  assert.deepEqual(serverReplies, [400, 204]);
  assert.deepEqual(resolutions, ['cancelled', 'cancelled', 'unknown', 'deleted']);
  assert.equal((await read('users/me')).status, 401);
  assert.deepEqual(await snapshot(), { journal: false, session: 'absent', pending: 'absent' });
  console.log(
    'Deletion cancellation, rejection, blocked reload, receipt retry and committed reply loss passed.',
  );
}
