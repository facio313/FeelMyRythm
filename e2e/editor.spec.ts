import { expect, test } from '@playwright/test';
import {
  authState,
  installAuthSession,
  readCachedTempoMaps,
  repertoireId,
  seedCachedTempoMap,
  serverTempoMap,
  tempoMap,
  timestamp,
} from './editorFixtures';

test('builds and saves the 100 BPM → measure 26 at 130 BPM → 1st/2nd ending scenario', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/feelmyrythm/editor');
  await expect(page.getByRole('heading', { name: '템포맵 편집기' })).toBeVisible();
  await expect(page.getByText('유효함', { exact: true })).toBeVisible();

  await page.getByLabel('총 마디 수').fill('100');
  await page.getByLabel('예비박').selectOption('2');
  await page.getByLabel('못갖춘마디').selectOption('enabled');
  await page.getByLabel('못갖춘 박 수').fill('1');

  const sectionProperties = page.locator('.section-properties');
  await expect(sectionProperties.getByLabel('BPM')).toHaveValue('100');
  await page.getByRole('button', { name: '구간 나누기' }).click();
  const splitDialog = page.getByRole('dialog', { name: '구간 나누기' });
  await splitDialog.getByRole('spinbutton').fill('26');
  await splitDialog.getByRole('button', { name: '나누기' }).click();

  await expect(page.locator('.tempo-block')).toHaveCount(2);
  await expect(page.locator('.tempo-block').nth(0)).toContainText('1–25 · 100');
  await expect(page.locator('.tempo-block').nth(1)).toContainText('26–100 · 100');

  await page.getByRole('button', { name: '구간 위로 이동' }).click();
  await expect(page.locator('.tempo-block').nth(0)).toContainText('1–75 · 100');
  await page.getByRole('button', { name: '구간 아래로 이동' }).click();
  await expect(page.locator('.tempo-block').nth(1)).toContainText('26–100 · 100');

  await page.getByRole('button', { name: '삭제', exact: true }).click();
  await expect(page.locator('.tempo-block')).toHaveCount(1);
  await page.getByRole('button', { name: '삭제 취소' }).click();
  await expect(page.locator('.tempo-block')).toHaveCount(2);

  await page.getByRole('button', { name: '이전과 합치기' }).click();
  await expect(page.locator('.tempo-block')).toHaveCount(1);
  await expect(page.locator('.tempo-block').first()).toContainText('1–100 · 100');
  await page.getByRole('button', { name: '구간 나누기' }).click();
  await splitDialog.getByRole('spinbutton').fill('26');
  await splitDialog.getByRole('button', { name: '나누기' }).click();
  await expect(page.locator('.tempo-block')).toHaveCount(2);

  await sectionProperties.getByLabel('구간 이름').fill('Allegro');
  await sectionProperties.getByLabel('BPM').fill('130');
  await sectionProperties.getByLabel('템포 변화').selectOption('accel');
  const targetBpm = sectionProperties.getByLabel('도착 BPM');
  await targetBpm.fill('120');
  await expect(targetBpm).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('.validation-summary')).toContainText(
    'Allegro · 26–100마디 · 템포 변화',
  );
  await targetBpm.fill('140');
  await sectionProperties.getByLabel('3박').selectOption('0');

  await page.getByRole('button', { name: '도돌이·볼타 추가' }).click();
  await expect(page.getByLabel('26–100마디 2회 반복')).toBeVisible();
  await page.getByRole('button', { name: '볼타 엔딩 추가' }).click();
  await page.getByRole('button', { name: '볼타 엔딩 추가' }).click();

  const endings = page.locator('.volta-ending');
  await expect(endings).toHaveCount(2);
  await endings.nth(0).getByLabel('엔딩 시작 마디').fill('90');
  await endings.nth(0).getByLabel('엔딩 끝 마디').fill('95');
  await endings.nth(1).getByLabel('엔딩 시작 마디').fill('96');
  await endings.nth(1).getByLabel('엔딩 끝 마디').fill('100');
  await expect(endings.nth(0).getByLabel('1번째 패스')).toBeChecked();
  await expect(endings.nth(1).getByLabel('2번째 패스')).toBeChecked();
  await expect(page.getByText('유효함', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: '표', exact: true }).click();
  const sectionTable = page.getByRole('table', { name: '템포 구간' });
  await expect(sectionTable).toContainText('1–25');
  await expect(sectionTable).toContainText('26–100');
  await expect(sectionTable).toContainText('100');
  await expect(sectionTable).toContainText('130');
  await expect(sectionTable.getByRole('columnheader')).toHaveCount(4);
  await expect(sectionTable.getByRole('columnheader', { name: '구간' })).toBeVisible();
  await expect(sectionTable.getByRole('columnheader', { name: '마디' })).toBeVisible();
  await expect(sectionTable.getByRole('columnheader', { name: '박자' })).toBeVisible();
  await expect(sectionTable.getByRole('columnheader', { name: 'BPM' })).toBeVisible();
  const allegroSelector = sectionTable.getByRole('button', { name: 'Allegro' });
  await expect(allegroSelector).toHaveAttribute('aria-pressed', 'true');
  const openingSelector = sectionTable.getByRole('button', { name: 'A · 1–25마디', exact: true });
  await openingSelector.focus();
  await page.keyboard.press('Enter');
  await expect(openingSelector).toHaveAttribute('aria-pressed', 'true');
  await expect(allegroSelector).toHaveAttribute('aria-pressed', 'false');

  await page.getByRole('button', { name: '저장', exact: true }).click();
  await expect(page.getByText('템포맵을 저장했습니다.', { exact: true })).toBeVisible();

  const savedMaps = await readCachedTempoMaps(page);
  expect(savedMaps).toEqual([
    expect.objectContaining({
      revision: 2,
      totalMeasures: 100,
      anacrusis: { beats: 1 },
      countIn: { measures: 2, useSectionMeter: true },
      sections: [
        expect.objectContaining({ startMeasure: 1, endMeasure: 25, bpm: 100 }),
        expect.objectContaining({
          label: 'Allegro',
          startMeasure: 26,
          endMeasure: 100,
          bpm: 130,
          accentPattern: [2, 1, 0, 1],
          tempoChange: { type: 'accel', targetBpm: 140 },
        }),
      ],
      jumps: [
        {
          type: 'repeat',
          startMeasure: 26,
          endMeasure: 100,
          times: 2,
          endings: [
            { measures: [90, 95], forPass: [1] },
            { measures: [96, 100], forPass: [2] },
          ],
        },
      ],
    }),
  ]);
  const savedId = savedMaps[0]?.id;
  expect(typeof savedId).toBe('string');
  await expect(page).toHaveURL(`/feelmyrythm/editor/${String(savedId)}?source=local`);
  await page.reload();
  await expect(page.getByLabel('총 마디 수')).toHaveValue('100');
  await expect(page.locator('.tempo-block')).toHaveCount(2);
  expect(pageErrors).toEqual([]);
});

