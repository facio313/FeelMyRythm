import { defineConfig, devices } from '@playwright/test';
import baseConfig from '../playwright.config';

// Opt-in engine coverage. Device profiles and the two-player test use desktop WebKit.
export default defineConfig({
  ...baseConfig,
  testDir: '.',
  outputDir: 'test-results',
  ...(baseConfig.webServer && !Array.isArray(baseConfig.webServer)
    ? { webServer: { ...baseConfig.webServer, cwd: '..' } }
    : {}),
  workers: 1,
  projects: [
    {
      name: 'webkit-session-scores',
      testMatch: ['**/session-score-follow.spec.ts'],
      use: { browserName: 'webkit' },
    },
    {
      name: 'webkit-phone',
      testMatch: [
        '**/count-in.spec.ts',
        '**/tap-tempo.spec.ts',
        '**/tuner-reference.spec.ts',
        '**/score-percussion.spec.ts',
        '**/ux-accessibility.spec.ts',
        '**/accompaniment.spec.ts',
      ],
      grep: /390×844 at 100%|follows focus mode|a slow pulse|tuner-reference.spec|renders the selected GM kit|tuner keeps a sharp|at 75 percent|named PDF practice version|keeps the original score and map/,
      use: { ...devices['iPhone 13'], browserName: 'webkit' },
    },
    {
      name: 'webkit-tablet',
      testMatch: ['**/accompaniment.spec.ts', '**/library-upgrade.spec.ts'],
      grep: /at 75 percent|opens an existing musician’s score after an older tab releases the library upgrade|keeps a readable v2 score/,
      use: { ...devices['iPad Mini'], browserName: 'webkit' },
    },
  ],
});
