import { expect, test } from '@playwright/test';

test('a segmented viewport keeps BPM editing in a single pane through rotation and unfolding', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'viewport', {
      configurable: true,
      value: {
        get segments() {
          if (innerWidth < 800) return [new DOMRect(0, 0, innerWidth, innerHeight)];
          const across = innerWidth > innerHeight;
          const width = across ? innerWidth / 2 - 12 : innerWidth;
          const height = across ? innerHeight : innerHeight / 2 - 12;
          return [
            new DOMRect(0, 0, width, height),
            new DOMRect(innerWidth - width, innerHeight - height, width, height),
          ];
        },
      },
    });
  });
  await page.setViewportSize({ width: 1320, height: 768 });
  await page.goto('/feelmyrythm/');
  const bpm = page.getByRole('button', { name: /현재 BPM.*직접 입력/ });
  await bpm.click();
  const dialog = page.getByRole('dialog', { name: 'BPM 직접 입력' });
  const input = dialog.getByRole('spinbutton', { name: 'BPM' });
  const save = dialog.getByRole('button', { name: '적용' });
  const close = dialog.getByRole('button', { name: '닫기' });
  await expect(input).toBeFocused();
  await input.fill('132');
  for (const viewport of [
    { width: 1320, height: 768 },
    { width: 840, height: 1180 },
    { width: 720, height: 840 },
  ]) {
    await page.setViewportSize(viewport);
    if (viewport.width >= 800) await expect(dialog).toHaveAttribute('data-segment', '');
    else await expect(dialog).not.toHaveAttribute('data-segment', '');
    await expect
      .poll(() =>
        dialog.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          const panes = (window as Window & { viewport?: { segments: DOMRect[] } }).viewport
            ?.segments;
          if (!panes?.length) return false;
          const bounds = document.querySelector('.bpm-display__value')?.getBoundingClientRect();
          if (!bounds) return false;
          const x = bounds.left + bounds.width / 2;
          const y = bounds.top + bounds.height / 2;
          return panes.some(
            (pane) =>
              pane.left <= x &&
              x < pane.right &&
              pane.top <= y &&
              y < pane.bottom &&
              rect.top >= pane.top &&
              rect.left >= pane.left &&
              rect.right <= pane.right &&
              rect.bottom <= pane.bottom,
          );
        }),
      )
      .toBe(true);
    for (const target of [dialog.getByRole('heading'), input, save, close]) {
      await expect(target).toBeInViewport({ ratio: 0.99 });
      await expect
        .poll(() =>
          target.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return element.contains(
              document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
            );
          }),
        )
        .toBe(true);
    }
    await expect(input).toHaveValue('132');
  }
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(bpm).toHaveAccessibleName(/현재 BPM 132/);
  await expect(bpm).toBeFocused();
});

