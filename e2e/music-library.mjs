// Run against the disposable dev/local server and documents in tests.browser_audio.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium, firefox, webkit, expect } from '@playwright/test';

const engine = process.env.FMR_SCORE_BROWSER ?? 'chromium';
const type = new Map(Object.entries({ chromium, firefox, webkit })).get(engine);
if (!type || process.env.PORTFOLIO_BRANCH !== 'dev' || process.env.PORTFOLIO_AUTH_MODE !== 'local')
  throw new Error('This test requires dev/local.');
const deadline = 15_000;
const check = expect.configure({ timeout: deadline });
const pdf = await readFile('e2e/fixtures/two-page-study.pdf');
const mime = 'application/vnd.recordare.musicxml+xml';
// An overlong opening in B must not block rehearsing its valid second bar.
// The independent second-bar pitches distinguish a stale part from the requested one.
const parts = ['A', 'B'].map((id) => {
  const note = (step, beats) =>
    '<note><pitch><step>' +
    step +
    '</step><octave>4</octave></pitch><duration>' +
    beats +
    '</duration></note>';
  return (
    '<part id="' +
    id +
    '"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><direction><sound tempo="120"/></direction>' +
    note('A', id === 'A' ? 1 : 5) +
    '</measure><measure number="2">' +
    note(id === 'A' ? 'A' : 'B', 1) +
    '</measure></part>'
  );
});
const xml =
  '<score-partwise version="4.0"><part-list><score-part id="A"><part-name>Viola</part-name></score-part><score-part id="B"><part-name>Cello</part-name></score-part></part-list>' +
  parts.join('') +
  '</score-partwise>';
const loop = { startMeasure: 2, endMeasure: 2, times: 2 };
const label = (page, name) => page.getByLabel(name, { exact: true });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const text = (page, value) => page.getByText(value, { exact: true });
const local = '후반 보존',
  copy = '옛 버전 복제',
  other = '기준 버전',
  group = '단원 구간 연습';
