import { expect, test } from '@playwright/test';

type ReferenceProbe = {
  tones: OscillatorNode[];
  inputs: OscillatorNode[];
  analysers: AnalyserNode[];
  tracks: MediaStreamTrack[];
  denyInput: boolean;
  attempts: number;
};
declare global {
  interface Window {
    tunerReferenceProbe: ReferenceProbe;
    failedTunerContext?: AudioContext;
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const OriginalContext = window.AudioContext;
    const probe: ReferenceProbe = {
      tones: [],
      inputs: [],
      analysers: [],
      tracks: [],
      denyInput: false,
      attempts: 0,
    };
    Object.assign(window, { tunerReferenceProbe: probe });
    window.AudioContext = class extends OriginalContext {
      override createGain() {
        const gain = super.createGain();
        const tap = this.createAnalyser();
        tap.fftSize = 8192;
        gain.connect(tap);
        probe.analysers.push(tap);
        return gain;
      }
      override createOscillator() {
        const tone = super.createOscillator();
        probe.tones.push(tone);
        return tone;
      }
    };
    // WebKit may expose a different MediaDevices wrapper during navigation. Own the getter
    // on this isolated test navigator so no browser request can reach physical hardware.
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => {
          probe.attempts++;
          if (probe.denyInput) throw new DOMException('Test permission denied', 'NotAllowedError');
          const input = new OriginalContext();
          await input.resume();
          const signal = input.createOscillator();
          signal.frequency.value = 440;
          probe.inputs.push(signal);
          const microphone = input.createMediaStreamDestination();
          signal.connect(microphone);
          signal.start();
          probe.tracks.push(...microphone.stream.getAudioTracks());
          return microphone.stream;
        },
      },
    });
  });
  await page.goto('/feelmyrythm/tuner');
});

test('plays the calibrated A or selected string and closes after four seconds without requesting a microphone', async ({
  page,
}) => {
  const play = page.getByRole('button', { name: '기준음 듣기' });
  await expect(play).toHaveAccessibleDescription(/A4.*440 Hz.*4초/);
  await play.focus();
  await page.keyboard.press('Space');
  const stop = page.getByRole('button', { name: '기준음 끄기' });
  await expect(stop).toBeFocused();
  const pitch = () => page.evaluate(() => window.tunerReferenceProbe.tones[0]?.frequency.value);
  const rendered = () =>
    page.evaluate(() => {
      const analyser = window.tunerReferenceProbe.analysers[0]!;
      const samples = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(samples);
      const crossings: number[] = [];
      let peak = 0;
      for (let i = 1; i < samples.length; i++) {
        const a = samples[i - 1]!,
          b = samples[i]!;
        peak = Math.max(peak, Math.abs(b));
        if (a < 0 && b >= 0) crossings.push(i - b / (b - a));
      }
      const frequency =
        crossings.length >= 3
          ? ((crossings.length - 1) * analyser.context.sampleRate) /
            (crossings.at(-1)! - crossings[0]!)
          : 0;
      return { peak, frequency };
    });
  await expect.poll(async () => (await rendered()).frequency).toBeCloseTo(440, 0);
  const { peak } = await rendered();
  expect(peak).toBeGreaterThan(0.02);
  expect(peak).toBeLessThan(0.07);
  await expect.poll(pitch).toBe(440);
  await page.getByRole('radio', { name: '442' }).click();
  await expect.poll(pitch).toBeCloseTo(442, 1);
  await page.getByRole('combobox', { name: '목표음' }).selectOption('더블베이스·베이스 기타-E1');
  const expected = 442 * 2 ** ((28 - 69) / 12);
  await expect.poll(pitch).toBeCloseTo(expected, 1);
  await expect.poll(async () => (await rendered()).frequency).toBeCloseTo(expected, 0);
  await expect(stop).toHaveAccessibleDescription(/E1.*41\.39 Hz/);
  await expect(play).toBeVisible({ timeout: 6500 });
  expect(
    await page.evaluate(() => {
      const { tones, tracks } = window.tunerReferenceProbe;
      return { count: tones.length, context: tones[0]?.context.state, microphones: tracks.length };
    }),
  ).toEqual({ count: 1, context: 'closed', microphones: 0 });
});

