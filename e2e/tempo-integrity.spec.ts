import { fileURLToPath } from 'node:url';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { assertValidTempoMap, expandTimeline, type TempoMap } from '../packages/core/src/index.js';
import {
  authState,
  installAuthSession,
  readCachedTempoMaps,
  repertoireId,
  timestamp,
} from './editorFixtures';

test.use({ hasTouch: true, viewport: { width: 1240, height: 960 } });

function source(measures = 64, bpm = 100): TempoMap {
  return {
    id: 'original',
    repertoireItemId: 'local',
    revision: 1,
    totalMeasures: measures,
    countIn: { measures: 1, useSectionMeter: true },
    jumps: [],
    sections: [
      {
        id: 'opening',
        label: 'A',
        startMeasure: 1,
        endMeasure: measures,
        timeSignature: { num: 4, denom: 4 },
        bpm,
        beatUnit: 'quarter',
      },
    ],
  };
}

function divided(): TempoMap {
  const map = source();
  const first = map.sections[0]!;
  map.sections = [
    { ...first, endMeasure: 25 },
    { ...first, id: 'second', label: 'B', startMeasure: 26, bpm: 130 },
  ];
  return map;
}

const bpm = (page: Page) => page.locator('.section-properties').getByLabel('BPM', { exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const total = (page: Page) => page.getByLabel('총 마디 수');

async function readMaps(page: Page) {
  return (await readCachedTempoMaps(page)).map((record) => {
    const value: unknown = record;
    assertValidTempoMap(value);
    return value;
  });
}

async function save(page: Page) {
  await button(page, '저장').click();
  await expect(page.getByText('저장됨', { exact: true })).toBeVisible();
}

async function importLocal(page: Page, map: TempoMap) {
  await page.goto('/feelmyrythm/editor');
  await expect(total(page)).toBeEnabled();
  await page.locator('input[type=file]').setInputFiles({
    name: 'study.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(map)),
  });
  await expect(page.getByText('템포맵을 가져왔습니다.', { exact: true })).toBeVisible();
  await save(page);
  await expect(page).toHaveURL(/\/editor\/[^?]+\?source=local/);
}

for (const result of [200, 503, 409]) {
  test(
    'locks touch and keyboard edits until a pending project save returns ' + result,
    async ({ page }) => {
      await installAuthSession(page);
      const original = { ...divided(), repertoireItemId: repertoireId, revision: 5 };
      let current = original;
      const writes: TempoMap[] = [];
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const response = () => ({
        id: current.id,
        repertoireId,
        revision: current.revision,
        data: current,
        createdById: authState.user.id,
        createdAt: timestamp,
      });
      await page.route('**/feelmyrythm/api/**', async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path.endsWith('/access')) return route.fulfill({ json: { role: 'leader' } });
        if (!path.endsWith('/tempomap'))
          return route.fulfill({ status: 404, json: { detail: 'not found' } });
        if (request.method() === 'GET') return route.fulfill({ json: response() });
        expect(request.method()).toBe('PUT');
        const body = request.postDataJSON() as { expectedRevision: number; data: TempoMap };
        expect(body.expectedRevision).toBe(5);
        writes.push(body.data);
        if (result === 200) current = { ...body.data, revision: 6 };
        if (result === 409)
          current = {
            ...original,
            revision: 6,
            sections: original.sections.map((section) => ({ ...section, bpm: 140 })),
          };
        await gate;
        return route.fulfill({
          status: result,
          json:
            result === 200
              ? response()
              : {
                  detail:
                    result === 503
                      ? 'temporary save failure'
                      : {
                          message: 'tempo map revision conflict',
                          expectedRevision: 5,
                          actualRevision: 6,
                        },
                },
        });
      });
      let choosers = 0;
      page.on('filechooser', () => {
        choosers++;
      });
      await page.goto('/feelmyrythm/editor/' + repertoireId);
      await expect(page.locator('.tempo-block')).toHaveCount(2);
      await page.locator('.tempo-block').nth(1).tap();
      await expect(bpm(page)).toHaveValue('130');
      await button(page, '삭제').tap();
      const undo = button(page, '삭제 취소');
      await expect(undo).toBeEnabled();
      await expect(bpm(page)).toHaveValue('100');
      await button(page, '저장').focus();
      await page.keyboard.press('Enter');
      try {
        await expect.poll(() => writes.length).toBe(1);
        expect(writes[0]!.sections).toMatchObject([{ startMeasure: 1, endMeasure: 64, bpm: 100 }]);
        const saveButton = button(page, '저장 중…');
        await expect(saveButton).toHaveAttribute('aria-busy', 'true');
        for (const control of [
          bpm(page),
          total(page),
          undo,
          button(page, '가져오기'),
          button(page, '구간 나누기'),
          saveButton,
        ]) {
          await expect(control).toBeDisabled();
          await control.tap({ force: true });
          await expect(control).not.toBeFocused();
        }
        await expect(page.locator('input[type=file]')).toBeDisabled();
        await undo.press('Enter');
        await undo.press('Space');
        await expect(undo).not.toBeFocused();
        await expect(page.locator('.tempo-block')).toHaveCount(1);
        await page.keyboard.type('111');
        await page.keyboard.press('Tab');
        await expect(bpm(page)).not.toBeFocused();
        await expect(undo).not.toBeFocused();
        expect(choosers).toBe(0);
        await expect(bpm(page)).toHaveValue('100');
        await expect(page.locator('.tempo-block')).toHaveCount(1);
      } finally {
        release();
      }
      if (result === 200) {
        await expect(page.getByText('저장됨', { exact: true })).toBeVisible();
        expect(current.sections).toMatchObject([{ bpm: 100 }]);
      } else if (result === 409) {
        const conflict = page.getByRole('dialog', { name: '저장 충돌을 해결하세요' });
        await expect(conflict).toContainText('첫 구간 100 BPM');
        await expect(conflict).toContainText('첫 구간 140 BPM');
        await conflict.getByRole('button', { name: '내 초안을 최신 revision에 재기준' }).click();
      } else {
        await expect(page.getByText('저장하지 못했습니다.', { exact: true })).toBeVisible();
        await expect(undo).toBeEnabled();
      }
      await expect(bpm(page)).toHaveValue('100');
      await expect(bpm(page)).toBeEnabled();
      await expect(button(page, '가져오기')).toBeEnabled();
      await expect(page.locator('.tempo-block')).toHaveCount(1);
      await bpm(page).selectText();
      await page.keyboard.type('111');
      await expect(bpm(page)).toHaveValue('111');
      if (result === 503) {
        await undo.press('Enter');
        await expect(page.locator('.tempo-block')).toHaveCount(2);
        await expect(page.locator('.tempo-block').nth(1)).toContainText('26–64 · 130');
      }
      expect(writes).toHaveLength(1);
    },
  );
}

