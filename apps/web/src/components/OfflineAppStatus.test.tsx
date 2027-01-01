import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PwaRuntimeContext, inspectOfflineApp } from '../lib/offlineApp';
import { SAFE_SERVICE_WORKER_SCOPE, SAFE_SERVICE_WORKER_SCRIPT } from '../lib/pwaCache';
import { OfflineAppStatus } from './OfflineAppStatus';

const files = 'assets/start.js assets/later.js assets/style.css assets/pdf.worker.min-mock.mjs';
const scope = new URL(SAFE_SERVICE_WORKER_SCOPE, location.href).href;
const controller = { scriptURL: new URL(SAFE_SERVICE_WORKER_SCRIPT, location.href).href };

afterEach(() => {
  cleanup();
  document.querySelector('meta[name="fmr-offline-assets"]')?.remove();
  vi.unstubAllGlobals();
});

function browser() {
  const meta = document.createElement('meta');
  meta.name = 'fmr-offline-assets';
  meta.content = files;
  document.head.append(meta);
  const worker = Object.assign(new EventTarget(), {
    controller: null as typeof controller | null,
    getRegistration: vi.fn<() => Promise<object | undefined>>(),
  });
  vi.stubGlobal('navigator', { serviceWorker: worker });
  const requests = ['index.html?__WB_REVISION__=test', ...files.split(' ')].map((file) => ({
    url: scope + file,
  }));
  const cache = {
    keys: vi.fn(async () => requests),
    match: vi.fn(async () => new Response(files)),
  };
  const storage = {
    keys: vi.fn(async () => ['workbox-precache-v2-' + scope]),
    open: vi.fn(async () => cache),
  };
  vi.stubGlobal('caches', storage);
  return { worker, requests, cache, storage };
}

it('distinguishes unsupported, no registration, an uncontrolled page and a missing file', async () => {
  vi.stubGlobal('navigator', {});
  expect(await inspectOfflineApp('uncontrolled')).toBe('online-only');
  const { worker, requests } = browser();
  expect(await inspectOfflineApp('uncontrolled')).toBe('online-only');
  worker.getRegistration.mockResolvedValue({});
  expect(await inspectOfflineApp('uncontrolled')).toBe('uncontrolled');
  worker.controller = controller;
  expect(await inspectOfflineApp('controlled')).toBe('ready');
  requests.pop();
  requests.push({ url: scope + 'assets/other.js' });
  expect(await inspectOfflineApp('controlled')).toBe('incomplete');
});

it('does not confirm readiness from an old shell, another app, or an inaccessible precache', async () => {
  const { worker, cache, storage } = browser();
  worker.controller = controller;
  cache.match.mockResolvedValueOnce(new Response('old shell'));
  expect(await inspectOfflineApp('controlled')).toBe('incomplete');
  storage.keys.mockResolvedValueOnce([
    'workbox-precache-v2-https://app.example/another/',
    'fmr-api',
  ]);
  expect(await inspectOfflineApp('controlled')).toBe('incomplete');
  storage.keys.mockRejectedValueOnce(new Error('blocked'));
  expect(await inspectOfflineApp('controlled')).toBe('unknown');
  expect(storage.open).toHaveBeenCalledTimes(1);
});

it('checks again in the current window when a user requests it or the controller changes', async () => {
  const { worker, requests } = browser();
  worker.getRegistration.mockResolvedValue({});
  render(
    <PwaRuntimeContext value="uncontrolled">
      <OfflineAppStatus />
    </PwaRuntimeContext>,
  );
  expect(await screen.findByText(/이 창에 저장된 앱 파일이 연결되지/)).toBeVisible();
  worker.controller = controller;
  worker.dispatchEvent(new Event('controllerchange'));
  expect(await screen.findByText(/실행 파일을 모두 확인/)).toBeVisible();
  requests.pop();
  fireEvent.click(screen.getByRole('button', { name: '앱 파일 다시 확인' }));
  expect(await screen.findByText(/앱 파일이 일부 없습니다/)).toBeVisible();
});
