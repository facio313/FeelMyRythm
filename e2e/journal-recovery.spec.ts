import { expect, test, type Page } from '@playwright/test';

const root = '/feelmyrythm';
const journal = root + '/practice';
const journalKey = 'fmr.practice.local';
const note = (page: Page) => page.getByLabel('오늘의 메모 (Markdown)');
const save = (page: Page) => page.getByRole('button', { name: '일지 저장' });

async function checkWidth(page: Page) {
  const escaped = await page.evaluate(() => {
    const main = document.querySelector<HTMLElement>('#main-content')!;
    return {
      window: document.documentElement.scrollWidth - window.innerWidth,
      main: main.scrollWidth - main.clientWidth,
    };
  });
  expect(escaped.window).toBeLessThanOrEqual(1);
  expect(escaped.main).toBeLessThanOrEqual(1);
}

test('journal and settings controls fit the available width', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(journal);
  await page.getByText('오늘의 메모 (Markdown)').click();
  await expect(note(page)).toBeFocused();
  await note(page).fill('# 리허설\n\n```\n' + 'abcd'.repeat(90) + '\n```');
  await save(page).click();
  await expect(page.getByRole('heading', { name: '리허설', level: 2 })).toBeVisible();
  const add = page.getByRole('button', { name: '할일 추가' });
  const remove = page.getByRole('button', { name: /일지 삭제/ });
  for (const width of [1024, 1100, 1280, 820, 375, 320]) {
    await page.setViewportSize({ width, height: 768 });
    for (const action of [add, remove]) {
      await action.scrollIntoViewIfNeeded();
      const box = await action.boundingBox();
      expect(box).toBeTruthy();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
    await checkWidth(page);
  }
  await page.goto(root + '/settings');
  const selector = page.getByLabel('탭 템포 입력 방식');
  await expect(selector).toBeVisible();
  const target = await page.evaluate(() => (matchMedia('(any-pointer: coarse)').matches ? 48 : 44));
  expect((await selector.boundingBox())!.height).toBeGreaterThanOrEqual(target);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '32px';
  });
  await checkWidth(page);
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(
    page
      .getByRole('navigation', { name: '주요 메뉴', exact: true })
      .getByRole('link', { name: '출력 보정' }),
  ).toHaveAttribute('href', /\/calibration$/);
  await expect(page.locator('main').getByRole('link', { name: '출력 보정' })).toBeVisible();
  await checkWidth(page);
});

test('journal saves from two tabs survive and damaged data is never overwritten', async ({
  page,
  context,
}) => {
  const second = await context.newPage();
  await Promise.all([page.goto(journal), second.goto(journal)]);
  await note(page).fill('첫 번째 초안');
  await note(second).fill('두 번째 초안');
  await Promise.all([save(page).click(), save(second).click()]);
  for (const tab of [page, second]) {
    await expect(tab.getByText('첫 번째 초안', { exact: true })).toBeVisible();
    await expect(tab.getByText('두 번째 초안', { exact: true })).toBeVisible();
  }
  const intact = await page.evaluate((key) => localStorage.getItem(key), journalKey);
  if (!intact) throw new Error('Expected a readable journal mirror');
  await second.evaluate((key) => localStorage.setItem(key, '{bad'), journalKey);
  await expect(page.getByText('연습일지를 불러오지 못했습니다.')).toBeVisible();
  await expect(save(page)).toBeDisabled();
  expect(await page.evaluate((key) => localStorage.getItem(key), journalKey)).toBe('{bad');
  await second.evaluate(([key, raw]) => localStorage.setItem(key!, raw!), [journalKey, intact]);
  await expect(save(page)).toBeEnabled();
  await note(page).fill('복구 뒤 초안');
  await save(page).click();
  await expect(page.getByText('연습일지를 저장했습니다.', { exact: true })).toBeVisible();
  await expect(note(page)).toHaveValue('');
  await expect(second.getByText('복구 뒤 초안', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
    ),
  ).toBe(true);
  await page.reload();
  for (const label of ['첫 번째 초안', '두 번째 초안', '복구 뒤 초안']) {
    await expect(page.getByText(label, { exact: true })).toHaveCount(1);
  }
  await second.close();
});

