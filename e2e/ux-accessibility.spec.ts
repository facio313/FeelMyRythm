import { expect, test, type Page } from '@playwright/test';

test('667×375 tuner keeps the note, cents reading, and microphone action visible together', async ({
  page,
}) => {
  await page.setViewportSize({ width: 667, height: 375 });
  await page.goto('/feelmyrythm/tuner');

  const note = page.locator('.tuner-note');
  const cents = page.locator('.tuner-reading strong');
  const action = page.getByRole('button', { name: '튜닝 시작' });
  await expect(note).toBeVisible();
  await expect(cents).toBeVisible();
  await expect(action).toBeVisible();
  await expect(page.getByRole('status', { name: '조율 안내' })).toHaveText('튜닝 시작을 누르세요');
  await expect(page.getByRole('meter', { name: '튜닝 편차' })).toHaveCount(0);
  await expect(page.locator('.tuner-needle')).toHaveCount(0);

  const geometry = await page.evaluate(() => {
    const selectors = ['.tuner-note', '.tuner-reading strong', '.tuner-mic-button'];
    const navigation = document.querySelector('.bottom-nav')?.getBoundingClientRect();
    return selectors.map((selector) => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      return rect
        ? {
            selector,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            left: rect.left,
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight,
            overlapsNavigation: navigation
              ? rect.left < navigation.right &&
                rect.right > navigation.left &&
                rect.top < navigation.bottom &&
                rect.bottom > navigation.top
              : false,
          }
        : null;
    });
  });
  for (const item of geometry) {
    expect(item).not.toBeNull();
    expect(item!.top, `${item!.selector} starts inside the viewport`).toBeGreaterThanOrEqual(0);
    expect(item!.left, `${item!.selector} starts inside the viewport`).toBeGreaterThanOrEqual(0);
    expect(item!.right, `${item!.selector} ends inside the viewport`).toBeLessThanOrEqual(
      item!.viewportWidth + 1,
    );
    expect(item!.bottom, `${item!.selector} ends inside the viewport`).toBeLessThanOrEqual(
      item!.viewportHeight + 1,
    );
    expect(item!.overlapsNavigation, `${item!.selector} avoids fixed navigation`).toBe(false);
  }

  const a440 = page.getByRole('radio', { name: '440' });
  const a442 = page.getByRole('radio', { name: '442' });
  await a440.focus();
  await page.keyboard.press('ArrowRight');
  await expect(a442).toBeFocused();
  await expect(a442).toHaveAttribute('aria-checked', 'true');
});

async function installTunerInput(page: Page, sampleRate = 48_000, delayInput = false) {
  // Provide only the input stream. The app creates its real AudioWorklet,
  // detects the pitch, stabilizes it, and drives the normal screen.
  await page.addInitScript(
    ({ rate, hold }) => {
      const BrowserAudioContext = window.AudioContext;
      window.AudioContext = class extends BrowserAudioContext {
        constructor(options?: AudioContextOptions) {
          super({ ...options, sampleRate: rate });
        }

        override createMediaStreamSource(stream: MediaStream) {
          const source = super.createMediaStreamSource(stream);
          window.addEventListener(
            'stall-test-microphone',
            () => {
              // Drop every input frame while keeping the device track alive.
              source.disconnect();
              document.documentElement.dataset.tunerInput = stream.active ? 'stalled' : 'ended';
            },
            { once: true },
          );
          return source;
        }
      };
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: async () => {
            document.documentElement.dataset.tunerInput = 'preparing';
            let signals = 0;
            document.documentElement.dataset.tunerSignals = String(signals);
            const audio = new AudioContext();
            await audio.resume();
            if (hold) {
              await new Promise<void>((resolve) => {
                window.addEventListener('release-test-microphone', () => resolve(), { once: true });
                document.documentElement.dataset.tunerInput = 'held';
              });
            }
            const oscillator = audio.createOscillator();
            const gain = audio.createGain();
            // Firefox can omit the entire stream at zero gain. Model a quiet
            // live mic well below the detector's 0.01 RMS threshold instead.
            const quietGain = 1e-6;
            gain.gain.value = quietGain;
            const output = audio.createMediaStreamDestination();
            oscillator.connect(gain).connect(output);
            oscillator.start();
            window.addEventListener('tuner-test-tone', ((event: CustomEvent<number>) => {
              if (!output.stream.active) return;
              document.documentElement.dataset.tunerSignals = String(++signals);
              if (event.detail > 0) oscillator.frequency.value = event.detail;
              gain.gain.value = event.detail > 0 ? 0.4 : quietGain;
            }) as EventListener);
            document.documentElement.dataset.tunerInput = 'ready';
            return output.stream;
          },
        },
      });
    },
    { rate: sampleRate, hold: delayInput },
  );
}

