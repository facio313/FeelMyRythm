import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

declare global {
  interface Window {
    kitAudio: {
      context?: AudioContext;
      clicks: number[];
      hits: { at: number; seconds: number; offset: number; length: number }[];
      tones: { at: number; hz: number }[];
      output: { at: number; peak: number }[];
    };
  }
}

function observeKit() {
  const log: Window['kitAudio'] = { clicks: [], hits: [], tones: [], output: [] };
  window.kitAudio = log;
  // Capture rendered output on a parallel silent branch of the actual score master bus.
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Call native methods on their original receiver.
  const createGain = AudioContext.prototype.createGain;
  AudioContext.prototype.createGain = function () {
    const gain = createGain.call(this);
    if (log.context !== this) {
      log.context = this;
      const tap = this.createScriptProcessor(1024, 1, 1);
      gain.connect(tap);
      tap.connect(this.destination);
      tap.onaudioprocess = (event) => {
        let peak = 0;
        for (const value of event.inputBuffer.getChannelData(0))
          peak = Math.max(peak, Math.abs(value));
        log.output.push({ at: this.currentTime, peak });
        event.outputBuffer.getChannelData(0).fill(0);
      };
    }
    return gain;
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Keep native receiver and arguments.
  const startBuffer = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0, length?: number) {
    if (length !== undefined && this.buffer) {
      log.hits.push({ at: when, offset, length, seconds: this.buffer.duration });
      startBuffer.call(this, when, offset, length);
    } else {
      log.clicks.push(when);
      startBuffer.call(this, when, offset);
    }
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Keep native receiver.
  const startOsc = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function (when = 0) {
    log.tones.push({ at: when, hz: this.frequency.value });
    startOsc.call(this, when);
  };
}

test('renders the selected GM kit with silent beats, score speed and a bounded cymbal tail; stops both kit and pitched output', async ({
  page,
}) => {
  await page.addInitScript(observeKit);
  await page.goto('/feelmyrythm/scores');
  await page
    .getByLabel('가져올 악보 파일')
    .setInputFiles(fileURLToPath(new URL('./fixtures/drum-duet.musicxml', import.meta.url)));
  await page.getByText('반주 파트 · 클릭만').click();
  await page.getByRole('checkbox', { name: 'Practice kit', exact: true }).check();
  await expect(page.getByText(/^반주 기준음 · A4/)).toHaveCount(0);
  await page.getByRole('checkbox', { name: '반주 중 메트로놈 클릭' }).uncheck();
  await page.getByText('연습 속도 · 100%', { exact: true }).click();
  await page.getByRole('slider', { name: '연습 속도 (%)' }).fill('75');
  await page.getByRole('button', { name: '이 마디부터 재생' }).click();
  await page.waitForFunction(() => {
    const a = window.kitAudio;
    return a.hits.length >= 5 && a.output.some((b) => b.at > a.hits[4]!.at + 0.95);
  });
  const rendered = await page.evaluate(() => {
    const { hits, clicks, tones, output } = window.kitAudio;
    return { hits, clicks, tones, output };
  });
  expect(rendered.hits).toHaveLength(5);
  expect(rendered.tones).toHaveLength(0);
  const first = rendered.hits[0]!.at - rendered.hits[0]!.offset;
  expect(rendered.clicks).toHaveLength(4);
  expect(rendered.clicks.every((t) => t < first)).toBe(true);
  const beat = 60 / (180 * 0.75);
  for (const [i, seconds] of [0.22, 0.2, 0.08, 0.25, 0.64].entries()) {
    const hit = rendered.hits[i]!;
    expect(hit.at - hit.offset).toBeCloseTo(first + beat * i, 3);
    expect(hit.seconds).toBeCloseTo(seconds, 4);
    expect(hit.length + hit.offset).toBeCloseTo(seconds, 3);
    const output = rendered.output.filter((b) => b.at >= hit.at && b.at < hit.at + 0.16);
    expect(
      output.some((b) => b.peak > 0.001),
      'master bus contains hit ' + i,
    ).toBe(true);
  }
  const afterCrash = rendered.output.filter((b) => b.at > rendered.hits[4]!.at + 0.75);
  expect(afterCrash.length).toBeGreaterThan(0);
  expect(afterCrash.every((b) => b.peak < 0.0001)).toBe(true);

  const stop = page.getByRole('button', { name: '악보 재생 정지' });
  await stop.click();
  await expect.poll(() => page.evaluate(() => window.kitAudio.context?.state)).toBe('suspended');
  await page.getByRole('checkbox', { name: 'Low strings', exact: true }).check();
  await page.getByText('반주 기준음 · A4 440 Hz', { exact: true }).click();
  await page.getByLabel('반주 A4 기준음').selectOption('415');
  await page
    .getByRole('navigation', { name: '1페이지 마디 선택' })
    .getByRole('button', { name: '1마디', exact: true })
    .click();
  await page.getByRole('button', { name: '이 마디부터 재생' }).click();
  await expect.poll(() => page.evaluate(() => window.kitAudio.tones.length)).toBe(1);
  const together = await page.evaluate(() => ({
    tone: window.kitAudio.tones[0]!,
    drum: window.kitAudio.hits[5]!,
  }));
  expect(together.tone.at).toBeCloseTo(together.drum.at, 4);
  expect(together.drum.length).toBe(rendered.hits[0]!.length);
  expect(together.tone.hz).toBeCloseTo(415 * 2 ** ((36 - 69) / 12), 2); // Pitched C2 and drum key 36 are different voices.
  await page.waitForFunction(
    (onset) =>
      window.kitAudio.output.some(
        (b) => b.at > onset + 0.06 && b.at < onset + 0.3 && b.peak > 0.001,
      ),
    together.tone.at,
  );
  await stop.click();
  await expect.poll(() => page.evaluate(() => window.kitAudio.context?.state)).toBe('suspended');
});