// Browser-dispatched paste events have no default editing action for untrusted data.
// Model the page's cancellable paste and insert the accepted text in one browser edit.
// Never read or write the machine clipboard.
async function pasteFromMemory(page: Page, field: Locator, value: string) {
  await field.selectText();
  const accepted = await field.evaluate((input, text) => {
    const event = new ClipboardEvent('paste', {
      clipboardData: new DataTransfer(),
      bubbles: true,
      cancelable: true,
    });
    // Firefox gives a synthetic paste its own in-memory DataTransfer.
    event.clipboardData?.setData('text/plain', text);
    if (!input.dispatchEvent(event)) return;
    const payload = event.clipboardData?.getData('text/plain');
    if (!payload) return;
    if (
      input.dispatchEvent(
        new InputEvent('beforeinput', {
          data: payload,
          inputType: 'insertFromPaste',
          bubbles: true,
          cancelable: true,
        }),
      )
    )
      return payload;
  }, value);
  expect(accepted).toBe(value);
  if (accepted) await page.keyboard.insertText(accepted);
}

for (const method of ['digits', 'paste', 'touch']) {
  test(
    'preserves both tempo sections while extending, cancelling and undoing a resize via ' + method,
    async ({ page }) => {
      const map = divided();
      map.jumps = [{ type: 'repeat', startMeasure: 26, endMeasure: 64, times: 2 }];
      await importLocal(page, map);
      const field = total(page);
      const tail = page.locator('.tempo-block').nth(1);
      await expect(field).toHaveValue('64');
      if (method === 'paste') await pasteFromMemory(page, field, '128');
      else {
        if (method === 'touch') await field.tap();
        await field.selectText();
        for (const [digit, value] of [
          ['1', '1'],
          ['2', '12'],
          ['8', '128'],
        ] as const) {
          if (method === 'touch') await page.keyboard.insertText(digit);
          else await page.keyboard.press(digit);
          await expect(field).toHaveValue(value);
          await expect(tail).toContainText('26–64 · 130');
        }
      }
      await expect(field).toHaveValue('128');
      if (method === 'touch') await page.getByText('마디 타임라인', { exact: true }).tap();
      else await field.press('Enter');
      await expect(tail).toContainText('26–128 · 130');
      await save(page);
      await page.reload();
      await expect(total(page)).toHaveValue('128');
      const stored = (await readMaps(page))[0]!;
      expect(stored.sections).toMatchObject([
        { startMeasure: 1, endMeasure: 25, bpm: 100 },
        { startMeasure: 26, endMeasure: 128, bpm: 130 },
      ]);
      expect(stored.jumps).toEqual(map.jumps);
      const shorten = async () => {
        await field.fill('12');
        await field.press('Enter');
        const warning = page.getByRole('dialog', { name: '마디 수를 줄일까요?' });
        await expect(warning).toBeVisible();
        return warning;
      };
      await (await shorten()).getByRole('button', { name: '취소' }).click();
      await expect(field).toHaveValue('128');
      await expect(tail).toContainText('26–128 · 130');
      await (await shorten()).getByRole('button', { name: '마디 줄이기' }).tap();
      await expect(page.locator('.tempo-block')).toHaveCount(1);
      await button(page, '마디 수 복원').tap();
      await expect(field).toHaveValue('128');
      await expect(tail).toContainText('26–128 · 130');
      await expect(page.getByLabel('반복 끝 마디')).toHaveValue('64');
      expect((await readMaps(page))[0]).toEqual(stored);
    },
  );
}