async function playTunerInput(page: Page, frequency: number) {
  // The initial silence prompt is rendered before Firefox finishes getUserMedia.
  // Wait for both the fixture listener and the app's input graph, including the worklet.
  await expect(page.locator('html')).toHaveAttribute('data-tuner-input', 'ready');
  await expect(page.getByRole('button', { name: '마이크 끄기' })).toBeEnabled();
  await page.evaluate((value) => {
    window.dispatchEvent(new CustomEvent('tuner-test-tone', { detail: value }));
  }, frequency);
}

for (const sampleRate of [48_000, 96_000]) {
  test(`tuner follows a ${sampleRate} Hz microphone through silence, a low bass string, and fixed A4`, async ({
    page,
  }) => {
    await installTunerInput(page, sampleRate);
    await page.setViewportSize({ width: 667, height: 375 });
    await page.goto('/feelmyrythm/tuner');
    await page.getByRole('button', { name: '튜닝 시작' }).click();
    const status = page.getByRole('status', { name: '조율 안내' });
    const meter = page.getByRole('meter', { name: '튜닝 편차' });
    await expect(status).toContainText('한 음을 길게 연주하세요');
    await expect(meter).toHaveCount(0);

    await playTunerInput(page, 41.2034);
    await expect(status).toContainText('E1 기준. 음정이 맞아요');
    await page.getByRole('combobox', { name: '목표음' }).selectOption('바이올린-A4');
    await playTunerInput(page, 453.4);
    await expect(status).toContainText('A4 기준. 조금 낮추세요');
    await expect(meter).toHaveAttribute('aria-valuetext', /A4 기준 \+5\d\.\d센트/);
    await playTunerInput(page, 438);
    await expect(status).toContainText('조금 높이세요');
    await playTunerInput(page, 440);
    await expect(status).toContainText('A4 기준. 음정이 맞아요');
    await playTunerInput(page, 0);
    await expect(meter).toHaveCount(0);
    await page.getByRole('button', { name: '마이크 끄기' }).click();
    await expect(status).toHaveText('튜닝 시작을 누르세요');
  });
}

