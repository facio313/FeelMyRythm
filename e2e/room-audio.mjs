// Isolated dev/local Web Audio measurements. No production endpoints, recordings or browser traces.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rename, writeFile } from 'node:fs/promises';
import { loadavg, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from '@playwright/test';

const mode = process.argv[2];
if (
  !['stop', 'baseline', 'stall'].includes(mode) ||
  process.env.PORTFOLIO_BRANCH !== 'dev' ||
  process.env.PORTFOLIO_AUTH_MODE !== 'local'
) {
  throw new Error('Use dev/local with stop, baseline or stall.');
}
const python = resolve(
  'apps/server/.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
);
const folder = await mkdtemp(join(tmpdir(), 'fmr-room-audio-'));
const browsers = [];
const pages = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FMR_')));
const service = spawn(python, ['-m', 'tests.browser_audio', mode], {
  cwd: resolve('apps/server'),
  stdio: ['pipe', 'pipe', 'inherit'],
  env: { ...env, FMR_BROWSER_TEST_PIPE: '1', PYTHONUNBUFFERED: '1' },
});
const exited = once(service, 'exit');
const lines = createInterface({ input: service.stdout });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const capture = () =>
  Promise.all(
    pages.map(async (page) => {
      // Avoid an extra protocol object for every field of every historical clock sample.
      const encoded = await page.evaluate(() =>
        JSON.stringify({
          ...globalThis.garakClickProbe.export(),
          marks: globalThis.stopTrace,
          clock: globalThis.clockTrace,
        }),
      );
      return JSON.parse(encoded);
    }),
  );
const persist = async (name, data) => {
  const target = join(folder, name + '.json');
  await writeFile(target + '.tmp', JSON.stringify(data), { mode: 0o600 });
  await rename(target + '.tmp', target);
};
let stage = 'launch';

function traceClocks() {
  const trace = (globalThis.clockTrace = { adjustments: [], pongs: [] });
  globalThis.addEventListener('fmr:test-clock', ({ detail }) => {
    if (trace.adjustments.length < 12_000) {
      trace.adjustments.push({ ...detail, observedMs: globalThis.performance.now() });
    }
  });
  globalThis.addEventListener('fmr:test-pong', ({ detail }) => {
    if (trace.pongs.length < 1_000) trace.pongs.push(detail);
  });
}

function traceStop() {
  const marks = (globalThis.stopTrace = []);
  const probe = () => globalThis.garakClickProbe;
  const mark = (type, version) =>
    marks.push({
      ms: globalThis.performance.timeOrigin + globalThis.performance.now(),
      time: probe()?.currentTime(),
      type,
      version,
      count: probe()?.status().clickCount,
    });
  const NativeWS = globalThis.WebSocket;
  globalThis.WebSocket = class extends NativeWS {
    constructor(...args) {
      super(...args);
      this.addEventListener('message', (e) => {
        const message = JSON.parse(e.data);
        if (
          message.type === 'TRANSPORT' &&
          message.payload.status === 'stopped' &&
          message.payload.version !== this.lastStop
        ) {
          this.lastStop = message.payload.version;
          mark('stop', this.lastStop);
        }
      });
    }
    send(data) {
      const message = JSON.parse(data);
      if (message.type === 'CMD_STOP') mark('command', message.payload.expectedVersion);
      const version = message.payload?.stoppedVersion;
      if (message.type === 'REPORT_RTT' && version != null && version !== this.lastReceipt) {
        this.lastReceipt = version;
        mark('receipt', version);
      }
      return super.send(data);
    }
  };
  const prototype = globalThis.AudioBufferSourceNode.prototype;
  const halt = prototype.stop;
  prototype.stop = function (...args) {
    if (probe()?.owns(this.context)) mark('halt');
    return halt.apply(this, args);
  };
}

async function prepare() {
  const raw = await lines[Symbol.asyncIterator]().next();
  if (raw.done) throw new Error('Fixture closed.');
  const { port, accounts, song } = JSON.parse(raw.value);
  assert(Number.isInteger(port) && port >= 1 && port <= 65535);
  const origin = 'http://127.0.0.1:' + port;
  const base = origin + '/feelmyrythm/';
  stage = 'room creation';
  const response = await globalThis.fetch(base + 'api/rooms', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + accounts[0].accessToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ repertoireId: song }),
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  assert.equal(response.status, 201);
  const { roomId } = await response.json();
  for (const { user, ...tokens } of accounts) {
    stage = 'participant ' + (pages.length + 1);
    const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
    browsers.push(browser);
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      serviceWorkers: 'block',
    });
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    const page = await context.newPage();
    const participant = pages.length;
    page.on('crash', () => console.error('Renderer crashed for participant', participant));
    pages.push(page);
    await page.addInitScript(
      ({ tokens, user }) =>
        globalThis.localStorage.setItem('fmr.auth.session.v1', JSON.stringify({ tokens, user })),
      { tokens, user },
    );
    await page.addInitScript({ path: 'scripts/audio_quality/browser-click-probe.js' });
    if (mode === 'stop') await page.addInitScript(traceStop);
    else await page.addInitScript(traceClocks);
    await page.goto(base + 'session/' + roomId, { waitUntil: 'domcontentloaded' });
    await button(page, '준비 완료').click();
    await button(page, '준비 취소').waitFor();
    await page.waitForFunction(() => globalThis.garakClickProbe.status().state === 'ready');
  }
}