for (const [change, pickup] of [
  ['rit', 0],
  ['accel', 1],
  ['rit', 2],
] as const) {
  test(
    'preserves every beat when splitting a ' + change + ' with ' + pickup + ' pickup beats',
    async ({ page }) => {
      const ascending = change === 'accel';
      const map = source(8, ascending ? 80 : 120);
      if (pickup) map.anacrusis = { beats: pickup };
      map.sections[0]!.tempoChange = { type: change, targetBpm: ascending ? 120 : 80 };
      await importLocal(page, map);
      const first = (await readMaps(page))[0]!;
      const before = expandTimeline(first);
      await button(page, '구간 나누기').click();
      const split = page.getByRole('dialog', { name: '구간 나누기' });
      await split.getByLabel('새 구간 시작 마디').fill('5');
      await split.getByRole('button', { name: '나누기' }).click();
      await expect(page.locator('.tempo-block')).toHaveCount(2);
      await save(page);
      await page.reload();
      await expect(page.locator('.tempo-block')).toHaveCount(2);
      const saved = (await readMaps(page))[0]!;
      expect(saved.id).toBe(first.id);
      expect(saved.revision).toBe(first.revision + 1);
      const [opening, late] = saved.sections;
      expect(opening!.endMeasure).toBe(4);
      expect(late!.startMeasure).toBe(5);
      expect(opening!.tempoChange?.targetBpm).toBeCloseTo(late!.bpm, 9);
      expect(late!.tempoChange).toEqual(first.sections[0]!.tempoChange);
      const after = expandTimeline(saved);
      const originalBeats = before.entries.flatMap((m) => m.beats);
      const finalBeats = after.entries.flatMap((m) => m.beats);
      expect(finalBeats).toHaveLength(28 + (pickup || 4));
      expect(finalBeats).toHaveLength(originalBeats.length);
      for (const [i, beat] of finalBeats.entries()) {
        expect(beat.beatIndex).toBe(originalBeats[i]!.beatIndex);
        expect(beat.bpm).toBeCloseTo(originalBeats[i]!.bpm!, 9);
        expect(beat.timeSec).toBeCloseTo(originalBeats[i]!.timeSec, 9);
      }
      expect(after.totalDurationSec).toBeCloseTo(before.totalDurationSec, 9);
    },
  );
}