test('edits expressions at arbitrary measures without splitting on a phone and preserves them through JSON and playback navigation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/feelmyrythm/editor');
  await page.getByLabel('총 마디 수').fill('12');
  const panel = page.getByRole('region', { name: '마디별 연주 표현' });
  const addExpression = async (measure: number) => {
    await panel.getByLabel('표현을 추가할 마디', { exact: true }).fill(String(measure));
    await panel.getByRole('button', { name: '마디 표현 추가' }).click();
    return panel.getByRole('group', { name: `${measure}마디 연주 표현`, exact: true });
  };
  const rit = await addExpression(3);
  await rit.getByLabel('템포 변화').selectOption('rit');
  await rit.getByLabel('도착 BPM', { exact: true }).fill('80');
  await rit.getByLabel('변화 끝 마디', { exact: true }).fill('4');
  const aTempo = await addExpression(5);
  await aTempo.getByLabel('템포 변화').selectOption('aTempo');
  await expect(aTempo.getByLabel('복귀 BPM', { exact: true })).toHaveValue('100');
  await expect(aTempo.getByLabel('변화 끝 마디')).toHaveCount(0);
  const fermata = await addExpression(7);
  await fermata.getByRole('checkbox', { name: /페르마타/ }).check();
  await fermata.getByLabel('늘일 박', { exact: true }).selectOption('2');
  await fermata.getByLabel('추가로 늘일 박 수', { exact: true }).fill('0.5');
  const breath = await addExpression(8);
  await breath.getByRole('checkbox', { name: /쉼표 · 숨 고르기/ }).check();
  await breath.getByLabel('쉬는 시간 (초)', { exact: true }).fill('2.5');
  await expect(breath.getByRole('checkbox', { name: /재개 전 예비박/ })).toBeChecked();
  await breath.getByRole('checkbox', { name: /재개 전 예비박/ }).uncheck();
  await expect(page.getByText('유효함', { exact: true })).toBeVisible();
  await expect(page.locator('.tempo-block')).toHaveCount(1);
  await expect(page.locator('.tempo-block')).toContainText('1–12 · 100');
  await page.locator('.editor-save-bar').getByRole('button', { name: '저장', exact: true }).click();
  await expect(page.getByText('템포맵을 저장했습니다.', { exact: true })).toBeVisible();
  const maps = await readCachedTempoMaps(page);
  expect(maps).toHaveLength(1);
  const saved = maps[0]!;
  expect(saved.sections).toHaveLength(1);
  expect(saved.measureExpressions).toEqual([
    { measure: 3, tempoChange: { type: 'rit', targetBpm: 80, endMeasure: 4 } },
    { measure: 5, tempoChange: { type: 'aTempo', targetBpm: 100 } },
    { measure: 7, fermata: { extraBeats: 0.5, beat: 2 } },
    { measure: 8, breath: { durationSec: 2.5, countIn: false } },
  ]);
  await page.goto(`/feelmyrythm/editor/${String(saved.id)}?source=local`);
  await expect(
    panel.getByRole('group', { name: '7마디 연주 표현' }).getByLabel('늘일 박', { exact: true }),
  ).toHaveValue('2');
  await expect(
    panel
      .getByRole('group', { name: '8마디 연주 표현' })
      .getByRole('checkbox', { name: /재개 전 예비박/ }),
  ).not.toBeChecked();
  await page.locator('input[type="file"]').setInputFiles({
    name: 'measure-expressions.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ ...saved, id: 'imported-expression-map' })),
  });
  await expect(page.getByText('템포맵을 가져왔습니다.', { exact: true })).toBeVisible();
  const saveImport = page
    .locator('.editor-save-bar')
    .getByRole('button', { name: '저장', exact: true });
  await expect(saveImport).toBeDisabled();
  expect((await readCachedTempoMaps(page))[0]?.revision).toBe(saved.revision);
  await page.locator('input[type="file"]').setInputFiles({
    name: 'new-expression-map.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        ...saved,
        id: 'another-map',
        countIn: { measures: 2, useSectionMeter: true },
      }),
    ),
  });
  await expect(page.getByRole('combobox', { name: '예비박', exact: true })).toHaveValue('2');
  await expect(saveImport).toBeEnabled();
  await page.locator('.editor-save-bar').getByRole('button', { name: '저장', exact: true }).click();
  await expect.poll(async () => (await readCachedTempoMaps(page))[0]?.revision).toBe(3);
  const imported = (await readCachedTempoMaps(page))[0]!;
  expect(imported.id).toBe(saved.id);
  expect(imported.measureExpressions).toEqual(saved.measureExpressions);
  expect(imported.sections).toHaveLength(1);
  expect(imported.countIn).toEqual({ measures: 2, useSectionMeter: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: '메트로놈에서 열기' }).click();
  await expect(page).toHaveURL(new RegExp(`tempoMap=${String(saved.id)}$`));
  await expect(page.getByRole('heading', { name: '메트로놈', exact: true })).toBeVisible();
});

