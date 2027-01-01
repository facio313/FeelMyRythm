// Test the real commit boundary. Session proofs and signed object URLs stay in memory.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { checkRetainedWork } from './retained-work.mjs';
import { checkScoreFilenames } from './score-filenames.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium, firefox, webkit, expect } from '@playwright/test';

const engine = process.env.FMR_SCORE_BROWSER ?? 'chromium';
const type = new Map(Object.entries({ chromium, firefox, webkit })).get(engine);
if (!type || process.env.PORTFOLIO_BRANCH !== 'dev' || process.env.PORTFOLIO_AUTH_MODE !== 'local')
  throw new Error('Use a dev/local build and a supported Playwright engine.');

const cwd = resolve('apps/server');
const python = resolve(
  cwd,
  '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
);
const original = await readFile('e2e/fixtures/two-page-study.pdf');
const service = spawn(python, ['-m', 'tests.browser_audio', 'score'], {
  cwd,
  stdio: ['pipe', 'pipe', 'inherit'],
  env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('FMR_'))),
    FMR_BROWSER_TEST_PIPE: '1',
    PYTHONUNBUFFERED: '1',
  },
});
const exited = once(service, 'exit');
const lines = createInterface({ input: service.stdout });
let browser;
let stage = 'fixture';
let release;
const deadline = 30_000;
const check = expect.configure({ timeout: deadline });
const metadata = async (page) => {
  const summary = page.getByText('악보 정보 · 번호 보정', { exact: true });
  await summary.waitFor();
  if (!(await summary.evaluate((el) => el.parentElement.open))) await summary.click();
  return {
    name: page.getByLabel('악기', { exact: true }),
    offset: page.getByLabel('공통 마디 번호 오프셋', { exact: true }),
    save: page.getByRole('button', { name: '정보 저장', exact: true }),
  };
};

