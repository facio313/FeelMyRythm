import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';

const root = '/feelmyrythm';
const roomId = 'a0000000-0000-4000-8000-000000000001';
const repertoireId = 'b0000000-0000-4000-8000-000000000001';
const createdAt = '2026-09-01T00:00:00Z';
const tempoMapRevision = 3;
const room = {
  roomId,
  repertoireId,
  leaderId: 'leader',
  tempoMapRevision,
  expiresAt: '2099-01-01T00:00:00Z',
};
const data = {
  id: 'c0000000-0000-4000-8000-000000000001',
  repertoireItemId: repertoireId,
  revision: tempoMapRevision,
  totalMeasures: 6,
  sections: [
    {
      id: 'sec',
      startMeasure: 1,
      endMeasure: 6,
      timeSignature: { num: 2, denom: 4 },
      bpm: 120,
      beatUnit: 'quarter',
      accentPattern: [2, 1],
    },
  ],
  jumps: [{ type: 'repeat', startMeasure: 1, endMeasure: 6, times: 2 }],
  countIn: { measures: 1, useSectionMeter: true },
};

type Role = 'leader' | 'member';
const players = ['leader', 'member'] as const;
const parts = {
  leader: { instrument: 'Piano', turn: 3 },
  member: { instrument: 'Viola', turn: 4 },
};
function regions(turn: number) {
  return Array.from({ length: 6 }, (_, i) => ({
    measureNumber: i + 1,
    page: i + 1 >= turn ? 3 : 1,
    rect: { x: 0.15, y: 0.155 + (i + 1 >= turn ? i + 1 - turn : i) * 0.2, w: 0.7, h: 0.09 },
  }));
}

// Different ink on the two played pages lets us verify the actual bitmap, not only its label.
// Page two is an unplayed insert, so both the jump out and the repeat are non-adjacent.
function study() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>',
  ];
  for (const ink of ['0.1 0.7 0.1', '0.1 0.1 0.7', '0.7 0.1 0.1']) {
    const commands: string[] = [];
    for (let y = 288; y < 1440; y += 288) {
      for (let j = -2; j <= 2; j++) commands.push(`144 ${y + j * 12} m 816 ${y + j * 12} l S`);
      commands.push(`${ink} rg 392 ${y - 8} 22 16 re f 412 ${y} 2 54 re f`);
    }
    const stream = commands.join('\n') + '\n';
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 1440] /Resources << >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
    );
  }
  let output = '%PDF-1.4\n';
  let xref = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  objects.forEach((object, n) => {
    xref += String(output.length).padStart(10, '0') + ' 00000 n \n';
    output += n + 1 + ' 0 obj\n' + object + '\nendobj\n';
  });
  return Buffer.from(
    output +
      xref +
      'trailer\n<< /Size ' +
      (objects.length + 1) +
      ' /Root 1 0 R >>\nstartxref\n' +
      output.length +
      '\n%%EOF\n',
  );
}
interface Reading {
  time: number;
  measure: number;
  page: number;
  print: number;
  guide: boolean;
  visible: boolean;
  ready: boolean;
  pixels: number;
  width: number;
  hint: string;
}
interface Sample {
  clicks: number[];
  frames: Reading[];
}
declare global {
  interface Window {
    partFollow: Sample;
  }
}
function capture() {
  let clock: BaseAudioContext | undefined;
  const sample: Sample = { clicks: [], frames: [] };
  window.partFollow = sample;
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Capture actual click scheduling on the same audio clock as playback.
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
    start.apply(this, args);
    if (args[0] !== undefined && args[0] > 0) {
      clock = this.context;
      sample.clicks.push(args[0]);
    }
  };
  function inspect() {
    const time = clock?.currentTime;
    const page = document.querySelector<HTMLCanvasElement>('.score-canvas');
    const bar = document.querySelector<SVGRectElement>('.score-overlay .measure-region--current');
    if (time !== undefined && page?.width && bar) {
      const measure = Number(bar.dataset.scoreMeasure);
      const x = 0.42;
      const y = bar.y.baseVal.value + bar.height.baseVal.value / 2;
      const number = Number(page.getAttribute('aria-label')?.match(/\d+/)?.[0]);
      const ready = !page.hasAttribute('data-render-pending');
      const previous = sample.frames.at(-1);
      // A readback can stall the renderer on high-DPI canvases. Inspect all
      // pending frames and each new bar, but reuse an unchanged finished raster.
      let print = previous?.print ?? 0;
      if (
        !ready ||
        !previous?.ready ||
        previous.measure !== measure ||
        previous.page !== number ||
        print !== number ||
        previous.pixels !== page.width * page.height
      ) {
        const pixel = page
          .getContext('2d')!
          .getImageData(Math.floor(page.width * x), Math.floor(page.height * y), 1, 1).data;
        print = pixel[1]! > pixel[0]! + 45 ? 1 : pixel[0]! > pixel[1]! + 45 ? 3 : 0;
      }
      const rect = page.getBoundingClientRect();
      const surface = document
        .elementFromPoint(rect.left + x * rect.width, rect.top + y * rect.height)
        ?.closest('.score-page-surface');
      sample.frames.push({
        time: clock!.currentTime,
        measure,
        hint: document.querySelector('.score-page-turn')?.textContent ?? '',
        page: number,
        print,
        ready,
        guide:
          !!document.querySelector('.score-beat-guide') &&
          getComputedStyle(bar).stroke !== 'none' &&
          getComputedStyle(bar).visibility === 'visible',
        visible: !!surface && surface.contains(page),
        pixels: page.width * page.height,
        width: innerWidth,
      });
    }
    requestAnimationFrame(inspect);
  }
  requestAnimationFrame(inspect);
}