test('an early refresh protects a queued journal save and restores an interrupted draft only once', async ({
  page,
  context,
  browserName,
}) => {
  const other = await context.newPage();
  await Promise.all([page.goto(journal), other.goto(journal)]);
  await expect(save(other)).toBeEnabled();
  await page.bringToFront();
  await note(page).fill('끊겼던 기록');
  await page.getByLabel('연결할 마디 (선택)').fill('9');
  // Hold the actual object store in a different tab until this page has been
  // replaced. A blocked writer must register its protection before getting a turn.
  await other.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('feelmyrythm');
        open.onerror = () => reject(open.error ?? new Error('Could not open the journal'));
        open.onsuccess = () => {
          const database = open.result;
          const transaction = database.transaction('practiceLogs', 'readwrite');
          const store = transaction.objectStore('practiceLogs');
          let released = false;
          const deadline = performance.now() + 15_000;
          window.addEventListener(
            'release-journal',
            () => {
              released = true;
            },
            { once: true },
          );
          transaction.oncomplete = () => database.close();
          transaction.onabort = () => {
            database.close();
            reject(transaction.error ?? new Error('Journal write lock was interrupted'));
          };
          function hold() {
            if (released || performance.now() >= deadline) return;
            store.get('personal:local').onsuccess = hold;
          }
          store.get('personal:local').onsuccess = () => {
            hold();
            resolve();
          };
        };
      }),
  );
  const prompts: string[] = [];
  try {
    await save(page).click();
    await expect(page.getByRole('button', { name: '저장 중…' })).toBeDisabled();
    expect(
      await page.evaluate(() =>
        window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
      ),
    ).toBe(false);
    if (browserName === 'chromium') {
      // Choosing to stay must keep the submitted text and its write in place.
      const stay = page.waitForEvent('dialog').then(async (dialog) => {
        await dialog.dismiss();
        return dialog.type();
      });
      const [prompt] = await Promise.all([stay, page.evaluate(() => location.reload())]);
      expect(prompt).toBe('beforeunload');
      await expect(note(page)).toHaveValue('끊겼던 기록');
      await expect(page.getByRole('button', { name: '저장 중…' })).toBeDisabled();
    }
    page.once('dialog', (dialog) => {
      prompts.push(dialog.type());
      void dialog.accept();
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
  } finally {
    await other.evaluate(() => window.dispatchEvent(new Event('release-journal')));
    await other.close();
  }
  if (browserName === 'chromium') expect(prompts).toEqual(['beforeunload']);
  await expect(page.getByText('이 탭에 남은 일지 초안을 불러왔습니다.')).toBeVisible();
  await expect(note(page)).toHaveValue('끊겼던 기록');
  await expect(page.getByLabel('연결할 마디 (선택)')).toHaveValue('9');
  await expect(page.getByText('아직 연습일지가 없습니다')).toBeVisible();
  await save(page).click();
  await expect(page.getByText('연습일지를 저장했습니다.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('끊겼던 기록', { exact: true })).toHaveCount(1);
  await expect(note(page)).toHaveValue('');
  await expect(page.getByText('이 탭에 남은 일지 초안을 불러왔습니다.')).toHaveCount(0);
});

test('a repaired journal enables saving the original draft without replacing older entries', async ({
  page,
}) => {
  const original = {
    id: 'old-journal',
    createdAt: '2026-03-06T05:00:00.000Z',
    authorDisplayName: '나',
    bodyMarkdown: '복원 전 연습',
    todos: [{ id: 'old-task', content: '이전 할 일', completed: true }],
  };
  const repair = (raw: string) =>
    page.evaluate(([key, value]) => localStorage.setItem(key!, value!), [journalKey, raw]);
  await page.goto(journal);
  await note(page).fill('복원 후 연습');

  for (const bad of [
    '{bad',
    JSON.stringify([{ ...original, todos: [{ content: '이전 할 일' }] }]),
  ]) {
    await repair(bad);
    await save(page).click();
    await expect(
      page.getByText(/기존 일지를 읽을 수 없어 저장을 중지했습니다/).first(),
    ).toBeVisible();
    await expect(save(page)).toBeEnabled();
    await expect(note(page)).toHaveValue('복원 후 연습');
    expect(await page.evaluate((key) => localStorage.getItem(key), journalKey)).toBe(bad);
  }
  await repair(JSON.stringify([original]));

  await expect(save(page)).toBeEnabled();
  await save(page).click();
  await expect(page.getByText('복원 후 연습', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('복원 전 연습', { exact: true })).toHaveCount(1);
  await expect(page.getByText('복원 후 연습', { exact: true })).toHaveCount(1);
  await expect(page.getByText('이전 할 일', { exact: true })).toHaveCount(1);
});

test('the more dialog starts at the top and returns focus to its opener', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 530 });
  await page.goto(root + '/settings');
  const trigger = page.getByRole('button', { name: '더보기' });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '더보기' });
  await expect(dialog.getByRole('heading', { name: '더보기' })).toBeFocused();
  expect(await dialog.evaluate((element) => element.scrollTop)).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
});