test('tuner keeps a sharp and octave together at 200 percent text and describes both sides of a fixed string', async ({
  page,
}) => {
  await installTunerInput(page, 48_000, true);
  await page.setViewportSize({ width: 320, height: 650 });
  await page.goto('/feelmyrythm/tuner');
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  const note = page.locator('.tuner-note');
  const guide = page.getByRole('status', { name: '조율 안내' });
  await expect(note).toMatchAriaSnapshot('- text: 측정한 음 없음');
  await page.getByRole('radio', { name: '442' }).click();
  const target = page.getByRole('combobox', { name: '목표음 (실제 울리는 음)', exact: true });
  await target.selectOption('더블베이스·베이스 기타-E1');
  await expect(page.getByRole('button', { name: '기준음 듣기' })).toHaveAccessibleDescription(
    /E1.*41\.39 Hz/,
  );
  await target.selectOption('바이올린-A4');
  await page.getByRole('button', { name: '튜닝 시작' }).click();
  // Block the microphone before the listener exists. A premature first tone
  // would be lost even though the silence prompt is already on screen.
  await expect(page.locator('html')).toHaveAttribute('data-tuner-input', 'held');
  await Promise.all([
    playTunerInput(page, 469),
    page.evaluate(() => {
      requestAnimationFrame(() => window.dispatchEvent(new Event('release-test-microphone')));
    }),
  ]);
  await expect(page.locator('html')).toHaveAttribute('data-tuner-signals', '1');
  await expect(guide).toContainText('A4 기준. 목표보다 높아요. 줄과 옥타브를 확인하세요');
  await expect(note).toMatchAriaSnapshot('- text: 측정한 음 A 샵, 4옥타브');
  await expect(page.locator('.tuner-card')).toMatchAriaSnapshot(`
    - text: 측정한 음 A 샵, 4옥타브
    - meter "튜닝 편차"
    - status "조율 안내": A4 기준. 목표보다 높아요. 줄과 옥타브를 확인하세요
    - text: /A4 기준 [+][0-9.]+센트/
    - button "마이크 끄기"
  `);
  for (const width of [320, 600, 667]) {
    await page.setViewportSize({ width, height: width === 320 ? 650 : 375 });
    const geometry = await note.evaluate((element) => {
      const name = element.querySelector('.tuner-note__name')!;
      const glyphs = new Range();
      glyphs.selectNodeContents(name);
      const nameBox = glyphs.getBoundingClientRect();
      const octave = new Range();
      octave.selectNodeContents(element.querySelector('.tuner-note__octave')!);
      const octaveBox = octave.getBoundingClientRect();
      const left = Math.min(nameBox.left, octaveBox.left);
      const right = Math.max(nameBox.right, octaveBox.right);
      const top = Math.min(nameBox.top, octaveBox.top);
      const bottom = Math.max(nameBox.bottom, octaveBox.bottom);
      const card = element.closest('.tuner-card')!.getBoundingClientRect();
      const region = document.querySelector('.app-content')!;
      const meter = document.querySelector('.tuner-meter')!.getBoundingClientRect();
      return {
        lines: glyphs.getClientRects().length,
        centerOffset: Math.abs((card.left + card.right - left - right) / 2),
        verticalGap: meter.top - bottom,
        horizontalGap: meter.left - right,
        fitsCard:
          left >= card.left && right <= card.right && top >= card.top && bottom <= card.bottom,
        bounds: {
          left,
          right,
          top,
          bottom,
          cardLeft: card.left,
          cardRight: card.right,
          cardTop: card.top,
          cardBottom: card.bottom,
          meterLeft: meter.left,
          meterTop: meter.top,
        },
        horizontalOverflow: region.scrollWidth - region.clientWidth,
      };
    });
    expect(geometry.lines).toBe(1);
    const bounds = JSON.stringify({ width, ...geometry.bounds });
    expect(geometry.fitsCard, bounds).toBe(true);
    const meterGap = width === 320 ? geometry.verticalGap : geometry.horizontalGap;
    expect(meterGap, bounds).toBeGreaterThanOrEqual(1);
    expect(geometry.horizontalOverflow).toBeLessThanOrEqual(1);
    if (width === 320) expect(geometry.centerOffset).toBeLessThan(1);
  }
  await playTunerInput(page, 221);
  await expect(guide).toContainText('A4 기준. 목표보다 낮아요. 줄과 옥타브를 확인하세요');
  await playTunerInput(page, 442);
  await expect(guide).toContainText('A4 기준. 음정이 맞아요');
  await playTunerInput(page, 0);
  await expect(guide).toHaveText('한 음을 길게 연주하세요');
  await expect(page.getByRole('button', { name: '마이크 끄기' })).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('tuner distinguishes a stalled live device from silence and reconnects on retry', async ({
  page,
}) => {
  await installTunerInput(page);
  await page.goto('/feelmyrythm/tuner');
  await page.getByRole('button', { name: '튜닝 시작' }).click();
  const meter = page.getByRole('meter', { name: '튜닝 편차' });
  const guide = page.getByRole('status', { name: '조율 안내' });
  await playTunerInput(page, 440);
  await expect(guide).toContainText('A4 기준. 음정이 맞아요');
  await expect(meter).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('stall-test-microphone')));
  await expect(page.locator('html')).toHaveAttribute('data-tuner-input', 'stalled');
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('마이크 입력이 끊겼습니다.');
  await expect(alert).toContainText('마이크를 다시 연결해 주세요.');
  await expect(meter).toHaveCount(0);
  await expect(guide).toHaveText('튜닝 시작을 누르세요');
  await alert.getByRole('button', { name: '다시 시도' }).click();
  await playTunerInput(page, 220);
  await expect(guide).toContainText('A3 기준. 음정이 맞아요');
  await expect(meter).toBeVisible();
  await expect(alert).toHaveCount(0);
});

const touchTest = test.extend({ hasTouch: true });

