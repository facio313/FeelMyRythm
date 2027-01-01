import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import process from 'node:process';
import { mobileXcodeSettings, resolveMobileTarget } from '../src/buildTarget.ts';
import { webviewBootstrap, webviewUpdate } from '../src/webview.ts';

const target = resolveMobileTarget(process.env);

function requireFile(root, asset) {
  const path = resolve(root, asset);
  if (
    !path.startsWith(root + sep) ||
    !existsSync(path) ||
    !statSync(path).isFile() ||
    !statSync(path).size
  )
    throw new Error(`Mobile build is missing an emitted asset: ${asset}`);
  return path;
}

function verifyManifest(root) {
  const manifest = JSON.parse(readFileSync(requireFile(root, 'fmr-assets.json'), 'utf8'));
  if (!Object.values(manifest).some((chunk) => chunk.isEntry))
    throw new Error('Mobile build manifest has no entry point');
  for (const chunk of Object.values(manifest)) {
    for (const file of [chunk.file, ...(chunk.assets ?? []), ...(chunk.css ?? [])]) {
      requireFile(root, file);
    }
    for (const key of [...(chunk.imports ?? []), ...(chunk.dynamicImports ?? [])]) {
      if (!Object.hasOwn(manifest, key)) throw new Error(`Missing mobile dependency: ${key}`);
    }
  }
  const assets = readdirSync(resolve(root, 'assets'), { recursive: true, encoding: 'utf8' });
  if (!assets.some((name) => /^pdf\.worker\.min-[\w-]+\.mjs$/.test(name))) {
    throw new Error('The PDF worker is missing from the mobile build');
  }
  const metadata = JSON.parse(readFileSync(requireFile(root, 'fmr-mobile.json'), 'utf8'));
  for (const [key, expected] of Object.entries(target)) {
    if (metadata[key] !== expected) throw new Error(`Mobile target mismatch: ${key}`);
  }
  if (
    readFileSync(requireFile(root, 'fmr-mobile.xcconfig'), 'utf8') !== mobileXcodeSettings(target)
  )
    throw new Error('The Xcode mobile target differs from the web bundle');
  return assets;
}

function readReachableJavaScript(root, entryAssets) {
  const pending = entryAssets.map((asset) => resolve(root, asset.replace(/^\.\//, '')));
  const visited = new Set();
  const sources = [];

  while (pending.length > 0) {
    const filePath = pending.pop();
    if (!filePath || visited.has(filePath)) continue;
    if (filePath !== root && !filePath.startsWith(`${root}${sep}`)) {
      throw new Error(`Mobile web JavaScript dependency escapes the bundle root: ${filePath}`);
    }
    // Unhashed PDF.js defaults are not emitted when the app supplies its own worker.
    if (!existsSync(filePath) && !/-[\w-]{8}\.m?js$/.test(filePath)) continue;

    visited.add(filePath);
    const source = readFileSync(filePath, 'utf8');
    sources.push(source);
    for (const match of source.matchAll(/["'`](\.\.?\/[^"'`?#]+\.m?js)(?:[?#][^"'`]*)?["'`]/g)) {
      const dependency = resolve(dirname(filePath), match[1]);
      if (!visited.has(dependency)) pending.push(dependency);
    }
  }

  return sources.join('\n');
}

const roots = (process.argv.length > 2 ? process.argv.slice(2) : ['web']).map((path) =>
  resolve(process.cwd(), path),
);

let emitted = [];
for (const root of roots) {
  const indexPath = resolve(root, 'index.html');

  if (!existsSync(indexPath)) {
    throw new Error(`Mobile web entry point is missing: ${indexPath}`);
  }

  const html = readFileSync(indexPath, 'utf8');
  if (
    !html.includes('src="./webview-compat.js"') ||
    readFileSync(requireFile(root, 'webview-compat.js'), 'utf8') !== webviewBootstrap ||
    readFileSync(requireFile(root, 'webview-update.html'), 'utf8') !== webviewUpdate
  ) {
    throw new Error('Mobile WebView compatibility and recovery assets are missing or stale');
  }
  const assets = verifyManifest(root);
  if (root === roots[0]) {
    emitted = assets.filter((name) => statSync(resolve(root, 'assets', name)).isFile());
  } else {
    for (const name of emitted) {
      const path = requireFile(root, 'assets/' + name);
      if (!readFileSync(path).equals(readFileSync(resolve(roots[0], 'assets', name)))) {
        throw new Error(`Native copy differs from the web build: ${name}`);
      }
    }
    const config = JSON.parse(readFileSync(resolve(root, '..', 'capacitor.config.json'), 'utf8'));
    if (config.appId !== target.id || config.server?.hostname !== target.webview)
      throw new Error('The native app and web bundle were built for different environments');
  }
  const referencedAssets = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map((match) => match[1])
    .filter((value) => value && !/^(?:[a-z]+:|\/\/|#)/i.test(value));

  const missingAssets = referencedAssets.filter((asset) => {
    const relativePath = asset.replace(/^\.\//, '').split(/[?#]/, 1)[0];
    return relativePath ? !existsSync(resolve(root, relativePath)) : false;
  });

  if (missingAssets.length > 0) {
    throw new Error(`Mobile web assets are missing: ${missingAssets.join(', ')}`);
  }

  if (referencedAssets.some((asset) => asset.startsWith('/'))) {
    throw new Error('Mobile web entry point contains an absolute asset URL');
  }

  const javascript = readReachableJavaScript(
    root,
    referencedAssets.filter((asset) => /\.m?js(?:[?#]|$)/.test(asset)),
  );
  if (!javascript.includes(target.origin)) {
    throw new Error('Mobile web bundle does not contain the configured API/WebSocket origin');
  }
  if (/rel=["']manifest["']/i.test(html) || javascript.includes('serviceWorker.register')) {
    throw new Error('Mobile web bundle must not register the browser PWA service worker');
  }

  process.stdout.write(
    `Verified ${referencedAssets.length} mobile web asset references in ${indexPath}\n`,
  );
}