let stage = 'setup';
async function unfold(page, name) {
  const summary = page.locator('summary').filter({ hasText: name });
  await summary.waitFor();
  if (!(await summary.evaluate((el) => el.parentElement.open))) await summary.click();
  return summary.locator('..');
}
function observeAudio() {
  const probe = (globalThis.versionProbe = { notes: [], clicks: [], peak: 0, recording: false });
  const gain = globalThis.AudioContext.prototype.createGain;
  globalThis.AudioContext.prototype.createGain = function () {
    const result = gain.call(this);
    if (probe.output?.context !== this) {
      const output = (probe.output = this.createAnalyser());
      result.connect(output);
      const values = new Float32Array(output.fftSize);
      const tick = () => {
        if (probe.output !== output) return;
        if (probe.recording) {
          output.getFloatTimeDomainData(values);
          for (const n of values) probe.peak = Math.max(probe.peak, Math.abs(n));
        }
        globalThis.requestAnimationFrame(tick);
      };
      tick();
    }
    return result;
  };
  const tone = globalThis.OscillatorNode.prototype.start;
  globalThis.OscillatorNode.prototype.start = function (...args) {
    if (probe.recording) probe.notes.push({ freq: this.frequency.value, at: args[0] });
    return tone.apply(this, args);
  };
  const click = globalThis.AudioBufferSourceNode.prototype.start;
  globalThis.AudioBufferSourceNode.prototype.start = function (...args) {
    if (probe.recording) probe.clicks.push(args[0]);
    return click.apply(this, args);
  };
}
async function playLoop(page, withPart) {
  await check(text(page, '연습 구간 · 2–2마디 · 2회')).toBeVisible();
  await page.evaluate(() => {
    Object.assign(globalThis.versionProbe, { notes: [], clicks: [], peak: 0, recording: true });
  });
  const start = button(page, '선택 구간 재생');
  await start.click();
  await check(button(page, '악보 재생 정지')).toBeVisible();
  await check(page.locator('.score-playback__status')).toContainText('2/2회');
  await check(start).toBeVisible();
  const result = await page.evaluate(() => {
    const p = globalThis.versionProbe;
    p.recording = false;
    return { notes: p.notes, clicks: p.clicks, peak: p.peak };
  });
  console.log(stage, JSON.stringify(result));
  assert(result.peak > 0.001);
  assert.equal(result.notes.length, withPart ? 2 : 0);
  assert.equal(result.clicks.length, withPart ? 0 : 8);
  if (withPart) {
    for (const n of result.notes) assert(Math.abs(n.freq - 493.8833) < 0.01);
    assert(Math.abs(result.notes[1].at - result.notes[0].at - 2) < 0.003);
  } else
    for (let i = 1; i < 8; i++)
      assert(Math.abs(result.clicks[i] - result.clicks[0] - i * 0.5) < 0.003);
}
async function upload(page, url) {
  await page.goto(url);
  await check(button(page, '악보 가져오기')).toBeEnabled();
  await label(page, '가져올 악보 파일').setInputFiles({
    name: 'sample.pdf',
    mimeType: 'application/pdf',
    buffer: pdf,
  });
  await check(label(page, 'PDF 1페이지')).toBeVisible();
  return page.url();
}
async function compareRange(page, shared) {
  const version = shared ? group : local;
  const save = button(page, shared ? '그룹에 버전 저장' : '현재 설정을 버전으로 저장');
  const current = label(page, '현재 마디');
  stage = version + ' select';
  await current.fill('2');
  await unfold(page, /반주 파트 · 클릭만/);
  await page.getByRole('checkbox', { name: 'Cello', exact: true }).check();
  await check(text(page, '반주 파트 · 1개 선택')).toBeVisible();
  await label(page, '반주 중 메트로놈 클릭').uncheck();
  await unfold(page, shared ? '그룹 연습 버전' : '내 연습 라이브러리');
  await label(page, '시작 전 예비박').uncheck();
  await label(page, shared ? '그룹 연습 버전 이름' : '연습 버전 이름').fill(version);
  const play = button(page, '이 마디부터 재생');
  await check(save).toBeEnabled();
  await check(play).toBeEnabled();
  stage = version + ' reject';
  const range = await unfold(page, '연습 구간 · 전체 악보');
  await label(range, '시작 마디').fill('1');
  await label(range, '끝 마디').fill('2');
  await button(range, '구간 적용').click();
  await check(range.getByRole('alert')).toContainText('Cello의 1마디');
  await check(text(page, '연습 구간 · 전체 악보')).toBeVisible();
  await current.fill('1');
  await check(play).toBeDisabled();
  await check(save).toBeDisabled();
  await check(page.getByText(/반주를 확인한 뒤 재생/)).toBeVisible();
  stage = version + ' apply';
  await current.fill('2');
  await label(range, '시작 마디').fill('2');
  await label(range, '연주 횟수').fill('2');
  await button(range, '구간 적용').click();
  await check(text(page, '연습 구간 · 2–2마디 · 2회')).toBeVisible();
  await check(save).toBeEnabled();
  await check(button(page, '선택 구간 재생')).toBeEnabled();
  await save.click();
  await check(button(page, shared ? version : version + ' 버전 열기')).toBeVisible();
}
async function metadata(page, kind, instrument, offset, write) {
  await unfold(page, '악보 정보 · 번호 보정');
  const fields = [
    page.getByRole('combobox', { name: '악보 종류', exact: true }),
    label(page, '악기'),
    label(page, '공통 마디 번호 오프셋'),
  ];
  if (write) {
    await check(fields[0]).toBeEnabled();
    await fields[0].selectOption(kind);
    await fields[1].fill(instrument);
    await fields[2].fill(String(offset));
    await button(page, '정보 저장').click();
    await check(button(page, '정보 저장')).toBeEnabled();
  }
  for (const [i, expected] of [kind, instrument, String(offset)].entries())
    await check(fields[i]).toHaveValue(expected);
}
async function localVersions(page, legacy = false) {
  return page.evaluate(async (makeLegacy) => {
    const db = await new Promise((resolve, reject) => {
      const r = globalThis.indexedDB.open('feelmyrythm');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      const stores = ['practiceVersions', 'practiceVersionSummaries'];
      const tx = db.transaction(stores, makeLegacy ? 'readwrite' : 'readonly');
      const tables = [];
      for (const key of stores) {
        const store = tx.objectStore(key);
        const request = store.getAll();
        request.onsuccess = () => {
          tables.push(
            request.result.map(
              ({
                id,
                name,
                kind,
                instrument,
                measureMap,
                startMeasure,
                practiceLoop,
                selectedPartIds,
                withBeatClicks,
                withCountIn,
              }) => ({
                id,
                name,
                kind,
                instrument,
                offset: measureMap?.measureNumberOffset,
                startMeasure,
                practiceLoop,
                selectedPartIds,
                withBeatClicks,
                withCountIn,
              }),
            ),
          );
          if (makeLegacy) {
            const row = { ...request.result[0], id: 'legacy-case', name: '기록 없는 사본' };
            delete row.kind;
            delete row.instrument;
            store.add(row);
          }
        };
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
      return tables;
    } finally {
      db.close();
    }
  }, legacy);
}
function savedRange(row) {
  assert.equal(row.startMeasure, 2);
  assert.deepEqual(row.practiceLoop, loop);
  assert.deepEqual(row.selectedPartIds, ['B']);
  assert.equal(row.withCountIn, false);
  assert.equal(row.withBeatClicks, false);
}
async function checkLocal(page, base) {
  stage = 'personal upload';
  const url = await upload(page, base + 'scores');
  stage = 'personal metadata';
  await metadata(page, 'full', 'Viola', 0, true);
  await unfold(page, /반주 파일 연결/);
  await label(page, '연결할 반주 파일').setInputFiles({
    name: 'duet.musicxml',
    mimeType: mime,
    buffer: Buffer.from(xml),
  });
  await check(text(page, '반주 파트 · 클릭만')).toBeVisible();
  await compareRange(page, false);
  stage = 'personal original version';
  const [versions] = await localVersions(page);
  assert.equal(versions.length, 1);
  savedRange(versions[0]);
  await page.goto(url);
  await metadata(page, 'part', 'Oboe', 1, true);
  await page.reload();
  await metadata(page, 'part', 'Oboe', 1, false);
  const library = await unfold(page, '내 연습 라이브러리');
  stage = 'copy old version';
  await button(page, local + ' 버전 열기').click();
  await check(button(page, '원래 악보 설정으로')).toBeVisible();
  await metadata(page, 'full', 'Viola', 0, false);
  await label(page, '연습 버전 이름').fill(copy);
  await button(page, '현재 설정을 버전으로 저장').click();
  await check(button(page, copy + ' 버전 열기')).toBeVisible();
  const [saved, summaries] = await localVersions(page, true);
  const cloned = saved.find((v) => v.name === copy);
  savedRange(cloned);
  assert.equal(cloned.kind, 'full');
  assert.equal(cloned.instrument, 'Viola');
  assert.equal(cloned.offset, 0);
  assert.equal(summaries.find((v) => v.name === copy).instrument, 'Viola');
  const search = library.getByRole('searchbox', { name: '연습 버전 검색' });
  await search.fill('Oboe');
  await check(button(page, copy + ' 버전 열기')).toHaveCount(0);
  await search.fill('Viola');
  await button(page, copy + ' 버전 열기').click();
  await check(label(page, '현재 마디')).toHaveValue('2');
  await metadata(page, 'full', 'Viola', 0, false);
  stage = 'play saved copy';
  await playLoop(page, true);
  stage = 'legacy explicit consent';
  await page.goto(url);
  await unfold(page, '내 연습 라이브러리');
  await button(page, '기록 없는 사본 버전 열기').click();
  const consent = page.getByRole('checkbox', { name: /현재 원본에서 가져오기/ });
  await check(consent).toBeVisible();
  await label(page, '연습 버전 이름').fill('이전 자료 보완');
  const save = button(page, '현재 설정을 버전으로 저장');
  await check(save).toBeDisabled();
  await consent.check();
  await save.click();
  await check(button(page, '이전 자료 보완 버전 열기')).toBeVisible();
  const [all] = await localVersions(page);
  const restored = all.find((row) => row.name === '이전 자료 보완');
  assert.equal(restored.instrument, 'Oboe');
  assert.equal(restored.kind, 'part');
  assert.equal(restored.offset, 0);
  savedRange(restored);
  await button(page, '원래 악보 설정으로').click();
  await metadata(page, 'part', 'Oboe', 1, false);
  console.log('Personal version, search and explicit legacy fallback passed');
}

async function checkGroup(leader, member, base, song, api) {
  stage = 'group upload';
  const route = base + 'repertoire/' + song + '/scores';
  const url = await upload(leader, route);
  const [record] = await api('repertoire/' + song + '/scores');
  assert(url.startsWith(route + '/' + record.id));
  const endpoint = 'scores/' + record.id;
  const versions = endpoint + '/practice-versions';
  stage = 'independent older version';
  const original = await api(versions, {
    method: 'POST',
    json: {
      name: other,
      tempoMapRevision: 1,
      expectedMeasureMapId: null,
      expectedMeasureMapRevision: 0,
      startMeasure: 1,
      withCountIn: false,
      selectedPartIds: [],
      approvedJobId: null,
    },
  });
  await member.goto(route + '/' + record.id + '?sharedPractice=' + original.id);
  await check(text(member, '그룹 연습 버전 · ' + other)).toBeVisible();
  stage = 'publish synthetic file';
  const approved = await api(endpoint + '/accompaniment/file?filename=duet.musicxml', {
    method: 'PUT',
    body: xml,
    mime,
  });
  assert(approved.approvedJobId);
  await leader.reload();
  await unfold(leader, '그룹 반주');
  await compareRange(leader, true);
  await check(text(member, '그룹 연습 버전 · ' + other)).toBeVisible();
  const rows = await api(versions);
  assert.equal(rows.length, 2);
  const saved = rows.find((v) => v.name === group);
  const read = () => api(versions + '/' + saved.id);
  const version = await read();
  savedRange(version);
  assert.equal(version.accompaniment.musicXml, xml);
  stage = 'fresh shared version';
  await member.reload();
  const reenter = async (name) => {
    await unfold(member, '그룹 연습 버전');
    await button(member, name).click();
    await check(text(member, '그룹 연습 버전 · ' + name)).toBeVisible();
  };
  await reenter(group);
  await unfold(member, /반주 파트 · 1개 선택/);
  await check(member.getByRole('checkbox', { name: 'Cello', exact: true })).toBeChecked();
  await playLoop(member, true);
  await member.getByRole('checkbox', { name: 'Viola', exact: true }).check();
  await check(text(member, '반주 파트 · 2개 선택')).toBeVisible();
  await button(member, '현재 프로젝트 악보 설정으로').click();
  await check(text(member, '그룹 연습 버전 · ' + group)).toHaveCount(0);
  stage = 'remove approval in independent browser profile';
  await unfold(leader, '그룹 반주');
  leader.once('dialog', (dialog) => void dialog.accept());
  await button(leader, '공유 반주 해제').click();
  await check.poll(async () => (await read()).accompaniment === null).toBe(true);
  const checkWithdrawn = async () => {
    await check(member.getByText(/이 버전은 클릭만 재생합니다/)).toBeVisible();
    await check(member.getByText(/반주 파트 · \d+개 선택/)).toHaveCount(0);
    await check(label(member, '반주 중 메트로놈 클릭')).toHaveCount(0);
    await playLoop(member, false);
  };
  stage = 'same tab after withdrawal';
  await reenter(group);
  await checkWithdrawn();
  stage = 'reload after withdrawal';
  await member.reload();
  await checkWithdrawn();
  stage = 'switch away and back after withdrawal';
  await reenter(other);
  await reenter(group);
  await checkWithdrawn();
  assert.equal(await api(endpoint + '/accompaniment'), null);
  assert.equal((await api(versions)).length, 2);
  console.log('Independent group save, withdrawal and repeated entry passed');
}

const cwd = resolve('apps/server');
const interpreter = resolve(
  cwd,
  '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
);
const server = spawn(interpreter, ['-m', 'tests.browser_audio', 'score'], {
  cwd,
  stdio: ['pipe', 'pipe', 'inherit'],
  env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('FMR_'))),
    FMR_BROWSER_TEST_PIPE: '1',
    PYTHONUNBUFFERED: '1',
    PYTHONDONTWRITEBYTECODE: '1',
  },
});
const lines = createInterface({ input: server.stdout });
const exited = once(server, 'exit');
let browser;
try {
  const line = await lines[Symbol.asyncIterator]().next();
  assert(!line.done);
  const { port, song, accounts } = JSON.parse(line.value);
  assert(Number.isInteger(port) && port > 0 && port < 65536);
  const origin = 'http://127.0.0.1:' + port;
  const base = origin + '/feelmyrythm/';
  const api = async (path, { method = 'GET', json, body, mime } = {}) => {
    const res = await globalThis.fetch(base + 'api/' + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(deadline),
      headers: {
        Authorization: 'Bearer ' + accounts[0].accessToken,
        ...(json || body ? { 'Content-Type': mime ?? 'application/json' } : {}),
      },
      body: json ? JSON.stringify(json) : body,
    });
    if (!res.ok) throw new Error('Status ' + res.status);
    return res.status === 204 ? null : res.json();
  };
  browser = await type.launch({ headless: true });
  async function open(account) {
    const context = await browser.newContext({
      serviceWorkers: 'block',
      viewport: { width: 1280, height: 940 },
    });
    context.setDefaultTimeout(deadline);
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    if (account)
      await context.addInitScript(
        ({ user, ...tokens }) =>
          globalThis.localStorage.setItem('fmr.auth.session.v1', JSON.stringify({ user, tokens })),
        account,
      );
    await context.addInitScript(observeAudio);
    return context.newPage();
  }
  const personal = await open();
  await checkLocal(personal, base);
  await personal.context().close();
  await checkGroup(await open(accounts[0]), await open(accounts[1]), base, song, api);
} catch (error) {
  // Browser errors can contain signed URLs and headers. Keep only script locations.
  const frames = error.stack?.match(/music-library\.mjs:\d+/g);
  const status = error.message?.match(/^Status \d{3}$/)?.[0];
  console.error(engine, 'failed at', stage, error.name, frames, status ?? '');
  process.exitCode = 1;
} finally {
  lines.close();
  await browser?.close();
  if (server.exitCode === null && server.signalCode === null) server.kill();
  await exited;
}