async function installFullscreen(page: Page, response: 'allow' | 'reject') {
  await page.addInitScript((mode) => {
    Object.defineProperty(Document.prototype, 'fullscreenEnabled', {
      configurable: true,
      get: () => true,
    });
    Object.defineProperty(Document.prototype, 'fullscreenElement', {
      configurable: true,
      get: (): Element | null => document.querySelector<HTMLElement>('[data-test-fullscreen]'),
    });
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
      configurable: true,
      value: function (this: HTMLElement) {
        this.dataset.fullscreenRequest = mode;
        if (mode === 'reject')
          return Promise.reject(new DOMException('Blocked', 'NotAllowedError'));
        this.dataset.testFullscreen = 'true';
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      },
    });
    Object.defineProperty(Document.prototype, 'exitFullscreen', {
      configurable: true,
      value: () => {
        document.fullscreenElement?.removeAttribute('data-test-fullscreen');
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      },
    });
  }, response);
}

for (const mode of ['allow', 'reject'] as const) {
  touchTest(
    'stand mode keeps playback through rotation and split view with fullscreen ' +
      (mode === 'allow' ? 'allowed' : 'denied'),
    async ({ page }) => {
      await installFullscreen(page, mode);
      await page.setViewportSize({ width: 1180, height: 820 });
      await page.goto('/feelmyrythm/');
      await page.getByRole('button', { name: '메트로놈 재생' }).tap();
      const stop = page.getByRole('button', { name: '메트로놈 정지' });
      await expect(stop).toBeVisible();
      await page.getByRole('button', { name: '보면대 모드' }).tap();
      const stage = page.locator('.metronome-page');
      await expect(stage).toHaveAttribute('data-fullscreen-request', mode);
      await expect(stage).toHaveClass(/metronome-page--fullscreen/);
      expect(await stage.evaluate((node) => document.fullscreenElement === node)).toBe(
        mode === 'allow',
      );
      const leave = page.getByRole('button', { name: '나가기', exact: true });
      await leave.focus();
      await page.keyboard.press('ArrowLeft');
      await expect(leave).toBeFocused();
      for (const viewport of [
        { width: 1180, height: 820 },
        { width: 820, height: 1180 },
        { width: 600, height: 768 },
      ]) {
        await page.setViewportSize(viewport);
        for (const action of [stop, leave]) {
          await expect(action).toBeInViewport({ ratio: 0.99 });
          await action.tap({ trial: true });
        }
      }
      await leave.tap();
      await expect(stage).not.toHaveClass(/metronome-page--fullscreen/);
      await expect(page.locator('.bottom-nav')).not.toHaveAttribute('inert', '');
      await stop.tap();
      await expect(page.getByRole('button', { name: '메트로놈 재생' })).toBeEnabled();
    },
  );
}

