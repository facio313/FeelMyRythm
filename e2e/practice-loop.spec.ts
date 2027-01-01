import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Build a real MXL from the two-tempo duet with an independent ZIP writer. Bars
// 2 and 3 change tempo and piano pitch so the audio identifies the actual visit.
function compressedDuet(): Buffer {
  const fixture = fileURLToPath(new URL('./fixtures/two-tempo-duet.musicxml', import.meta.url));
  return execFileSync(process.platform === 'win32' ? 'python' : 'python3', [
    '-c',
    `
import io, sys, zipfile
from xml.etree import ElementTree as ET
root = ET.parse(sys.argv[1]).getroot()
for part in root.findall("part"):
    for index, measure in enumerate(part.findall("measure")):
        for old in measure.findall("direction"):
            measure.remove(old)
        tempo = [240, 180, 240, 240][index]
        direction = ET.fromstring(f'<direction><sound tempo="{tempo}"/></direction>')
        measure.insert(1 if measure.find("attributes") is not None else 0, direction)
        if part.get("id") == "P2":
            for pitch in measure.findall("note/pitch/step"):
                pitch.text = ["C", "D", "G", "B"][index]
data = io.BytesIO()
with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as archive:
    archive.writestr("META-INF/container.xml", '<container><rootfiles><rootfile full-path="score/duet.musicxml"/></rootfiles></container>')
    archive.writestr("score/duet.musicxml", ET.tostring(root, encoding="utf-8", xml_declaration=True))
sys.stdout.buffer.write(data.getvalue())
`,
    fixture,
  ]);
}

declare global {
  interface Window {
    loopAudioProbe: {
      clicks: number[];
      notes: Array<{ frequency: number; at: number }>;
      visits: string[];
      context?: BaseAudioContext;
      output?: AnalyserNode;
      stoppedAt?: number;
    };
  }
}