test('separates nested and one-measure repeats without clipping counts at minimum zoom', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/feelmyrythm/editor');
  await expect(page.getByText('유효함', { exact: true })).toBeVisible();
  const original = tempoMap(1, 100);
  const ranges = [
    [1, 12],
    [2, 11],
    [3, 10],
    [13, 18],
    [13, 15],
    [19, 19],
    [20, 20],
  ];
  const map = {
    ...original,
    totalMeasures: 24,
    sections: ['', ' ', 'A', 'A'].map((label, index) => ({
      ...original.sections[0]!,
      id: 'part-' + index,
      label,
      startMeasure: index * 6 + 1,
      endMeasure: index * 6 + 6,
    })),
    jumps: ranges.map(([startMeasure, endMeasure]) => ({
      type: 'repeat',
      startMeasure,
      endMeasure,
      times: 2,
    })),
  };
  await page.locator('input[type="file"]').setInputFiles({
    name: 'nested.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(map)),
  });
  const arches = page.locator('.repeat-arch');
  await expect(arches).toHaveCount(ranges.length);
  const zoomOut = page.getByRole('button', { name: '축소', exact: true });
  await zoomOut.click();
  await zoomOut.click();
  await expect(zoomOut).toBeDisabled();
  for (const size of [100, 200]) {
    await page.addStyleTag({ content: 'html{font-size:' + size + '% !important}' });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const violations = await arches.evaluateAll((elements) => {
      const boxes = elements.map((element) => element.getBoundingClientRect());
      return elements.flatMap((element, index) => {
        const rect = boxes[index]!;
        const clipped =
          element.clientWidth < element.scrollWidth || element.clientHeight < element.scrollHeight;
        const overlaps = boxes
          .slice(index + 1)
          .some(
            (other) =>
              Math.min(rect.right, other.right) - Math.max(rect.left, other.left) > 0.25 &&
              Math.min(rect.bottom, other.bottom) - Math.max(rect.top, other.top) > 0.25,
          );
        return clipped || overlaps ? [element.getAttribute('aria-label')] : [];
      });
    });
    expect(violations).toEqual([]);
  }
  await page.getByRole('button', { name: '표', exact: true }).click();
  for (const label of ['구간 1 · 1–6마디', '구간 2 · 7–12마디', 'A · 13–18마디', 'A · 19–24마디']) {
    const row = page.getByRole('table').getByRole('button', { name: label, exact: true });
    await row.press('Space');
    await expect(row).toHaveAttribute('aria-pressed', 'true');
  }
  await page.getByRole('button', { name: '블록', exact: true }).click();
  await expect(page.locator('.tempo-block[aria-pressed=true]')).toHaveAccessibleName(
    'A · 19–24마디',
  );
});