test('logging out in another tab immediately hides the previous identity', async ({
  page,
  context,
}) => {
  const key = 'fmr.auth.session.v1';
  const first = {
    tokens: {
      accessToken: 'local-access',
      refreshToken: 'local-refresh',
      tokenType: 'bearer',
      expiresIn: 900,
    },
    user: {
      id: 'fixture',
      email: 'player@example.test',
      displayName: '첫 번째 연주자',
      hasPassword: true,
    },
  };
  await page.goto(root + '/settings');
  await page.evaluate(
    ([id, value]) => localStorage.setItem(id!, value!),
    [key, JSON.stringify(first)],
  );
  await page.reload();
  await expect(page.getByText('player@example.test', { exact: false }).first()).toBeVisible();
  const second = await context.newPage();
  await second.goto(root + '/settings');
  await second.getByRole('button', { name: '로그아웃' }).click();
  await expect(page.getByRole('button', { name: '로그아웃' })).toHaveCount(0);
  await expect(page.getByText('player@example.test', { exact: false })).toHaveCount(0);
  expect(await page.evaluate((id) => localStorage.getItem(id), key)).toBeNull();
  await second.close();
});

test('a journal correction preserves other tasks and supports a single deletion on narrow touch screens', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 565 });
  await page.goto(journal);
  await note(page).fill('저녁 합주');
  await save(page).click();
  const adder = page.getByPlaceholder('할일 추가');
  for (const text of ['첫 번째 과제', '두 번째 과제']) {
    await adder.fill(text);
    await page.getByRole('button', { name: '할일 추가', exact: true }).click();
    await expect(page.getByText(text, { exact: true })).toBeVisible();
  }
  const task = page.getByRole('button', { name: /첫 번째 과제, 미완료/ });
  const min = await page.evaluate(() => (matchMedia('(any-pointer: coarse)').matches ? 48 : 44));
  await expect
    .poll(async () => (await task.boundingBox())?.height ?? 0)
    .toBeGreaterThanOrEqual(min);
  await page.getByRole('button', { name: /일지 수정 ·/ }).click();
  await page.getByLabel('연습 메모 수정').fill('수정한 합주');
  await page.getByLabel('연결 마디 1').fill('19');
  await page.getByRole('button', { name: '수정 저장' }).click();
  await expect(page.getByRole('link', { name: '19마디를 악보에서 보기' })).toHaveAttribute(
    'href',
    '/feelmyrythm/scores?measure=19',
  );
  await page.getByRole('button', { name: '할 일 수정 · 첫 번째 과제' }).click();
  await page.getByLabel('할 일 내용 수정').fill('반복할 긴 연습 과제'.repeat(9));
  await page.getByLabel('담당자 변경').selectOption('local');
  await page.getByLabel('기한 변경').fill('2027-02-08');
  await page.getByRole('button', { name: '수정 저장' }).click();
  await expect(page.getByRole('button', { name: /반복할 .*, 미완료, 담당 나/ })).toHaveCount(1);
  await page.reload();
  await expect(page.getByText('수정한 합주', { exact: true })).toBeVisible();
  await checkWidth(page);
  await page.getByRole('button', { name: /할 일 삭제 · 반복할/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: '삭제', exact: true }).click();
  await expect(page.getByRole('button', { name: /할 일 삭제 · 반복할/ })).toHaveCount(0);
  await expect(page.getByText('두 번째 과제', { exact: true })).toBeVisible();
});