touchTest(
  'stand mode removes hidden controls from focus and exits on a touch double-tap',
  async ({ page }) => {
    await installFullscreen(page, 'allow');
    await page.goto('/feelmyrythm/');

    await expect(page).toHaveTitle('메트로놈 · FeelMyRythm');
    await expect(page.locator('#main-content main')).toHaveCount(0);
    await expect(page.getByRole('region', { name: '메트로놈 상태' })).toBeVisible();
    await page.getByRole('button', { name: '보면대 모드' }).click();
    await expect(page.locator('.metronome-page')).toHaveClass(/metronome-page--fullscreen/);
    await expect(page.locator('.metronome-page')).toHaveCSS('border-radius', '0px');
    await expect(page.locator('.metronome-number')).toBeHidden();
    await expect(page.locator('.metronome-mobile-controls')).toBeHidden();
    await expect(page.locator('.tap-tempo-panel')).toBeHidden();
    const idleBackground = await page.locator('.metronome-page').evaluate((element) => {
      const probe = document.createElement('div');
      probe.style.backgroundColor = 'var(--bg)';
      document.body.append(probe);
      const expected = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { actual: getComputedStyle(element).backgroundColor, expected };
    });
    expect(idleBackground.actual).toBe(idleBackground.expected);

    for (const selector of ['.skip-link', '.topbar', '.sidebar', '.bottom-nav']) {
      await expect(page.locator(selector)).toHaveAttribute('inert', '');
      await expect(page.locator(selector)).toHaveAttribute('aria-hidden', 'true');
    }

    for (const selector of [
      '.metronome-heading__editor',
      '.metronome-heading__short-settings',
      '.bpm-display > button',
      '.bpm-steppers',
      '.quick-settings',
      '.metronome-settings',
    ]) {
      await expect(page.locator(selector)).toHaveAttribute('inert', '');
      const descendantAcceptedFocus = await page.locator(selector).evaluate((container) => {
        const control = container.matches('button, input, select')
          ? (container as HTMLElement)
          : container.querySelector<HTMLElement>('button, input, select');
        control?.focus();
        return document.activeElement === control;
      });
      expect(descendantAcceptedFocus, `${selector} descendants stay out of focus`).toBe(false);
    }
    await expect(page.locator('.bpm-display > button > small')).toHaveCount(0);
    await expect(page.locator('.metronome-heading .performance-context')).toHaveCount(0);
    await expect(page.locator('.metronome-stage .performance-context')).toBeVisible();
    await expect(page.locator('.metronome-stage .bpm-display')).toBeVisible();
    await expect(page.locator('.metronome-settings')).toHaveCSS('display', 'none');
    await expect(page.locator('.bpm-steppers')).toHaveCSS('display', 'none');
    await expect(page.locator('.quick-settings')).toHaveCSS('display', 'none');

    for (const viewport of [
      { width: 320, height: 256 },
      { width: 480, height: 320 },
      { width: 256, height: 480 },
      { width: 375, height: 480 },
      { width: 600, height: 375 },
      { width: 768, height: 375 },
      { width: 600, height: 480 },
      { width: 768, height: 480 },
      { width: 840, height: 390 },
      { width: 1_024, height: 390 },
      { width: 768, height: 701 },
      { width: 839, height: 820 },
    ]) {
      for (const withStatus of [false, true]) {
        await page.setViewportSize(viewport);
        await expect(page.locator('.metronome-number')).toBeHidden();
        await expect(page.locator('.metronome-mobile-controls')).toBeHidden();
        await expect(page.locator('.tap-tempo-panel')).toBeHidden();
        const geometry = await page.locator('.metronome-page').evaluate((container, addStatus) => {
          container.querySelector('#fullscreen-test-status')?.remove();
          const stage = container.querySelector<HTMLElement>('.metronome-stage');
          const controls = container.querySelector<HTMLElement>('.metronome-controls');
          const play = container.querySelector<HTMLElement>('.play-button');
          const heading = container.querySelector<HTMLElement>('.metronome-heading');
          const visualizer = container.querySelector<HTMLElement>('.metronome-visualizer');
          const bpm = container.querySelector<HTMLElement>('.bpm-display');
          const context = stage?.querySelector<HTMLElement>('.performance-context');
          if (!stage || !controls || !play || !heading || !visualizer || !bpm || !context) {
            throw new Error('Fullscreen metronome regions are missing');
          }
          let status: HTMLElement | null = null;
          if (addStatus) {
            status = document.createElement('div');
            status.id = 'fullscreen-test-status';
            status.className = 'metronome-map-status';
            status.textContent = '오프라인 캐시 상태';
            container.insertBefore(status, stage);
          }
          const pageRect = container.getBoundingClientRect();
          const headingRect = heading.getBoundingClientRect();
          const statusRect = status?.getBoundingClientRect();
          const stageRect = stage.getBoundingClientRect();
          const visualizerRect = visualizer.getBoundingClientRect();
          const bpmRect = bpm.getBoundingClientRect();
          const contextRect = context.getBoundingClientRect();
          const controlsRect = controls.getBoundingClientRect();
          const playRect = play.getBoundingClientRect();
          return {
            bpmBottom: bpmRect.bottom,
            bpmTop: bpmRect.top,
            contextBottom: contextRect.bottom,
            contextTop: contextRect.top,
            controlsLeft: controlsRect.left,
            controlsRight: controlsRect.right,
            controlsTop: controlsRect.top,
            headingBottom: headingRect.bottom,
            pageLeft: pageRect.left,
            pageRight: pageRect.right,
            playCenterDelta: Math.abs(
              playRect.left + playRect.width / 2 - (pageRect.left + pageRect.width / 2),
            ),
            rowCount: getComputedStyle(container).gridTemplateRows.split(' ').length,
            stageBottom: stageRect.bottom,
            stageHeight: stageRect.height,
            stageTop: stageRect.top,
            statusBottom: statusRect?.bottom ?? null,
            statusTop: statusRect?.top ?? null,
            visualizerBottom: visualizerRect.bottom,
            visualizerTop: visualizerRect.top,
          };
        }, withStatus);
        expect(geometry.pageLeft).toBeGreaterThanOrEqual(0);
        expect(geometry.pageRight).toBeLessThanOrEqual(viewport.width);
        expect(geometry.controlsLeft).toBeGreaterThanOrEqual(geometry.pageLeft);
        expect(geometry.controlsRight).toBeLessThanOrEqual(geometry.pageRight);
        expect(geometry.rowCount).toBe(withStatus ? 4 : 3);
        expect(geometry.stageHeight).toBeGreaterThan(0);
        expect(geometry.headingBottom).toBeLessThanOrEqual(
          (geometry.statusTop ?? geometry.stageTop) + 1,
        );
        if (withStatus) {
          expect(geometry.statusBottom).not.toBeNull();
          expect(geometry.statusBottom!).toBeLessThanOrEqual(geometry.stageTop + 1);
        }
        expect(geometry.headingBottom).toBeLessThanOrEqual(geometry.visualizerTop + 1);
        expect(geometry.visualizerBottom).toBeLessThanOrEqual(geometry.bpmTop + 1);
        expect(geometry.bpmBottom).toBeLessThanOrEqual(geometry.contextTop + 1);
        expect(geometry.contextBottom).toBeLessThanOrEqual(geometry.controlsTop + 1);
        expect(geometry.stageBottom).toBeLessThanOrEqual(geometry.controlsTop + 1);
        expect(geometry.playCenterDelta).toBeLessThanOrEqual(1);
        if (viewport.height <= 319) {
          await expect(page.locator('.metronome-page')).toHaveCSS('overflow-y', 'auto');
        }
      }
    }

    await page.locator('#fullscreen-test-status').evaluate((element) => element.remove());

    const stage = page.locator('.metronome-visualizer');
    await stage.scrollIntoViewIfNeeded();
    const points = await stage.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const y = Math.round(box.top + box.height / 2);
      const left = Math.round(box.left + box.width * 0.3);
      const right = Math.round(box.left + box.width * 0.7);
      return {
        left,
        right,
        y,
        hits: [left, right, left + 3].map((x) => node.contains(document.elementFromPoint(x, y))),
      };
    });
    expect(points.hits).toEqual([true, true, true]);
    expect(points.right - points.left).toBeGreaterThan(32);
    await page.touchscreen.tap(points.left, points.y);
    await page.touchscreen.tap(points.right, points.y);
    await expect(page.locator('.metronome-page')).toHaveClass(/metronome-page--fullscreen/);
    await page.touchscreen.tap(points.left, points.y);
    await page.touchscreen.tap(points.left + 3, points.y);
    await expect(page.locator('.metronome-page')).not.toHaveClass(/metronome-page--fullscreen/);
    for (const selector of ['.skip-link', '.topbar', '.sidebar', '.bottom-nav']) {
      await expect(page.locator(selector)).not.toHaveAttribute('inert', '');
      await expect(page.locator(selector)).not.toHaveAttribute('aria-hidden', 'true');
    }
  },
);

