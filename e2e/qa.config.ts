import { defineConfig } from '@playwright/test';
import baseConfig from '../playwright.config';

// Run the same mouse, score and audio checks in each desktop engine.
// The tuner sets its own compact viewport, so it only needs one run per engine.
export default defineConfig({
  ...baseConfig,
  testDir: '.',
  testMatch: ['**/scores.spec.ts', '**/sparse-score.spec.ts', '**/ux-accessibility.spec.ts'],
  outputDir: 'test-results/qa',
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report/qa' }]],
  ...(baseConfig.webServer && !Array.isArray(baseConfig.webServer)
    ? { webServer: { ...baseConfig.webServer, cwd: '..' } }
    : {}),
  retries: 0,
  workers: 1,
  projects: (['chromium', 'firefox', 'webkit'] as const).flatMap((browserName) =>
    [720, 900].map((height) => ({
      name: browserName + '-' + height,
      grep:
        height === 720
          ? /maps a score, preserves canonical measure|seeks each silent bar|tuner keeps a sharp|tuner distinguishes a stalled/
          : /maps a score, preserves canonical measure|seeks each silent bar/,
      use: { browserName, viewport: { width: 1280, height } },
    })),
  ),
});
