import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { mobileXcodeSettings, resolveMobileTarget } from '../mobile/src/buildTarget';
import { webviewBootstrap, webviewUpdate } from '../mobile/src/webview';
import { resolvePortfolioAuthBuildContract } from './src/lib/portfolioAuthContract';

export default defineConfig(({ mode, command }) => {
  const mobile = mode === 'mobile';
  const e2e = mode === 'e2e';
  const devServer = command === 'serve' && mode === 'development';
  const buildEnvironment = { ...loadEnv(mode, process.cwd(), ''), ...process.env };
  const portfolioAuth = resolvePortfolioAuthBuildContract(buildEnvironment);
  // Capacitor and post-sync validation receive the same explicit environment.
  const target = mobile ? resolveMobileTarget(process.env) : null;
  const revision = buildEnvironment.FMR_SOURCE_REVISION;
  if (revision && !/^[a-f0-9]{40}$/.test(revision)) throw new Error('Invalid web source revision.');

  return {
    base: mobile ? './' : '/feelmyrythm/',
    // Watch the same sources as the initial library build during local edits.
    ...(devServer
      ? {
          resolve: {
            alias: {
              '@feelmyrythm/core': fileURLToPath(
                new URL('../../packages/core/src/index.ts', import.meta.url),
              ),
              '@feelmyrythm/audio': fileURLToPath(
                new URL('../../packages/audio/src/index.ts', import.meta.url),
              ),
            },
          },
        }
      : {}),
    ...(mobile
      ? {
          build: {
            outDir: '../mobile/web',
            emptyOutDir: true,
            manifest: 'fmr-assets.json',
            target: ['chrome100', 'safari15'],
          },
        }
      : {}),
    define: {
      __FMR_MOBILE_SERVER_ORIGIN__: JSON.stringify(target?.origin ?? ''),
      __FMR_MOBILE_LINK_SCHEME__: JSON.stringify(target?.scheme ?? ''),
      __FMR_PWA_ENABLED__: JSON.stringify(!mobile && !e2e),
      __FMR_PORTFOLIO_AUTH_MODE__: JSON.stringify(portfolioAuth.authMode),
      __FMR_MANAGED_LOCAL_SSO__: JSON.stringify(portfolioAuth.managedLocalSso),
    },
    plugins: [
      revision !== undefined &&
        revision !== '' &&
        !mobile && {
          name: 'feelmyrythm-revision',
          apply: 'build',
          transformIndexHtml() {
            return [
              { tag: 'meta', attrs: { name: 'fmr-revision', content: revision }, injectTo: 'head' },
            ];
          },
        },
      devServer && {
        name: 'feelmyrythm-reload-workspace',
        // A shared clock or engine change also replaces provider imports. A
        // partial React refresh would mix context instances from both builds.
        hotUpdate({ file, modules }) {
          if (this.environment.name !== 'client' || !/\/packages\/(core|audio)\/src\//.test(file))
            return;
          for (const changed of modules) this.environment.moduleGraph.invalidateModule(changed);
          this.environment.hot.send({ type: 'full-reload' });
          return [];
        },
      },
      react(),
      tailwindcss(),
      !mobile &&
        !e2e && {
          name: 'feelmyrythm-offline-assets',
          apply: 'build',
          transformIndexHtml: {
            order: 'post',
            handler(_html, { bundle }) {
              // Readiness is checked against this document's own production files, never a count.
              const files = Object.keys(bundle ?? {})
                .filter((name) => /^assets\/.+\.(?:m?js|css|wasm)$/.test(name))
                .sort();
              return [
                {
                  tag: 'meta',
                  injectTo: 'head',
                  attrs: { name: 'fmr-offline-assets', content: files.join(' ') },
                },
              ];
            },
          },
        },
      ...(target
        ? [
            {
              name: 'feelmyrythm-mobile-index-paths',
              generateBundle(this: {
                emitFile(file: { type: 'asset'; fileName: string; source: string }): string;
              }) {
                this.emitFile({
                  type: 'asset',
                  fileName: 'fmr-mobile.json',
                  source: JSON.stringify(target),
                });
                this.emitFile({
                  type: 'asset',
                  fileName: 'fmr-mobile.xcconfig',
                  source: mobileXcodeSettings(target),
                });
                this.emitFile({
                  type: 'asset',
                  fileName: 'webview-compat.js',
                  source: webviewBootstrap,
                });
                this.emitFile({
                  type: 'asset',
                  fileName: 'webview-update.html',
                  source: webviewUpdate,
                });
              },
              transformIndexHtml: (html: string) =>
                html
                  .replace(/(src|href)="\/feelmyrythm\//g, '$1="./')
                  .replace('<head>', '<head><script src="./webview-compat.js"></script>'),
            },
          ]
        : []),
      VitePWA({
        disable: mobile || e2e,
        filename: 'sw.js',
        injectRegister: false,
        registerType: 'autoUpdate',
        includeAssets: [
          'icon.svg',
          'icon-192.png',
          'icon-512.png',
          'icon-maskable-512.png',
          'apple-touch-icon.png',
        ],
        manifest: {
          id: '/feelmyrythm/',
          name: 'FeelMyRythm',
          short_name: 'FeelMyRythm',
          lang: 'ko-KR',
          description: '앙상블 동기화 메트로놈과 연습 관리',
          categories: ['music', 'productivity', 'utilities'],
          theme_color: '#0C0D10',
          background_color: '#0C0D10',
          display: 'standalone',
          start_url: '/feelmyrythm/',
          scope: '/feelmyrythm/',
          icons: [
            {
              src: 'icon-192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'icon-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'icon-maskable-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          // Registration is security-gated in main.tsx. Since injectRegister is false,
          // vite-plugin-pwa does not infer these auto-update flags for us.
          skipWaiting: true,
          clientsClaim: true,
          navigateFallback: '/feelmyrythm/index.html',
          navigateFallbackDenylist: [
            /^\/feelmyrythm\/api(?:\/|$)/,
            /^\/feelmyrythm\/apple-session\.html(?:\?|$)/,
          ],
          globIgnores: ['**/apple-session.html'],
          // Local scores must render on their first offline open, even after an app update.
          globPatterns: ['**/*.{js,wasm,css,html}', 'assets/pdf.worker.min-*.mjs'],
          runtimeCaching: [
            {
              urlPattern: ({ url }) =>
                url.origin === self.location.origin &&
                /^\/feelmyrythm\/assets\/(?:pdf(?:\.worker\.min)?|opensheetmusicdisplay)[^/]*\.(?:js|mjs)$/.test(
                  url.pathname,
                ),
              handler: 'CacheFirst',
              options: {
                cacheName: 'fmr-score-renderers',
                expiration: { maxEntries: 6, maxAgeSeconds: 60 * 60 * 24 * 30 },
              },
            },
            {
              urlPattern: ({ request, url }) =>
                url.origin === self.location.origin &&
                !/^\/feelmyrythm\/api(?:\/|$)/.test(url.pathname) &&
                (request.destination === 'image' || request.destination === 'font'),
              handler: 'CacheFirst',
              options: {
                cacheName: 'fmr-public-assets-v3',
                expiration: { maxEntries: 32, maxAgeSeconds: 60 * 60 * 24 * 30 },
              },
            },
          ],
        },
      }),
    ],
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        '/feelmyrythm/api': {
          target: 'http://127.0.0.1:8000',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/feelmyrythm/, ''),
        },
        '/feelmyrythm/ws': {
          target: 'ws://127.0.0.1:8000',
          ws: true,
          rewrite: (path) => path.replace(/^\/feelmyrythm/, ''),
        },
      },
    },
  };
});