test('keeps the server authoritative online and requires an explicit save after a 409 rebase', async ({
  page,
}) => {
  const putBodies: Array<{ expectedRevision: number; data: ReturnType<typeof tempoMap> }> = [];
  let latestRevision = 5;

  await installAuthSession(page);

  await page.route('**/feelmyrythm/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/feelmyrythm/api', '');
    if (request.method() === 'GET' && path === `/repertoire/${repertoireId}/access`) {
      await route.fulfill({ json: { role: 'leader' } });
      return;
    }
    if (request.method() === 'GET' && path === `/repertoire/${repertoireId}/tempomap`) {
      const data =
        latestRevision === 5 ? tempoMap(5, 120) : tempoMap(latestRevision, 140, 'server-map');
      await route.fulfill({ json: serverTempoMap(data) });
      return;
    }
    if (request.method() === 'PUT' && path === `/repertoire/${repertoireId}/tempomap`) {
      const body = request.postDataJSON() as {
        expectedRevision: number;
        data: ReturnType<typeof tempoMap>;
      };
      putBodies.push(body);
      if (putBodies.length === 1) {
        latestRevision = 6;
        await route.fulfill({
          status: 409,
          json: {
            detail: {
              message: 'tempo map revision conflict',
              expectedRevision: 5,
              actualRevision: 6,
            },
          },
        });
        return;
      }
      latestRevision = 7;
      const saved = { ...body.data, id: 'server-map', revision: 7 };
      await route.fulfill({ json: serverTempoMap(saved) });
      return;
    }
    await route.fulfill({
      status: 404,
      json: { detail: `Unexpected ${request.method()} ${path}` },
    });
  });

  await page.goto(`/feelmyrythm/editor/${repertoireId}`);
  await expect(page.locator('.section-properties').getByLabel('BPM')).toHaveValue('120');
  await expect
    .poll(async () => (await readCachedTempoMaps(page, authState.user.id)).length)
    .toBeGreaterThan(0);
  await seedCachedTempoMap(page, tempoMap(5, 90), authState.user.id);
  await page.reload();
  const bpm = page.locator('.section-properties').getByLabel('BPM');
  await expect(bpm).toHaveValue('120');
  await expect(page.getByRole('dialog', { name: '같은 revision의 내용이 다릅니다' })).toHaveCount(
    0,
  );
  await bpm.fill('95');
  await page.getByRole('button', { name: '저장', exact: true }).click();

  const saveConflict = page.getByRole('dialog', { name: '저장 충돌을 해결하세요' });
  await expect(saveConflict).toBeVisible();
  await expect(saveConflict).toContainText('서버 최신본 · revision 6');
  expect(putBodies[0]).toMatchObject({ expectedRevision: 5, data: { revision: 5 } });
  expect(putBodies[0]?.data.sections[0]?.bpm).toBe(95);

  await saveConflict.getByRole('button', { name: '내 초안을 최신 revision에 재기준' }).click();
  await expect(page.locator('.editor-rebase-notice')).toContainText(
    '서버 revision 6에 재기준했습니다',
  );
  await expect(page.getByText('템포맵을 저장했습니다.', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '재기준 초안 저장', exact: true }).click();
  await expect(page.getByText('템포맵을 저장했습니다.', { exact: true })).toBeVisible();

  expect(putBodies).toHaveLength(2);
  expect(putBodies[1]).toMatchObject({ expectedRevision: 6, data: { revision: 6 } });
  expect(putBodies[1]?.data.sections[0]?.bpm).toBe(95);
  const cached = await readCachedTempoMaps(page, authState.user.id);
  expect(cached).toContainEqual(
    expect.objectContaining({ id: 'server-map', revision: 7, repertoireItemId: repertoireId }),
  );
});