async function run() {
  const line = await lines[Symbol.asyncIterator]().next();
  assert(!line.done);
  const { port, accounts, song, fixturePassword } = JSON.parse(line.value);
  assert(Number.isInteger(port) && port > 0 && port < 65536);
  const origin = 'http://127.0.0.1:' + port;
  const base = origin + '/feelmyrythm/';
  const url = base + 'repertoire/' + song + '/scores';
  const api = base + 'api/';
  const owner = accounts[2];
  const get = async (path) => {
    const res = await globalThis.fetch(api + path, {
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + owner.accessToken },
      signal: AbortSignal.timeout(deadline),
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  const list = () => get('repertoire/' + song + '/scores');
  browser = await type.launch({ headless: true });
  const open = async ({ user, ...tokens }) => {
    const context = await browser.newContext({
      serviceWorkers: 'block',
      viewport: { width: 1280, height: 900 },
      storageState: {
        cookies: [],
        origins: [
          {
            origin,
            localStorage: [
              { name: 'fmr.auth.session.v1', value: JSON.stringify({ user, tokens }) },
            ],
          },
        ],
      },
    });
    context.setDefaultTimeout(deadline);
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    return context.newPage();
  };

  const page = await open(accounts[0]);
  const deletions = [];
  const commits = [];
  const presigned = [];
  const routeErrors = [];
  let phase = 'initial';
  let held;
  let originalTransfers = 0;
  const recoveryReads = [];
  await page.route(api + '**', async (route) => {
    const request = route.request();
    const link = new URL(request.url());
    const path = link.pathname;
    try {
      if (request.method() === 'DELETE') {
        deletions.push({ path, pending: link.searchParams.get('pendingOnly') === 'true' });
        if (!deletions.at(-1).pending || !['upload failure', 'cancel transfer'].includes(phase))
          return route.abort();
      }
      if (path.endsWith('/scores/presign')) {
        const response = await route.fetch({ maxRedirects: 0 });
        presigned.push((await response.json()).scoreId);
        return route.fulfill({ response });
      }
      if (path.includes('/uploads/local/')) {
        if (request.method() === 'PUT') {
          originalTransfers++;
          if (phase === 'upload failure') return route.abort('failed');
        } else if (request.method() === 'GET' && held) {
          await held;
        }
      }
      if (path.endsWith('/complete')) {
        const id = path.split('/').at(-2);
        commits.push(id);
        if (phase === 'before commit' && commits.length === 1) return route.abort('failed');
        const response = await route.fetch({ maxRedirects: 0 });
        assert.equal(response.status(), 200);
        const saved = await response.json();
        assert.equal(saved.id, id);
        assert.equal(saved.uploadStatus, 'ready');
        if (phase === 'after commit' || (phase === 'one lost reply' && commits.length === 1)) {
          const items = await list();
          assert.equal(items.filter((row) => row.id === id).length, 1);
          return route.abort('failed');
        }
        return route.fulfill({ response });
      }
      if (phase === 'after commit' && request.method() === 'GET') {
        // The first lookup recovers the lost commit result. The second rechecks
        // access after fetching the signed original, before displaying the page.
        if (path.endsWith('/scores/' + presigned.at(-1))) recoveryReads.push('score');
        if (path.includes('/uploads/local/')) recoveryReads.push('original');
      }
      return route.continue();
    } catch (error) {
      routeErrors.push(error.name);
      return route.abort().catch(() => undefined);
    }
  });
  const upload = async (step, filename) => {
    stage = phase = step;
    commits.length = 0;
    const index = presigned.length;
    if (index === 0) await page.goto(url, { waitUntil: 'domcontentloaded' });
    await check(page.getByRole('button', { name: '악보 가져오기', exact: true })).toBeEnabled();
    await page
      .getByLabel('가져올 악보 파일')
      .setInputFiles({ name: filename, mimeType: 'application/pdf', buffer: original });
    if (step === 'upload failure') {
      await page.getByText('악보를 가져오지 못했습니다.', { exact: true }).first().waitFor();
      assert.equal(deletions.length, 1);
      assert(deletions[0].pending && deletions[0].path.endsWith('/scores/' + presigned.at(-1)));
      assert.equal(commits.length, 0);
      assert.equal((await list()).length, 0);
      return;
    }
    stage = step + ' waiting for the new score';
    await check.poll(() => presigned.length).toBe(index + 1);
    const id = presigned[index];
    await page.waitForURL(url + '/' + id);
    await check(page.getByLabel('PDF 1페이지', { exact: true })).toBeVisible();
    stage = step + ' verifying the stored PDF';
    assert.deepEqual(commits, [id, id]);
    assert.equal(deletions.length, 2);
    assert.deepEqual(routeErrors, []);
    const items = await list();
    assert.equal(items.filter((row) => row.filename === filename && row.id === id).length, 1);
    const { url: target } = await get('scores/' + id + '/download');
    assert.equal(new URL(target).origin, origin);
    const file = await globalThis.fetch(target, {
      redirect: 'error',
      signal: AbortSignal.timeout(deadline),
    });
    assert.equal(file.status, 200);
    assert(original.equals(Buffer.from(await file.arrayBuffer())));
    return id;
  };
  await upload('upload failure', 'failed.pdf');
  // Hold the response independently of the browser. Cancellation must free
  // the picker even if the proxy never releases a presign or PUT response.
  const picker = page.getByLabel('가져올 악보 파일');
  const cancel = page.getByRole('button', { name: '가져오기 취소', exact: true });
  for (const step of ['presign', 'transfer']) {
    stage = phase = 'cancel ' + step;
    let reached = false;
    const resume = Promise.withResolvers();
    const intercepted =
      step === 'presign'
        ? api + 'repertoire/' + song + '/scores/presign'
        : api + 'uploads/local/**';
    const handler = async (route) => {
      if (step === 'transfer' && route.request().method() !== 'PUT') return route.fallback();
      reached = true;
      await resume.promise;
      await route.abort('failed');
    };
    await page.route(intercepted, handler);
    try {
      await picker.setInputFiles({
        name: 'committed.pdf',
        mimeType: 'application/pdf',
        buffer: original,
      });
      await check.poll(() => reached).toBe(true);
      await check(
        page.getByText(step === 'presign' ? '파일 확인 중…' : '원본 전송 중…', { exact: true }),
      ).toBeVisible();
      await cancel.click();
      await check(picker).toBeEnabled();
      await check.poll(() => picker.evaluate((input) => input.files.length)).toBe(0);
      await check(cancel).toHaveCount(0);
      assert.equal(commits.length, 0);
      assert.equal((await list()).length, 0);
      if (step === 'transfer') {
        assert.equal(deletions.length, 2);
        assert(
          deletions.at(-1).pending && deletions.at(-1).path.endsWith('/scores/' + presigned.at(-1)),
        );
      } else assert.equal(deletions.length, 1);
    } finally {
      resume.resolve();
      await page.unroute(intercepted, handler);
    }
  }
  console.log(engine, 'cancelled stalled presign and transfer before retrying the same file');
  const id = await upload('after commit', 'committed.pdf');
  assert.equal((await list()).length, 1);
  assert.deepEqual(recoveryReads, ['score', 'original', 'score']);
  await upload('before commit', 'retry.pdf');
  assert.equal((await list()).length, 2);
  await upload('one lost reply', 'single.pdf');
  assert.equal((await list()).length, 3);
  assert.equal(originalTransfers, 4);
  assert.equal(presigned.length, 5);
  console.log(
    engine,
    'upload failure, lost replies after commit and disconnect before commit passed',
  );

  stage = phase = 'establish shared settings';
  const other = await open(owner);
  const selected = url + '/' + id;
  const settings = api + 'scores/' + id + '/settings';
  const save = async (p, fields, status) => {
    await p.bringToFront();
    await check(fields.save).toBeEnabled();
    const [result] = await Promise.all([
      p.waitForResponse((r) => r.url() === settings && r.request().method() === 'PUT'),
      fields.save.click(),
    ]);
    assert.equal(result.status(), status);
  };
  await other.goto(selected, { waitUntil: 'domcontentloaded' });
  const b = await metadata(other);
  await b.name.fill('Violin');
  await save(other, b, 200);
  stage = 'hold the original download';
  held = new Promise((resolve) => {
    release = resolve;
  });
  await Promise.all([
    page.waitForRequest(
      (request) => request.method() === 'GET' && request.url().startsWith(api + 'uploads/local/'),
    ),
    page.goto(selected, { waitUntil: 'domcontentloaded' }),
  ]);
  stage = 'concurrent instrument edit';
  await b.name.fill('Flute');
  await check(b.name).toHaveValue('Flute');
  await save(other, b, 200);
  release();
  held = undefined;
  await page.bringToFront();
  stage = 'reject mixed revision';
  const a = await metadata(page);
  await check(a.name).toHaveValue('Violin');
  await a.offset.fill('2');
  await check(a.offset).toHaveValue('2');
  await save(page, a, 409);
  await page.getByText('다른 사용자가 악보 정보를 변경했습니다.', { exact: true }).waitFor();
  await check(a.name).toHaveValue('Flute');
  await check(a.offset).toHaveValue('2');
  stage = 'save reconciled fields';
  await save(page, a, 200);
  const latest = await get('scores/' + id + '/settings');
  assert.equal(latest.score.instrument, 'Flute');
  assert.equal(latest.measureMap.measureNumberOffset, 2);
  assert.deepEqual(routeErrors, []);
  assert.equal(deletions.length, 2);
  console.log(
    engine,
    'two users retained the newer instrument during conflict and offset reconciliation',
  );
  await checkScoreFilenames({
    base,
    open,
    owner,
    song,
    get,
    original,
    setStage: (value) => {
      stage = value;
    },
  });
  stage = 'temporary group contributions';
  await checkRetainedWork({
    base,
    accounts,
    song,
    score: id,
    open,
    ownerPage: other,
    fixturePassword,
    get,
    setStage: (value) => {
      stage = value;
    },
  });
  console.log(
    engine,
    'review counts, account deletion outcomes and surviving group tasks and annotations passed',
  );
}
try {
  await run();
} catch (error) {
  const line = error.stack?.match(
    /(?:score-commit|retained-work|deletion-outcomes)\.mjs:(\d+):\d+/,
  )?.[1];
  console.error(engine, 'failed at', stage, error.name, line);
  process.exitCode = 1;
} finally {
  release?.();
  lines.close();
  await browser?.close();
  if (service.exitCode === null && service.signalCode === null) service.kill();
  await exited;
}
