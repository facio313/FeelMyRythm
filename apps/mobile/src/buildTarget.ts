type BuildEnvironment = Record<string, string | undefined>;

/** The mobile origin, app identity and inbound links are a single build choice. */
export function resolveMobileTarget(env: BuildEnvironment) {
  const branch = env.PORTFOLIO_BRANCH?.replace(/^refs\/heads\//, '');
  const dev = branch === 'dev';
  const authMode = dev ? 'local' : 'sso';
  if ((!dev && branch !== 'main') || env.PORTFOLIO_AUTH_MODE !== authMode) {
    throw new Error('Mobile builds require dev/local or main/sso');
  }
  const override = env.FMR_MOBILE_DEV_ORIGIN;
  const production = 'https://bonifacio.work';
  if (!dev && override) throw new Error('FMR_MOBILE_DEV_ORIGIN must be unset on main');
  if (dev && !override)
    throw new Error('Set FMR_MOBILE_DEV_ORIGIN to the isolated development HTTPS origin');
  const address = new URL(dev ? override! : production);
  const host = address.hostname;
  if (
    address.protocol !== 'https:' ||
    (dev && address.origin !== override) ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/i.test(host) ||
    (dev &&
      (host === 'bonifacio.work' ||
        host.endsWith('.bonifacio.work') ||
        host === 'app.feelmyrythm.local' ||
        host === 'dev.app.feelmyrythm.local'))
  )
    throw new Error('Mobile server must be a dedicated HTTPS origin without path or credentials');
  if (
    dev &&
    (host === 'localhost' || host.endsWith('.localhost') || /^(127|0)\./.test(host)) &&
    !(env.CI === 'true' && address.origin === 'https://localhost:5173')
  ) {
    throw new Error(
      'The mobile development server must be reachable from the device; loopback is only for CI',
    );
  }
  return {
    branch,
    authMode,
    origin: address.origin,
    host,
    id: dev ? 'work.bonifacio.feelmyrythm.dev' : 'work.bonifacio.feelmyrythm',
    name: dev ? 'FeelMyRythm Dev' : 'FeelMyRythm',
    scheme: dev ? 'feelmyrythm-dev' : 'feelmyrythm',
    webview: dev ? 'dev.app.feelmyrythm.local' : 'app.feelmyrythm.local',
  };
}

export function mobileXcodeSettings(target: ReturnType<typeof resolveMobileTarget>) {
  return [
    'FMR_APP_ID = ' + target.id,
    'FMR_APP_NAME = ' + target.name,
    'FMR_LINK_SCHEME = ' + target.scheme,
    'FMR_LINK_HOST = ' + target.host,
    '',
  ].join('\n');
}