function ensemble() {
  const ready = { leader: false, member: false };
  const sockets = new Map<Role, WebSocketRoute>();
  let startAt = 0;
  function send(ws: WebSocketRoute, type: string, payload: unknown, requestId?: string) {
    ws.send(JSON.stringify({ type, payload, requestId }));
  }
  function roster() {
    for (const ws of sockets.values())
      send(ws, 'ROOM_ROSTER', {
        members: players.map((role) => ({
          userId: role,
          displayName: role,
          role,
          ready: ready[role],
          rttMs: 4,
          calibrated: true,
          bluetooth: false,
        })),
      });
  }
  function transport(ws: WebSocketRoute, requestId?: string) {
    send(
      ws,
      'TRANSPORT',
      {
        roomId,
        repertoireId,
        tempoMapRevision,
        status: startAt ? 'playing' : 'idle',
        version: startAt ? 1 : 0,
        anchor: { measure: 1, pass: 1 },
        countIn: false,
        ...(startAt ? { serverStartTimeNs: startAt * 1e6 } : {}),
      },
      requestId,
    );
  }
  return async (page: Page, role: Role, late = false) => {
    const pdf = study();
    const scores = players.map((p) => ({
      id: 'part-' + p,
      repertoireId,
      kind: 'part',
      instrument: parts[p].instrument,
      filename: parts[p].instrument + '.pdf',
      contentType: 'application/pdf',
      uploadStatus: 'ready',
      sizeBytes: pdf.length,
      createdAt,
      updatedAt: createdAt,
    }));
    await page.addInitScript(
      (state) => localStorage.setItem('fmr.auth.session.v1', JSON.stringify(state)),
      {
        tokens: {
          accessToken: 'local-' + role,
          refreshToken: 'local-refresh',
          tokenType: 'bearer',
        },
        user: {
          id: role,
          email: role + '@example.test',
          displayName: role,
          emailVerifiedAt: createdAt,
          hasPassword: true,
        },
      },
    );
    await page.addInitScript(capture);
    await page.route('**/feelmyrythm/api/**', async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.slice(root.length + 4);
      const score = scores.find((s) => path.startsWith('/scores/' + s.id));
      const reply = (json: unknown) => route.fulfill({ json });
      if (path === '/rooms/' + roomId) return reply(room);
      if (path.endsWith('/access')) return reply({ role });
      if (path.endsWith('/tempomap/revisions/3') || path.endsWith('/tempomap'))
        return reply({
          id: data.id,
          revision: 3,
          repertoireId,
          data,
          createdById: 'leader',
          createdAt,
        });
      if (path.endsWith('/scores')) return reply(scores);
      if (score && path.endsWith('/settings'))
        return reply({
          score,
          measureMap: {
            id: 'map-' + score.id,
            scoreId: score.id,
            revision: 1,
            measureNumberOffset: 0,
            regions: regions(score.id === 'part-leader' ? 3 : 4),
            updatedAt: createdAt,
          },
          omrEnabled: false,
        });
      if (score && path.endsWith('/download'))
        return reply({ url: url.origin + '/part.pdf', expiresAt: room.expiresAt });
      if (score && path.endsWith('/accompaniment/status'))
        return reply({ draftJobId: null, approvedJobId: null });
      if (score && path.endsWith('/latest'))
        return route.fulfill({ status: 200, contentType: 'application/json', body: 'null' });
      if (score) return reply(score);
      return reply([]);
    });
    await page.route('**/part.pdf', (route) =>
      route.fulfill({ contentType: 'application/pdf', body: pdf }),
    );
    await page.routeWebSocket('**/ws/**', (ws) => {
      ws.onMessage((raw) => {
        const m = JSON.parse(String(raw)) as {
          type: string;
          requestId?: string;
          payload: { ready?: boolean; t0?: number };
        };
        if (m.type === 'JOIN_ANNOTATIONS') {
          send(ws, 'ANNOTATION_JOINED', { repertoireId, userId: role });
          send(ws, 'ANNOTATION_SNAPSHOT', { repertoireId, annotations: [] });
        } else if (m.type === 'JOIN_ROOM') {
          sockets.set(role, ws);
          send(ws, 'JOINED', { userId: role, role });
          roster();
          transport(ws);
        } else if (m.type === 'PING')
          send(ws, 'PONG', { t0: m.payload.t0, serverReceiveTimeNs: Date.now() * 1e6 });
        else if (m.type === 'READY') {
          ready[role] = !!m.payload.ready;
          roster();
          // Deliver the existing run after audio has been unlocked. Time spent
          // scrolling to the ready button must not choose the simulated join bar.
          if (late && ready[role] && !startAt) {
            startAt = Date.now() - 2250;
            transport(ws);
          }
        } else if (m.type === 'CMD_START') {
          startAt = Date.now() + 3000;
          for (const peer of sockets.values())
            transport(peer, ws === peer ? m.requestId : undefined);
        }
      });
    });
    await page.goto(root + '/session/' + roomId);
    await page.getByRole('button', { name: '악보 보기' }).click();
    const selectedPart = page.getByRole('tab', { name: new RegExp(parts[role].instrument) });
    await selectedPart.click();
    await expect(selectedPart).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.score-canvas:not([data-render-pending])')).toBeVisible();
    if (role === 'member') {
      await page.getByRole('button', { name: /^준비( 완료)?$/ }).click();
      await expect(page.getByRole('button', { name: '준비 취소' })).toBeVisible();
    }
    return {
      async reconnect() {
        const current = sockets.get(role);
        if (!current) throw new Error('The room socket has not joined.');
        await current.close({ code: 1012, reason: 'Server restart' });
        await expect.poll(() => sockets.get(role) !== current).toBe(true);
      },
    };
  };
}
function events(sample: Sample, role: Role) {
  return sample.clicks
    .filter((_, i) => i % 2 === 0)
    .map((time, index) => {
      const measure = (index % 6) + 1;
      const page = measure >= parts[role].turn ? 3 : 1;
      const beat = sample.frames.filter((f) => f.time >= time && f.time < time + 0.5);
      const matches = (f: Reading) =>
        f.measure === measure && f.page === page && f.print === page && f.visible && f.guide;
      const frame = beat.find(matches);
      const fullyDrawn = beat.find((f) => matches(f) && f.ready);
      const next = ((index + 1) % 6) + 1;
      const turn = index < 11 && (next === parts[role].turn || next === 1);
      const hint = '현재 ' + page + '쪽 · 다음 ' + next + '마디는 ' + (next === 1 ? 1 : 3) + '쪽';
      return {
        measure,
        page,
        width: frame?.width,
        fullPixels: fullyDrawn?.pixels,
        lagMs: frame ? Math.round((frame.time - time) * 1000) : null,
        observations: beat.length,
        missingInk: beat.some(
          (f) => !f.print || (f.page === page && f.measure === measure && f.print !== page),
        ),
        hintShown:
          !turn ||
          sample.frames.some((f) => f.time >= time && f.time < time + 1 && f.hint === hint),
      };
    });
}