async function start() {
  const before = await Promise.all(
    pages.map((p) => p.evaluate(() => globalThis.garakClickProbe.status().clickCount)),
  );
  await button(pages[0], '3초 뒤 시작').click();
  await Promise.all(
    pages.map((p, i) =>
      p.waitForFunction((n) => globalThis.garakClickProbe.status().clickCount >= n, before[i] + 4),
    ),
  );
}

async function stopStudy() {
  const results = [];
  for (const pause of [0, 110, 260, 365, 405, 465, 485, 505, 630]) {
    stage = 'stop at ' + pause + ' ms';
    await start();
    await wait(pause);
    await button(pages[0], '정지').click();
    await pages[0]
      .getByText(/정지 신호 수신 확인 3\/3/)
      .first()
      .waitFor();
    await wait(1250);
    const snapshots = await capture();
    const request = snapshots[0].marks.findLast((mark) => mark.type === 'command');
    assert(request);
    for (const [i, s] of snapshots.entries()) {
      await persist('part-' + i + '-' + pause, s);
      const received = s.marks.findLast((m) => m.type === 'stop');
      assert(received && received.ms >= request.ms && Number.isFinite(received.time));
      const ack = s.marks.find(
        (m) => m.type === 'receipt' && m.version === received.version && m.ms >= received.ms,
      );
      const firstCancel = s.marks.find((m) => m.type === 'halt' && m.ms >= received.ms);
      assert(ack && firstCancel && !s.truncated && !s.errors.length);
      results.push({
        pause,
        participant: i,
        version: received.version,
        arrivalMs: received.ms - request.ms,
        cancellationMs: firstCancel.ms - received.ms,
        acknowledgementMs: ack.ms - received.ms,
        lastOnsetMs: (s.clicks.at(-1).frame / s.sampleRate - received.time) * 1000,
        laterObservations: s.clickCount - received.count,
      });
    }
    await persist('results', results);
    console.log('Stop phases recorded', results.length / 3);
  }
  const after = results.filter((r) => r.lastOnsetMs > 0).length;
  console.log('Onsets later than the audio clock at stop receipt', after, 'of', results.length);
  if (after) process.exitCode = 1;
}

async function longStudy() {
  stage = '30-minute run';
  await start();
  const loads = [];
  let measured = false;
  const begin = globalThis.performance.now();
  for (let t = 0; ; t++) {
    if (mode === 'stall' && [0, 15, 60, 135].includes(t)) {
      await pages[1].evaluate(() => {
        const clock = globalThis.performance;
        const end = clock.now() + 1260;
        while (clock.now() < end) {
          /* Deliberate foreground stall on the member only. */
        }
      });
    }
    const elapsed = globalThis.performance.now() - begin;
    loads.push({ elapsed, load: loadavg() });
    if (t % 5 === 0 || elapsed >= 1800000) {
      stage = 'capture at ' + Math.round(elapsed / 1000) + ' seconds';
      const pair = await capture();
      for (const s of pair) {
        assert.equal(s.state, 'ready');
        assert(!s.truncated && !s.errors.length);
      }
      stage = 'save at ' + Math.round(elapsed / 1000) + ' seconds';
      try {
        for (const [i, s] of pair.entries()) await persist('part-' + i, s);
        await persist('load', loads);
      } catch (error) {
        // A full temporary volume must not stop a live run. Final output is mandatory.
        if (error.code !== 'ENOSPC' || elapsed >= 1800000) throw error;
        console.warn('Temporary volume full. Export deferred until next sample.');
      }
      // Wall time can advance while the audio graph is stalled.
      measured = pair.every(
        (s) => (s.clicks.at(-1).frame - s.clicks[0].frame) / s.sampleRate >= 1800,
      );
      assert(
        pair.every((s) => s.clock.pongs.length > 0),
        'Build with --mode e2e first',
      );
      if (elapsed > 30_000) assert(pair.every((s) => s.clock.adjustments.length > 0));
      console.log(
        'Elapsed seconds',
        Math.round(elapsed / 1000),
        'clicks',
        pair.map((s) => s.clickCount),
      );
    }
    if (elapsed >= 1800000 && measured) break;
    assert(elapsed < 2_100_000, 'Audio rendering did not cover 30 minutes');
    await wait(10000);
  }
  stage = 'stop and confirm';
  await button(pages[0], '정지').click();
  await pages[0]
    .getByText(/정지 신호 수신 확인 2\/2/)
    .first()
    .waitFor();
  const compare = spawn(
    python,
    [
      'scripts/audio_quality/browser_pair.py',
      '--phase-changes',
      join(folder, 'part-0.json'),
      join(folder, 'part-1.json'),
    ],
    { stdio: 'inherit' },
  );
  const [code] = await once(compare, 'exit');
  assert.equal(code, 0);
  console.log('Capture finished. Review the reported differences before judging timing.');
}

try {
  console.log('Temporary audio timing reports', folder);
  await prepare();
  if (mode === 'stop') await stopStudy();
  else await longStudy();
} catch (error) {
  const reason =
    typeof error.code === 'string' && /^[A-Z_]+$/.test(error.code) ? error.code : error.name;
  console.error(
    'Audio measurement failed at',
    stage,
    reason,
    'server exit',
    service.exitCode,
    'pages closed',
    pages.map((p) => p.isClosed()),
  );
  process.exitCode = 1;
} finally {
  lines.close();
  await Promise.allSettled(browsers.map((b) => b.close()));
  if (service.exitCode === null && service.signalCode === null) service.kill();
  await exited;
}