test('reads written wind notes at concert pitch and preserves the fixed-string and reference-tone controls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 650 });
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  const input = page.getByRole('button', { name: '튜닝 시작' });
  const meter = page.getByRole('meter', { name: '튜닝 편차' });
  const details = page.locator('.tuner-signal summary');
  const notation = page.getByLabel('음이름 표시', { exact: true });
  const displayed = page.locator('.tuner-note');
  const target = page.getByRole('combobox', { name: '목표음 (실제 울리는 음)', exact: true });
  const reference = page.getByRole('button', { name: '기준음 듣기' });
  const playHz = (hz: number) =>
    page.evaluate((f) => {
      window.tunerReferenceProbe.inputs.at(-1)!.frequency.value = f;
    }, hz);
  await input.click();
  await expect(displayed).toHaveText(/측정한 음 A, 4옥타브/);
  await details.click();
  await expect(notation).toHaveValue('concert');
  await page.getByRole('radio', { name: '442' }).click();
  const frequency = (midi: number) => 442 * 2 ** ((midi - 69) / 12);
  for (const [mode, midi, actual, writtenA] of [
    ['bb', 70, 'A 샵 4', 'B4'],
    ['f-horn', 65, 'F4', 'E5'],
    ['eb-alto', 63, 'D 샵 4', 'F 샵 5'],
    ['bb-tenor', 58, 'A 샵 3', 'B5'],
  ] as const) {
    await notation.selectOption(mode);
    const played = frequency(midi) * 2 ** (10 / 1200);
    await playHz(played);
    await expect(displayed).toHaveText(/기보음 C, 5옥타브/);
    await expect(meter).toHaveAttribute(
      'aria-valuetext',
      new RegExp('기보 C5 · 실음 ' + actual + ' 기준'),
    );
    await expect
      .poll(async () => Number(await meter.getAttribute('aria-valuenow')))
      .toBeCloseTo(10, 0);
    await expect
      .poll(async () => parseFloat(await page.locator('.tuner-signal p').innerText()))
      .toBeCloseTo(played, 0);
    await expect(reference).toHaveAccessibleDescription(
      '실음 A4 · 기보 ' + writtenA + ' · 442 Hz · 4초',
    );
  }
  const bounds = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth,
    controls: [
      '.tuner-mic-button',
      '#tuner-notation',
      '#tuner-accidental',
      '.tuner-note__name',
      '.tuner-note__octave',
    ].map((s) => {
      const r = document.querySelector(s)!.getBoundingClientRect();
      return [r.left, r.right];
    }),
  }));
  expect(bounds.content).toBeLessThanOrEqual(bounds.width + 1);
  for (const [left, right] of bounds.controls) {
    expect(left).toBeGreaterThanOrEqual(-1);
    expect(right).toBeLessThanOrEqual(bounds.width + 1);
  }
  const live = page.getByRole('status', { name: '조율 안내' });
  await expect(live).toContainText('기보 C5 기준. 조금 낮추세요');
  await reference.click();
  await expect
    .poll(() => page.evaluate(() => window.tunerReferenceProbe.tones.at(-1)?.frequency.value))
    .toBe(442);
  await page.getByRole('button', { name: '기준음 끄기' }).click();
  await target.selectOption('첼로-A3');
  await expect(notation).toHaveCount(0);
  await playHz(221);
  await expect(displayed).toHaveText(/측정한 음 A, 3옥타브/);
  await expect(reference).toHaveAccessibleDescription('A3 · 221 Hz · 4초');
  await target.selectOption('auto');
  await expect(notation).toHaveValue('bb-tenor');
  await page.reload();
  await details.click();
  await expect(notation).toHaveValue('bb-tenor');
  await notation.selectOption('concert');
  await page.reload();
  await details.click();
  await expect(notation).toHaveValue('concert');
  await expect(reference).toHaveAccessibleDescription('A4 · 442 Hz · 4초');
});

test('mutes microphone analysis during the reference and respects a later microphone stop', async ({
  page,
}) => {
  await page.getByRole('button', { name: '튜닝 시작' }).click();
  await expect(page.getByRole('meter')).toBeVisible();
  await page.getByRole('button', { name: '기준음 듣기' }).click();
  await expect(page.getByRole('status', { name: '조율 안내' })).toContainText(
    '마이크 측정 일시정지',
  );
  await expect(page.getByRole('meter')).toHaveCount(0);
  const trackState = () =>
    page.evaluate(() => window.tunerReferenceProbe.tracks.map((t) => [t.enabled, t.readyState]));
  await expect.poll(trackState).toEqual([[false, 'live']]);
  await page.getByRole('button', { name: '기준음 끄기' }).click();
  await expect(page.getByRole('meter')).toBeVisible();
  await expect.poll(trackState).toEqual([[true, 'live']]);
  await page.getByRole('button', { name: '기준음 듣기' }).click();
  await page.getByRole('button', { name: '마이크 끄기' }).click();
  await page.getByRole('button', { name: '기준음 끄기' }).click();
  await expect(page.getByRole('button', { name: '튜닝 시작' })).toBeEnabled();
  await expect.poll(trackState).toEqual([[false, 'ended']]);
  await expect(page.getByRole('meter')).toHaveCount(0);
});

test('stops output on background and route exit, and keeps rapid toggles to one oscillator', async ({
  page,
}) => {
  const play = page.getByRole('button', { name: '기준음 듣기' });
  await play.dblclick();
  await expect(play).toBeEnabled();
  const states = () =>
    page.evaluate(() => window.tunerReferenceProbe.tones.map((t) => t.context.state));
  await expect.poll(states).toEqual(['closed']);
  await play.click();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(states).toEqual(['closed', 'closed']);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await play.click();
  await page.getByRole('link', { name: '메트로놈', exact: true }).first().click();
  await expect.poll(states).toEqual(['closed', 'closed', 'closed']);
});