async function openLinkedScore(page: Page, fixture: string, map: TempoMap) {
  await page.goto('/feelmyrythm/scores');
  const panel = page.getByText('저장한 템포맵 연결', { exact: true });
  await page
    .getByLabel('가져올 악보 파일')
    .setInputFiles(fileURLToPath(new URL('./fixtures/' + fixture, import.meta.url)));
  await expect(page.locator('.score-canvas')).toBeVisible();
  await expect(page).toHaveURL(/\/scores\/[^?]+/);
  await panel.click();
  const setting = page.getByLabel('연결할 템포맵');
  await setting.selectOption(map.id);
  await expect(page.getByText(/원곡 100 BPM/)).toBeVisible();
  await expect(setting).toHaveValue(map.id);
  const scoreUrl = page.url();
  await button(page, '마디 구간 편집').click();
  await expect(bpm(page)).toHaveValue('100');
  return scoreUrl;
}

test('keeps both PDF links on their original while another tab edits it and the first rehearses', async ({
  page,
  context,
}) => {
  await importLocal(page, source(16));
  const original = (await readMaps(page))[0]!;
  const other = await context.newPage();
  const firstScore = await openLinkedScore(page, 'duet.pdf', original);
  const secondScore = await openLinkedScore(other, 'two-page-study.pdf', original);
  expect(firstScore).not.toBe(secondScore);
  await page.bringToFront();
  await button(page, '메트로놈에서 열기').click();
  const display = (value: number) =>
    page.getByRole('button', { name: new RegExp('현재 BPM ' + value + '(?:[^0-9]|$)') });
  await expect(display(100)).toBeEnabled();
  await button(page, 'BPM 5 낮추기').tap();
  await expect(display(95)).toBeVisible();
  await expect.poll(async () => (await readMaps(page)).length).toBe(2);
  const maps = await readMaps(page);
  expect(maps.find((m) => m.id === original.id)).toEqual(original);
  const copy = maps.find((m) => m.id !== original.id)!;
  expect(copy).toMatchObject({ sourceId: original.id, revision: 1, sections: [{ bpm: 95 }] });
  await other.bringToFront();
  await bpm(other).fill('108');
  await save(other);
  await page.bringToFront();
  await expect(display(95)).toBeVisible();
  const changed = await readMaps(page);
  expect(changed.find((m) => m.id === original.id)).toMatchObject({
    revision: original.revision + 1,
    sections: [{ bpm: 108 }],
  });
  expect(changed.find((m) => m.id === copy.id)).toEqual(copy);
  await button(page, '원본으로 돌아가기').click();
  await expect(display(108)).toBeVisible();
  for (const [target, url] of [
    [page, firstScore],
    [other, secondScore],
  ] as const) {
    await target.goto(url);
    await expect(target.getByText(/원곡 108 BPM/)).toBeVisible();
    await target.getByText('저장한 템포맵 연결', { exact: true }).click();
    await expect(target.getByLabel('연결할 템포맵')).toHaveValue(original.id);
  }
  expect(await readMaps(page)).toEqual(changed);
});

