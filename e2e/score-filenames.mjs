// Only used by score-commit's disposable dev/local server. Keep signed URLs in memory.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';

const check = expect.configure({ timeout: 30_000 });
const read = (file) => readFile(new URL('./fixtures/' + file, import.meta.url));

async function examples(pdf) {
  const xml = await read('two-tempo-duet.musicxml');
  const mxl = await read('duet.mxl');
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal(mxl.readUInt32LE(), 0x04034b50);
  const rows = [
    ['한'.repeat(83) + 'A.pdf', pdf, 'application/pdf'],
    ['A'.repeat(251) + '.pdf', pdf, 'application/pdf'],
    ['🎺'.repeat(63) + '.pdf', pdf, 'application/pdf'],
  ];
  assert.deepEqual(
    rows.map(([name]) => Buffer.byteLength(name)),
    [254, 255, 256],
  );
  // The old display-name cut was at 180 Unicode code points including the suffix.
  for (const [suffix, bytes, type, measures] of [
    ['.xml', xml, 'text/xml', 4],
    ['.mxl', mxl, 'application/zip', 8],
  ]) {
    for (const [label, size] of [
      ['A', 179],
      ['한', 180],
      ['🎻', 181],
      ['한', 255],
    ]) {
      const name = label.repeat(size - suffix.length) + suffix;
      assert.equal(Array.from(name).length, size);
      rows.push([name, bytes, type, measures]);
    }
  }
  return rows;
}

async function inspectScore(page, filename, measures) {
  const tab = page.getByRole('tab', { name: filename, exact: true });
  await check(tab).toBeVisible();
  await check(tab).toHaveAttribute('aria-selected', 'true');
  if (!measures) {
    await check(page.getByLabel('PDF 1페이지', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '다음 페이지' }).click();
    await check(page.getByLabel('PDF 2페이지', { exact: true })).toBeVisible();
    return;
  }
  await check(page.locator('.musicxml-sheet svg').first()).toBeVisible();
  const index = page.getByRole('navigation', { name: '1페이지 마디 선택' });
  await check(index.getByRole('button')).toHaveCount(measures);
  await page.getByText('반주 파트 · 클릭만', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'Piano', exact: true }).check();
  await check(page.getByRole('checkbox', { name: 'Flute', exact: true })).not.toBeChecked();
  await page.getByRole('button', { name: '이 마디부터 재생' }).click();
  await page.waitForFunction(() => globalThis.scheduledPartTones > 0);
  await page.getByRole('button', { name: '악보 재생 정지' }).click();
}

export async function checkScoreFilenames({ base, open, owner, song, get, original, setStage }) {
  assert.equal(process.env.PORTFOLIO_BRANCH, 'dev');
  assert.equal(process.env.PORTFOLIO_AUTH_MODE, 'local');
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/feelmyrythm\/$/);
  const api = base + 'api/';
  const request = (resource, method, body) =>
    globalThis.fetch(api + resource, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      headers: { Authorization: 'Bearer ' + owner.accessToken, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  setStage('file boundary fixture');
  const { projectId } = await get('repertoire/' + song);
  const created = await request(
    'projects/' + encodeURIComponent(projectId) + '/repertoire',
    'POST',
    {
      title: 'Disposable filename study',
    },
  );
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert(id && id !== song);
  const resource = 'repertoire/' + encodeURIComponent(id);
  const path = resource + '/scores';
  const page = await open(owner);
  try {
    await page.addInitScript(() => {
      globalThis.scheduledPartTones = 0;
      const originalStart = globalThis.OscillatorNode.prototype.start;
      globalThis.OscillatorNode.prototype.start = function (...args) {
        originalStart.apply(this, args);
        globalThis.scheduledPartTones++;
      };
    });
    const cases = await examples(original);
    for (const [name, buffer, mimeType, measures] of cases) {
      const label =
        name.slice(-4) +
        ' ' +
        Array.from(name).length +
        ' chars ' +
        Buffer.byteLength(name) +
        ' bytes';
      setStage(label + ' upload');
      await page.goto(base + path, { waitUntil: 'domcontentloaded' });
      await check(page.getByRole('button', { name: '악보 가져오기', exact: true })).toBeEnabled();
      await page
        .locator('details.score-metadata > summary')
        .filter({ hasText: '가져오기 설정' })
        .click();
      await page.getByLabel('가져올 파일의 종류').selectOption('part');
      const [complete] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.request().method() === 'POST' &&
            res.url().startsWith(api + 'scores/') &&
            res.url().endsWith('/complete'),
        ),
        page.getByLabel('가져올 악보 파일').setInputFiles({ name, mimeType, buffer }),
      ]);
      assert.equal(complete.status(), 200);
      const score = await complete.json();
      assert.equal(score.filename, name);
      assert.equal(score.uploadStatus, 'ready');
      assert.equal(score.repertoireId, id);
      const scorePath = 'scores/' + encodeURIComponent(score.id);
      await page.waitForURL(base + path + '/' + score.id);
      if (measures) {
        setStage(label + ' review');
        const [saved] = await Promise.all([
          page.waitForResponse(
            (res) => res.request().method() === 'PUT' && res.url() === api + resource + '/tempomap',
          ),
          page.getByRole('button', { name: '템포맵으로 저장', exact: true }).click(),
        ]);
        assert.equal(saved.status(), 200);
        assert.equal((await saved.json()).data.totalMeasures, measures);
      }
      setStage(label + ' original');
      const rows = await get(path);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, score.id);
      assert.equal(rows[0].filename, name);
      const { url } = await get(scorePath + '/download');
      assert.equal(new URL(url).origin, new URL(base).origin);
      const file = await globalThis.fetch(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
      assert.equal(file.status, 200);
      assert(buffer.equals(Buffer.from(await file.arrayBuffer())));
      setStage(label + ' reopen');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await inspectScore(page, name, measures);
      setStage(label + ' remove');
      const settings = page.locator('details.score-metadata').filter({ hasText: '이 악보 삭제' });
      if (!(await settings.evaluate((node) => node.open)))
        await settings.locator('summary').click();
      page.once('dialog', (dialog) =>
        dialog.type() === 'confirm' && dialog.message().includes(name)
          ? dialog.accept()
          : dialog.dismiss(),
      );
      const [removed] = await Promise.all([
        page.waitForResponse(
          (res) => res.request().method() === 'DELETE' && res.url() === api + scorePath,
        ),
        settings.getByRole('button', { name: '이 악보 삭제' }).click(),
      ]);
      assert.equal(removed.status(), 204);
      assert.equal((await request(scorePath, 'GET')).status, 404);
      assert.deepEqual(await get(path), []);
      await check(page.getByRole('tab', { name, exact: true })).toHaveCount(0);
    }
    assert.equal((await request(resource, 'DELETE')).status, 204);
    console.log(
      cases.length,
      'filename boundaries passed: original bytes, part labels, PDF, XML/MXL playback and removal',
    );
  } finally {
    await page.context().close();
  }
}
