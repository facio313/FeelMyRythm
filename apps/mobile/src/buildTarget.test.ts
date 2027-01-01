import { describe, expect, it } from 'vitest';
import { mobileXcodeSettings, resolveMobileTarget } from './buildTarget';

const dev = { PORTFOLIO_BRANCH: 'dev', PORTFOLIO_AUTH_MODE: 'local' };
const main = { PORTFOLIO_BRANCH: 'main', PORTFOLIO_AUTH_MODE: 'sso' };

describe('mobile environment separation', () => {
  it('binds both native shells to one isolated host and identity', () => {
    const target = resolveMobileTarget({
      ...dev,
      FMR_MOBILE_DEV_ORIGIN: 'https://stage.example.test:9443',
    });
    expect(target).toMatchObject({
      host: 'stage.example.test',
      origin: 'https://stage.example.test:9443',
      id: 'work.bonifacio.feelmyrythm.dev',
      scheme: 'feelmyrythm-dev',
      webview: 'dev.app.feelmyrythm.local',
    });
    expect(mobileXcodeSettings(target)).toContain('FMR_LINK_HOST = stage.example.test\n');
    expect(resolveMobileTarget(main)).toMatchObject({
      origin: 'https://bonifacio.work',
      webview: 'app.feelmyrythm.local',
      scheme: 'feelmyrythm',
    });
    expect(() => resolveMobileTarget({ ...main, FMR_MOBILE_DEV_ORIGIN: target.origin })).toThrow();
  });

  it.each([
    '',
    'https://localhost:5173',
    'https://127.0.0.1',
    'https://bonifacio.work',
    'https://app.feelmyrythm.local',
    'https://bonifacio.work.',
    'http://example.test',
    'https://user@example.test',
    'https://example.test/',
    'https://example.test/path',
    'https://example.test?query',
    'https://example.test#fragment',
  ])('rejects non-isolated or ambiguous development origin %s', (origin) => {
    expect(() => resolveMobileTarget({ ...dev, FMR_MOBILE_DEV_ORIGIN: origin })).toThrow();
  });

  it('allows a non-routable test origin only on CI and rejects invalid branch/auth combinations', () => {
    const ci = { ...dev, FMR_MOBILE_DEV_ORIGIN: 'https://localhost:5173', CI: 'true' };
    expect(resolveMobileTarget(ci).host).toBe('localhost');
    expect(() => resolveMobileTarget({ ...ci, PORTFOLIO_AUTH_MODE: 'sso' })).toThrow();
    expect(() => resolveMobileTarget({ ...ci, PORTFOLIO_BRANCH: 'codex' })).toThrow();
  });
});