async function serveProject(page: Page, account: () => 'leader' | 'member' | 'offline' | 'second') {
  const writes: string[] = [];
  await installAuthSession(page);
  await page.route('**/feelmyrythm/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const selected = account();
    if (request.method() !== 'GET') {
      writes.push(request.method() + ' ' + path);
      return route.fulfill({ status: 403, json: { detail: 'not editable' } });
    }
    if (selected === 'offline') return route.abort('internetdisconnected');
    if (path.endsWith('/access'))
      return route.fulfill({ json: { role: selected === 'member' ? 'member' : 'leader' } });
    if (!path.endsWith('/tempomap'))
      return route.fulfill({ status: 404, json: { detail: 'missing' } });
    const data = { ...divided(), repertoireItemId: repertoireId, revision: 7 };
    if (selected === 'second') data.sections[0]!.bpm = 117;
    return route.fulfill({
      json: {
        id: data.id,
        repertoireId,
        revision: data.revision,
        data,
        createdById: authState.user.id,
        createdAt: timestamp,
      },
    });
  });
  await page.goto('/feelmyrythm/editor/' + repertoireId);
  await expect(bpm(page)).toHaveValue('100');
  return writes;
}
for (const kind of ['member', 'offline'] as const) {
  test(
    'explores every section by touch and keyboard on a read-only ' + kind + ' map',
    async ({ page }) => {
      let access: 'member' | 'offline' | 'leader' = kind === 'member' ? 'member' : 'leader';
      const writes = await serveProject(page, () => access);
      await expect
        .poll(async () => (await readCachedTempoMaps(page, authState.user.id)).length)
        .toBe(1);
      const snapshot = await readCachedTempoMaps(page, authState.user.id);
      if (kind === 'offline') {
        access = 'offline';
        await page.reload();
        await expect(page.getByText('오프라인 읽기 전용으로 열었습니다.')).toBeVisible();
      } else await expect(page.getByText(/프로젝트 멤버는 템포맵을 읽고/)).toBeVisible();
      await expect(button(page, '저장')).toBeDisabled();
      await expect(button(page, '가져오기')).toBeDisabled();
      await expect(button(page, '내보내기')).toBeEnabled();
      await expect(button(page, '메트로놈에서 열기')).toBeEnabled();
      for (const mode of ['blocks', 'table']) {
        if (mode === 'table') await button(page, '표').tap();
        const selectors =
          mode === 'table'
            ? page.getByRole('table', { name: '템포 구간' }).getByRole('button')
            : page.locator('.tempo-block');
        await expect(selectors).toHaveCount(2);
        for (const [index, input] of [
          [1, 'tap'],
          [0, 'Enter'],
          [1, 'Space'],
          [0, 'tap'],
        ] as const) {
          const target = selectors.nth(index);
          if (input === 'tap') await target.tap();
          else await target.press(input);
          await expect(target).toHaveAttribute('aria-pressed', 'true');
          await expect(bpm(page)).toHaveValue(index ? '130' : '100');
          await expect(bpm(page)).toBeDisabled();
          await expect(button(page, '구간 나누기')).toBeDisabled();
        }
      }
      expect(await readCachedTempoMaps(page, authState.user.id)).toEqual(snapshot);
      expect(writes).toEqual([]);
    },
  );
}