test('ignores IndexedDB bookkeeping when equal revisions have identical contents', async ({
  page,
}) => {
  let online = true;
  await installAuthSession(page);
  const shared = tempoMap(5, 120);
  await page.route('**/feelmyrythm/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/feelmyrythm/api', '');
    if (request.method() === 'GET' && path === `/repertoire/${repertoireId}/access`) {
      await route.fulfill({ json: { role: 'leader' } });
      return;
    }
    if (request.method() === 'GET' && path === `/repertoire/${repertoireId}/tempomap`) {
      if (!online) {
        await route.abort('failed');
        return;
      }
      await route.fulfill({ json: serverTempoMap(shared) });
      return;
    }
    await route.fulfill({ status: 404, json: { detail: 'unexpected request' } });
  });

  await page.goto(`/feelmyrythm/editor/${repertoireId}`);
  await expect(page.locator('.section-properties').getByLabel('BPM')).toHaveValue('120');
  await expect
    .poll(async () => (await readCachedTempoMaps(page, authState.user.id)).length)
    .toBeGreaterThan(0);
  await seedCachedTempoMap(page, { ...shared, updatedAt: timestamp }, authState.user.id);
  online = false;
  await page.reload();
  await expect(page.locator('.section-properties').getByLabel('BPM')).toHaveValue('120');
  await expect(page.getByText('오프라인 읽기 전용으로 열었습니다.')).toBeVisible();
  await expect(page.getByRole('dialog', { name: '같은 revision의 내용이 다릅니다' })).toHaveCount(
    0,
  );
});

