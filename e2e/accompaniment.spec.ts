import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

declare global {
  interface Window {
    scoreTestClicks: number[];
    scoreTestContext?: BaseAudioContext;
    scoreTestOutput?: AnalyserNode;
    scoreTestCursor: Array<{ label: string; audioTime: number }>;
    scoreTestTones: Array<{ frequency: number; at: number }>;
    scoreTestVisits: string[];
  }
}

async function observeScheduledAudio(page: Page) {
  await page.addInitScript(() => {
    // The first gain is the master bus of this score audio engine. Sample its output on a parallel branch.
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Preserve the native receiver.
    const createGain = AudioContext.prototype.createGain;
    AudioContext.prototype.createGain = function () {
      const gain = createGain.call(this);
      if (!window.scoreTestOutput) {
        const analyser = this.createAnalyser();
        analyser.fftSize = 8192;
        gain.connect(analyser);
        window.scoreTestOutput = analyser;
      }
      return gain;
    };
    const observed: Array<{ frequency: number; at: number }> = [];
    const clicks: number[] = [];
    Object.assign(window, { scoreTestTones: observed, scoreTestClicks: clicks });
    // eslint-disable-next-line @typescript-eslint/unbound-method -- The wrapper forwards the original audio node as its receiver.
    const startTone = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (when = 0) {
      window.scoreTestContext = this.context;
      observed.push({ frequency: this.frequency.value, at: when });
      startTone.call(this, when);
    };
    // eslint-disable-next-line @typescript-eslint/unbound-method -- The wrapper forwards the original audio node as its receiver.
    const startClick = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      clicks.push(args[0] ?? 0);
      startClick.apply(this, args);
    };
  });
}

