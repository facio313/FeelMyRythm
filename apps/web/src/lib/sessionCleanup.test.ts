import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  PendingCleanupError,
  SESSION_KEY,
  recoverPendingActions,
  storeDeletionAttempt,
} from './sessionCleanup';

const clear = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('./localDb', () => ({ localDb: { deleteRemoteCache: clear } }));
vi.mock('@feelmyrythm/mobile', () => ({
  platformStorage: {
    secure: false,
    getItem: async (key: string) => window.localStorage.getItem(key),
    setItem: async (key: string, value: string) => window.localStorage.setItem(key, value),
    removeItem: async (key: string) => window.localStorage.removeItem(key),
  },
}));

const owner = { id: 'owner' };
const tokens = { accessToken: 'old-access', refreshToken: 'old-refresh' };
const next = { accessToken: 'new-access', refreshToken: 'new-refresh' };
const receipt = 'fmr.auth.deletion-pending.v1';
const attempt = { userId: owner.id, reviewId: 'a'.repeat(64) };
const session = JSON.stringify({ user: owner, tokens });
const request = vi.fn<typeof fetch>();
const recover = () => recoverPendingActions(() => true);

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(SESSION_KEY, session);
  window.localStorage.setItem(receipt, JSON.stringify(attempt));
  clear.mockClear();
  vi.stubGlobal(
    'fetch',
    request.mockReset().mockResolvedValueOnce(Response.json({ state: 'unknown' })),
  );
});

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

it('preserves the first pending deletion receipt on a second submit', async () => {
  await expect(
    storeDeletionAttempt({ ...attempt, reviewId: 'b'.repeat(64) }),
  ).rejects.toBeInstanceOf(PendingCleanupError);
  expect(window.localStorage.getItem(receipt)).toBe(JSON.stringify(attempt));
  expect(request).not.toHaveBeenCalled();
});

it('keeps a confirmed active account and cached work when another device replaced its review', async () => {
  request.mockResolvedValueOnce(Response.json(owner));
  await expect(recover()).resolves.toMatch(/현재 계정은 유지/);
  expect(request.mock.calls[1]?.[0]).toMatch(/\/users\/me$/);
  expect(window.localStorage.getItem(SESSION_KEY)).toBe(session);
  expect(window.localStorage.getItem(receipt)).toBeNull();
  expect(clear).not.toHaveBeenCalled();
});

it('keeps a renewed session after the access token expires during confirmation', async () => {
  request
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json(next))
    .mockResolvedValueOnce(Response.json(owner));
  await expect(recover()).resolves.toMatch(/현재 계정은 유지/);
  expect(JSON.parse(window.localStorage.getItem(SESSION_KEY)!)).toEqual({
    user: owner,
    tokens: next,
  });
  expect(clear).not.toHaveBeenCalled();
});

it('retries a failed account lookup with the rotated session without replaying the deletion', async () => {
  request
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json(next))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(recover()).rejects.toBeInstanceOf(PendingCleanupError);
  expect(window.localStorage.getItem(receipt)).toBe(JSON.stringify(attempt));
  expect(JSON.parse(window.localStorage.getItem(SESSION_KEY)!)).toEqual({
    user: owner,
    tokens: next,
  });
  request
    .mockResolvedValueOnce(Response.json({ state: 'unknown' }))
    .mockResolvedValueOnce(Response.json(owner));
  await expect(recover()).resolves.toMatch(/현재 계정은 유지/);
  expect(request.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  expect(clear).not.toHaveBeenCalled();
});

it('does not trust an unrelated account or alter the device after an inconclusive lookup', async () => {
  request.mockResolvedValueOnce(Response.json({ id: 'someone-else' }));
  await expect(recover()).rejects.toBeInstanceOf(PendingCleanupError);
  expect(window.localStorage.getItem(receipt)).toBe(JSON.stringify(attempt));
  expect(window.localStorage.getItem(SESSION_KEY)).toBe(session);
  expect(clear).not.toHaveBeenCalled();
});

it('leaves a new session intact if the account switches during confirmation', async () => {
  const replacement = JSON.stringify({ user: { id: 'new-owner' }, tokens: next });
  request.mockImplementationOnce(async () => {
    window.localStorage.setItem(SESSION_KEY, replacement);
    return Response.json(owner);
  });
  await expect(recover()).rejects.toBeInstanceOf(PendingCleanupError);
  expect(window.localStorage.getItem(receipt)).toBe(JSON.stringify(attempt));
  expect(window.localStorage.getItem(SESSION_KEY)).toBe(replacement);
  expect(clear).not.toHaveBeenCalled();
});

it('never uses a different active account to confirm an old deletion', async () => {
  const replacement = JSON.stringify({ user: { id: 'other' }, tokens: next });
  window.localStorage.setItem(SESSION_KEY, replacement);
  await expect(recover()).resolves.toMatch(/계정 삭제 문의처/);
  expect(request).toHaveBeenCalledOnce();
  expect(window.localStorage.getItem(SESSION_KEY)).toBe(replacement);
  expect(window.localStorage.getItem(receipt)).toBeNull();
  expect(clear).toHaveBeenCalledWith({ userId: owner.id });
});

it('keeps an interrupted identity check pending without removing any local work', async () => {
  request.mockRejectedValueOnce(new TypeError('Connection lost'));
  await expect(recover()).rejects.toBeInstanceOf(PendingCleanupError);
  expect(window.localStorage.getItem(receipt)).toBe(JSON.stringify(attempt));
  expect(window.localStorage.getItem(SESSION_KEY)).toBe(session);
  expect(clear).not.toHaveBeenCalled();
});

it('removes only the pending account copy when even a session renewal is rejected', async () => {
  request
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(recover()).resolves.toMatch(/계정 삭제 문의처/);
  expect(request).toHaveBeenCalledTimes(3);
  expect(window.localStorage.getItem(SESSION_KEY)).toBeNull();
  expect(window.localStorage.getItem(receipt)).toBeNull();
  expect(clear).toHaveBeenCalledWith({ userId: owner.id });
});