test('an old confirmation cannot delete new work and an old edit cannot restore a removed task', async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  const remove = (tab: Page) =>
    tab.getByRole('dialog').getByRole('button', { name: '삭제', exact: true });
  await page.goto(journal);
  await note(page).fill('중주의 활 방향');
  await save(page).click();
  const deleteJournal = page.getByRole('button', { name: /일지 삭제 · 나 · 중주의 활 방향/ });
  await expect(deleteJournal).toBeVisible();
  await other.goto(journal);
  await deleteJournal.click();
  const modal = page.getByRole('dialog');
  await expect(modal).toContainText('할 일 0개');
  await other.getByPlaceholder('할일 추가').fill('약박에서 시작');
  await other.getByRole('button', { name: '할일 추가', exact: true }).click();
  await expect(other.getByText('약박에서 시작', { exact: true })).toBeVisible();
  await expect(page.locator('main .todo-row')).toContainText('약박에서 시작');
  await expect(modal).toContainText('할 일 0개');
  await remove(page).click();
  await expect(page.getByText('일지를 삭제하지 못했습니다.', { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: /약박에서 시작, 미완료/ }).click();
  await expect(other.getByRole('button', { name: /약박에서 시작, 완료됨/ })).toBeVisible();
  await page.getByRole('button', { name: '할 일 수정 · 약박에서 시작' }).click();
  await page.getByLabel('할 일 내용 수정').fill('활을 짧게');
  await other.getByRole('button', { name: '할 일 삭제 · 약박에서 시작' }).click();
  await remove(other).click();
  await expect(other.getByText('약박에서 시작', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '수정 저장' }).click();
  await expect(modal.getByRole('alert')).toContainText('다른 탭');
  await expect(page.getByLabel('할 일 내용 수정')).toHaveValue('활을 짧게');
  await modal.getByRole('button', { name: '취소' }).click();
  await page.reload();
  await expect(deleteJournal).toBeVisible();
  await expect(page.locator('main .todo-row')).toHaveCount(0);
  await deleteJournal.click();
  await remove(page).click();
  await expect(other.getByText('중주의 활 방향', { exact: true })).toHaveCount(0);
  await note(other).fill('다음 합주');
  await save(other).click();
  await expect(page.getByText('다음 합주', { exact: true })).toBeVisible();
  await expect(page.getByText('중주의 활 방향', { exact: true })).toHaveCount(0);
  await other.close();
});

test('a device quota failure keeps the journal draft and links to offline settings', async ({
  page,
}) => {
  await page.goto(journal);
  await note(page).fill('보관할 문장');
  await page.evaluate(() => {
    const put = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, 'put')!
      .value as typeof IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey,
    ) {
      if (this.name === 'practiceLogs')
        throw new DOMException('Insufficient test quota', 'QuotaExceededError');
      return key === undefined ? put.call(this, value) : put.call(this, value, key);
    };
  });
  await save(page).click();
  const notice = page.getByRole('complementary', { name: '기기 저장 공간 부족' });
  await expect(notice).toBeVisible();
  await expect(note(page)).toHaveValue('보관할 문장');
  expect(await page.evaluate((key) => localStorage.getItem(key), journalKey)).toBeNull();
  await notice.getByRole('link', { name: '오프라인 데이터 관리' }).click();
  const offline = page.getByRole('heading', { name: '오프라인 데이터', exact: true });
  await expect(offline).toBeFocused();
  await expect(offline).toBeInViewport();
  await page.goBack();
  await expect(note(page)).toHaveValue('보관할 문장');
});

