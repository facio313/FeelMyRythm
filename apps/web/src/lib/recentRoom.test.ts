import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiClient, ApiError } from './api';
import { forgetRoom, recentRoom, rememberJoinedRoom } from './recentRoom';

const room = {
  roomId: '55555555-6666-4444-8000-111111111111',
  tempoMapRevision: 3,
  leaderId: 'leader',
  repertoireId: 'piece',
  leadTimeMs: 3000,
  expiresAt: new Date(Date.now() + 7_200_000).toISOString(),
};
const client = new ApiClient(
  () => null,
  () => {},
);
const signal = new AbortController().signal;
beforeEach(() => {
  forgetRoom();
  rememberJoinedRoom('first', room);
});
afterEach(() => {
  forgetRoom();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
it('offers a checked room only for its original user and pinned version', async () => {
  const get = vi.spyOn(client, 'get').mockResolvedValue(room);
  expect(await recentRoom(client, 'first', signal)).toEqual({
    id: room.roomId,
    piece: 'piece',
    revision: 3,
  });
  expect(get).toHaveBeenCalledExactlyOnceWith('/rooms/' + room.roomId, signal);
  get.mockClear();
  expect(await recentRoom(client, 'second', signal)).toBeNull();
  expect(get).not.toHaveBeenCalled();
});
it.each([403, 404, 410])('forgets the room on authoritative rejection %i', async (status) => {
  const get = vi
    .spyOn(client, 'get')
    .mockRejectedValueOnce(new ApiError(status, {}))
    .mockResolvedValue(room);
  expect(await recentRoom(client, 'first', signal)).toBeNull();
  expect(await recentRoom(client, 'first', signal)).toBeNull();
  expect(get).toHaveBeenCalledTimes(1);
});
it('hides a network error, expires old hints, and rejects a changed revision', async () => {
  const get = vi
    .spyOn(client, 'get')
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce({ ...room, tempoMapRevision: 4 });
  expect(await recentRoom(client, 'first', signal)).toBeNull();
  expect(await recentRoom(client, 'first', signal)).toBeNull();
  vi.useFakeTimers();
  rememberJoinedRoom('first', room);
  vi.advanceTimersByTime(3_600_001);
  expect(await recentRoom(client, 'first', signal)).toBeNull();
  expect(get).toHaveBeenCalledTimes(2);
});