test('keeps the compact save action visible above navigation without horizontal overflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/feelmyrythm/editor');

  const saveBar = page.locator('.editor-save-bar');
  await expect(saveBar).toBeVisible();
  const initialBox = await saveBar.boundingBox();
  expect(initialBox).not.toBeNull();
  expect(initialBox!.y + initialBox!.height).toBeLessThanOrEqual(844);
  expect(initialBox!.y).toBeGreaterThanOrEqual(0);

  await page.evaluate(() => document.querySelector('#main-content')?.scrollTo(0, 10_000));
  const scrolledBox = await saveBar.boundingBox();
  expect(scrolledBox).not.toBeNull();
  expect(scrolledBox!.y + scrolledBox!.height).toBeLessThanOrEqual(844);
  const saveButton = saveBar.getByRole('button', { name: '저장', exact: true });
  const buttonBox = await saveButton.boundingBox();
  expect(buttonBox).not.toBeNull();
  expect(buttonBox!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('guards compact tab links and browser back until the user resolves unsaved changes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/feelmyrythm/');
  const mobileNavigation = page.getByRole('navigation', { name: '모바일 주요 메뉴' });
  await mobileNavigation.getByRole('button', { name: '더보기' }).click();
  await page.getByRole('dialog', { name: '더보기' }).getByRole('link', { name: '템포맵' }).click();
  await expect(page).toHaveURL(/\/feelmyrythm\/editor$/);
  await page.locator('.section-properties').getByLabel('BPM').fill('126');
  await expect(page.getByText('저장 안 됨', { exact: true })).toBeVisible();

  await page.evaluate(() => window.history.back());
  const backDialog = page.getByRole('dialog', { name: '저장하지 않은 변경이 있습니다' });
  await expect(backDialog).toBeVisible();
  await expect(page).toHaveURL(/\/feelmyrythm\/editor$/);
  await backDialog.getByRole('button', { name: '계속 편집' }).click();
  await expect(backDialog).toBeHidden();

  await mobileNavigation.getByRole('link', { name: '앙상블' }).click();
  const tabDialog = page.getByRole('dialog', { name: '저장하지 않은 변경이 있습니다' });
  await expect(tabDialog).toBeVisible();
  await tabDialog.getByRole('button', { name: '저장 후 이동' }).click();

  await expect(page).toHaveURL(/\/feelmyrythm\/session$/);
  await expect(page.getByRole('heading', { name: '앙상블 세션' })).toBeVisible();
  const savedMaps = await readCachedTempoMaps(page);
  expect(savedMaps).toContainEqual(
    expect.objectContaining({ revision: 2, sections: [expect.objectContaining({ bpm: 126 })] }),
  );
});