for (const first of ['old', 'new'] as const) {
  test(
    'separates delayed file imports across account changes when ' + first + ' finishes first',
    async ({ page, context }) => {
      let account: 'leader' | 'second' = 'leader';
      const writes = await serveProject(page, () => account);
      await page.evaluate(() => {
        File.prototype.text = async function () {
          const body = await Blob.prototype.text.call(this);
          if (this.name === 'old.json' || this.name === 'new.json') {
            const name = this.name;
            await new Promise<void>((resolve) => {
              window.addEventListener('release-' + name, () => resolve(), { once: true });
              document.body.dataset.waiting = name;
            });
          }
          return body;
        };
      });
      const select = async (name: string, tempo: number) => {
        await page.locator('input[type=file]').setInputFiles({
          name: name + '.json',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify(source(16, tempo))),
        });
        await expect(page.locator('body')).toHaveAttribute('data-waiting', name + '.json');
        await expect(button(page, '가져오기')).toBeDisabled();
      };
      const finish = async (name: string) =>
        page.evaluate(async (id) => {
          window.dispatchEvent(new Event('release-' + id + '.json'));
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          );
        }, name);
      await select('old', 149);
      const sibling = await context.newPage();
      await sibling.route('**/feelmyrythm/other-tab', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><title>Other tab</title>',
        }),
      );
      await sibling.goto('/feelmyrythm/other-tab');
      account = 'second';
      const session = {
        tokens: {
          accessToken: 'editor-second-access',
          refreshToken: 'editor-second-refresh',
          tokenType: 'bearer',
        },
        user: { ...authState.user, id: 'leader-2', email: 'second@example.test' },
      };
      await sibling.evaluate(
        (value) => localStorage.setItem('fmr.auth.session.v1', JSON.stringify(value)),
        session,
      );
      await page.bringToFront();
      await expect(bpm(page)).toHaveValue('117');
      await select('new', 162);
      await finish(first);
      if (first === 'old') {
        await expect(button(page, '가져오기')).toBeDisabled();
        await expect(bpm(page)).toHaveValue('117');
        await finish('new');
      } else {
        await expect(bpm(page)).toHaveValue('162');
        await finish('old');
      }
      await expect(bpm(page)).toHaveValue('162');
      await expect(total(page)).toHaveValue('16');
      await expect(button(page, '저장')).toBeEnabled();
      expect((await readCachedTempoMaps(page, session.user.id))[0]).toMatchObject({
        revision: 7,
        sections: [{ bpm: 117 }, { bpm: 130 }],
      });
      expect(writes).toEqual([]);
    },
  );
}

test('rejects a broken JSON and reopens a real downloaded map without changing its local identity', async ({
  page,
}) => {
  await importLocal(page, divided());
  const original = (await readMaps(page))[0]!;
  const download = button(page, '내보내기');
  await bpm(page).fill('410');
  await expect(download).toBeDisabled();
  await expect(download).toHaveAccessibleDescription(/오류를 고쳐야 다시 불러올 수 있는 JSON/);
  await bpm(page).fill('100');
  await expect(download).toBeEnabled();
  const available = page.waitForEvent('download');
  await download.click();
  const file = await available;
  await page.reload();
  await expect(bpm(page)).toHaveValue('100');
  expect(file.suggestedFilename()).toMatch(/\.json$/);
  const input = page.locator('input[type=file]');
  await input.setInputFiles({
    name: 'broken.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{'),
  });
  await expect(page.getByText('올바른 템포맵 JSON이 아닙니다.', { exact: true })).toBeVisible();
  expect(await readMaps(page)).toEqual([original]);
  await bpm(page).fill('121');
  await save(page);
  await input.setInputFiles(await file.path());
  await expect(bpm(page)).toHaveValue('100');
  await save(page);
  await page.reload();
  await expect(bpm(page)).toHaveValue('100');
  const [saved] = await readMaps(page);
  expect(saved).toMatchObject({
    id: original.id,
    revision: original.revision + 2,
    sections: original.sections,
    jumps: original.jumps,
  });
});

