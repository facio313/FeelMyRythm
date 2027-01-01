import { expect, test } from '@playwright/test';

// The oboe has no written measure 2. The viola plays on beat two of every measure.
const attributes =
  '<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>2</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>';
function bar(number: number, step: string, octave: number, offbeat = false) {
  return `<measure number="${number}">
    ${number === 1 ? attributes + '<direction><sound tempo="150"/></direction>' : ''}
    ${offbeat ? '<note><rest/><duration>1</duration><type>quarter</type></note>' : ''}
    <note><pitch><step>${step}</step><octave>${octave}</octave></pitch>
      <duration>${offbeat ? 1 : 2}</duration><type>${offbeat ? 'quarter' : 'half'}</type></note>
  </measure>`;
}
const sparseScore = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list>
    <score-part id="P1"><part-name>Oboe</part-name></score-part>
    <score-part id="P2"><part-name>Viola</part-name></score-part>
  </part-list>
  <part id="P1">${bar(1, 'C', 4)}${bar(3, 'D', 4)}${bar(4, 'E', 4)}</part>
  <part id="P2">${bar(1, 'G', 4, true)}${bar(2, 'A', 4, true)}${bar(3, 'B', 4, true)}${bar(4, 'C', 5, true)}</part>
</score-partwise>`;

interface SparseObservation {
  notes: Array<{ frequency: number; at: number }>;
  cursors: number[];
}
declare global {
  interface Window {
    sparseScoreObservation: SparseObservation;
    restClock?: BaseAudioContext;
    restFrames: Array<{
      ms: number;
      elapsed: number;
      audio: number | null;
      measure: number;
      beatStatus: string | null;
      x1: number | null;
      x2: number | null;
      y1: number | null;
      y2: number | null;
      stroke: string;
      inside: boolean;
    }>;
    restFrameId: number;
  }
}

test('keeps a missing first-part bar silent while engraving and playing the other part in written measures', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.sparseScoreObservation = { notes: [], cursors: [] };
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Forward the original oscillator with its receiver.
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (when = 0) {
      window.sparseScoreObservation.notes.push({ frequency: this.frequency.value, at: when });
      start.call(this, when);
    };
  });
  await page.goto('/feelmyrythm/scores');
  await page.getByLabel('가져올 악보 파일').setInputFiles({
    name: 'Missing oboe bar.musicxml',
    mimeType: 'application/vnd.recordare.musicxml+xml',
    buffer: Buffer.from(sparseScore),
  });
  const nav = page.getByRole('navigation', { name: '1페이지 마디 선택' });
  await expect(page.locator('.musicxml-sheet svg').first()).toBeVisible();
  await expect(nav.getByRole('button')).toHaveCount(4);
  const engraving = page.locator('.score-overlay');
  await expect(engraving.locator('[data-score-measure]')).toHaveCount(4);
  await nav.getByRole('button', { name: '4마디', exact: true }).click();
  await expect(engraving.locator('.measure-region--current')).toHaveAttribute(
    'data-score-measure',
    '4',
  );
  await nav.getByRole('button', { name: '1마디', exact: true }).click();
  await page.getByText('반주 파트 · 클릭만').click();
  await page.getByRole('checkbox', { name: 'Oboe', exact: true }).check();
  await page.getByRole('checkbox', { name: 'Viola', exact: true }).check();
  await engraving.evaluate((el) => {
    const observer = new MutationObserver(() => {
      const active = el.querySelector<SVGRectElement>('.measure-region--current');
      const cursor = el.querySelector<SVGLineElement>('.score-beat-guide');
      if (!active || !cursor) return;
      const box = active.getBBox(),
        x = cursor.x1.baseVal.value,
        y = cursor.y1.baseVal.value;
      if (
        x >= box.x - 0.0001 &&
        x <= box.x + box.width + 0.0001 &&
        y >= box.y - 0.0001 &&
        y <= box.y + box.height + 0.0001
      ) {
        const current = Number(active.dataset.scoreMeasure);
        if (!window.sparseScoreObservation.cursors.includes(current))
          window.sparseScoreObservation.cursors.push(current);
      }
    });
    observer.observe(el, { attributes: true, childList: true, subtree: true });
  });
  await page.getByRole('button', { name: '이 마디부터 재생' }).click();
  await expect
    .poll(() => page.evaluate(() => window.sparseScoreObservation.cursors), { timeout: 10000 })
    .toEqual([1, 2, 3, 4]);
  await expect.poll(() => page.evaluate(() => window.sparseScoreObservation.notes.length)).toBe(7);
  const notes = await page.evaluate(() => window.sparseScoreObservation.notes);
  notes.sort((a, b) => a.at - b.at);
  // Beat zero is the first oboe attack after the count-in. Beat two of bar 2
  // belongs to the viola alone, and the oboe returns exactly at bar 3.
  const expected: Array<[number, number]> = [
    [60, 0],
    [67, 1],
    [69, 3],
    [62, 4],
    [71, 5],
    [64, 6],
    [72, 7],
  ];
  for (let i = 0; i < expected.length; i++) {
    const [midi, beat] = expected[i]!;
    const note = notes[i]!;
    expect(note.frequency).toBeCloseTo(440 * 2 ** ((midi - 69) / 12), 2);
    expect(Math.abs(note.at - notes[0]!.at - (beat * 60) / 150)).toBeLessThan(0.002);
  }
});

test('seeks each silent bar inside a printed multiple rest and enters the following note', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Observe the same clock used by the scheduled clicks.
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
      window.restClock = this.context;
      start.apply(this, args);
    };
  });
  const rest = '<note><rest measure="yes"/><duration>2</duration><voice>1</voice></note>';
  const restAttributes = attributes.replace(
    '</attributes>',
    '<measure-style><multiple-rest>3</multiple-rest></measure-style></attributes>',
  );
  const xml = `<?xml version="1.0"?><score-partwise version="4.0">
    <part-list><score-part id="P1"><part-name>Viola</part-name></score-part></part-list>
    <part id="P1">
      <measure number="1">${restAttributes}<direction><sound tempo="120"/></direction>${rest}</measure>
      <measure number="2">${rest}</measure><measure number="3">${rest}</measure>
      ${bar(4, 'A', 3)}
    </part></score-partwise>`;
  await page.goto('/feelmyrythm/scores');
  await page.getByLabel('가져올 악보 파일').setInputFiles({
    name: 'Viola entrance.musicxml',
    mimeType: 'application/vnd.recordare.musicxml+xml',
    buffer: Buffer.from(xml),
  });
  const nav = page.getByRole('navigation', { name: '1페이지 마디 선택' });
  await expect(nav.getByRole('button')).toHaveCount(4);
  const overlay = page.locator('.score-overlay');
  const printed = [];
  for (const number of [1, 2, 3]) {
    await nav.getByRole('button', { name: number + '마디', exact: true }).click();
    const selected = overlay.locator('.measure-region--current');
    await expect(selected).toHaveAttribute('data-score-measure', String(number));
    printed.push(
      await selected.evaluate((rect: SVGRectElement) => {
        const { x, y, width, height } = rect.getBBox();
        return { x, y, width, height };
      }),
    );
  }
  for (const [i, box] of printed.entries()) {
    expect(box.width).toBeGreaterThan(0);
    expect(box.y).toBeCloseTo(printed[0]!.y);
    expect(box.height).toBeCloseTo(printed[0]!.height);
    if (i > 0) expect(box.x).toBeCloseTo(printed[i - 1]!.x + printed[i - 1]!.width, 5);
  }
  await page.getByText('반주 파트 · 클릭만', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'Viola', exact: true }).check();
  await overlay.evaluate((surface) => {
    window.restFrames = [];
    let last: number | undefined;
    const observe = (ms: number) => {
      const current = surface.querySelector<SVGRectElement>('.measure-region--current');
      const box = current?.getBBox();
      const line = surface.querySelector<SVGLineElement>('.score-beat-guide');
      const x1 = line?.x1.baseVal.value ?? null,
        x2 = line?.x2.baseVal.value ?? null,
        y1 = line?.y1.baseVal.value ?? null,
        y2 = line?.y2.baseVal.value ?? null;
      const inside = Boolean(
        box &&
        x1 !== null &&
        x2 !== null &&
        y1 !== null &&
        y2 !== null &&
        x1 >= box.x - 0.0001 &&
        x2 <= box.x + box.width + 0.0001 &&
        y1 >= box.y - 0.0001 &&
        y2 <= box.y + box.height + 0.0001,
      );
      window.restFrames.push({
        ms,
        elapsed: last === undefined ? 0 : ms - last,
        audio: window.restClock?.currentTime ?? null,
        measure: Number(current?.dataset.scoreMeasure ?? 0),
        beatStatus:
          document
            .querySelector('.score-playback[data-playing] .score-playback__status')
            ?.lastElementChild?.textContent?.trim() ?? null,
        x1,
        x2,
        y1,
        y2,
        stroke: line ? getComputedStyle(line).stroke : 'none',
        inside,
      });
      last = ms;
      window.restFrameId = requestAnimationFrame(observe);
    };
    window.restFrameId = requestAnimationFrame(observe);
  });
  try {
    await page.getByRole('button', { name: '이 마디부터 재생' }).click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.restFrames.some(
            (frame) =>
              frame.measure === 4 &&
              frame.audio !== null &&
              frame.inside &&
              frame.stroke !== 'none',
          ),
        ),
      )
      .toBe(true);
    const frames = await page.evaluate(() => window.restFrames);
    const fourth = frames.findIndex(
      (frame) =>
        frame.measure === 4 && frame.audio !== null && frame.inside && frame.stroke !== 'none',
    );
    const entrance = frames[fourth]!;
    expect(entrance.x1, 'The first sounding note must have a vertical cursor').toBe(entrance.x2);
    expect(entrance.y2).toBeGreaterThan(entrance.y1!);
    // Bar 3 is selected throughout the lead-in. Only a performed beat proves
    // the sampler actually saw the rest, even if its cursor was missing.
    const observedThird = frames
      .slice(0, fourth)
      .filter(
        (frame) =>
          frame.measure === 3 &&
          frame.audio !== null &&
          /^\d+\s*\/\s*\d+박/.test(frame.beatStatus ?? ''),
      );
    expect(
      observedThird.length,
      'No performed beat in bar 3 was sampled. Inspect audio and frame gaps in the attachment',
    ).toBeGreaterThan(0);
    const restFrames = observedThird.filter((frame) => frame.inside && frame.stroke !== 'none');
    expect(
      restFrames.some(
        (frame) =>
          frame.x1 !== null && frame.x2 !== null && frame.x2 > frame.x1 && frame.y1 === frame.y2,
      ),
      'The painted horizontal cursor must coincide with bar 3 before the bar 4 entrance',
    ).toBe(true);
  } finally {
    if (!page.isClosed()) {
      const trajectory = await page.evaluate(() => {
        cancelAnimationFrame(window.restFrameId);
        // Preserve stationary frames too. A long rAF gap and a visible bar with
        // no painted cursor must still be distinguishable after a failure.
        return window.restFrames;
      });
      await testInfo.attach('rest-cursor-and-audio', {
        body: JSON.stringify(trajectory),
        contentType: 'application/json',
      });
    }
  }
});
