import { expect, test } from '@playwright/test';

type ReferenceProbe = {
  tones: OscillatorNode[];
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