test('compares an exact click budget with one extra cue before preview, save or playback', async ({
  page,
}) => {
  const map = source(15_625);
  map.anacrusis = { beats: 3 };
  map.sections[0]!.subdivision = 4;
  const over: TempoMap = {
    ...map,
    measureExpressions: [
      { measure: 1, breath: { durationSec: 1, countIn: true } },
      { measure: 2, fermata: { extraBeats: 1 } },
    ],
  };
  await importLocal(page, source(16));
  await page.reload();
  await expect(total(page)).toHaveValue('16');
  const original = await readMaps(page);
  await page.locator('input[type=file]').setInputFiles({
    name: 'extra.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(over)),
  });
  await expect(page.getByText('템포맵 파일을 가져오지 못했습니다.', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('list', { name: '알림 목록' }).getByText(/클릭이 250,000회를 넘습니다/),
  ).toBeVisible();
  await expect(total(page)).toHaveValue('16');
  expect(await readMaps(page)).toEqual(original);
  await page.locator('input[type=file]').setInputFiles({
    name: 'exact.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(map)),
  });
  await expect(total(page)).toHaveValue('15625');
  await save(page);
  await page.reload();
  await expect(total(page)).toHaveValue('15625');
  await expect(page.getByText('유효함', { exact: true })).toBeVisible();
  const exact = (await readMaps(page))[0]!;
  expect(exact.totalMeasures).toBe(15_625);
  await total(page).fill('15626');
  await total(page).press('Enter');
  await expect(page.getByText('전개 오류', { exact: true })).toBeVisible();
  await expect(page.locator('.timeline-preview')).toContainText('클릭이 250,000회를 넘습니다');
  await expect(button(page, '내보내기')).toBeDisabled();
  await button(page, '저장').click();
  await expect(page.getByText('템포맵 오류를 먼저 고쳐 주세요.', { exact: true })).toBeVisible();
  await button(page, '메트로놈에서 열기').click();
  const leaving = page.getByRole('dialog', { name: '저장하지 않은 변경이 있습니다' });
  await leaving.getByRole('button', { name: '저장 후 이동' }).click();
  await expect(leaving).toContainText('템포맵 오류를 먼저 고쳐 주세요.');
  await leaving.getByRole('button', { name: '계속 편집' }).click();
  await expect(total(page)).toHaveValue('15626');
  expect(await readMaps(page)).toEqual([exact]);
});

function repeatedXml(extra: boolean) {
  // The nested blocks contribute 2 × (6 + 12 + 84 + 168 + 1344 + 5376 + 43008)
  // one-beat visits. Four independent tail bars bring the total to 100,000.
  const repeats = [6, 2, 7, 2, 8, 4, 8];
  const bars = [
    ...repeats.map(() => '<barline location="left"><repeat direction="forward"/></barline>'),
    ...repeats
      .reverse()
      .map(
        (count) =>
          '<barline location="right"><repeat direction="backward" times="' +
          count +
          '"/></barline>',
      ),
    ...Array.from({ length: extra ? 5 : 4 }, () => ''),
  ];
  const measures = bars
    .map((control, i) => {
      const attributes =
        i === 0
          ? '<attributes><divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>'
          : '';
      const silent = '<note><rest/><duration>1</duration><type>quarter</type></note>';
      return (
        '<measure number="' +
        (i + 1) +
        '">' +
        attributes +
        (i < repeats.length ? control + silent : silent + control) +
        '</measure>'
      );
    })
    .join('');
  return (
    '<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Study</part-name></score-part></part-list><part id="P1">' +
    measures +
    '</part></score-partwise>'
  );
}

test('opens a MusicXML score at the visit limit and keeps its pages after a rejected import and a broken legacy map', async ({
  page,
}) => {
  await page.goto('/feelmyrythm/scores');
  const upload = async (extra: boolean) =>
    page.getByLabel('가져올 악보 파일').setInputFiles({
      name: extra ? 'extra.musicxml' : 'boundary.musicxml',
      mimeType: 'application/vnd.recordare.musicxml+xml',
      buffer: Buffer.from(repeatedXml(extra)),
    });
  const sheet = page.locator('.musicxml-sheet svg').first();
  const play = button(page, '이 마디부터 재생');
  await upload(false);
  await expect(page).toHaveURL(/\/scores\/[^?]+/);
  const score = page.url();
  await expect(sheet).toBeVisible();
  await expect(play).toBeEnabled();
  const initial = (await readMaps(page))[0]!;
  expect(initial.totalMeasures).toBe(18);
  expect(initial.jumps).toHaveLength(7);
  await page.reload();
  await expect(sheet).toBeVisible();
  await expect(play).toBeEnabled();
  await upload(true);
  await expect(page.getByText('악보를 가져오지 못했습니다.', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('list', { name: '알림 목록' }).getByText(/연주할 마디가 100,000개를 넘습니다/),
  ).toBeVisible();
  await expect(page).toHaveURL(score);
  await expect(sheet).toBeVisible();
  expect(await readMaps(page)).toEqual([initial]);
  const corrupt = {
    ...initial,
    jumps: initial.jumps.map((jump) =>
      jump.type === 'repeat' && jump.startMeasure === 1 ? { ...jump, times: 7 } : jump,
    ),
  };
  await page.evaluate(
    (value) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('feelmyrythm');
        open.onerror = () => reject(open.error ?? new Error('Could not open the test database'));
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('tempoMaps', 'readwrite');
          tx.objectStore('tempoMaps').put(value);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error ?? new Error('Could not write the legacy tempo map'));
          };
        };
      }),
    corrupt,
  );
  await page.goto('/feelmyrythm/?tempoMap=' + encodeURIComponent(initial.id));
  await expect(page.getByText(/선택한 템포맵을 불러오지 못했습니다/)).toBeVisible();
  await expect(button(page, '메트로놈 재생')).toBeDisabled();
  await page.goto(score);
  await expect(sheet).toBeVisible();
  await expect(page.getByText('재생할 템포맵이 없습니다.')).toBeVisible();
  await expect(play).toBeDisabled();
  await page.getByText('저장한 템포맵 연결', { exact: true }).click();
  await button(page, '템포맵 연결 해제').click();
  await expect(play).toBeEnabled();
  await page.reload();
  await expect(sheet).toBeVisible();
  await expect(play).toBeEnabled();
  expect(await readMaps(page)).toEqual([corrupt]);
});