test('session scores follow different parts through jumps, rotation and a repeat', async ({
  browser,
  baseURL,
}, info) => {
  test.setTimeout(90000);
  if (!baseURL) throw new Error('The session score test needs the configured application URL.');
  const leader = await browser.newPage({
    baseURL,
    viewport: { width: 960, height: 1024 },
    deviceScaleFactor: 2,
    serviceWorkers: 'block',
  });
  const member = await browser.newPage({
    baseURL,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    serviceWorkers: 'block',
  });
  try {
    const open = ensemble();
    await open(leader, 'leader');
    await open(member, 'member');
    for (let i = 0; i < 3; i++) await leader.getByRole('button', { name: '악보 확대' }).click();
    await expect(leader.locator('.score-canvas:not([data-render-pending])')).toBeVisible();
    await leader.getByRole('button', { name: /^(?:3초 뒤 )?시작$/ }).click();
    await expect
      .poll(() => member.evaluate(() => window.partFollow.clicks.length))
      .toBeGreaterThanOrEqual(8);
    await member.setViewportSize({ width: 844, height: 390 });
    for (const [role, page] of [
      ['leader', leader],
      ['member', member],
    ] as const) {
      await page.waitForFunction(
        () => {
          const sample = window.partFollow;
          return (
            sample.clicks.length === 24 && (sample.frames.at(-1)?.time ?? 0) > sample.clicks[23]!
          );
        },
        undefined,
        { timeout: 25000 },
      );
      const sample = await page.evaluate(() => window.partFollow);
      const results = events(sample, role);
      await info.attach(role + '-downbeats.json', {
        body: JSON.stringify(results),
        contentType: 'application/json',
      });
      expect.soft(results).toHaveLength(12);
      expect
        .soft(results.filter((r) => r.missingInk || r.lagMs === null || !r.hintShown))
        .toEqual([]);
      if (role === 'member') {
        expect.soft(results.map((r) => r.width)).toEqual(expect.arrayContaining([390, 844]));
      } else {
        expect.soft(results.some((r) => (r.fullPixels ?? 0) > 4000000)).toBe(true);
      }
    }
  } finally {
    await member.close();
    await leader.close();
  }
});

