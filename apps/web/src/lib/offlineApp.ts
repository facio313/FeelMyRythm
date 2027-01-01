import { createContext } from 'react';
import {
  isSafeWorker,
  SAFE_SERVICE_WORKER_SCOPE,
  withStartupDeadline,
  type SafePwaRuntimeState,
} from './pwaCache';

/** A successful safety gate alone does not guarantee an installed app or offline files. */
export const PwaRuntimeContext = createContext<SafePwaRuntimeState | null>(null);
export type OfflineFileStatus = 'online-only' | 'uncontrolled' | 'incomplete' | 'unknown' | 'ready';

async function inspect(runtime: SafePwaRuntimeState | null): Promise<OfflineFileStatus> {
  if (!navigator.serviceWorker || !window.caches) return 'online-only';
  const worker = navigator.serviceWorker;
  const controller = worker.controller;
  const scope = new URL(SAFE_SERVICE_WORKER_SCOPE, location.href).href;
  if (!controller) {
    if (runtime === 'controlled') return 'uncontrolled';
    return (await worker.getRegistration(scope)) ? 'uncontrolled' : 'online-only';
  }
  if (!isSafeWorker(controller, location.href)) return 'unknown';
  const manifest = document.querySelector<HTMLMetaElement>(
    'meta[name="fmr-offline-assets"]',
  )?.content;
  const files = manifest?.trim().split(/\s+/);
  if (!manifest || !files?.every((name) => name.startsWith('assets/'))) return 'unknown';
  // Workbox uses a scope-specific precache. Ignore public asset caches and other apps.
  const name = (await caches.keys()).find(
    (key) => key.startsWith('workbox-precache-') && key.endsWith('-' + scope),
  );
  if (!name) return 'incomplete';
  const cache = await caches.open(name);
  const keys = await cache.keys();
  const paths = new Set(keys.map((request) => request.url.split('?')[0]));
  if (files.some((file) => !paths.has(scope + file))) return 'incomplete';
  const shellKeys = keys.filter((request) => request.url.split('?')[0] === scope + 'index.html');
  if (shellKeys.length !== 1) return 'incomplete';
  const shell = await cache.match(shellKeys[0]!);
  if (!shell?.ok || !(await shell.text()).includes(manifest)) return 'incomplete';
  if (worker.controller !== controller) return 'unknown';
  return 'ready';
}

export async function inspectOfflineApp(
  runtime: SafePwaRuntimeState | null,
): Promise<OfflineFileStatus> {
  try {
    return await withStartupDeadline(() => inspect(runtime), 5000);
  } catch {
    return 'unknown';
  }
}
