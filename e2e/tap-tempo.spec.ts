import { expect, test } from '@playwright/test';

test('a slow pulse uses pointer contact time and the original tap mode can be restored', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/feelmyrythm/');
  const openPad = page.getByRole('button', { name: '탭 템포', exact: true });
  await openPad.click();
  const pad = page.getByRole('button', { name: '박자에 맞춰 탭' });
  const area = await pad.boundingBox();
  if (!area) throw new Error('Missing tap area');
  await page.mouse.move(area.x + 20, area.y + area.height / 2);
  await page.clock.install({ time: new Date('2026-01-01T12:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T12:01:00Z'));
  await page.mouse.down();
  await page.clock.runFor(50);
  await page.mouse.up();
  await page.clock.runFor(2450);
  await page.mouse.down();
  await page.clock.runFor(460);
  await page.mouse.up();
  await expect(page.getByRole('button', { name: '현재 BPM 24, 눌러서 직접 입력' })).toBeAttached();
  await page.clock.resume();
  await page.getByRole('button', { name: '탭 템포 닫기' }).click();

  await page.goto('/feelmyrythm/settings');
  await page.getByLabel('탭 템포 입력 방식').selectOption('classic');
  await page.getByRole('button', { name: '저장', exact: true }).click();
  await page.goto('/feelmyrythm/');
  await openPad.click();
  await pad.focus();
  await page.keyboard.press('Enter');
  await page.clock.runFor(2500);
  await page.keyboard.press('Enter');
  await expect(pad).toHaveAttribute('data-feedback', '다시 탭');
});