function observePracticeAudio() {
  const probe = (window.loopAudioProbe = {
    clicks: [],
    notes: [],
    visits: [],
  } as Window['loopAudioProbe']);
  // Observe the engine's master bus while the original output remains connected.
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Forward gain creation on the native context.
  const createGain = AudioContext.prototype.createGain;
  AudioContext.prototype.createGain = function () {
    const gain = createGain.call(this);
    if (!probe.output) {
      probe.output = this.createAnalyser();
      gain.connect(probe.output);
    }
    return gain;
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method -- The native method still receives its original oscillator.
  const startTone = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function (when = 0) {
    probe.context = this.context;
    probe.notes.push({ frequency: this.frequency.value, at: when });
    startTone.call(this, when);
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method -- The click still plays on its original source node.
  const startClick = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    probe.clicks.push(args[0] ?? 0);
    startClick.apply(this, args);
  };
}

test('restores a compressed duet range and plays exactly two passes with the chosen piano, speed and count-in', async ({
  page,
}) => {
  await page.addInitScript(observePracticeAudio);
  await page.goto('/feelmyrythm/scores');
  await page.getByLabel('가져올 악보 파일').setInputFiles({
    name: '두 구간 듀엣.mxl',
    mimeType: 'application/vnd.recordare.musicxml',
    buffer: compressedDuet(),
  });
  const nav = page.getByRole('navigation', { name: '1페이지 마디 선택' });
  await expect(nav.getByRole('button')).toHaveCount(4);
  await page.getByText('반주 파트 · 클릭만', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'Piano', exact: true }).check();
  await page.getByText('연습 속도 · 100%', { exact: true }).click();
  const speed = page.getByRole('slider', { name: '연습 속도 (%)' });
  await speed.fill('50');
  const full = page.getByText('연습 구간 · 전체 악보', { exact: true });
  const selected = page.getByText('연습 구간 · 2–3마디 · 2회', { exact: true });
  await full.click();
  const rangeEditor = page.locator('details').filter({ has: full });
  await rangeEditor.getByLabel('시작 마디', { exact: true }).fill('2');
  await rangeEditor.getByLabel('끝 마디', { exact: true }).fill('3');
  await rangeEditor.getByLabel('연주 횟수', { exact: true }).fill('2');
  await rangeEditor.getByRole('button', { name: '구간 적용' }).click();
  await expect(selected).toBeVisible();

  const library = page.getByText('내 연습 라이브러리', { exact: true });
  await library.click();
  await expect(page.getByLabel('시작 전 예비박')).toBeChecked();
  await page.getByLabel('연습 버전 이름').fill('두 마디 합주');
  await page.getByRole('button', { name: '현재 설정을 버전으로 저장' }).click();
  const openVersion = page.getByRole('button', { name: '두 마디 합주 버전 열기' });
  await expect(openVersion).toBeVisible();
  await selected.click();
  await page.getByRole('button', { name: '전체 악보로' }).click();
  await expect(full).toBeVisible();
  await speed.fill('100');
  await page.reload();
  await expect(nav.getByRole('button')).toHaveCount(4);
  await library.click();
  await openVersion.click();
  await expect(selected).toBeVisible();
  await expect(page.getByLabel('시작 전 예비박')).toBeChecked();
  await expect(page.getByText('연습 속도 · 50%', { exact: true })).toBeVisible();
  await page.getByText('반주 파트 · 1개 선택', { exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Piano', exact: true })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Flute', exact: true })).not.toBeChecked();

  await nav.evaluate((el) => {
    function record() {
      const current = el.querySelector('[aria-current="true"]')?.textContent;
      const visits = window.loopAudioProbe.visits;
      if (current && current !== visits.at(-1)) visits.push(current);
    }
    const playback = document.querySelector('.score-playback')!;
    new MutationObserver(() => {
      const probe = window.loopAudioProbe;
      if (!playback.hasAttribute('data-playing') && probe.context)
        probe.stoppedAt = probe.context.currentTime;
    }).observe(playback, { attributes: true, attributeFilter: ['data-playing'] });
    record();
    new MutationObserver(record).observe(el, {
      attributes: true,
      subtree: true,
      attributeFilter: ['aria-current'],
    });
  });
  const play = page.getByRole('button', { name: '선택 구간 재생' });
  const stop = page.getByRole('button', { name: '악보 재생 정지' });
  await play.click();
  await expect(stop).toBeVisible();
  await expect(page.locator('.fmr-count-in__destination')).toHaveText('2마디에서 시작');
  const playback = page.locator('.score-playback__status');
  await expect(playback).toContainText('1/2회');
  const outputPeak = () =>
    page.evaluate(() => {
      const tap = window.loopAudioProbe.output;
      if (!tap) throw new Error('Missing master output');
      if (tap.context.state !== 'running') return 0;
      const samples = new Float32Array(tap.fftSize);
      tap.getFloatTimeDomainData(samples);
      return samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);
    });
  await expect.poll(outputPeak).toBeGreaterThan(0.001);
  await expect(playback).toContainText('2/2회');
  await expect(play).toBeVisible();
  await expect(stop).toHaveCount(0);
  await expect.poll(outputPeak).toBeLessThan(0.00001);
  await expect
    .poll(() => page.evaluate(() => window.loopAudioProbe.context?.state))
    .toBe('suspended');
  const { clicks, notes, visits, stoppedAt } = await page.evaluate(() => {
    const { clicks, notes, visits, stoppedAt } = window.loopAudioProbe;
    return { clicks, notes, visits, stoppedAt: stoppedAt! };
  });
  // Two 90 BPM lead-in beats followed by (2 beats at 90, 2 at 120) twice.
  const slow = 2 / 3;
  const fast = 1 / 2;
  const beats = [slow, slow, slow, slow, fast, fast, slow, slow, fast, fast];
  let offset = 0;
  expect(clicks).toHaveLength(beats.length);
  expect(notes).toHaveLength(8);
  for (const [index, duration] of beats.entries()) {
    expect(Math.abs(clicks[index]! - clicks[0]! - offset)).toBeLessThan(0.002);
    if (index >= 2) {
      const note = notes[index - 2]!;
      const midi = (index - 2) % 4 < 2 ? 62 : 67;
      expect(note.frequency).toBeCloseTo(440 * 2 ** ((midi - 69) / 12), 2);
      expect(Math.abs(note.at - clicks[index]!)).toBeLessThan(0.002);
    }
    offset += duration;
  }
  expect(visits.slice(0, 4)).toEqual(['2마디', '3마디', '2마디', '3마디']);
  expect(visits.every((label) => label === '2마디' || label === '3마디')).toBe(true);
  expect(stoppedAt - clicks[0]!).toBeGreaterThanOrEqual(offset - 0.02);
  await test.info().attach('practice-loop-audio.json', {
    contentType: 'application/json',
    body: JSON.stringify({ clicks, notes, visits, stoppedAt }),
  });
});