test('closes a failed output context and restores a previously enabled microphone after tab visibility returns', async ({
  page,
}) => {
  await page.getByRole('button', { name: '튜닝 시작' }).click();
  await expect(page.getByRole('meter')).toBeVisible();
  await page.evaluate(() => {
    const WorkingContext = window.AudioContext;
    window.AudioContext = class extends WorkingContext {
      override createOscillator(): OscillatorNode {
        Object.assign(window, { failedTunerContext: this });
        window.AudioContext = WorkingContext;
        throw new DOMException('Audio output unavailable', 'NotSupportedError');
      }
    };
  });
  const play = page.getByRole('button', { name: '기준음 듣기' });
  await play.click();
  await expect(page.getByRole('alert')).toContainText('기준음을 재생할 수 없어요');
  await expect.poll(() => page.evaluate(() => window.failedTunerContext?.state)).toBe('closed');
  await expect(page.getByRole('meter')).toBeVisible();
  await play.click();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect
    .poll(() => page.evaluate(() => window.tunerReferenceProbe.tracks.map((t) => t.readyState)))
    .toEqual(['ended']);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByRole('meter')).toBeVisible();
  expect(
    await page.evaluate(() => window.tunerReferenceProbe.tracks.map((t) => t.readyState)),
  ).toEqual(['ended', 'live']);
  await expect(play).toBeEnabled();
});

test('keeps the reference usable after a microphone denial and retries only on request', async ({
  page,
}) => {
  await page.evaluate(() => {
    window.tunerReferenceProbe.denyInput = true;
  });
  await page.getByRole('button', { name: '튜닝 시작' }).click();
  await expect(page.getByRole('alert')).toContainText('마이크 권한을 허용');
  await page.getByRole('button', { name: '기준음 듣기' }).click();
  await expect(page.getByRole('button', { name: '기준음 끄기' })).toBeVisible();
  await expect(page.getByRole('meter')).toHaveCount(0);
  expect(await page.evaluate(() => window.tunerReferenceProbe.attempts)).toBe(1);
  await page.getByRole('button', { name: '기준음 끄기' }).click();
  await page.evaluate(() => {
    window.tunerReferenceProbe.denyInput = false;
  });
  await page.getByRole('button', { name: '다시 시도' }).click();
  await expect(page.getByRole('meter')).toBeVisible();
  expect(await page.evaluate(() => window.tunerReferenceProbe.attempts)).toBe(2);
});

test('switches the same concert and written notes between sharps and flats and remembers the choice', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 650 });
  const details = page.locator('.tuner-signal summary'),
    spelling = page.getByLabel('임시표 표기', { exact: true }),
    notation = page.getByLabel('음이름 표시', { exact: true });
  const note = page.locator('.tuner-note__name'),
    spoken = page.locator('.tuner-note .sr-only'),
    meter = page.getByRole('meter'),
    live = page.getByRole('status', { name: '조율 안내' }),
    reference = page.getByRole('button', { name: '기준음 듣기' });
  await page.getByRole('button', { name: '튜닝 시작' }).click();
  await details.click();
  await expect(spelling).toHaveValue('sharp');
  const play = (midi: number) =>
    page.evaluate((n) => {
      window.tunerReferenceProbe.inputs.at(-1)!.frequency.value =
        440 * 2 ** ((n - 69) / 12 + 8 / 1200);
    }, midi);
  await play(70);
  await expect(note).toHaveText('A♯');
  const frequency = page.locator('.tuner-signal p');
  await spelling.selectOption('flat');
  await expect(note).toHaveText('B♭');
  await expect(spoken).toContainText('측정한 음 B 플랫, 4옥타브');
  await expect(meter).toHaveAttribute('aria-valuetext', /B 플랫 4 기준/);
  await expect(live).toHaveText('B 플랫 4 기준. 조금 낮추세요');
  await expect
    .poll(async () => Number(await meter.getAttribute('aria-valuenow')))
    .toBeCloseTo(8, 0);
  await expect
    .poll(async () => parseFloat(await frequency.innerText()))
    .toBeCloseTo(440 * 2 ** (1 / 12 + 8 / 1200), 0);
  await notation.selectOption('bb');
  await play(71);
  await expect(note).toHaveText('D♭');
  await expect(spoken).toContainText('기보음 D 플랫, 5옥타브, 실음 B4');
  await expect(meter).toHaveAttribute('aria-valuetext', /기보 D 플랫 5 · 실음 B4 기준/);
  await expect(live).toHaveText('기보 D 플랫 5 기준. 조금 낮추세요');
  await notation.selectOption('eb-alto');
  await expect(reference).toHaveAccessibleDescription('실음 A4 · 기보 G 플랫 5 · 440 Hz · 4초');
  await page.reload();
  await details.click();
  await expect(spelling).toHaveValue('flat');
  await spelling.selectOption('sharp');
  await expect(reference).toHaveAccessibleDescription('실음 A4 · 기보 F 샵 5 · 440 Hz · 4초');
  await page.reload();
  await details.click();
  await expect(spelling).toHaveValue('sharp');
});