test('saved light theme is applied at boot and login errors stay field-linked at 256px', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('fmr.theme', 'light'));
  await page.setViewportSize({ width: 256, height: 568 });
  await page.goto('/feelmyrythm/');

  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('.topbar')).toBeHidden();
  expect(
    await page.locator('.bottom-nav').evaluate((node) => getComputedStyle(node).backgroundColor),
  ).toBe('rgba(250, 248, 243, 0.96)');
  expect(
    Number.parseFloat(
      await page
        .locator('.bottom-nav__link')
        .first()
        .evaluate((node) => getComputedStyle(node).fontSize),
    ),
  ).toBeGreaterThanOrEqual(11);

  await page.goto('/feelmyrythm/login');
  await expect(page).toHaveTitle('로그인 · FeelMyRythm');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  const email = page.getByLabel('이메일', { exact: true });
  const password = page.getByLabel('비밀번호', { exact: true });
  await expect(email).toHaveAttribute('aria-describedby', 'auth-email-description');
  await expect(password).toHaveAttribute('aria-describedby', 'auth-password-description');

  const overflow = await page.evaluate(() =>
    Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
  );
  expect(overflow).toBeLessThanOrEqual(1);
});

test('mobile More keeps account and theme controls available and preserves theme across reload', async ({
  page,
}) => {
  await page.setViewportSize({ width: 256, height: 568 });
  await page.goto('/feelmyrythm/');

  await expect(page.locator('.topbar')).toBeHidden();
  await page.getByRole('button', { name: '더보기', exact: true }).click();
  const more = page.getByRole('dialog', { name: '더보기', exact: true });
  await expect(more).toBeVisible();
  await expect(more.getByRole('link', { name: '← Bonifacio' })).toHaveAttribute(
    'href',
    'https://bonifacio.work/',
  );
  await expect(more.getByRole('link', { name: '설정', exact: true })).toBeVisible();
  await expect(more.getByRole('link', { name: '로그인', exact: true })).toHaveAttribute(
    'href',
    '/feelmyrythm/login',
  );
  const toggle = more.getByRole('button', { name: '라이트 테마로 전환' });
  await expect(toggle).toBeVisible();
  const toggleBounds = await toggle.boundingBox();
  expect(toggleBounds).not.toBeNull();
  expect(toggleBounds!.width).toBeGreaterThanOrEqual(44);
  expect(toggleBounds!.height).toBeGreaterThanOrEqual(44);
  await toggle.click();

  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#FAF8F3');
  expect(await page.evaluate(() => localStorage.getItem('fmr.theme'))).toBe('light');
  await more.getByRole('link', { name: '설정', exact: true }).click();
  await expect(page).toHaveURL(/\/feelmyrythm\/settings$/);
  await expect(more).toBeHidden();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: '더보기', exact: true }).click();
  await expect(more.getByRole('button', { name: '다크 테마로 전환' })).toBeVisible();
  await more.getByRole('button', { name: '닫기', exact: true }).click();
  await page.setViewportSize({ width: 839, height: 844 });
  await expect(page.locator('.topbar')).toBeHidden();
  await page.setViewportSize({ width: 840, height: 844 });
  await expect(page.locator('.topbar')).toBeVisible();
  await expect(
    page.locator('.topbar').getByRole('button', { name: '다크 테마로 전환' }),
  ).toBeVisible();
});

