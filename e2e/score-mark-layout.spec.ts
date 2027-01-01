import { expect, test } from '@playwright/test';

// Repeated test pitches make line breaks easy to compare across display sizes.
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
<part-list><score-part id="solo"><part-name>Study</part-name></score-part></part-list>
<part id="solo">${Array.from(
  { length: 176 },
  (_, i) => `<measure number="${i + 1}">
${i === 0 ? '<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>' : ''}
${'<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>'.repeat(4)}
</measure>`,
).join('')}</part></score-partwise>`;

test('keeps nearby markings independent and aligned with an engraved note after reflow', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/feelmyrythm/scores');
  await page.getByLabel('가져올 악보 파일').setInputFiles({
    name: 'layout.musicxml',
    mimeType: 'application/vnd.recordare.musicxml+xml',
    buffer: Buffer.from(xml),
  });
  const surface = page.locator('.score-page-surface');
  const heads = page.locator('.musicxml-sheet[data-score-layout="fixed-960"] .vf-notehead');
  const head = heads.nth(11);
  await expect(heads).toHaveCount(704, { timeout: 20000 });
  const marks = page.locator('.score-overlay .annotation-text');
  const anchor = marks.filter({ hasText: /^A$/ });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('텍스트').click();
  const note = page.getByLabel('필기 내용', { exact: true });
  for (const [name, dx, dy] of [
    ['A', 0, 0],
    ['B', 0, 204],
    ['C', 100, 204],
  ] as const) {
    await note.fill(name);
    await surface.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    const box = await head.boundingBox();
    if (!box) throw new Error('Missing reference note');
    const x = box.x + box.width / 2 + dx,
      y = box.y + box.height / 2 + dy;
    await expect
      .poll(() =>
        surface.evaluate(
          (node, point) => node.contains(document.elementFromPoint(point.x, point.y)),
          { x, y },
        ),
      )
      .toBeTruthy();
    await page.mouse.click(x, y);
    await expect(marks.filter({ hasText: new RegExp('^' + name + '$') })).toHaveCount(1);
  }
  await page.getByRole('button', { name: /^내용 수정 B ·/ }).click();
  await page.getByLabel('수정할 필기 내용').fill('Revised');
  await button('내용 저장').click();
  const checkContents = async () => {
    await expect
      .poll(async () => (await marks.allTextContents()).sort())
      .toEqual(['A', 'C', 'Revised']);
  };
  await checkContents();
  const checkAlignment = async () => {
    await expect
      .poll(async () => {
        const noteBounds = await head.boundingBox();
        const mark = await anchor.evaluate((element) => {
          const label = element as SVGTextElement;
          const matrix = label.getScreenCTM();
          if (!matrix) return null;
          const start = label.getStartPositionOfChar(0).matrixTransform(matrix);
          return { x: start.x, y: start.y };
        });
        if (!noteBounds || !mark) return Number.POSITIVE_INFINITY;
        return Math.max(
          Math.abs(noteBounds.x + noteBounds.width / 2 - mark.x),
          Math.abs(noteBounds.y + noteBounds.height / 2 - mark.y),
        );
      })
      .toBeLessThan(3);
    await expect
      .poll(
        () =>
          anchor.evaluate((element) => {
            const matrix = (element as SVGTextElement).getScreenCTM();
            return matrix ? Math.abs(matrix.a / matrix.d - 1) : 1;
          }),
        { timeout: 2500 },
      )
      .toBeLessThan(0.003);
  };
  await checkAlignment();
  for (let i = 0; i < 4; i++) await button('악보 확대').click();
  await expect(button('악보 확대')).toBeDisabled();
  await checkAlignment();
  for (const [width, height] of [
    [820, 1180],
    [1180, 820],
    [580, 784],
    [1440, 1000],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await checkAlignment();
    await checkContents();
  }
  await page.reload();
  await expect(heads).toHaveCount(704, { timeout: 20000 });
  await checkContents();
  await checkAlignment();
});
