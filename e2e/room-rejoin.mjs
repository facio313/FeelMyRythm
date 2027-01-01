// Real dev/local REST, room sockets and Web Audio. Keep the temporary accounts inside the pipe.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from '@playwright/test';

if (process.env.PORTFOLIO_BRANCH !== 'dev' || process.env.PORTFOLIO_AUTH_MODE !== 'local')
  throw new Error('Run this rehearsal in dev/local.');

const python = resolve(
  'apps/server/.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
);
await access(python);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FMR_')));
const service = spawn(python, ['-m', 'tests.browser_audio', 'baseline'], {
  cwd: resolve('apps/server'),
  stdio: ['pipe', 'pipe', 'inherit'],
  env: { ...env, FMR_BROWSER_TEST_PIPE: '1', PYTHONUNBUFFERED: '1' },
});
const lines = createInterface({ input: service.stdout });
const exited = once(service, 'close');
const button = (page, name) => page.getByRole('button', { name, exact: true });
// Sample the frame directly. Locator backoff would spend up to half a second
// of the two-second bar before we tell the member's browser to reconnect.
const playing = (page, measure) =>
  page.waitForFunction((wanted) => {
    const el = globalThis.document.querySelector('.session-transport-state');
    return (
      el?.querySelector('strong')?.textContent === '연주 중' &&
      el
        .querySelector('span')
        ?.textContent?.trim()
        .startsWith(wanted + '마디')
    );
  }, measure);
const ready = (page, count) =>
  page.getByText('준비 ' + count + '/' + count + '명', { exact: true }).waitFor();
const read = (page) =>
  page.evaluate(() => ({
    ...globalThis.rehearsal,
    ...globalThis.garakClickProbe.export(),
  }));
let browser;
let stage = 'local fixture';

async function bounded(promise, ms = 16000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Observe decoded room state, the actual cancellation and the measure on screen.
// Do not retain JOIN_ROOM, credentials, participant details or raw socket messages.
function observeRoom() {
  const trace = (globalThis.rehearsal = { joins: 0, states: [], halts: [], frames: [] });
  const probe = () => globalThis.garakClickProbe;
  const WS = globalThis.WebSocket;
  globalThis.WebSocket = class extends WS {
    constructor(...args) {
      super(...args);
      this.addEventListener('message', ({ data }) => {
        const { type, payload } = JSON.parse(data);
        if (type === 'JOINED') trace.joins++;
        if (type !== 'TRANSPORT') return;
        trace.states.push({
          version: payload.version,
          status: payload.status,
          measure: payload.anchor?.measure,
          start: payload.serverStartTimeNs,
          late: payload.lateJoin?.strategy,
          elapsed: payload.lateJoin?.elapsedNs,
          time: probe().currentTime(),
          receivedAt: globalThis.performance.now(),
          schedules: probe().status().scheduleCount,
        });
      });
    }
  };
  const proto = globalThis.AudioBufferSourceNode.prototype;
  const halt = proto.stop;
  proto.stop = function (...args) {
    if (probe()?.owns(this.context)) trace.halts.push(probe().currentTime());
    return halt.apply(this, args);
  };
  function sample() {
    const el = globalThis.document.querySelector('.session-transport-state');
    if (el?.querySelector('strong')?.textContent === '연주 중') {
      trace.frames.push({
        measure: Number.parseInt(el.querySelector('span').textContent, 10),
        time: probe().currentTime(),
      });
    }
    globalThis.requestAnimationFrame(sample);
  }
  globalThis.requestAnimationFrame(sample);
}

// Hold only the untagged state sent after a real clock probe. Deliver it just after
// the user sends a command, then release the matching server acknowledgement separately.
async function reorderEchoes(page, origin) {
  let gate;
  const room = (url) =>
    url.origin === origin.replace('http:', 'ws:') &&
    url.pathname.startsWith('/feelmyrythm/ws/rooms/');
  await page.routeWebSocket(room, (client) => {
    const server = client.connectToServer();
    client.onMessage((data) => {
      const { type, requestId, payload } = JSON.parse(String(data));
      if (type === gate?.command && gate.echo) {
        gate.id = requestId;
        gate.expectedVersion = payload.expectedVersion;
        client.send(gate.echo);
      }
      server.send(data);
    });
    server.onMessage((data) => {
      const { type, payload, requestId } = JSON.parse(String(data));
      if (gate && !gate.echo) {
        if (type === 'PONG') gate.pong = true;
        if (gate.pong && type === 'TRANSPORT' && !requestId) {
          gate.echo = data;
          gate.probed.resolve(payload.version);
          return;
        }
      }
      if (gate?.id && requestId === gate.id && type === 'TRANSPORT') {
        gate.release = () => client.send(data);
        gate.ack.resolve(payload.version);
        return;
      }
      client.send(data);
    });
  });
  return async (name, command) => {
    gate = { command, probed: Promise.withResolvers(), ack: Promise.withResolvers() };
    try {
      const previous = await bounded(gate.probed.promise);
      const count = await page.evaluate(() => globalThis.rehearsal.states.length);
      const control = button(page, name);
      await control.click();
      const next = await bounded(gate.ack.promise, 3200);
      assert.equal(previous, gate.expectedVersion);
      assert.equal(next, previous + 1);
      await page.waitForFunction((n) => globalThis.rehearsal.states.length > n, count, {
        timeout: 1200,
      });
      await page.evaluate(
        () =>
          new Promise((done) =>
            globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(done)),
          ),
      );
      assert(await control.isDisabled(), 'Clock echo incorrectly acknowledged a command');
      assert(await page.getByText(/재생 명령을 서버에 반영하는 중/).isVisible());
      return next;
    } finally {
      gate.release?.();
      gate = undefined;
    }
  };
}

