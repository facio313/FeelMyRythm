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
}) => {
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
  await page.getByRole('button', { name: '이 마디부터 재생' }).click();
  await expect(overlay.locator('[data-score-measure="3"].measure-region--current')).toBeVisible();
  // A horizontal SVG line has zero height even when its stroke is painted.
  await expect
    .poll(() =>
      overlay.evaluate((surface) => {
        const line = surface.querySelector<SVGLineElement>('.score-beat-guide');
        return Boolean(
          line &&
          line.x2.baseVal.value > line.x1.baseVal.value &&
          getComputedStyle(line).stroke !== 'none',
        );
      }),
    )
    .toBe(true);
  await expect(overlay.locator('[data-score-measure="4"].measure-region--current')).toBeVisible();
});