test('keyboard users can see the whole note field on short enlarged windows', async ({ page }) => {
  for (const [width, height] of [
    [840, 480],
    [844, 390],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(journal);
    await expect(note(page)).toBeEnabled();
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '32px';
    });
    await page.getByRole('button', { name: '미리보기', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect(note(page)).toBeFocused();
    const visible = () =>
      note(page).evaluate((input) => {
        const rect = input.getBoundingClientRect();
        const scroller = document.getElementById('main-content')!.getBoundingClientRect();
        const bottom = Math.min(scroller.bottom, window.innerHeight);
        const top = Math.max(scroller.top, 0);
        return (
          Math.min(rect.bottom, bottom) -
          Math.max(rect.top, top) -
          Math.min(rect.height, bottom - top)
        );
      });
    await expect.poll(visible).toBeGreaterThanOrEqual(-1);
    const memo = '한 줄\n두 줄\n세 줄\n네 줄\n다섯 줄\n여섯 줄\n마지막';
    await page.keyboard.insertText(memo);
    await expect(note(page)).toHaveValue(memo);
    await expect.poll(visible).toBeGreaterThanOrEqual(-1);
    await checkWidth(page);
  }
});

test('a settings route change or a browser back action respects the unsaved defaults decision', async ({
  page,
}) => {
  await page.goto(journal);
  await page.locator('main').getByRole('heading', { name: '연습일지', exact: true }).waitFor();
  await page.goto(root + '/settings');
  const tap = page.getByLabel('탭 템포 입력 방식');
  await tap.selectOption('classic');
  const modal = page.getByRole('dialog', { name: '연습 설정을 저장할까요?' });
  await page.locator('main').getByRole('link', { name: '출력 보정', exact: true }).click();
  await modal.getByRole('button', { name: '계속 편집' }).click();
  await expect(tap).toHaveValue('classic');
  await page.locator('main').getByRole('link', { name: '출력 보정', exact: true }).click();
  await modal.getByRole('button', { name: '저장하고 계속' }).click();
  await expect(page).toHaveURL(/\/calibration$/);
  await page.goBack();
  await expect(tap).toHaveValue('classic');
  await tap.selectOption('full-range');
  await page.goForward();
  await modal.getByRole('button', { name: '계속 편집' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(tap).toHaveValue('full-range');
  await page.locator('main').getByRole('link', { name: '출력 보정', exact: true }).click();
  await modal.getByRole('button', { name: '변경 버리고 계속' }).click();
  await expect(page).toHaveURL(/\/calibration$/);
  await page.goBack();
  await expect(tap).toHaveValue('classic');
  await page.getByRole('radio', { name: '라이트' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(page.getByRole('radio', { name: '라이트' })).toHaveAttribute('aria-checked', 'true');
});

test('two notes with the same text have distinct deletion controls and cancellation restores focus', async ({
  page,
}) => {
  await page.goto(journal);
  for (const measure of [3, 18]) {
    await note(page).fill('마지막 음');
    await page.getByRole('spinbutton', { name: '연결할 마디 (선택)' }).fill(String(measure));
    await save(page).click();
    await expect(
      page.getByRole('button', {
        name: '일지 삭제 · 나 · 마지막 음 · ' + measure + '마디',
        exact: true,
      }),
    ).toBeVisible();
  }
  const target = page.getByRole('button', {
    name: '일지 삭제 · 나 · 마지막 음 · 3마디',
    exact: true,
  });
  await target.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: '연습일지를 삭제할까요?' });
  await expect(dialog).toContainText('마지막 음 · 3마디');
  await dialog.getByRole('button', { name: '취소' }).click();
  await expect(target).toBeFocused();
  await expect(page.getByRole('button', { name: /일지 삭제 · 나 · 마지막 음/ })).toHaveCount(2);
});

test('saved prose and code stay within the page after reopening by touch or mouse', async ({
  page,
}) => {
  test.setTimeout(80_000);
  await page.goto(journal);
  const editor = note(page);
  const label = page.locator('label[for=practice-note]');
  const preview = page.getByRole('button', { name: '미리보기', exact: true });
  const code = 'Bar12'.repeat(85);
  const prose = '한마디를일정하게연주하고다시시작'.repeat(27);
  const touch = await page.evaluate(() => navigator.maxTouchPoints > 0);
  for (const [i, text] of [
    prose,
    '\x60\x60\x60\n' + code + '\n\x60\x60\x60',
    '마디 1     pp        마디 2     ff',
  ].entries()) {
    if (touch) await label.tap();
    else await label.click();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveAccessibleName('오늘의 메모 (Markdown)');
    await editor.fill('## 기록 ' + (i + 1) + '\n\n' + text);
    await preview.click();
    await expect(editor).toHaveCount(0);
    await expect(page.locator('.practice-form__preview')).toContainText('기록 ' + (i + 1));
    await checkWidth(page);
    await page.getByRole('button', { name: '편집', exact: true }).first().click();
    await expect(editor).toHaveValue('## 기록 ' + (i + 1) + '\n\n' + text);
    await save(page).click();
    await expect(editor).toHaveValue('');
    await expect(page.getByRole('heading', { name: '기록 ' + (i + 1), exact: true })).toBeVisible();
  }
  await page.reload();
  await expect(page.getByText(prose, { exact: true })).toBeVisible();
  await expect(page.getByText('마디 1 pp 마디 2 ff', { exact: true })).toBeVisible();
  const block = page.locator('.practice-log pre');
  await expect(block).toContainText(code);
  for (const width of [375, 820, 1024, 1366]) {
    await page.setViewportSize({ width, height: 768 });
    await checkWidth(page);
    const extraWidth = await block.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(extraWidth).toBeLessThanOrEqual(1);
  }
});

test('settings reject unsupported count-in and visual offsets and persist valid boundaries', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto(root + '/settings');
  const offset = page.getByRole('spinbutton', { name: /시각 오프셋/ });
  const count = page.getByRole('combobox', { name: '예비박 마디' });
  const commit = page.getByRole('button', { name: '저장', exact: true });
  await expect(count.locator('option')).toHaveText(['1마디', '2마디']);
  expect(
    await count
      .locator('option')
      .evaluateAll((elements) => elements.map((el) => (el as HTMLOptionElement).value)),
  ).toEqual(['1', '2']);
  const saved = () => page.evaluate(() => localStorage.getItem('fmr.practiceDefaults.v1'));
  const before = await saved();
  for (const bad of ['', '-100.1', '0.05', '100.1']) {
    await offset.fill(bad);
    await expect(commit).toBeDisabled();
    await expect(offset).toHaveAttribute('aria-invalid', 'true');
    await offset.press('Enter');
    expect(await saved()).toBe(before);
  }
  for (const [bars, value] of [
    ['2', '-100'],
    ['1', '0.1'],
    ['2', '100'],
  ] as const) {
    await count.selectOption(bars);
    await offset.fill(value);
    await expect(commit).toBeEnabled();
    await commit.click();
    await expect
      .poll(async () => JSON.parse((await saved()) ?? '{}') as unknown)
      .toMatchObject({ countInMeasures: Number(bars), visualOffsetMs: Number(value) });
    await page.reload();
    await expect(offset).toHaveValue(value);
    await expect(count).toHaveValue(bars);
  }
});