for (const change of ['reading', 'confirming'] as const) {
  test(
    'checks current permissions before importing a file after demotion while ' + change,
    async ({ page }) => {
      let role: 'leader' | 'member' = 'leader';
      const writes = await serveProject(page, () => role);
      const before = change === 'reading' ? '100' : '113';
      if (change === 'reading') {
        await page.evaluate(() => {
          File.prototype.text = async function () {
            const body = await Blob.prototype.text.call(this);
            await new Promise<void>((resolve) => {
              window.addEventListener('finish-import', () => resolve(), { once: true });
              document.body.dataset.reading = 'yes';
            });
            return body;
          };
        });
      } else await bpm(page).fill(before);
      await page.locator('input[type=file]').setInputFiles({
        name: 'review.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(source(16, 159))),
      });
      if (change === 'reading') {
        await expect(page.locator('body')).toHaveAttribute('data-reading', 'yes');
        role = 'member';
        await page.evaluate(() => window.dispatchEvent(new Event('finish-import')));
      } else {
        await expect(page.getByRole('dialog')).toBeVisible();
        role = 'member';
        await button(page, '초안 바꾸기').click();
      }
      await expect(page.getByText(/프로젝트 멤버는 템포맵을 읽고/)).toBeVisible();
      await expect(bpm(page)).toHaveValue(before);
      await expect(button(page, '저장')).toBeDisabled();
      await expect(button(page, '가져오기')).toBeDisabled();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(writes).toEqual([]);
    },
  );
}

test('keeps a local draft during an access outage and rechecks the same file before replacement', async ({
  page,
}) => {
  let role: 'leader' | 'offline' = 'leader';
  const writes = await serveProject(page, () => role);
  await bpm(page).fill('119');
  const file = {
    name: 'repeat.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(source(16, 155))),
  };
  const input = page.locator('input[type=file]');
  role = 'offline';
  await input.setInputFiles(file);
  await expect(
    page.getByText('템포맵 파일을 가져오지 못했습니다.', { exact: true }).first(),
  ).toBeVisible();
  await expect(bpm(page)).toHaveValue('119');
  await expect(input).toBeEnabled();
  role = 'leader';
  await input.setInputFiles(file);
  await button(page, '초안 바꾸기').click();
  await expect(bpm(page)).toHaveValue('155');
  await expect(button(page, '저장')).toBeEnabled();
  expect(writes).toEqual([]);
});