test('a saved accompaniment-only duet keeps its lead-in and cursor and restores clicks when all parts are removed', async ({
  page,
}) => {
  await page.addInitScript(observePracticeAudio);
  await page.goto('/feelmyrythm/scores');
  await page.getByLabel('가져올 악보 파일').setInputFiles({
    name: '피아노와 연습.mxl',
    mimeType: 'application/vnd.recordare.musicxml',
    buffer: compressedDuet(),
  });
  const clickSetting = page.getByRole('checkbox', { name: '반주 중 메트로놈 클릭' });
  const piano = page.getByRole('checkbox', { name: 'Piano', exact: true });
  await page.getByText('반주 파트 · 클릭만', { exact: true }).click();
  await piano.check();
  await expect(clickSetting).toBeChecked();
  await clickSetting.uncheck();
  const library = page.getByText('내 연습 라이브러리', { exact: true });
  await library.click();
  await page.getByLabel('연습 버전 이름').fill('피아노만 듣기');
  await page.getByRole('button', { name: '현재 설정을 버전으로 저장' }).click();
  const open = page.getByRole('button', { name: '피아노만 듣기 버전 열기', exact: true });
  await expect(open).toBeVisible();
  await page.reload();
  await library.click();
  await open.click();
  await expect(clickSetting).not.toBeChecked();
  const play = page.getByRole('button', { name: '이 마디부터 재생' });
  await play.click();
  const stop = page.getByRole('button', { name: '악보 재생 정지' });
  await expect(stop).toBeVisible();
  await expect(clickSetting).toBeDisabled();
  const nav = page.getByRole('navigation', { name: '1페이지 마디 선택' });
  await expect(nav.getByRole('button', { name: '4마디', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await expect(play).toBeVisible();
  const audio = await page.evaluate(() => ({
    clicks: window.loopAudioProbe.clicks,
    notes: window.loopAudioProbe.notes,
  }));
  expect(audio.clicks).toHaveLength(2);
  expect(audio.notes).toHaveLength(8);
  expect(audio.clicks[1]! - audio.clicks[0]!).toBeCloseTo(0.25, 3);
  expect(audio.notes[0]!.at - audio.clicks[0]!).toBeCloseTo(0.5, 3);
  await page.getByText('반주 파트 · 1개 선택', { exact: true }).click();
  await piano.uncheck();
  await expect(clickSetting).toHaveCount(0);
  await nav.getByRole('button', { name: '1마디', exact: true }).click();
  await page.evaluate(() => {
    window.loopAudioProbe.clicks = [];
    window.loopAudioProbe.notes = [];
  });
  await play.click();
  await expect
    .poll(() => page.evaluate(() => window.loopAudioProbe.clicks.length))
    .toBeGreaterThan(2);
  expect(await page.evaluate(() => window.loopAudioProbe.notes.length)).toBe(0);
  await stop.click();
});
