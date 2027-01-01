// Run against the dev browser bundle and a fresh loopback-only SQLite server.
// Inbox URLs stay in the child process pipe and memory. Do not record a trace.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { chromium, webkit, firefox } from '@playwright/test';

const engine = process.env.FMR_MAIL_BROWSER ?? 'chromium';
const browserType = { chromium, webkit, firefox }[engine];
if (
  !browserType ||
  process.env.PORTFOLIO_BRANCH !== 'dev' ||
  process.env.PORTFOLIO_AUTH_MODE !== 'local'
)
  throw new Error('Use a dev/local test build and a supported Playwright engine.');
const cwd = resolve('apps/server');
const executable = resolve(
  cwd,
  process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python',
);
const service = spawn(executable, ['-m', 'tests.browser_mail'], {
  cwd,
  stdio: ['pipe', 'pipe', 'inherit'],
  env: { ...process.env, FMR_BROWSER_TEST_PIPE: '1', PYTHONUNBUFFERED: '1' },
});
const lines = createInterface({ input: service.stdout })[Symbol.asyncIterator]();
let stage = 'starting the loopback fixture';
let browser;
let context;
let base;
const createdPages = [];
const first = 'quartet-one@example.com';
const second = 'quartet-two@example.com';
const password = randomUUID();
const replacement = randomUUID();
const button = (page, name) => page.getByRole('button', { name, exact: true });
async function receive(kind) {
  let timer;
  try {
    const line = await Promise.race([
      lines.next(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Inbox was empty')), 20000);
      }),
    ]);
    if (line.done) throw new Error('Fixture ended');
    const data = JSON.parse(line.value);
    if (data.kind !== kind) throw new Error('Unexpected mail kind');
    const url = new URL(data.value);
    if (url.hostname !== '127.0.0.1' || (base && url.origin !== new URL(base).origin))
      throw new Error('Unexpected mail origin');
    return data.value;
  } finally {
    clearTimeout(timer);
  }
}
async function open(url) {
  const page = await context.newPage();
  createdPages.push(page);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  return page;
}
async function registration(page, email, name) {
  await button(page, '처음인가요? 계정 만들기').click();
  await page.getByLabel('이름', { exact: true }).fill(name);
  await page.getByLabel('이메일', { exact: true }).fill(email);
  await button(page, '계정 만들기').click();
  await page.getByRole('heading', { name: '메일을 확인해 주세요' }).waitFor();
  return receive('registration');
}
async function complete(page, secret, kind) {
  await page.getByLabel('새 비밀번호', { exact: true }).fill(secret);
  await page.getByLabel('새 비밀번호 확인', { exact: true }).fill(secret);
  await button(
    page,
    kind === 'registration' ? '비밀번호 설정하고 계정 만들기' : '새 비밀번호 저장',
  ).click();
}
async function requireProfile(page, email) {
  await page.goto(base + '/settings', { waitUntil: 'domcontentloaded' });
  await page.getByText(email, { exact: false }).first().waitFor();
}
async function run() {
  base = await receive('ready');
  browser = await browserType.launch({ headless: true });
  context = await browser.newContext({ serviceWorkers: 'block' });
  context.setDefaultTimeout(20000);
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === new URL(base).origin
      ? route.continue()
      : route.abort(),
  );
  const room = '/session/' + randomUUID();
  stage = 'invited registration';
  const page = await open(base + room);
  await button(page, '로그인').click();
  const original = await registration(page, first, 'First');
  stage = 'resend and rejection of old link';
  await button(page, '인증 메일 다시 보내기').click();
  const latest = await receive('registration');
  const old = await open(original);
  await old.getByRole('heading', { name: '사용할 수 없는 메일 링크' }).waitFor();
  if (new URL(old.url()).hash) throw new Error('Fragment remained');
  await old.close();
  stage = 'reload without retaining the proof';
  const active = await open(latest);
  await active.getByLabel('새 비밀번호', { exact: true }).waitFor();
  if (new URL(active.url()).hash) throw new Error('Fragment remained');
  await active.reload();
  await active.getByText(/새로고침 후 복원하지 않습니다/).waitFor();
  if (await active.getByLabel('새 비밀번호', { exact: true }).count())
    throw new Error('Proof was restored');
  stage = 'reopen in a new tab and return to the invitation';
  await active.goto(latest);
  await active.getByLabel('표시 이름', { exact: true }).fill('Quartet player');
  await complete(active, password, 'registration');
  await active.waitForURL(base + room);
  await requireProfile(active, first);
  await active
    .getByText(/Quartet player/)
    .first()
    .waitFor();
  await active.close();
  await page.close();
  stage = 'forgotten password and anonymised request';
  const reset = await open(base + '/settings');
  await button(reset, '로그아웃').click();
  await button(reset, '비밀번호를 잊으셨나요?').click();
  await reset.getByLabel('재설정 이메일', { exact: true }).fill(first);
  await button(reset, '재설정 메일 보내기').click();
  const resetLink = await receive('reset');
  await reset.close();
  stage = 'uninvited second account';
  const createSecond = await open(base + '/login');
  const link = await registration(createSecond, second, 'Second');
  await createSecond.goto(link);
  await complete(createSecond, password, 'registration');
  await createSecond.waitForURL(base + '/dashboard');
  stage = 'cancel reset while a different account is active';
  const cancel = await open(resetLink);
  await button(cancel, '취소하고 현재 계정 유지').click();
  await requireProfile(cancel, second);
  await cancel.close();
  stage = 'complete reset without replacing a different session';
  const confirm = await open(resetLink);
  await button(confirm, '비밀번호 재설정 계속').click();
  await complete(confirm, replacement, 'reset');
  await confirm.getByText('새 비밀번호를 저장했습니다.', { exact: true }).first().waitFor();
  await requireProfile(confirm, second);
  await confirm.close();
  stage = 'verify reset and one-time consumption';
  const expired = await open(resetLink);
  await expired.getByRole('heading', { name: '사용할 수 없는 메일 링크' }).waitFor();
  await expired.close();
  await createSecond.goto(base + '/settings');
  await button(createSecond, '로그아웃').click();
  await createSecond.getByLabel('이메일', { exact: true }).fill(first);
  await createSecond.getByLabel('비밀번호', { exact: true }).fill(replacement);
  await button(createSecond, '로그인').click();
  await createSecond.waitForURL(base + '/dashboard');
  await requireProfile(createSecond, first);
  console.log(
    engine +
      ' mail journey passed including two accounts, resend, reload, change of tab, invite, cancellation and reset.',
  );
}
try {
  await run();
} catch (error) {
  // Browser navigation errors can include the entire mail URL. Print only the step and error class.
  console.error(
    engine + ' failed at ' + stage + ' (' + (error instanceof Error ? error.name : 'error') + ')',
  );
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (service.exitCode === null && service.signalCode === null) {
    const ended = once(service, 'exit');
    service.kill('SIGTERM');
    await ended;
  }
}