test('selected semantic text and control pairs keep WCAG AA contrast in both themes', async ({
  page,
}) => {
  await page.goto('/feelmyrythm/');

  for (const theme of ['dark', 'light'] as const) {
    const ratios = await page.locator('html').evaluate((root, selectedTheme) => {
      root.dataset.theme = selectedTheme;
      const styles = getComputedStyle(root);
      const rgb = (token: string) => {
        const value = styles.getPropertyValue(token).trim();
        const hex = value.replace('#', '');
        const channels =
          hex.length === 3
            ? [...hex].map((channel) => Number.parseInt(`${channel}${channel}`, 16))
            : [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
        return channels.map((channel) => channel / 255);
      };
      const luminance = (token: string) =>
        rgb(token)
          .map((channel) =>
            channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
          )
          .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
      const contrast = (foreground: string, background: string) => {
        const lighter = Math.max(luminance(foreground), luminance(background));
        const darker = Math.min(luminance(foreground), luminance(background));
        return (lighter + 0.05) / (darker + 0.05);
      };

      return {
        text: {
          accentOnBackground: contrast('--accent', '--bg'),
          accentOnSurface: contrast('--accent', '--surface'),
          primaryOnBackground: contrast('--text', '--bg'),
          primaryOnSurface: contrast('--text', '--surface'),
          primaryOnRaised: contrast('--text', '--surface-raised'),
          secondaryOnBackground: contrast('--text-secondary', '--bg'),
          secondaryOnSurface: contrast('--text-secondary', '--surface'),
          secondaryOnRaised: contrast('--text-secondary', '--surface-raised'),
          mutedOnBackground: contrast('--text-muted', '--bg'),
          mutedOnSurface: contrast('--text-muted', '--surface'),
          mutedOnRaised: contrast('--text-muted', '--surface-raised'),
          textOnAccent: contrast('--on-accent', '--accent'),
          dangerButton: contrast('--on-danger', '--danger-fill'),
          dangerBadge: contrast('--danger', '--surface-raised'),
        },
        nonText: {
          controlBorderOnRaised: contrast('--control-border', '--surface-raised'),
          controlBorderOnSurface: contrast('--control-border', '--surface'),
          progressTrackOnBackground: contrast('--control-border', '--bg'),
        },
      };
    }, theme);

    for (const [pair, ratio] of Object.entries(ratios.text)) {
      expect(ratio, `${theme} ${pair} contrast`).toBeGreaterThanOrEqual(4.5);
    }
    for (const [pair, ratio] of Object.entries(ratios.nonText)) {
      expect(ratio, `${theme} ${pair} contrast`).toBeGreaterThanOrEqual(3);
    }
  }
});
