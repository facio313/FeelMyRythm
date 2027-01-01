import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { mobileXcodeSettings, resolveMobileTarget } from './buildTarget';
import { webviewBootstrap, webviewUpdate } from './webview';

it('detects missing dynamic chunks, a missing PDF worker, corrupt native copies and mixed app builds', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'fmr-bundle-test-'));
  const web = resolve(root, 'web');
  const ios = resolve(root, 'ios/public');
  const env = {
    PORTFOLIO_BRANCH: 'dev',
    PORTFOLIO_AUTH_MODE: 'local',
    FMR_MOBILE_DEV_ORIGIN: 'https://stage.example.test',
  };
  const target = resolveMobileTarget(env);
  const verify = () =>
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL('../scripts/verify-web-assets.mjs', import.meta.url)), web, ios],
      { env, stdio: 'pipe', encoding: 'utf8' },
    );
  try {
    mkdirSync(resolve(web, 'assets'), { recursive: true });
    writeFileSync(
      resolve(web, 'index.html'),
      '<script src="./webview-compat.js"></script><script type="module" src="./assets/main.js"></script>',
    );
    writeFileSync(resolve(web, 'webview-compat.js'), webviewBootstrap);
    writeFileSync(resolve(web, 'webview-update.html'), webviewUpdate);
    writeFileSync(resolve(web, 'fmr-mobile.json'), JSON.stringify(target));
    writeFileSync(resolve(web, 'fmr-mobile.xcconfig'), mobileXcodeSettings(target));
    writeFileSync(
      resolve(web, 'fmr-assets.json'),
      JSON.stringify({
        main: { isEntry: true, file: 'assets/main.js', dynamicImports: ['scores'] },
        scores: { file: 'assets/scores.js', assets: ['assets/pdf.worker.min-1234.mjs'] },
      }),
    );
    writeFileSync(
      resolve(web, 'assets/main.js'),
      'const origin = "https://stage.example.test"; import("./scores.js");',
    );
    writeFileSync(resolve(web, 'assets/scores.js'), 'const fallback="./pdf.worker.mjs";');
    writeFileSync(resolve(web, 'assets/pdf.worker.min-1234.mjs'), 'export const works = true;');
    cpSync(web, ios, { recursive: true });
    writeFileSync(
      resolve(root, 'ios/capacitor.config.json'),
      JSON.stringify({ appId: target.id, server: { hostname: target.webview } }),
    );
    expect(verify()).toContain('Verified');
    for (const name of ['main.js', 'scores.js', 'pdf.worker.min-1234.mjs']) {
      const path = resolve(ios, 'assets', name);
      unlinkSync(path);
      expect(verify).toThrow(/missing/);
      cpSync(resolve(web, 'assets', name), path);
    }
    writeFileSync(resolve(ios, 'assets/scores.js'), 'export const broken = true;');
    expect(verify).toThrow(/differs/);
    cpSync(resolve(web, 'assets/scores.js'), resolve(ios, 'assets/scores.js'));
    writeFileSync(resolve(ios, 'fmr-mobile.json'), JSON.stringify({ ...target, branch: 'main' }));
    expect(verify).toThrow(/mismatch/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
