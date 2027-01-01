import { createContext, runInContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { webviewBootstrap } from './webview';

function context() {
  const replace = vi.fn();
  const getRandomValues = vi.fn((bytes: Uint8Array) => bytes.fill(255));
  const target = createContext({
    crypto: { getRandomValues },
    location: { replace },
    AbortController,
    TextEncoder,
    ResizeObserver: class {},
    requestAnimationFrame: vi.fn(),
    Blob,
  });
  runInContext('globalThis.window = globalThis;', target);
  return { target, replace, getRandomValues };
}

it('keeps count-ins and score columns usable without new WebKit array helpers or randomUUID', () => {
  const { target, replace, getRandomValues } = context();
  runInContext(
    `
    delete Array.prototype.at;
    delete String.prototype.at;
    delete Object.hasOwn;
    delete Array.prototype.findLast;
    delete Array.prototype.findLastIndex;
  `,
    target,
  );
  runInContext(webviewBootstrap, target);
  expect(replace).not.toHaveBeenCalled();
  expect(runInContext('[1, 2, 3].findLastIndex((time) => time <= 2)', target)).toBe(1);
  expect(runInContext('[1, 2, 3].findLastIndex((time) => time < 1)', target)).toBe(-1);
  expect(runInContext('[1, 2, 3].findLast((column) => column <= 2)', target)).toBe(2);
  expect(runInContext('["ready", "beat"].at(-1)', target)).toBe('beat');
  expect(runInContext('Object.hasOwn({ time: 0 }, "time")', target)).toBe(true);
  expect(runInContext('crypto.randomUUID()', target)).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  expect(getRandomValues).toHaveBeenCalledOnce();
});

it('preserves native implementations and directs unsupported views to local recovery', () => {
  const { target, replace } = context();
  runInContext('crypto.randomUUID = () => "already-available"', target);
  runInContext(webviewBootstrap, target);
  expect(runInContext('crypto.randomUUID()', target)).toBe('already-available');
  runInContext('delete crypto.getRandomValues;', target);
  runInContext(webviewBootstrap, target);
  expect(replace).toHaveBeenCalledWith('./webview-update.html');
});