test('opens a compressed duet, seeks a written measure and schedules only the chosen part after the count-in', async ({
  page,
}) => {
  await observeScheduledAudio(page);
  await page.goto('/feelmyrythm/scores');
  await page
    .getByLabel('가져올 악보 파일')
    .setInputFiles(fileURLToPath(new URL('./fixtures/duet.mxl', import.meta.url)));
  await page.getByText('반주 파트 · 클릭만').click();
  await page.getByRole('checkbox', { name: 'Piano', exact: true }).check();
  await expect(page.getByRole('checkbox', { name: 'Flute', exact: true })).not.toBeChecked();
  const index = page.getByRole('navigation', { name: '1페이지 마디 선택' });
  await expect(index.getByRole('button')).toHaveCount(8);
  await index.getByRole('button', { name: '3마디', exact: true }).click();
  await expect(index.getByRole('button', { name: '3마디', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await index.evaluate((nav) => {
    const visited: string[] = [];
    Object.assign(window, { scoreTestVisits: visited });
    new MutationObserver(() => {
      const label = nav.querySelector('[aria-current="true"]')?.textContent;
      if (label) visited.push(label);
    }).observe(nav, { subtree: true, attributes: true, attributeFilter: ['aria-current'] });
  });
  await page.getByRole('button', { name: '이 마디부터 재생' }).click();
  await expect(page.getByRole('button', { name: '악보 재생 정지' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scoreTestVisits)).toContain('4마디');
  await page.getByRole('button', { name: '악보 재생 정지' }).click();
  const { tones, clicks } = await page.evaluate(() => {
    return { tones: window.scoreTestTones, clicks: window.scoreTestClicks };
  });
  expect(tones.length).toBeGreaterThanOrEqual(2);
  expect(tones.every((tone) => Math.abs(tone.frequency - 440) < 0.01)).toBe(true);
  expect(tones[0]!.at - clicks[0]!).toBeCloseTo(0.8, 2);
  expect(clicks.some((time) => Math.abs(time - tones[0]!.at) < 0.002)).toBe(true);
  const count = tones.length;
  await page.getByRole('button', { name: '악보 확대' }).click();
  await expect(index.getByRole('button')).toHaveCount(8);
  expect(await page.evaluate(() => window.scoreTestTones.length)).toBe(count);
});

test('restores a named PDF practice version with its part, tempo map, pickup setting and companion after unlinking', async ({
  page,
}) => {
  await observeScheduledAudio(page);
  await page.goto('/feelmyrythm/tuner');
  await page.getByRole('radio', { name: '442', exact: true }).click();
  await page.goto('/feelmyrythm/scores');
  await page
    .getByLabel('가져올 악보 파일')
    .setInputFiles(fileURLToPath(new URL('./fixtures/duet.pdf', import.meta.url)));
  const canvas = page.locator('.score-canvas');
  await expect(canvas).toBeVisible();
  await page.getByText('반주 파일 연결', { exact: true }).click();
  await page
    .getByLabel('연결할 반주 파일')
    .setInputFiles(fileURLToPath(new URL('./fixtures/duet.mxl', import.meta.url)));
  await expect(page.getByText('반주와 박자표를 함께 연결했습니다.')).toBeVisible();
  await page.getByText('반주 파트 · 클릭만').click();
  await page.getByRole('checkbox', { name: 'Piano', exact: true }).check();
  await page.getByText('반주 기준음 · A4 442 Hz', { exact: true }).click();
  await page.getByLabel('반주 A4 기준음').selectOption('415');
  expect(await page.evaluate(() => localStorage.getItem('fmr.tuner.a4'))).toBe('442');
  const currentMeasure = page.getByLabel('현재 마디', { exact: true });
  const tools = page.getByRole('button', { name: '악보 도구', exact: true });
  const compactTools = await tools.isVisible();
  if (compactTools) await tools.click();
  await currentMeasure.fill('3');
  if (compactTools) await tools.click();
  await page.getByText('내 연습 라이브러리', { exact: true }).click();
  await page.getByText('연습 속도 · 100%', { exact: true }).click();
  await page.getByRole('slider', { name: '연습 속도 (%)' }).fill('65');
  await page.getByLabel('연습 버전 이름').fill('목요일 듀엣');
  await page.getByLabel('그룹', { exact: true }).fill('실내악');
  await page.getByRole('textbox', { name: /^태그/ }).fill('연습, 초견');
  // Touch the text side of the label, which is the full-sized activation target.
  const countInLabel = page.locator('label').filter({ hasText: '시작 전 예비박' });
  const labelSize = await countInLabel.boundingBox();
  expect(labelSize?.height).toBeGreaterThanOrEqual(44);
  expect(labelSize?.width).toBeGreaterThanOrEqual(44);
  await countInLabel.click({ position: { x: labelSize!.width - 6, y: labelSize!.height / 2 } });
  await expect(page.getByLabel('시작 전 예비박')).not.toBeChecked();
  await page.getByRole('button', { name: '현재 설정을 버전으로 저장' }).click();
  await expect(page.getByRole('button', { name: '목요일 듀엣 버전 열기' })).toBeVisible();
  await page.getByRole('button', { name: '반주 연결 해제' }).click();
  await expect(page.getByText('반주 연결 해제', { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(canvas).toBeVisible();
  await page.getByText('내 연습 라이브러리', { exact: true }).click();
  const search = page.getByRole('searchbox', { name: '연습 버전 검색' });
  await search.fill('없는 곡');
  await expect(page.getByText('조건에 맞는 연습 버전이 없습니다.')).toBeVisible();
  await search.fill('Flute');
  await expect(page.getByText('조건에 맞는 연습 버전이 없습니다.')).toBeVisible();
  await search.fill('piano');
  const tagTabs = page.getByRole('tablist', { name: '연습 태그' });
  await tagTabs.getByRole('tab', { name: '전체' }).focus();
  await page.keyboard.press('End');
  await expect(tagTabs.getByRole('tab', { name: '#초견' })).toBeFocused();
  await expect(tagTabs.getByRole('tab', { name: '#초견' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.getByLabel('그룹 선택').selectOption('실내악');
  await page.getByRole('button', { name: '목요일 듀엣 버전 정리' }).click();
  const organize = page.getByRole('dialog', { name: '연습 버전 정리' });
  await organize.getByLabel('바꿀 태그', { exact: false }).fill('리허설, 연습');
  await organize.getByRole('button', { name: '분류 저장' }).click();
  await expect(tagTabs.getByRole('tab', { name: '#초견' })).toHaveCount(0);
  await tagTabs.getByRole('tab', { name: '#리허설' }).click();
  await page.getByRole('button', { name: '목요일 듀엣 버전 열기' }).click();
  await expect(page.getByText('연습 버전 · 목요일 듀엣')).toBeVisible();
  await page.getByText('반주 기준음 · A4 415 Hz', { exact: true }).click();
  await expect(page.getByText('이 연습 버전에 저장한 기준음입니다.')).toBeVisible();
  await expect(page.getByLabel('반주 A4 기준음')).toHaveCount(0);
  await expect(page.getByText('연습 속도 · 65%', { exact: true })).toBeVisible();
  await expect(page.getByText('원곡 150 BPM · 65% · 재생 97.5 BPM · 2/4')).toBeVisible();
  await expect(page.getByLabel('현재 마디', { exact: true })).toHaveValue('3');
  await expect(page.getByLabel('시작 전 예비박')).not.toBeChecked();
  await page.getByText('반주 파트 · 1개 선택').click();
  await expect(page.getByRole('checkbox', { name: 'Piano', exact: true })).toBeChecked();
  await expect(canvas).toBeVisible();
  await page.getByRole('button', { name: '이 마디부터 재생' }).click();
  await expect(page.getByRole('button', { name: '악보 재생 정지' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scoreTestTones[0]?.frequency)).toBe(415);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const tap = window.scoreTestOutput;
        if (!tap) return false;
        const bins = new Float32Array(tap.frequencyBinCount);
        tap.getFloatFrequencyData(bins);
        const peak = Math.max(...bins);
        return (
          peak > -70 &&
          Math.abs((bins.indexOf(peak) * tap.context.sampleRate) / tap.fftSize - 415) < 5
        );
      }),
    )
    .toBe(true);
  await page.getByRole('button', { name: '악보 재생 정지' }).click();
  await page.getByRole('button', { name: '원래 악보 설정으로' }).click();
  await expect(page.getByText('반주 파일 연결', { exact: true })).toBeVisible();
  await expect(page.getByText('연습 속도 · 100%', { exact: true })).toBeVisible();
  await expect(page.getByText(/반주 파트 ·/)).toHaveCount(0);
});

test('scales the count-in, selected piano and score cursor across two tempos and returns to original speed', async ({
  page,
}) => {
  await observeScheduledAudio(page);
  await page.goto('/feelmyrythm/scores');
  await page
    .getByLabel('가져올 악보 파일')
    .setInputFiles(fileURLToPath(new URL('./fixtures/two-tempo-duet.musicxml', import.meta.url)));
  await page.getByText('반주 파트 · 클릭만').click();
  await page.getByRole('checkbox', { name: 'Piano', exact: true }).check();
  await page.getByText('연습 속도 · 100%', { exact: true }).click();
  const speed = page.getByRole('slider', { name: '연습 속도 (%)' });
  await speed.focus();
  await speed.press('Home');
  await expect(speed).toHaveValue('25');
  await speed.press('ArrowRight');
  await expect(speed).toHaveValue('26');
  await speed.fill('50');
  const nav = page.getByRole('navigation', { name: '1페이지 마디 선택' });
  await nav.evaluate((element) => {
    window.scoreTestCursor = [];
    new MutationObserver(() => {
      const label = element.querySelector('[aria-current="true"]')?.textContent;
      const clock = window.scoreTestContext;
      if (label && clock) window.scoreTestCursor.push({ label, audioTime: clock.currentTime });
    }).observe(element, { subtree: true, attributes: true, attributeFilter: ['aria-current'] });
  });
  await expect(page.getByText('원곡 180 BPM · 50% · 재생 90 BPM · 2/4')).toBeVisible();
  await page.getByRole('button', { name: '이 마디부터 재생' }).click();
  await expect(speed).toBeDisabled();
  await expect(page.getByText('원곡 240 BPM · 50% · 재생 120 BPM · 2/4')).toBeVisible();
  await expect(nav.getByRole('button', { name: '3마디', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await page.getByRole('button', { name: '악보 재생 정지' }).click();
  const first = await page.evaluate(() => ({
    cursor: window.scoreTestCursor,
    tones: window.scoreTestTones,
    clicks: window.scoreTestClicks,
  }));
  expect(first.tones[0]!.at - first.clicks[0]!).toBeCloseTo(4 / 3, 3);
  expect(first.tones[1]!.at - first.tones[0]!.at).toBeCloseTo(2 / 3, 3);
  expect(first.tones[3]!.at - first.tones[2]!.at).toBeCloseTo(0.5, 3);
  for (const [measure, noteIndex] of [
    [2, 2],
    [3, 4],
  ] as const) {
    const cursor = first.cursor.find(({ label }) => label === measure + '마디');
    expect(cursor).toBeDefined();
    // The cursor is painted on animation frames, after its scheduled audio downbeat.
    expect(Math.abs(cursor!.audioTime - first.tones[noteIndex]!.at)).toBeLessThan(0.35);
  }
  expect(first.tones.every(({ frequency }) => Math.abs(frequency - 440) < 0.01)).toBe(true);
  for (const { at } of first.tones)
    expect(first.clicks.some((click) => Math.abs(click - at) < 0.002)).toBe(true);
  await page.getByRole('button', { name: '원속도로' }).click();
  await expect(speed).toHaveValue('100');
  await nav.getByRole('button', { name: '1마디', exact: true }).click();
  await page.getByRole('button', { name: '이 마디부터 재생' }).click();
  await expect
    .poll(() => page.evaluate(() => window.scoreTestTones.length))
    .toBeGreaterThan(first.tones.length + 2);
  const second = await page.evaluate(() => ({
    tones: window.scoreTestTones,
    clicks: window.scoreTestClicks,
  }));
  expect(second.tones[first.tones.length]!.at - second.clicks[first.clicks.length]!).toBeCloseTo(
    2 / 3,
    3,
  );
  expect(
    second.tones[first.tones.length + 1]!.at - second.tones[first.tones.length]!.at,
  ).toBeCloseTo(1 / 3, 3);
  await page.getByRole('button', { name: '악보 재생 정지' }).click();
});

test('renders the selected part at 75 percent and releases scheduled audio on stop and score exit', async ({
  page,
}) => {
  await observeScheduledAudio(page);
  await page.goto('/feelmyrythm/scores');
  await page
    .getByLabel('가져올 악보 파일')
    .setInputFiles(fileURLToPath(new URL('./fixtures/duet.mxl', import.meta.url)));
  await page.getByText('반주 파트 · 클릭만').click();
  await page.getByRole('checkbox', { name: 'Piano', exact: true }).check();
  await page.getByText('연습 속도 · 100%', { exact: true }).click();
  await page.getByRole('slider', { name: '연습 속도 (%)' }).fill('75');
  const start = page.getByRole('button', { name: '이 마디부터 재생' });
  await start.click();
  await expect(page.getByText('원곡 150 BPM · 75% · 재생 112.5 BPM · 2/4')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.scoreTestTones.length))
    .toBeGreaterThanOrEqual(3);
  const times = await page.evaluate(() => ({
    click: window.scoreTestClicks[0]!,
    notes: window.scoreTestTones,
  }));
  expect(times.notes[0]!.at - times.click).toBeCloseTo((2 * 60) / 112.5, 3);
  expect(times.notes[1]!.at - times.notes[0]!.at).toBeCloseTo(60 / 112.5, 3);
  expect(times.notes.every((t) => Math.abs(t.frequency - 440) < 0.01)).toBe(true);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const tap = window.scoreTestOutput!;
        const spectrum = new Float32Array(tap.frequencyBinCount);
        tap.getFloatFrequencyData(spectrum);
        const max = spectrum.indexOf(Math.max(...spectrum));
        return Math.abs((max * tap.context.sampleRate) / tap.fftSize - 440);
      }),
    )
    .toBeLessThan(12);
  await page.getByRole('button', { name: '악보 재생 정지' }).click();
  await expect.poll(() => page.evaluate(() => window.scoreTestContext?.state)).toBe('suspended');
  const stopped = await page.evaluate(() => window.scoreTestTones.length);
  await start.click();
  await expect
    .poll(() => page.evaluate(() => window.scoreTestTones.length))
    .toBeGreaterThan(stopped);
  await page.getByRole('link', { name: '메트로놈', exact: true }).first().click();
  await expect.poll(() => page.evaluate(() => window.scoreTestContext?.state)).toBe('closed');
});

test('keeps the original score and map together when a later import fails', async ({ page }) => {
  await page.goto('/feelmyrythm/scores');
  const file = fileURLToPath(new URL('./fixtures/two-tempo-duet.musicxml', import.meta.url));
  await page.getByLabel('가져올 악보 파일').setInputFiles(file);
  await expect(page.getByRole('button', { name: '이 마디부터 재생' })).toBeEnabled();
  const snapshot = () =>
    page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('feelmyrythm');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () =>
          reject(new Error(request.error?.message ?? 'Could not open score database'));
      });
      try {
        const tx = db.transaction(['scores', 'tempoMaps']);
        const getKeys = (name: string) =>
          new Promise<string[]>((resolve, reject) => {
            const req = tx.objectStore(name).getAllKeys();
            req.onsuccess = () => {
              if (req.result.every((key) => typeof key === 'string')) resolve(req.result);
              else reject(new Error('Expected string score and tempo map keys'));
            };
            req.onerror = () =>
              reject(new Error(req.error?.message ?? 'Could not read score keys'));
          });
        const [scores, maps] = await Promise.all([getKeys('scores'), getKeys('tempoMaps')]);
        return { scores, maps };
      } finally {
        db.close();
      }
    });
  const before = await snapshot();
  expect(before.scores).toHaveLength(1);
  expect(before.maps).toHaveLength(1);
  await page.evaluate((id) => {
    // Inject a duplicate score key. The map write is submitted in the very same transaction.
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Call the IndexedDB method on its original receiver.
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value: unknown, key?: IDBValidKey) {
      return add.call(
        this,
        this.name === 'scores' && value !== null && typeof value === 'object'
          ? { ...value, id }
          : value,
        key,
      );
    };
  }, before.scores[0]!);
  await page.getByLabel('가져올 악보 파일').setInputFiles(file);
  await expect(page.getByText('악보를 가져오지 못했습니다.', { exact: true })).toBeVisible();
  expect(await snapshot()).toEqual(before);
});