test('keeps a chosen part and zoom across view changes and manual browsing across the same run', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 880 });
  const roomControl = await ensemble()(page, 'leader');
  const tab = page.getByRole('tab', { name: /Viola/ });
  const zoom = page.locator('.score-view-controls .fmr-tabular');
  const pageInput = page.getByRole('spinbutton', { name: '페이지 바로 이동' });
  const resume = page.getByRole('button', { name: '재생 위치로 돌아가기' });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  const enlarge = page.getByRole('button', { name: '악보 확대' });
  for (const expected of ['125%', '150%']) {
    await expect(enlarge).toBeEnabled();
    await enlarge.click();
    await expect(zoom).toHaveText(expected);
  }
  const reopenScore = async () => {
    await page.getByRole('button', { name: '박자 크게' }).click();
    await expect(zoom).not.toBeVisible();
    await page.getByRole('button', { name: '악보 보기' }).click();
    await expect(page.locator('.score-canvas:not([data-render-pending])')).toBeVisible();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(zoom).toHaveText('150%');
  };
  await reopenScore();
  await reopenScore();
  await page.getByRole('button', { name: '다음 페이지' }).click();
  await expect(pageInput).toHaveValue('2');
  await expect(resume).toBeVisible();
  await page.getByRole('button', { name: /^(?:3초 뒤 )?시작$/ }).click();
  await expect(pageInput).toHaveValue('1');
  await expect(resume).not.toBeVisible();
  await page.waitForFunction(() => window.partFollow.clicks.length > 0);
  await pageInput.fill('2');
  await pageInput.press('Enter');
  await expect(resume).toBeVisible();
  await reopenScore();
  await expect(pageInput).toHaveValue('2');
  await expect(resume).toBeVisible();
  const previousClicks = await page.evaluate(() => window.partFollow.clicks.length);
  await roomControl.reconnect();
  await expect(page.getByRole('button', { name: '정지' })).toBeEnabled();
  await page.waitForFunction((count) => window.partFollow.clicks.length > count, previousClicks);
  await expect(resume).toBeVisible();
  await expect(pageInput).toHaveValue('2');
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(zoom).toHaveText('150%');
  await resume.click();
  await expect(pageInput).not.toHaveValue('2');
});

test('session scores open on the matching page when audio joins mid-run', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await ensemble()(page, 'member', true);
  await page.waitForFunction(() => {
    const sample = window.partFollow;
    return sample.clicks.length >= 2 && (sample.frames.at(-1)?.time ?? 0) > sample.clicks[0]! + 0.5;
  });
  const first = await page.evaluate(() => {
    const { clicks, frames } = window.partFollow;
    return frames.find(
      (f) => f.time >= clicks[0]! && f.time < clicks[0]! + 0.5 && f.guide && f.visible,
    );
  });
  expect(first).toMatchObject({ page: 3, print: 3 });
  expect(first?.measure).toBeGreaterThanOrEqual(parts.member.turn);
});
