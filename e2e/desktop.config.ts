import { defineConfig } from '@playwright/test';
import web from '../playwright.config';
import pwa from './pwa.config';

if (process.env.PORTFOLIO_BRANCH !== 'dev' || process.env.PORTFOLIO_AUTH_MODE !== 'local') {
  throw new Error('Run desktop browser checks through the dev/local auth resolver.');
}
const suite = process.env.FMR_DESKTOP_SUITE;
if (suite !== 'web' && suite !== 'pwa') throw new Error('Select the web or pwa desktop suite.');
const installed = suite === 'pwa';
const template = installed ? pwa : web;
const baseURL = installed ? 'http://127.0.0.1:4174' : 'http://127.0.0.1:4173/feelmyrythm/';

// Keep the browser's own user agent. Each project selects a real browser
// channel, so a missing installation must not silently run bundled Chromium.
export default defineConfig({
  ...template,
  testDir: '.',
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: 'test-results/desktop-' + suite,
  use: {
    baseURL,
    serviceWorkers: installed ? 'allow' : 'block',
    viewport: { width: 1280, height: 720 },
    screenshot: 'only-on-failure',
    trace: 'off',
  },
  projects: [
    { name: 'msedge', use: { browserName: 'chromium', channel: 'msedge' } },
    { name: 'chrome', use: { browserName: 'chromium', channel: 'chrome' } },
    { name: 'chromium', use: { browserName: 'chromium' } },
  ],
  webServer: {
    cwd: '..',
    command: installed
      ? 'pnpm --filter @feelmyrythm/web run build && node e2e/pwa/server.mjs'
      : 'pnpm --filter @feelmyrythm/web run build:e2e && pnpm --filter @feelmyrythm/web run preview --host 127.0.0.1 --port 4173 --strictPort',
    url: installed ? baseURL + '/__pwa/health' : baseURL,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
