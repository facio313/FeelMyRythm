import type { components } from '@feelmyrythm/protocol';
import { ApiError, type ApiClient } from './api';

type Room = components['schemas']['RoomOut'];
const key = 'fmr.session.recent.v1';
const validId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const lifetime = 60 * 60 * 1000;

// One hint in this tab. Never keep a credential, participant list or score title.
export function rememberJoinedRoom(userId: string, room: Room) {
  if (!validId.test(room.roomId)) return;
  try {
    sessionStorage.setItem(
      key,
      JSON.stringify({
        userId,
        roomId: room.roomId,
        piece: room.repertoireId,
        revision: room.tempoMapRevision,
        until: Date.now() + lifetime,
      }),
    );
  } catch {
    /* Entry by code remains available. */
  }
}

export function forgetRoom() {
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* Tab storage unavailable. */
  }
}

export async function recentRoom(client: ApiClient, userId: string, signal: AbortSignal) {
  let saved: string | null;
  try {
    saved = sessionStorage.getItem(key);
  } catch {
    return null;
  }
  if (!saved) return null;
  function discard() {
    try {
      if (!signal.aborted && sessionStorage.getItem(key) === saved) forgetRoom();
    } catch {
      /* The expired hint is never displayed. */
    }
    return null;
  }
  let data: unknown;
  try {
    data = JSON.parse(saved);
  } catch {
    return discard();
  }
  if (
    !data ||
    typeof data !== 'object' ||
    !('userId' in data) ||
    data.userId !== userId ||
    !('until' in data) ||
    typeof data.until !== 'number' ||
    data.until <= Date.now() ||
    data.until > Date.now() + lifetime ||
    !('roomId' in data) ||
    typeof data.roomId !== 'string' ||
    !validId.test(data.roomId) ||
    !('revision' in data) ||
    !('piece' in data)
  )
    return discard();
  try {
    const room = await client.get<Room>('/rooms/' + data.roomId, signal);
    signal.throwIfAborted();
    if (
      room.roomId !== data.roomId ||
      room.repertoireId !== data.piece ||
      room.tempoMapRevision !== data.revision ||
      !(Date.parse(room.expiresAt) > Date.now())
    )
      return discard();
    return { id: room.roomId, piece: room.repertoireId, revision: room.tempoMapRevision };
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404, 410].includes(error.status)) return discard();
    return null;
  }
}