async function participant(origin, { user, ...tokens }) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    serviceWorkers: 'block',
  });
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await context.routeWebSocket(
    (url) => url.origin !== origin.replace('http:', 'ws:'),
    (socket) => socket.close(),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.addInitScript(
    (session) => globalThis.localStorage.setItem('fmr.auth.session.v1', JSON.stringify(session)),
    { tokens, user },
  );
  await page.addInitScript({ path: 'scripts/audio_quality/browser-click-probe.js' });
  await page.addInitScript(observeRoom);
  return page;
}

async function prepare(page) {
  await button(page, '준비 완료').click();
  await button(page, '준비 취소').waitFor();
  await page.waitForFunction(() => globalThis.garakClickProbe.status().state === 'ready');
}

async function selectStart(page, measure) {
  await button(page, '재생 설정').click();
  await page.getByRole('spinbutton', { name: '시작 마디' }).fill(String(measure));
  await page.getByRole('checkbox', { name: '예비박' }).uncheck();
  await button(page, '설정 완료').click();
}

function checkRun(data, state, measure) {
  const schedule = data.schedules[state.schedules];
  assert(schedule?.audioTimeSec > state.time);
  const clicks = data.clicks.filter((click) => click.frame / data.sampleRate > state.time);
  const onset = clicks[0]?.frame / data.sampleRate;
  console.log(
    'Measure',
    measure,
    'first rendered sample minus schedule (ms)',
    Math.round((onset - schedule.audioTimeSec) * 1000),
    'onset after state (ms)',
    Math.round((onset - state.time) * 1000),
  );
  // If the previous queue leaked a click before the new downbeat, this first
  // rendered sample would not correspond to the first newly scheduled buffer.
  if (!Number.isFinite(onset) || Math.abs(onset - schedule.audioTimeSec) >= 0.01) {
    console.log(
      'Previous and current buffer timings (ms)',
      data.schedules
        .slice(Math.max(0, state.schedules - 4), state.schedules + 3)
        .map((s) => Math.round((s.audioTimeSec - state.time) * 1000)),
      'observed',
      clicks.slice(0, 4).map((c) => Math.round((c.frame / data.sampleRate - state.time) * 1000)),
    );
    assert.fail('Unexpected audio before the downbeat');
  }
  assert.equal(
    data.frames.find((frame) => frame.time >= onset && frame.time < onset + 0.5)?.measure,
    measure,
  );
  return clicks;
}