test('arrows, Enter and Escape move between wide-screen menus and return to the page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/feelmyrythm/');
  const title = page.locator('#main-content h1');
  const sidebar = page.getByRole('navigation', { name: '주요 메뉴', exact: true });
  const top = page.getByRole('navigation', { name: '계정과 화면 설정' });
  await expect(title).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(sidebar.getByRole('link', { name: '메트로놈' })).toBeFocused();
  await expect(page.locator('html')).toHaveAttribute('data-fmr-remote', '');
  await page.keyboard.press('ArrowDown');
  const editor = sidebar.getByRole('link', { name: '템포맵' });
  await expect(editor).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(editor).toHaveAttribute('aria-current', 'page');
  await expect(title).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(top.getByRole('button')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const settings = top.getByRole('link', { name: '설정' });
  await expect(settings).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(top.getByRole('link', { name: '로그인' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(editor).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(title).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(settings).toHaveAttribute('aria-current', 'page');
  await expect(title).toBeFocused();
});

test('output calibration stays reachable across the mobile menu breakpoint', async ({ page }) => {
  test.setTimeout(90_000);
  const trigger = page.getByRole('button', { name: '더보기', exact: true });
  for (const width of [390, 834, 839, 840, 1024, 1200, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/feelmyrythm/settings');
    const mobile = width < 840;
    const menu = page.getByRole('navigation', {
      name: mobile ? '모바일 전체 메뉴' : '주요 메뉴',
      exact: true,
    });
    if (mobile) await trigger.click();
    const calibration = menu.getByRole('link', { name: '출력 보정', exact: true });
    await calibration.click();
    await expect(page).toHaveURL(/\/calibration$/);
    if (mobile) {
      await expect(menu).toBeHidden();
      await expect(trigger).toHaveAttribute('aria-current', 'page');
      await trigger.click();
    }
    await expect(calibration).toHaveAttribute('aria-current', 'page');
    await expect(menu.locator('[aria-current="page"]')).toHaveCount(1);
  }
});

test('more opens in reading order and restores focus for every dismissal', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/feelmyrythm/settings');
  const trigger = page.getByRole('button', { name: '더보기', exact: true });
  const dialog = page.getByRole('dialog', { name: '더보기', exact: true });
  const choices = dialog.getByRole('navigation').locator('a[href], button:enabled');
  for (const how of ['escape', 'close', 'outside']) {
    await test.step(how, async () => {
      await trigger.press('Enter');
      await expect(dialog.getByRole('heading', { name: '더보기' })).toBeFocused();
      await expect(choices.first()).toBeVisible();
      const total = await choices.count();
      expect(total).toBeGreaterThan(2);
      for (let i = 0; i < total; i++) {
        await page.keyboard.press('Tab');
        await expect(choices.nth(i)).toBeFocused({ timeout: 2500 });
      }
      if (how === 'escape') await page.keyboard.press('Escape');
      if (how === 'close') await dialog.getByRole('button', { name: '닫기' }).click();
      if (how === 'outside')
        await page.locator('.fmr-dialog__overlay').click({ position: { x: 6, y: 6 } });
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
    });
  }
});

test('mobile primary links keep their order, path and selection after rotation and POP', async ({
  page,
}) => {
  const root = '/feelmyrythm/';
  const primary = page.getByRole('navigation', { name: '모바일 주요 메뉴' });
  const targets = [
    ['메트로놈', ''],
    ['악보', 'scores'],
    ['앙상블', 'session'],
    ['연습', 'practice'],
  ] as const;
  const current = primary.locator('[aria-current="page"]');
  await page.goto(root + 'settings');
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 740, height: 360 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(primary.locator('a,button')).toHaveText([
      ...targets.map(([name]) => name),
      '더보기',
    ]);
    for (const [name, path] of targets) {
      const link = primary.getByRole('link', { name, exact: true });
      await expect(link).toBeInViewport({ ratio: 0.98 });
      await link.click();
      await expect(page).toHaveURL(root + path);
      await expect(current).toHaveText([name]);
      await expect(link).not.toHaveCSS('box-shadow', 'none');
    }
    await page.goBack();
    await expect(current).toHaveText(['앙상블']);
    await page.goForward();
    await expect(current).toHaveText(['연습']);
    await primary.getByRole('button', { name: '더보기' }).click();
    await expect(page.getByRole('navigation', { name: '모바일 전체 메뉴' })).toBeVisible();
    await page.keyboard.press('Escape');
  }
});

test('account, settings and projects keep distinct destinations at both menu widths', async ({
  page,
}) => {
  const base = '/feelmyrythm/';
  const user = {
    id: 'stage-actor',
    displayName: '오케스트라'.repeat(12),
    email: 'reader@example.test',
    hasPassword: true,
    emailVerifiedAt: '2026-05-01T14:30:00Z',
  };
  const trigger = page.getByRole('button', { name: '더보기', exact: true });
  const menu = page.getByRole('navigation', { name: '모바일 전체 메뉴' });
  const actions = page.getByRole('navigation', { name: '계정과 화면 설정' });
  const primary = page.getByRole('navigation', { name: '주요 메뉴', exact: true });
  await page.route('**/api/groups', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/users/me', (route) => route.fulfill({ json: user }));
  for (const signed of [false, true]) {
    if (signed) {
      await page.addInitScript((account) => {
        localStorage.setItem(
          'fmr.auth.session.v1',
          JSON.stringify({
            tokens: {
              accessToken: 'mock-access',
              refreshToken: 'mock-refresh',
              tokenType: 'bearer',
            },
            user: account,
          }),
        );
      }, user);
    }
    for (const width of [390, 1024]) {
      const mobile = width < 840;
      await page.setViewportSize({ width, height: 768 });
      await page.goto(base);
      const links = [
        [signed ? user.displayName + ' 계정' : '로그인', signed ? 'settings#account' : 'login'],
        ['설정', 'settings'],
        ['프로젝트', 'dashboard'],
      ] as const;
      for (const [name, path] of links) {
        if (mobile) await trigger.click();
        const nav = mobile ? menu : path === 'dashboard' ? primary : actions;
        await nav.getByRole('link', { name, exact: true }).click();
        await expect(page).toHaveURL(base + path);
        if (path === 'settings#account') await expect(page.locator('#account')).toBeFocused();
        if (mobile) await trigger.click();
        const current = nav.locator('[aria-current="page"]');
        await expect(current).toHaveCount(1);
        await expect(current).toHaveAccessibleName(name);
        if (mobile) await page.keyboard.press('Escape');
      }
    }
  }
});

test('F8 preserves the settings input and labels only an active toast with the shortcut', async ({
  page,
}) => {
  await page.goto('/feelmyrythm/settings');
  const field = page.getByLabel('시각 오프셋 (ms)', { exact: true });
  const empty = page.getByRole('region', { name: '알림 목록', exact: true });
  await expect(empty).toBeAttached();
  await field.fill('16');
  await field.press('F8');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('16');
  await page.getByRole('button', { name: '저장', exact: true }).click();
  const active = page.getByRole('region', { name: '알림 목록 (F8)', exact: true });
  const close = active.getByRole('button', { name: '알림 닫기' });
  await expect(close).toBeVisible();
  await field.focus();
  await field.press('F8');
  await expect(close).toBeFocused();
  await close.press('Enter');
  await expect(field).toBeFocused();
  await expect(empty).toBeAttached();
  await field.press('ArrowUp');
  await expect(field).toHaveValue('16.1');
});

test('keyboard skip and history keep focus visible and identify the current page without colour', async ({
  page,
  browserName,
}) => {
  const main = page.getByRole('main');
  const links = page.getByRole('navigation', { name: '주요 메뉴', exact: true });
  const skip = page.getByRole('link', { name: '본문으로 건너뛰기' });
  const home = links.getByRole('link', { name: '메트로놈', exact: true });
  const editor = links.getByRole('link', { name: '템포맵', exact: true });
  await page.setViewportSize({ width: 1152, height: 720 });
  for (const forced of browserName === 'chromium' ? [false, true] : [false]) {
    if (forced) await page.emulateMedia({ forcedColors: 'active' });
    await page.goto('/feelmyrythm/');
    await expect(main.getByRole('heading', { name: '메트로놈', level: 1 })).toBeFocused();
    const inside = async () => {
      await expect(main).toBeFocused();
      await expect
        .poll(() =>
          main.evaluate((el) => {
            const style = getComputedStyle(el);
            return (
              el.matches(':focus-visible') &&
              parseFloat(style.outlineWidth) >= 2 &&
              parseFloat(style.outlineOffset) < 0 &&
              style.outlineStyle !== 'none'
            );
          }),
        )
        .toBe(true);
      await page.keyboard.press('Tab');
      await expect
        .poll(() =>
          main.evaluate(
            (el) => el !== document.activeElement && el.contains(document.activeElement),
          ),
        )
        .toBe(true);
    };
    const current = async (name: string) => {
      const selected = links.locator('[aria-current="page"]');
      await expect(selected).toHaveCount(1);
      await expect(selected).toHaveAccessibleName(name);
      if (forced) await expect(selected).toHaveCSS('outline-style', 'solid');
      else await expect(selected).not.toHaveCSS('box-shadow', 'none');
    };
    await skip.focus();
    await expect(skip).toBeInViewport();
    await page.keyboard.press('Enter');
    await inside();
    await expect(page).toHaveURL(/\/feelmyrythm\/$/);
    await current('메트로놈');
    await editor.press('Enter');
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(/템포맵 편집기/);
    await current('템포맵');
    await home.press('Enter');
    await expect(main.getByRole('heading', { name: '메트로놈', level: 1 })).toBeFocused();
    await page.goBack();
    await current('템포맵');
    await inside();
    await page.goForward();
    await current('메트로놈');
    await inside();
  }
});

test('keeps navigation available when More crosses its width boundary in either direction', async ({
  page,
}) => {
  await page.setViewportSize({ width: 839, height: 900 });
  await page.goto('/feelmyrythm/settings');
  const more = page.getByRole('button', { name: '더보기', exact: true });
  const dialog = page.getByRole('dialog', { name: '더보기' });
  const desktop = page.getByRole('navigation', { name: '주요 메뉴', exact: true });
  await more.press('Enter');
  const tuner = dialog.getByRole('link', { name: '튜너', exact: true });
  await tuner.focus();
  await expect(tuner).toBeFocused();
  await page.setViewportSize({ width: 840, height: 900 });
  await expect(dialog).toBeHidden();
  await expect(desktop.getByRole('link', { name: '튜너', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/tuner$/);
  // Both settings and tuner live under More. Wait for the committed route, not just history.
  await expect(desktop.getByRole('link', { name: '튜너', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.setViewportSize({ width: 839, height: 900 });
  await expect(more).toHaveAttribute('aria-current', 'page');
  await more.press('Enter');
  await expect(dialog.getByRole('link', { name: '튜너', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await dialog.getByRole('link', { name: '설정', exact: true }).press('Enter');
  await expect(page).toHaveURL(/\/settings$/);
  await expect(dialog).toBeHidden();
});

test('reduced motion opens the dialog in its final position from the first frame', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto('/feelmyrythm/settings');
  const more = page.getByRole('button', { name: '더보기', exact: true });
  await expect(more).toBeVisible();
  for (const [width, height] of [
    [390, 780],
    [820, 920],
    [667, 320],
  ] as const) {
    await page.setViewportSize({ width, height });
    await more.press('Enter');
    const menu = page.getByRole('dialog', { name: '더보기' });
    await expect(menu).toHaveCSS('animation-name', 'none');
    await expect(page.locator('.fmr-dialog__overlay')).toHaveCSS('animation-name', 'none');
    const rect = await menu.boundingBox();
    expect(rect).toBeTruthy();
    expect(Math.abs(rect!.x + rect!.width / 2 - width / 2)).toBeLessThan(1);
    const error =
      width < 640 && height > 520
        ? rect!.y + rect!.height - height
        : rect!.y + rect!.height / 2 - height / 2;
    expect(Math.abs(error)).toBeLessThan(1);
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
  }
});
