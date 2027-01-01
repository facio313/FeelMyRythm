import { defineConfig, devices } from '@playwright/test';

if (process.env.PORTFOLIO_BRANCH !== 'dev' || process.env.PORTFOLIO_AUTH_MODE !== 'local') {
  throw new Error('Use the dev/local preview for the storage drill.');
}
const webPort = Number(process.env.DRILL_WEB_PORT ?? '4173');
if (!Number.isInteger(webPort) || webPort < 1024 || webPort > 65535 || webPort === 46171)
  throw new Error('A separate loopback preview port is required.');

export default defineConfig({
  testDir: './storage-drill',
  testMatch: 's3.browser.ts',
  outputDir: './test-results/storage-drill',
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:' + webPort + '/feelmyrythm/',
    serviceWorkers: 'block',
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  webServer: {
    cwd: '../apps/server',
    command: 'python -m scripts.storage_drill',
    url: 'http://127.0.0.1:46171/api/health',
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    timeout: 90_000,
  },
});