test('keeps the pending route blocked when save-and-leave fails', async ({ page }) => {
  let putAttempts = 0;
  await page.setViewportSize({ width: 390, height: 844 });
  await installAuthSession(page);
  await page.route('**/feelmyrythm/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/feelmyrythm/api', '');
    if (request.method() === 'GET' && path === `/repertoire/${repertoireId}/access`) {
      await route.fulfill({ json: { role: 'leader' } });
      return;
    }
    if (request.method() === 'GET' && path === `/repertoire/${repertoireId}/tempomap`) {
      await route.fulfill({ json: serverTempoMap(tempoMap(5, 120)) });
      return;
    }
    if (request.method() === 'PUT' && path === `/repertoire/${repertoireId}/tempomap`) {
      putAttempts += 1;
      await route.fulfill({ status: 503, json: { detail: 'temporary save failure' } });
      return;
    }
    await route.fulfill({ status: 404, json: { detail: 'unexpected request' } });
  });

  await page.goto(`/feelmyrythm/editor/${repertoireId}`);
  await page.locator('.section-properties').getByLabel('BPM').fill('126');
  await page
    .getByRole('navigation', { name: '모바일 주요 메뉴' })
    .getByRole('link', { name: '앙상블' })
    .click();
  const dialog = page.getByRole('dialog', { name: '저장하지 않은 변경이 있습니다' });
  await dialog.getByRole('button', { name: '저장 후 이동' }).click();

  await expect(page.getByText('저장하지 못했습니다.', { exact: true })).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/feelmyrythm/editor/${repertoireId}$`));
  expect(putAttempts).toBe(1);
});

test('adds, changes, and removes D.C., D.S., Fine, and Coda through named fields', async ({
  page,
}) => {
  await page.goto('/feelmyrythm/editor');
  const jumpPanel = page.locator('.jump-panel');
  const newType = jumpPanel.getByLabel('새 이동 지시 종류');

  await newType.selectOption('dc');
  await jumpPanel.getByRole('button', { name: 'D.C. 추가' }).click();
  const directive = jumpPanel.locator('.jump-editor').first();
  await expect(directive.getByLabel('D.C. 실행 마디')).toBeVisible();
  await directive.getByLabel('al Fine').check();
  await directive.getByRole('spinbutton', { name: 'Fine 마디', exact: true }).fill('32');

  await directive.getByLabel('지시 종류').selectOption('ds');
  await expect(directive.getByLabel('D.S. 실행 마디')).toBeVisible();
  await expect(directive.getByLabel('Segno 마디')).toBeVisible();
  await directive.getByRole('button', { name: 'D.S. 삭제' }).click();

  await newType.selectOption('coda');
  await jumpPanel.getByRole('button', { name: 'To Coda·Coda 추가' }).click();
  await expect(jumpPanel.getByLabel('To Coda 마디')).toBeVisible();
  await expect(jumpPanel.getByLabel('Coda 시작 마디')).toBeVisible();
  await jumpPanel.getByRole('button', { name: 'To Coda·Coda 삭제' }).click();
  await expect(jumpPanel.locator('code')).toHaveCount(0);

  const tap = page.getByRole('button', { name: '탭 템포', exact: true });
  await tap.click();
  await page.waitForTimeout(600);
  await tap.click();
  await expect(page.getByText(/탭 측정 \d+ BPM/)).toBeVisible();
});

test('taps a slow tempo into one section and starts a fresh series in the next', async ({
  page,
}) => {
  await page.goto('/feelmyrythm/editor');
  const section = page.locator('.section-properties');
  const bpm = section.getByLabel('BPM', { exact: true });
  await expect(bpm).toHaveValue('100');
  const tap = section.getByRole('button', { name: '탭 템포', exact: true });
  await tap.scrollIntoViewIfNeeded();
  const box = await tap.boundingBox();
  if (!box) throw new Error('Section tap button is missing');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.clock.install({ time: new Date('2026-01-01T12:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T12:01:00Z'));
  await page.mouse.down();
  await page.clock.runFor(40);
  await page.mouse.up();
  await page.clock.runFor(2460);
  await page.mouse.down();
  await page.clock.runFor(400);
  await page.mouse.up();
  await expect(bpm).toHaveValue('24');
  await page.clock.resume();
  await page.getByRole('button', { name: '구간 나누기' }).click();
  const split = page.getByRole('dialog', { name: '구간 나누기' });
  await split.getByRole('spinbutton').fill('4');
  await split.getByRole('button', { name: '나누기' }).click();
  await tap.focus();
  await page.keyboard.press('Enter');
  await expect(section.getByText('한 번 더 두드리세요.')).toBeVisible();
  await expect(bpm).toHaveValue('24');
});

test('matches the home interval estimator and two-second restart in classic mode', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('fmr.tapTempoMode', 'classic'));
  await page.goto('/feelmyrythm/editor');
  const section = page.locator('.section-properties');
  const tap = section.getByRole('button', { name: '탭 템포', exact: true });
  await tap.focus();
  await page.clock.install({ time: new Date('2026-01-01T12:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T12:01:00Z'));
  await page.keyboard.press('Enter');
  for (const interval of [400, 650, 860]) {
    await page.clock.runFor(interval);
    await page.keyboard.press('Enter');
  }
  await expect(section.getByText('탭 측정 92 BPM')).toBeVisible();
  await page.clock.runFor(2500);
  await page.keyboard.press('Enter');
  await expect(section.getByText('한 번 더 두드리세요.')).toBeVisible();
  await expect(section.getByLabel('BPM', { exact: true })).toHaveValue('92');
});

for (const size of [
  { width: 375, height: 1024, scale: 100 },
  { width: 320, height: 568, scale: 200 },
]) {
  test(
    'keeps editor keyboard focus clear of save and navigation at ' + size.width + 'px',
    async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.goto('/feelmyrythm/editor');
      await page.addStyleTag({ content: 'html{font-size:' + size.scale + '% !important}' });
      await expect(page.locator('.editor-save-bar')).toBeVisible();
      const controls = [
        page.getByRole('button', { name: '가져오기', exact: true }),
        page.getByRole('button', { name: '내보내기', exact: true }),
        page.getByRole('spinbutton', { name: '표현을 추가할 마디', exact: true }),
        page.getByRole('spinbutton', { name: '끝 마디', exact: true }),
      ];
      for (const control of controls) {
        await control.focus();
        for (const reverse of [false, true]) {
          await page.keyboard.press(reverse ? 'Tab' : 'Shift+Tab');
          await page.keyboard.press(reverse ? 'Shift+Tab' : 'Tab');
          await expect(control).toBeFocused();
          await expect
            .poll(() =>
              control.evaluate((target) => {
                const box = target.getBoundingClientRect();
                const main = document.querySelector('main')!.getBoundingClientRect();
                const bar = document.querySelector('.editor-save-bar')!.getBoundingClientRect();
                const center = document.elementFromPoint(
                  box.x + box.width / 2,
                  box.y + box.height / 2,
                );
                return (
                  box.top >= main.top + 2 &&
                  box.bottom <= Math.min(main.bottom, bar.top) - 2 &&
                  target.contains(center)
                );
              }),
            )
            .toBe(true);
        }
      }
    },
  );
}

test('lets a leader leave a save conflict three ways without replacing their draft or the newer map', async ({
  page,
}) => {
  await installAuthSession(page);
  const writes: unknown[] = [];
  await page.route('**/feelmyrythm/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path.endsWith('/access'))
      return route.fulfill({ json: { role: 'leader' } });
    if (path.endsWith('/tempomap')) {
      if (request.method() === 'PUT') {
        writes.push(request.postDataJSON());
        return route.fulfill({
          status: 409,
          json: {
            detail: {
              message: 'tempo map revision conflict',
              expectedRevision: 5,
              actualRevision: 6,
            },
          },
        });
      }
      if (request.method() === 'GET') {
        const latest = writes.length ? tempoMap(6, 144) : tempoMap(5, 120);
        return route.fulfill({ json: serverTempoMap(latest) });
      }
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto('/feelmyrythm/editor/' + repertoireId);
  const bpm = page.locator('.section-properties').getByLabel('BPM');
  const save = page.getByRole('button', { name: '저장', exact: true });
  const conflict = page.getByRole('dialog', { name: '저장 충돌을 해결하세요' });
  await expect(bpm).toHaveValue('120');
  await bpm.fill('95');
  for (const [index, how] of ['닫기', 'Escape', '내 초안 계속 검토'].entries()) {
    await save.click();
    await expect(conflict).toContainText('서버 최신본 · revision 6');
    await expect(conflict).toContainText('144 BPM');
    await expect(conflict).toContainText('95 BPM');
    if (how === 'Escape') await page.keyboard.press('Escape');
    else await conflict.getByRole('button', { name: how, exact: true }).click();
    await expect(conflict).toBeHidden();
    await expect(bpm).toHaveValue('95');
    await expect(save).toBeEnabled();
    expect(writes).toHaveLength(index + 1);
    expect(writes[index]).toMatchObject({ expectedRevision: 5, data: { sections: [{ bpm: 95 }] } });
  }
  await expect
    .poll(async () => await readCachedTempoMaps(page, authState.user.id))
    .toContainEqual(
      expect.objectContaining({ revision: 6, sections: [expect.objectContaining({ bpm: 144 })] }),
    );
  expect(writes).toHaveLength(3);
});