async function exercise() {
  const raw = await bounded(lines[Symbol.asyncIterator]().next(), 30000);
  if (raw.done) throw new Error('Fixture closed');
  const { port, accounts, song } = JSON.parse(raw.value);
  assert(Number.isInteger(port) && port >= 1 && port <= 65535);
  const origin = 'http://127.0.0.1:' + port;
  const base = origin + '/feelmyrythm/';
  browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  const leader = await participant(origin, accounts[0]);
  const member = await participant(origin, accounts[1]);
  const commandWithEcho = await reorderEchoes(leader, origin);
  stage = 'room creation';
  await leader.goto(base + 'session', { waitUntil: 'domcontentloaded' });
  await leader.getByRole('combobox', { name: '레퍼토리' }).selectOption(song);
  const created = leader.waitForResponse(
    (response) => response.url() === base + 'api/rooms' && response.request().method() === 'POST',
  );
  await button(leader, '세션 열기').click();
  const response = await created;
  assert.equal(response.status(), 201);
  const room = await response.json();
  assert(room.repertoireId === song && room.tempoMapRevision === 1);
  const url = base + 'session/' + room.roomId;
  await leader.waitForURL(url);
  await member.goto(url, { waitUntil: 'domcontentloaded' });
  stage = 'two ready participants';
  await prepare(leader);
  await prepare(member);
  const both = (fn) => Promise.all([leader, member].map(fn));
  await both((p) => ready(p, 2));
  stage = 'start while a clock snapshot is in flight';
  await selectStart(leader, 1);
  const first = await commandWithEcho('3초 뒤 시작', 'CMD_START');
  await both((p) => playing(p, 1));
  await both((p) => p.waitForFunction(() => globalThis.garakClickProbe.status().clickCount >= 2));
  const before = await read(member);
  const initial = before.states.find((s) => s.version === first);
  assert.equal(initial.measure, 1);
  checkRun(before, initial, 1);

  stage = 'member offline and leader stop';
  await member.context().setOffline(true);
  await member.getByText('예약된 로컬 재생은 계속됩니다.').waitFor();
  await ready(leader, 1);
  await button(leader, '정지').click();
  await button(leader, '3초 뒤 시작').waitFor();
  stage = 'restart from measure 97 without the member';
  await selectStart(leader, 97);
  await button(leader, '3초 뒤 시작').click();
  await member.waitForFunction(
    (count) => globalThis.garakClickProbe.status().clickCount >= count + 2,
    before.clickCount,
  );
  assert.equal(await member.evaluate(() => globalThis.rehearsal.states.at(-1).version), first);
  await playing(leader, 97);
  stage = 'automatic reconnect and measure 98';
  await member.context().setOffline(false);
  await both((p) => ready(p, 2));
  await both((p) => playing(p, 98));
  await both((p) => playing(p, 99));
  const [left, right] = await both(read);
  assert.equal(right.joins, 2);
  const second = first + 2;
  const restart = left.states.find((s) => s.version === second);
  const rejoin = right.states.find((s) => s.version === second);
  assert.equal(restart.measure, 97);
  assert.equal(rejoin.measure, 97);
  assert(rejoin.start > initial.start && rejoin.start === restart.start);
  assert.equal(rejoin.late, 'next-measure-boundary');
  assert.equal(rejoin.status, 'playing');
  assert(rejoin.elapsed > 0 && rejoin.elapsed < 2e9);
  assert(
    right.halts.some(
      (time) => time >= rejoin.time && time < right.schedules[rejoin.schedules].audioTimeSec,
    ),
  );
  const leaderClicks = checkRun(left, restart, 97);
  const memberClicks = checkRun(right, rejoin, 98);
  assert(memberClicks.length >= 4 && leaderClicks.length >= 8);
  for (let i = 0; i < 4; i++) {
    const a = leaderClicks[i + 4].estimatedOutputEpochMs;
    const b = memberClicks[i].estimatedOutputEpochMs;
    assert(
      Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 250,
      'Rejoined on the wrong beat',
    );
  }
  console.log('Rejoined the second run at measure 98. Four beats aligned, two participants ready.');

  stage = 'stop while a clock snapshot is in flight';
  const last = await commandWithEcho('정지', 'CMD_STOP');
  assert.equal(last, second + 1);
  await both(async (page) => {
    await page
      .getByText(/정지 신호 수신 확인 2\/2/)
      .first()
      .waitFor();
    await page.locator('.session-transport-state').getByText('대기', { exact: true }).waitFor();
    await page.waitForFunction((version) => {
      const stopped = globalThis.rehearsal.states.find((s) => s.version === version);
      // AudioContext.currentTime freezes when the engine suspends after stop.
      return stopped && globalThis.performance.now() >= stopped.receivedAt + 1250;
    }, last);
    const data = await read(page);
    assert(!data.truncated && !data.errors.length && !data.missedClicks.length);
    const stop = data.states.find((s) => s.version === last);
    assert.equal(stop.status, 'stopped');
    assert(data.halts.some((time) => time >= stop.time));
    assert(
      data.clicks.at(-1).frame / data.sampleRate <= stop.time,
      'Heard another click after stop',
    );
  });
  console.log('Both participants acknowledged stop with no further rendered clicks.');
}

try {
  await exercise();
} catch (error) {
  const location = error.stack?.match(/room-rejoin\.mjs:\d+:\d+/)?.[0];
  console.error('Room rejoin failed at', stage, error.name, location);
  process.exitCode = 1;
} finally {
  lines.close();
  try {
    await browser?.close();
  } finally {
    if (service.exitCode === null && service.signalCode === null) service.kill();
    await exited;
  }
}
