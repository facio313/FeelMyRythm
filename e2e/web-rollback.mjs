// Exercise the previous dev UI through a real schema upgrade on loopback.
// Keep credentials in private pipes and ephemeral browser contexts. No traces.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import console from 'node:console';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { access, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { clearTimeout, setTimeout } from 'node:timers';
import { chromium, webkit } from '@playwright/test';

const engine = process.env.FMR_ROLLBACK_BROWSER ?? 'chromium';
const browserType = { chromium, webkit }[engine];
if (
  !process.argv[2] ||
  !browserType ||
  process.env.PORTFOLIO_BRANCH !== 'dev' ||
  process.env.PORTFOLIO_AUTH_MODE !== 'local'
) {
  throw new Error('Use dev/local with the path to a trusted previous dev source and web build.');
}

const previous = await realpath(process.argv[2]);
const python = resolve(
  'apps/server/.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
);
await access(python);
const workspace = await mkdtemp(join(tmpdir(), 'fmr-web-recovery-'));
const secret = randomBytes(48).toString('hex');
let service;
let base;
let session;
let browser;
let stage = 'initial server';
let lastStatus;

async function start(initial) {
  const port = initial ? 0 : Number(new URL(base).port);
  service = spawn(python, [resolve('apps/server/tests/browser_rollback.py')], {
    cwd: workspace,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      PORTFOLIO_BRANCH: 'dev',
      PORTFOLIO_AUTH_MODE: 'local',
      PYTHONDONTWRITEBYTECODE: '1',
      PATH: process.env.PATH,
    },
  });
  service.stderr.resume();
  const line = createInterface({ input: service.stdout })[Symbol.asyncIterator]();
  service.stdin.end(JSON.stringify({ initial, previous, port, secret }));
  const deadline = setTimeout(() => service.kill('SIGKILL'), 90_000);
  const ready = await line.next().finally(() => clearTimeout(deadline));
  assert(!ready.done);
  const result = JSON.parse(ready.value);
  if (initial) {
    base = result.base;
    session = result.session;
  } else assert.equal(result.base, base);
  assert.equal(new URL(base).hostname, '127.0.0.1');
  await request('/health');
  console.log((initial ? 'Previous' : 'Current') + ' server ready at revision ' + result.revision);
}

async function stop() {
  if (!service || service.exitCode !== null || service.signalCode) return;
  const exited = once(service, 'exit');
  service.kill('SIGTERM');
  const deadline = setTimeout(() => service.kill('SIGKILL'), 15_000);
  const [, signal] = await exited.finally(() => clearTimeout(deadline));
  if (signal === 'SIGKILL') throw new Error('Test server did not finish shutting down');
}

