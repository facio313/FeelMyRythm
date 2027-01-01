import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AnnotationSyncClient,
  type AnnotationSyncEvent,
  type AnnotationSyncStatus,
} from './annotationClient';
import type { VersionedAnnotation } from './scoreApi';

type SocketListener = (event: Event | MessageEvent | CloseEvent) => void;

class FakeWebSocket {
  static readonly OPEN = 1;
  static instances: FakeWebSocket[] = [];

  readyState = 0;
  readonly sent: string[] = [];
  private readonly listeners = new Map<string, SocketListener[]>();

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: SocketListener): void {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  send(value: string): void {
    this.sent.push(value);
  }

  close(): void {
    this.readyState = 3;
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.emit('open', new Event('open'));
  }

  message(value: unknown): void {
    this.emit('message', new MessageEvent('message', { data: JSON.stringify(value) }));
  }

  serverClose(code = 1006): void {
    this.readyState = 3;
    const event = new Event('close') as CloseEvent;
    Object.defineProperty(event, 'code', { value: code });
    this.emit('close', event);
  }

  private emit(type: string, event: Event | MessageEvent | CloseEvent): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

const annotationRecord = {
  id: 'annotation-1',
  scoreId: 'score-1',
  authorId: 'user-1',
  scope: 'project',
  revision: 2,
  data: {
    kind: 'text',
    page: 1,
    measureNumber: 3,
    payload: { x: 0.4, y: 0.3, text: 'forte', anchorType: 'measure' },
  },
  createdAt: '2026-08-15T00:00:00Z',
  updatedAt: '2026-08-15T00:00:01Z',
};

function sent(socket: FakeWebSocket): Array<{ type: string; payload: Record<string, unknown> }> {
  return socket.sent.map((item) => JSON.parse(item) as never);
}

function joined(socket: FakeWebSocket): void {
  socket.message({
    type: 'ANNOTATION_JOINED',
    payload: { repertoireId: 'repertoire-1', userId: 'user-1' },
  });
}

describe('AnnotationSyncClient', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('joins, validates snapshots, and delivers upsert and delete events', () => {
    const snapshots: VersionedAnnotation[][] = [];
    const events: AnnotationSyncEvent[] = [];
    const statuses: AnnotationSyncStatus[] = [];
    const client = new AnnotationSyncClient('repertoire-1', 'token-1', {
      onSnapshot: (value) => snapshots.push(value),
      onEvent: (value) => events.push(value),
      onStatus: (value) => statuses.push(value),
    });
    client.connect();
    const socket = FakeWebSocket.instances[0]!;
    expect(socket.url).toContain('/feelmyrythm/ws/repertoires/repertoire-1/annotations');
    socket.open();
    expect(sent(socket)[0]).toMatchObject({
      type: 'JOIN_ANNOTATIONS',
      payload: { repertoireId: 'repertoire-1', accessToken: 'token-1' },
    });

    joined(socket);
    expect(statuses.at(-1)).toEqual({ state: 'connecting' });
    socket.message({
      type: 'ANNOTATION_SNAPSHOT',
      payload: { repertoireId: 'repertoire-1', annotations: [annotationRecord] },
    });
    expect(statuses.at(-1)).toEqual({ state: 'live' });
    expect(snapshots[0]?.[0]).toMatchObject({
      id: 'annotation-1',
      scoreId: 'score-1',
      revision: 2,
      measureNumber: 3,
    });

    socket.message({
      type: 'ANNOTATION_EVENT',
      payload: {
        eventId: 'event-1',
        repertoireId: 'repertoire-1',
        operation: 'upsert',
        annotationId: 'annotation-1',
        revision: 2,
        scope: 'project',
        authorId: 'user-1',
        annotation: annotationRecord,
      },
    });
    socket.message({
      type: 'ANNOTATION_EVENT',
      payload: {
        eventId: 'event-2',
        repertoireId: 'repertoire-1',
        operation: 'delete',
        annotationId: 'annotation-1',
        revision: 2,
        scope: 'project',
        authorId: 'user-1',
        annotation: null,
      },
    });
    expect(events.map((event) => event.operation)).toEqual(['upsert', 'delete']);
    expect(events[0]?.annotation?.payload.text).toBe('forte');

    vi.advanceTimersByTime(15_000);
    expect(sent(socket).some((envelope) => envelope.type === 'ANNOTATION_PING')).toBe(true);
    client.disconnect();
  });

  it.each(['missing', 'malformed', 'unanswered ping', 'wrong nonce'])(
    'stops reporting live and reconnects for %s',
    (scenario) => {
      const statuses: AnnotationSyncStatus[] = [];
      const onSnapshot = vi.fn();
      const client = new AnnotationSyncClient('repertoire-1', 'token', {
        onSnapshot,
        onEvent: vi.fn(),
        onStatus: (status) => statuses.push(status),
      });
      client.connect();
      const socket = FakeWebSocket.instances[0]!;
      socket.open();
      joined(socket);
      if (scenario !== 'missing') {
        socket.message({
          type: 'ANNOTATION_SNAPSHOT',
          payload: {
            repertoireId: 'repertoire-1',
            annotations: scenario === 'malformed' ? [{}] : [],
          },
        });
      }
      if (scenario === 'missing' || scenario === 'malformed') {
        expect(onSnapshot).not.toHaveBeenCalled();
        expect(statuses.some((status) => status.state === 'live')).toBe(false);
        if (scenario === 'missing') vi.advanceTimersByTime(15_000);
      } else {
        vi.advanceTimersByTime(15_000);
        expect(sent(socket).at(-1)?.type).toBe('ANNOTATION_PING');
        if (scenario === 'wrong nonce')
          socket.message({ type: 'ANNOTATION_PONG', payload: { nonce: 'wrong' } });
        vi.advanceTimersByTime(10_000);
      }
      expect(statuses.at(-1)?.state).toBe('reconnecting');
      expect(socket.readyState).toBe(3);
      vi.advanceTimersByTime(500);
      expect(FakeWebSocket.instances).toHaveLength(2);
      client.disconnect();
      vi.advanceTimersByTime(60_000);
      expect(FakeWebSocket.instances).toHaveLength(2);
    },
  );

  it.each(['pageshow', 'visibilitychange'])(
    'rechecks a stale live badge on %s even if timers were frozen',
    (eventName) => {
      const statuses: AnnotationSyncStatus[] = [];
      const client = new AnnotationSyncClient('repertoire-1', 'token', {
        onSnapshot: vi.fn(),
        onEvent: vi.fn(),
        onStatus: (status) => statuses.push(status),
      });
      const resume = () =>
        (eventName === 'pageshow' ? window : document).dispatchEvent(new Event(eventName));
      const snapshot = {
        type: 'ANNOTATION_SNAPSHOT',
        payload: { repertoireId: 'repertoire-1', annotations: [] },
      };
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      client.connect();
      try {
        const socket = FakeWebSocket.instances[0]!;
        socket.open();
        joined(socket);
        socket.message(snapshot);
        vi.advanceTimersByTime(15_000);
        const ping = sent(socket).at(-1)!;
        socket.message({ type: 'ANNOTATION_PONG', payload: { nonce: ping.payload.nonce } });
        const confirmed = Date.now();
        vi.setSystemTime(confirmed + 24_999);
        resume();
        expect(statuses.at(-1)?.state).toBe('live');
        expect(socket.readyState).toBe(FakeWebSocket.OPEN);
        vi.setSystemTime(confirmed + 120_000);
        resume();
        resume();
        expect(statuses.at(-1)?.state).toBe('reconnecting');
        expect(socket.readyState).toBe(3);
        socket.message(snapshot);
        vi.advanceTimersByTime(500);
        expect(FakeWebSocket.instances).toHaveLength(2);
        const next = FakeWebSocket.instances[1]!;
        next.open();
        joined(next);
        expect(statuses.at(-1)?.state).not.toBe('live');
        next.message(snapshot);
        expect(statuses.at(-1)?.state).toBe('live');
      } finally {
        client.disconnect();
      }
      vi.setSystemTime(Date.now() + 120_000);
      resume();
      vi.advanceTimersByTime(60_000);
      expect(FakeWebSocket.instances).toHaveLength(2);
    },
  );

  it('keeps a healthy connection alive only when the server echoes the outstanding ping', () => {
    const onStatus = vi.fn();
    const client = new AnnotationSyncClient('repertoire-1', 'token', {
      onSnapshot: vi.fn(),
      onEvent: vi.fn(),
      onStatus,
    });
    client.connect();
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    joined(socket);
    socket.message({
      type: 'ANNOTATION_SNAPSHOT',
      payload: { repertoireId: 'repertoire-1', annotations: [] },
    });
    for (let i = 0; i < 8; i++) {
      vi.advanceTimersByTime(15_000);
      const ping = sent(socket).at(-1);
      expect(ping?.type).toBe('ANNOTATION_PING');
      socket.message({ type: 'ANNOTATION_PONG', payload: { nonce: ping?.payload.nonce } });
    }
    expect(onStatus).toHaveBeenLastCalledWith({ state: 'live' });
    expect(FakeWebSocket.instances).toHaveLength(1);
    client.disconnect();
  });

  it.each([4403, 4404])('closes on access loss %s without retrying authentication', (code) => {
    const onAccessLost = vi.fn();
    const onUnauthorized = vi.fn();
    const onStatus = vi.fn();
    const client = new AnnotationSyncClient('repertoire-1', 'token', {
      onSnapshot: vi.fn(),
      onEvent: vi.fn(),
      onStatus,
      onAccessLost,
      onUnauthorized,
    });
    client.connect();
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.serverClose(code);
    vi.advanceTimersByTime(120_000);
    expect(onAccessLost).toHaveBeenCalledOnce();
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(onStatus).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'closed' }));
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('retries a temporary refresh failure before reconnecting with a rotated token', async () => {
    const onUnauthorized = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce('rotated');
    const onStatus = vi.fn();
    const client = new AnnotationSyncClient('repertoire-1', 'token', {
      onSnapshot: vi.fn(),
      onEvent: vi.fn(),
      onStatus,
      onUnauthorized,
    });
    client.connect();
    FakeWebSocket.instances[0]!.serverClose(4401);
    await vi.advanceTimersByTimeAsync(1);
    expect(onStatus).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'reconnecting' }));
    await vi.advanceTimersByTimeAsync(500);
    const replacement = FakeWebSocket.instances[1]!;
    replacement.open();
    expect(sent(replacement)[0]?.payload.accessToken).toBe('rotated');
    client.disconnect();
  });

  it('reconnects and accepts a replacement snapshot after a network close', () => {
    const snapshots: VersionedAnnotation[][] = [];
    const statuses: AnnotationSyncStatus[] = [];
    const client = new AnnotationSyncClient('repertoire-1', 'token-1', {
      onSnapshot: (value) => snapshots.push(value),
      onEvent: vi.fn(),
      onStatus: (value) => statuses.push(value),
    });
    client.connect();
    const first = FakeWebSocket.instances[0]!;
    first.open();
    joined(first);
    first.serverClose(1006);
    expect(statuses.at(-1)?.state).toBe('reconnecting');

    vi.advanceTimersByTime(500);
    const second = FakeWebSocket.instances[1]!;
    second.open();
    joined(second);
    second.message({
      type: 'ANNOTATION_SNAPSHOT',
      payload: { repertoireId: 'repertoire-1', annotations: [annotationRecord] },
    });
    expect(snapshots.at(-1)?.map((item) => item.id)).toEqual(['annotation-1']);
    expect(statuses.at(-1)?.state).toBe('live');
    client.disconnect();
  });

  it('refreshes one rejected token and treats a repeated rejection as terminal', async () => {
    const onUnauthorized = vi.fn().mockResolvedValue('token-2');
    const statuses: AnnotationSyncStatus[] = [];
    const client = new AnnotationSyncClient('repertoire-1', 'token-1', {
      onSnapshot: vi.fn(),
      onEvent: vi.fn(),
      onStatus: (value) => statuses.push(value),
      onUnauthorized,
    });
    client.connect();
    const first = FakeWebSocket.instances[0]!;
    first.open();
    first.serverClose(4401);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    expect(onUnauthorized).toHaveBeenCalledWith('token-1');

    const second = FakeWebSocket.instances[1]!;
    second.open();
    expect(sent(second)[0]).toMatchObject({ payload: { accessToken: 'token-2' } });
    second.serverClose(4401);
    expect(statuses.at(-1)?.state).toBe('closed');
    expect(onUnauthorized).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });
});
