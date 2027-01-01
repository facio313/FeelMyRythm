import { expect, type Page } from '@playwright/test';

/** Compact screens keep score controls in a collapsible panel over the page. */
export async function setScoreTools(page: Page, open: boolean) {
  const toggle = page.getByRole('button', { name: '악보 도구', exact: true });
  if (!(await toggle.isVisible())) return;
  if ((await toggle.getAttribute('aria-expanded')) !== String(open)) await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', String(open));
}