async function request(path, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await globalThis.fetch(base + '/api' + path, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
    headers: {
      Authorization: 'Bearer ' + session.tokens.accessToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  lastStatus = response.status;
  assert(response.ok);
  return response.json();
}

async function seed() {
  stage = 'group and repertoire';
  const group = await request('/groups', { name: 'Recovery test', description: '' });
  const project = await request('/groups/' + group.id + '/projects', {
    name: 'Trial',
    description: '',
  });
  const item = await request('/projects/' + project.id + '/repertoire', {
    title: 'Drill',
    composer: 'Test',
    notes: '',
  });
  const rid = item.id;
  const root = '/repertoire/' + rid;
  stage = 'tempo map';
  await request(
    root + '/tempomap',
    {
      expectedRevision: 0,
      data: {
        id: 'draft',
        repertoireItemId: rid,
        revision: 0,
        totalMeasures: 16,
        sections: [
          {
            id: 'test',
            startMeasure: 1,
            endMeasure: 16,
            timeSignature: { num: 4, denom: 4 },
            bpm: 100,
            beatUnit: 'quarter',
          },
        ],
        jumps: [],
        countIn: { measures: 1, useSectionMeter: true },
      },
    },
    'PUT',
  );
  stage = 'local test score';
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const target = await request(root + '/scores/presign', {
    filename: 'test.png',
    kind: 'part',
    instrument: 'violin',
    contentType: 'image/png',
    sizeBytes: png.length,
  });
  assert.equal(new URL(target.uploadUrl).origin, new URL(base).origin);
  const upload = await globalThis.fetch(target.uploadUrl, {
    redirect: 'error',
    method: 'PUT',
    headers: target.headers,
    body: png,
  });
  assert.equal(upload.status, 204);
  const score = '/scores/' + target.scoreId;
  await request(score + '/complete', { sizeBytes: png.length });
  return { rid, library: score + '/practice-versions', path: base + root + score };
}

async function makeVersion(library, initial) {
  const setup = {
    name: initial ? 'Before' : 'After',
    ...(initial ? {} : { requestId: randomUUID() }),
    tempoMapRevision: 1,
    expectedMeasureMapRevision: 0,
    expectedMeasureMapId: null,
    startMeasure: 2,
    practiceLoop: { startMeasure: 2, endMeasure: 4, times: 3 },
    practiceSpeedPercent: initial ? 75 : 65,
    withCountIn: !initial,
    withBeatClicks: true,
    selectedPartIds: [],
    concertAHz: initial ? 442 : 440,
    tags: ['test'],
  };
  const created = await request(library, setup);
  const path = library + '/' + created.id;
  const original = await request(path);
  for (const key of [
    'practiceLoop',
    'startMeasure',
    'practiceSpeedPercent',
    'concertAHz',
    'withCountIn',
    'withBeatClicks',
    'tempoMapRevision',
  ]) {
    stage = (initial ? 'before' : 'after') + ' save ' + key;
    assert.deepEqual(original[key], setup[key]);
  }
  return { path, original };
}

function button(page, name) {
  return page.getByRole('button', { name, exact: true });
}

async function edit(page, version, label) {
  const { path, original } = version;
  const name = original.name;
  stage = label + ' ' + name + ' conflict';
  await button(page, name + ' 태그 편집').click();
  const current = await request(path);
  await request(
    path + '/tags',
    { tags: ['concurrent-' + label], expectedTagRevision: current.tagRevision },
    'PUT',
  );
  await page.getByLabel('바꿀 그룹 태그').fill('stale');
  const rejected = page.waitForResponse(
    (response) => response.request().method() === 'PUT' && response.url().endsWith('/tags'),
  );
  await button(page, '태그 저장').click();
  assert.equal((await rejected).status(), 409);
  await page.getByText(/다른 리더가 태그를 바꿨습니다/).waitFor();
  await page
    .getByText('#concurrent-' + label, { exact: true })
    .first()
    .waitFor();
  assert.deepEqual((await request(path)).tags, ['concurrent-' + label]);
  stage = label + ' ' + name + ' retry';
  await button(page, name + ' 태그 편집').click();
  await page.getByLabel('바꿀 그룹 태그').fill(label);
  await button(page, '태그 저장').click();
  await page.getByText('그룹 연습 버전의 태그를 저장했습니다.').waitFor();
  const stored = await request(path);
  assert.deepEqual(stored.tags, [label]);
  for (const [key, value] of Object.entries(original)) {
    if (!['tags', 'tagRevision'].includes(key)) assert.deepEqual(stored[key], value);
  }
}

async function verifyTab(page, fixture, before, after, label) {
  stage = label + ' both versions';
  await page.locator('summary').filter({ hasText: '그룹 연습 버전' }).click();
  const countIn = page.getByRole('checkbox', { name: '시작 전 예비박' });
  assert.equal(await countIn.isChecked(), false);
  await edit(page, before, label);
  await button(page, 'After').click();
  await page.getByText('그룹 연습 버전 · After', { exact: true }).waitFor();
  assert.equal(await countIn.isChecked(), true);
  await edit(page, after, label);
  stage = label + ' legacy save';
  await button(page, '현재 프로젝트 악보 설정으로').click();
  await page.getByLabel('그룹 연습 버전 이름').fill(label + ' save');
  await button(page, '그룹에 버전 저장').click();
  await button(page, label + ' save').waitFor();
  assert.equal(
    (await request(fixture.library)).filter((item) => item.name === label + ' save').length,
    1,
  );
  console.log(label + ': both versions, tag conflict, retry and legacy save passed');
}

async function reconnect(page, rid, label) {
  stage = label + ' legacy room creation';
  const room = await request('/rooms', { repertoireId: rid });
  await page.addInitScript(() => {
    const sockets = [];
    globalThis.WebSocket = class extends globalThis.WebSocket {
      constructor(...args) {
        super(...args);
        if (!this.url.includes('/ws/rooms/')) return;
        const state = { joined: false, roster: false, transport: false, pong: false };
        sockets.push({ socket: this, state });
        this.addEventListener('message', (event) => {
          const type = JSON.parse(event.data).type;
          if (type === 'JOINED') state.joined = true;
          if (type === 'ROOM_ROSTER') state.roster = true;
          if (type === 'TRANSPORT') state.transport = true;
          if (type === 'PONG') state.pong = true;
        });
      }
    };
    globalThis.roomCheck = { sockets };
  });
  await page.goto(base + '/session/' + room.roomId, { waitUntil: 'domcontentloaded' });
  for (const count of [1, 2]) {
    stage = label + ' room connection ' + count;
    await page.waitForFunction((n) => {
      const list = globalThis.roomCheck.sockets;
      return (
        list.length >= n &&
        list.at(-1).socket !== globalThis.roomCheck.interrupted &&
        Object.values(list.at(-1).state).every(Boolean)
      );
    }, count);
    await page
      .getByText(/준비 0\/1명/)
      .first()
      .waitFor();
    if (count === 1)
      await page.evaluate(() => {
        const check = globalThis.roomCheck;
        check.interrupted = check.sockets.at(-1).socket;
        check.interrupted.close(4002, 'test disconnect');
      });
  }
  console.log(label + ': previous client rejoined with timing, transport and roster');
}

async function run() {
  await start(true);
  const fixture = await seed();
  stage = 'create version before upgrade';
  const before = await makeVersion(fixture.library, true);
  browser = await browserType.launch();
  async function open(label) {
    stage = label + ' open';
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    context.setDefaultTimeout(12_000);
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === new URL(base).origin
        ? route.continue()
        : route.abort(),
    );
    await context.addInitScript((value) => {
      if (!globalThis.localStorage.getItem('fmr.auth.session.v1'))
        globalThis.localStorage.setItem('fmr.auth.session.v1', JSON.stringify(value));
    }, session);
    const page = await context.newPage();
    await page.goto(fixture.path + '?sharedPractice=' + before.original.id, {
      waitUntil: 'domcontentloaded',
    });
    await page.getByText('그룹 연습 버전 · Before', { exact: true }).waitFor();
    return page;
  }
  const resident = await open('resident');
  const residentId = randomUUID();
  await resident.evaluate((id) => {
    globalThis.residentId = id;
  }, residentId);
  stage = 'promote schema and restart API';
  await stop();
  await start(false);
  stage = 'create after upgrade';
  const after = await makeVersion(fixture.library, false);
  stage = 'original document survival';
  assert.equal(await resident.evaluate(() => globalThis.residentId), residentId);
  await verifyTab(resident, fixture, before, after, 'resident');
  await reconnect(resident, fixture.rid, 'resident');
  const restored = await open('restored');
  await verifyTab(restored, fixture, before, after, 'restored');
  await reconnect(restored, fixture.rid, 'restored');
}
try {
  await run();
  console.log('Previous dev web / current API test passed on ' + engine);
} catch (error) {
  console.error(
    'Recovery test failed at ' +
      stage +
      ' (' +
      error.name +
      ', last REST status ' +
      String(lastStatus) +
      '). No trace was saved.',
  );
  process.exitCode = 1;
} finally {
  try {
    await browser?.close();
  } finally {
    try {
      await stop();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }
}
