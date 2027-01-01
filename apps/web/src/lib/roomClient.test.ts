import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RoomClient, type RoomSnapshot } from './roomClient';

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

  serverClose(code = 1006): void {
    this.readyState = 3;
    const event = new Event('close') as CloseEvent;
    Object.defineProperty(event, 'code', { value: code });
    this.emit('close', event);
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.emit('open', new Event('open'));
  }

  message(value: unknown): void {
    this.emit('message', new MessageEvent('message', { data: JSON.stringify(value) }));
  }

  private emit(type: string, event: Event | MessageEvent | CloseEvent): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

function envelopes(socket: FakeWebSocket): Array<{
  type: string;
  payload: Record<string, unknown>;
}> {
  return socket.sent.map((value) => JSON.parse(value) as never);
}

describe('RoomClient protocol', () => {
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

  it('advertises Bluetooth and restores desired READY state after JOINED', () => {
    const client = new RoomClient('room-1', 'token-1', {
      calibrationId: 'calibration-1',
      bluetooth: true,
    });
    expect(client.setReady(true)).toBe(false);
    client.connect();
    const socket = FakeWebSocket.instances[0]!;
    socket.open();

    expect(envelopes(socket)[0]).toMatchObject({
      type: 'JOIN_ROOM',
      payload: {
        roomId: 'room-1',
        accessToken: 'token-1',
        calibrationId: 'calibration-1',
        bluetooth: true,
      },
    });
    socket.message({ type: 'JOINED', payload: { userId: 'user-1', role: 'member' } });
    expect(
      envelopes(socket).some(
        (message) => message.type === 'READY' && message.payload.ready === true,
      ),
    ).toBe(false);
    for (let i = 0; i < 10; i++) {
      const ping = envelopes(socket)
        .filter((message) => message.type === 'PING')
        .at(-1)!;
      const t0 = Number(ping.payload.t0);
      socket.message({ type: 'PONG', payload: { t0, serverReceiveTimeNs: (t0 + 1000) * 1e6 } });
      vi.advanceTimersByTime(80);
    }
    expect(envelopes(socket)).toContainEqual(
      expect.objectContaining({ type: 'READY', payload: { ready: true } }),
    );
    expect(envelopes(socket).filter(({ type }) => type === 'READY')).toHaveLength(1);
    client.disconnect();
  });

  it('rejects transport commands until JOINED and after disconnect', () => {
    const client = new RoomClient('room-1', 'token-1', { bluetooth: false });

    expect(client.start({ measure: 2, pass: 1 })).toBe(false);
    expect(client.seek({ measure: 4, pass: 2 })).toBe(false);
    expect(client.stop()).toBe(false);

    client.connect();
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    expect(client.start({ measure: 2, pass: 1 })).toBe(false);
    expect(envelopes(socket).map(({ type }) => type)).toEqual(['JOIN_ROOM']);

    socket.message({ type: 'JOINED', payload: { userId: 'user-1', role: 'leader' } });
    expect(client.start({ measure: 2, pass: 1 }, false)).toBe(true);
    expect(client.seek({ measure: 4, pass: 2 })).toBe(true);
    expect(client.stop()).toBe(true);
    expect(envelopes(socket)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'CMD_START',
          payload: { measure: 2, pass: 1, countIn: false, expectedVersion: 0 },
        }),
        expect.objectContaining({
          type: 'CMD_SEEK',
          payload: { measure: 4, pass: 2, expectedVersion: 0 },
        }),
        expect.objectContaining({ type: 'CMD_STOP', payload: { expectedVersion: 0 } }),
      ]),
    );

    client.disconnect();
    expect(client.start({ measure: 8, pass: 1 })).toBe(false);
    expect(client.setReady(true)).toBe(false);
  });

  it('distinguishes connecting, joined, and reconnecting states', () => {
    const client = new RoomClient('room-1', 'token-1', { bluetooth: false });
    const states: RoomSnapshot['connectionState'][] = [];
    client.subscribe((snapshot) => states.push(snapshot.connectionState));

    client.connect();
    const socket = FakeWebSocket.instances[0]!;
    expect(states.at(-1)).toBe('connecting');
    socket.open();
    expect(states.at(-1)).toBe('connecting');
    socket.message({ type: 'JOINED', payload: { userId: 'user-1', role: 'member' } });
    expect(states.at(-1)).toBe('joined');

    socket.serverClose();
    expect(states.at(-1)).toBe('reconnecting');
    client.disconnect();
  });

  it.each([4000, 4400, 4404])(
    'treats close code %d as terminal and never starts a reconnect loop',
    (code) => {
      const client = new RoomClient('room-1', 'token-1', { bluetooth: false });
      let snapshot: RoomSnapshot | undefined;
      client.subscribe((value) => {
        snapshot = value;
      });
      client.connect();
      const socket = FakeWebSocket.instances[0]!;
      socket.open();
      socket.serverClose(code);

      expect(snapshot?.connectionState).toBe('closed');
      expect(snapshot?.reconnecting).toBe(false);
      vi.advanceTimersByTime(60_000);
      expect(FakeWebSocket.instances).toHaveLength(1);
    },
  );

  it.each([4000, 4400, 4403, 4404])(
    'keeps terminal code %i closed across an offline/online race',
    (code) => {
      let online = true;
      vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
      const { client, socket, snapshot } = measuredRoom();
      online = false;
      socket.serverClose(code);
      online = true;
      window.dispatchEvent(new Event('online'));
      vi.advanceTimersByTime(60_000);
      expect(FakeWebSocket.instances).toHaveLength(1);
      expect(snapshot().connectionState).toBe('closed');
      expect(snapshot().transport).toBeNull();
      expect(snapshot().roster).toEqual([]);
      expect(client.start({ measure: 1, pass: 1 })).toBe(false);
    },
  );

  it('refreshes a rejected WebSocket token once and then makes a repeated 4401 terminal', async () => {
    const onUnauthorized = vi.fn().mockResolvedValue('token-2');
    const client = new RoomClient('room-1', 'token-1', { bluetooth: false }, { onUnauthorized });
    let snapshot: RoomSnapshot | undefined;
    client.subscribe((value) => {
      snapshot = value;
    });
    client.connect();
    const firstSocket = FakeWebSocket.instances[0]!;
    firstSocket.open();
    firstSocket.serverClose(4401);

    expect(snapshot?.connectionState).toBe('authenticating');
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    expect(onUnauthorized).toHaveBeenCalledOnce();
    expect(onUnauthorized).toHaveBeenCalledWith('token-1');

    const secondSocket = FakeWebSocket.instances[1]!;
    secondSocket.open();
    expect(envelopes(secondSocket)[0]).toMatchObject({
      type: 'JOIN_ROOM',
      payload: { accessToken: 'token-2' },
    });
    secondSocket.serverClose(4401);
    expect(snapshot?.connectionState).toBe('closed');
    expect(onUnauthorized).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it('waits offline without opening a socket and reconnects when the browser returns online', () => {
    let online = false;
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
    const client = new RoomClient('room-1', 'token-1', { bluetooth: false });
    let snapshot: RoomSnapshot | undefined;
    client.subscribe((value) => {
      snapshot = value;
    });

    client.connect();
    expect(snapshot?.connectionState).toBe('offline');
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(client.start({ measure: 1, pass: 1 })).toBe(false);

    online = true;
    window.dispatchEvent(new Event('online'));
    expect(snapshot?.connectionState).toBe('connecting');
    expect(FakeWebSocket.instances).toHaveLength(1);
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ type: 'JOINED', payload: { userId: 'user-1', role: 'member' } });
    expect(snapshot?.connectionState).toBe('joined');

    online = false;
    window.dispatchEvent(new Event('offline'));
    expect(snapshot?.connectionState).toBe('offline');
    expect(client.seek({ measure: 2, pass: 1 })).toBe(false);
    client.disconnect();
  });

  it('uses only correlated PONG frames and initializes from the minimum-RTT burst', () => {
    let now = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const client = new RoomClient('room-1', 'token-1', { bluetooth: false });
    let snapshot: RoomSnapshot | undefined;
    client.subscribe((value) => {
      snapshot = value;
    });
    client.connect();
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    expect(envelopes(socket)[0]?.payload.calibrationId).toBeNull();
    socket.message({
      type: 'JOINED',
      payload: { userId: 'user-1', role: 'member', stopReceipts: true },
    });

    for (let index = 0; index < 10; index += 1) {
      const ping = envelopes(socket)
        .filter((envelope) => envelope.type === 'PING')
        .at(-1)!;
      const t0 = Number(ping.payload.t0);
      const rtt = index === 4 ? 2 : 10;
      now = t0 + rtt;
      socket.message({
        type: 'PONG',
        payload: {
          t0,
          serverReceiveTimeNs: (t0 + rtt / 2 + 1_000) * 1_000_000,
        },
      });
      if (index < 9) {
        now += 80;
        vi.advanceTimersByTime(80);
      }
    }

    expect(snapshot).toMatchObject({ offsetMs: 1_000, rttMs: 2, error: undefined });
    expect(envelopes(socket)).toContainEqual(
      expect.objectContaining({ type: 'REPORT_RTT', payload: { rttMs: 2 } }),
    );

    const stop = {
      type: 'TRANSPORT',
      payload: {
        roomId: 'room-1',
        repertoireId: 'piece',
        tempoMapRevision: 1,
        status: 'stopped',
        version: 7,
      },
    };
    socket.message(stop);
    socket.message(stop);
    expect(
      envelopes(socket).filter((message) => message.payload.stoppedVersion === 7),
    ).toHaveLength(1);
    expect(envelopes(socket).at(-1)).toMatchObject({
      type: 'REPORT_RTT',
      payload: { rttMs: 2, stoppedVersion: 7 },
    });
    socket.message({
      type: 'PONG',
      payload: { t0: 999_999, serverReceiveTimeNs: 1_000_000 },
    });
    expect(snapshot?.error).toBe('잘못된 시계 동기 응답입니다.');
    client.disconnect();
  });

  it('removes server processing time, probes once per ten seconds after joining, and reacquires on reconnect', () => {
    let now = 100.25;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const client = new RoomClient('room-1', 'token-1', { bluetooth: false });
    let snapshot: RoomSnapshot | undefined;
    client.subscribe((value) => {
      snapshot = value;
    });
    client.connect();
    const socket = FakeWebSocket.instances[0]!;
    const pings = () => envelopes(socket).filter((message) => message.type === 'PING');
    expect(client.clockOffsetMs).toBeNaN();
    expect(new URL(socket.url).searchParams.get('clock')).toBe('4');
    socket.open();
    socket.message({ type: 'JOINED', payload: { userId: 'user-1', role: 'member' } });

    for (let index = 0; index < 10; index++) {
      const sentAt = now;
      const oneWay = index === 4 ? 3 : 8;
      const receivedByServer = sentAt + 1_000 + oneWay;
      const t0 = pings().at(-1)!.payload.t0;
      expect(t0).toBe(Math.round(sentAt));
      now = sentAt + 2 * oneWay + 40;
      socket.message({
        type: 'PONG',
        payload: {
          t0,
          serverReceiveTimeNs: receivedByServer * 1_000_000,
          serverSendTimeNs: (receivedByServer + 40) * 1_000_000,
        },
      });
      if (index < 9) {
        now = sentAt + 80;
        vi.advanceTimersByTime(80);
      }
    }
    expect(snapshot).toMatchObject({ offsetMs: 1_000, rttMs: 6, error: undefined });
    expect(pings()).toHaveLength(10);
    for (let second = 0; second < 60; second++) {
      now += 1_000;
      vi.advanceTimersByTime(1_000);
      if (second % 10 === 9) {
        const t0 = pings().at(-1)!.payload.t0;
        now += 6;
        socket.message({
          type: 'PONG',
          payload: { t0, serverReceiveTimeNs: (now + 997) * 1_000_000 },
        });
      }
    }
    expect(pings()).toHaveLength(16);

    socket.serverClose();
    vi.advanceTimersByTime(500);
    const replacement = FakeWebSocket.instances[1]!;
    replacement.open();
    expect(snapshot?.rttMs).toBe(Number.POSITIVE_INFINITY);
    expect(client.clockOffsetMs).toBeNaN();
    replacement.message({ type: 'JOINED', payload: { userId: 'user-1', role: 'member' } });
    // A new clock origin can yield a genuine offset of zero. Wait for this socket's burst.
    for (let index = 0; index < 10; index++) {
      const sentAt = now;
      const ping = envelopes(replacement)
        .filter((message) => message.type === 'PING')
        .at(-1)!;
      now += 10;
      replacement.message({
        type: 'PONG',
        payload: {
          t0: ping.payload.t0,
          serverReceiveTimeNs: (sentAt + 5) * 1_000_000,
          serverSendTimeNs: (sentAt + 5) * 1_000_000,
        },
      });
      if (index < 9) {
        expect(client.clockOffsetMs).toBeNaN();
        now = sentAt + 80;
        vi.advanceTimersByTime(80);
      }
    }
    expect(client.clockOffsetMs).toBe(0);
    client.disconnect();
  });

  function measuredRoom(outputReports = false) {
    const epoch = Date.now();
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now() - epoch + 100);
    const client = new RoomClient('room-1', 'token-1', { bluetooth: false });
    let current!: RoomSnapshot;
    client.subscribe((value) => {
      current = value;
    });
    client.connect();
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({
      type: 'JOINED',
      payload: {
        userId: 'user-1',
        role: 'member',
        stopReceipts: true,
        ...(outputReports ? { outputReports: true } : {}),
      },
    });
    const pingId = () =>
      Number(
        envelopes(socket)
          .filter(({ type }) => type === 'PING')
          .at(-1)!.payload.t0,
      );
    const answer = (rtt: number, offset: number) => {
      const t0 = pingId();
      vi.advanceTimersByTime(rtt);
      const serverReceiveTimeNs = (t0 + rtt / 2 + offset) * 1e6;
      socket.message({
        type: 'PONG',
        payload: { t0, serverReceiveTimeNs, serverSendTimeNs: serverReceiveTimeNs },
      });
    };
    for (let i = 0; i < 10; i++) {
      if (i > 0) vi.advanceTimersByTime(60);
      answer(20, 1000);
    }
    expect(current).toMatchObject({ rttMs: 20, offsetMs: 1000, connectionState: 'joined' });
    const periodic = (rtt: number, offset: number) => {
      vi.advanceTimersByTime(pingId() + 10_000 - performance.now());
      answer(rtt, offset);
    };
    return { socket, client, periodic, pingId, snapshot: () => current };
  }

  it.each([true, false])(
    'restores the last confirmed readiness (%s) after a busy room rejects a change',
    (accepted) => {
      const { client, socket, periodic } = measuredRoom();
      expect(client.setReady(accepted)).toBe(true);
      socket.message({
        type: 'ROOM_ROSTER',
        requestId: client.lastCommandId,
        payload: { members: [], version: 2 },
      });
      expect(client.setReady(!accepted)).toBe(true);
      socket.message({
        type: 'ERROR',
        requestId: client.lastCommandId,
        payload: { code: 'ROOM_BUSY' },
      });
      const count = envelopes(socket).filter((item) => item.type === 'READY').length;
      periodic(20, 1000);
      expect(envelopes(socket).filter((item) => item.type === 'READY')).toHaveLength(count);
      socket.serverClose();
      vi.advanceTimersByTime(500);
      const fresh = FakeWebSocket.instances[1]!;
      fresh.open();
      fresh.message({ type: 'JOINED', payload: { userId: 'user-1', role: 'member' } });
      for (let i = 0; i < 10; i++) {
        const ping = envelopes(fresh)
          .filter((entry) => entry.type === 'PING')
          .at(-1)!;
        const t0 = Number(ping.payload.t0);
        fresh.message({ type: 'PONG', payload: { t0, serverReceiveTimeNs: (t0 + 1000) * 1e6 } });
        vi.advanceTimersByTime(80);
      }
      expect(
        envelopes(fresh)
          .filter((entry) => entry.type === 'READY')
          .map((entry) => entry.payload.ready),
      ).toEqual([accepted]);
      client.disconnect();
    },
  );

  it('recovers a deferred clock reading without shifting the ten-second cadence', () => {
    const { client, socket, periodic, pingId, snapshot } = measuredRoom();
    periodic(64, 1028);
    const original = pingId();
    expect(snapshot().deferredRttMs).toBe(64);
    vi.advanceTimersByTime(299);
    expect(pingId()).toBe(original);
    vi.advanceTimersByTime(1);
    const retry = pingId();
    expect(retry).toBe(original + 364);
    vi.advanceTimersByTime(4);
    socket.message({
      type: 'PONG',
      payload: { t0: retry, serverReceiveTimeNs: (retry + 1022) * 1e6 },
    });
    expect(snapshot()).toMatchObject({ rttMs: 4, offsetMs: 1004 });
    expect(snapshot().deferredRttMs).toBeUndefined();
    vi.advanceTimersByTime(9632);
    expect(pingId()).toBe(original + 10000);
    client.disconnect();
  });

  it('limits extra PINGs and keeps eight distinct windows before accepting a slower route', () => {
    const { client, socket, pingId, snapshot } = measuredRoom();
    const first = pingId();
    const answer = (id: number) => {
      vi.advanceTimersByTime(200);
      socket.message({ type: 'PONG', payload: { t0: id, serverReceiveTimeNs: (id + 1200) * 1e6 } });
    };
    for (let i = 1; i <= 8; i++) {
      const next = first + i * 10000;
      vi.advanceTimersByTime(next - performance.now());
      expect(pingId()).toBe(next);
      answer(next);
      if (i === 8) break;
      vi.advanceTimersByTime(300);
      expect(pingId()).toBe(next + 500);
      answer(next + 500);
      vi.advanceTimersByTime(2000);
      expect(pingId()).toBe(next + 500);
      expect(client.clockOffsetMs).toBe(1000);
      expect(snapshot().deferredRttMs).toBe(200);
    }
    expect(snapshot()).toMatchObject({ rttMs: 200, offsetMs: 1020 });
    client.disconnect();
  });

  it('ignores a late recovery response after the next scheduled measurement', () => {
    const { client, socket, periodic, pingId, snapshot } = measuredRoom();
    periodic(160, 1090);
    const first = pingId();
    vi.advanceTimersByTime(300);
    const retry = pingId();
    expect(retry).not.toBe(first);
    vi.advanceTimersByTime(first + 10000 - performance.now());
    const next = pingId();
    vi.advanceTimersByTime(10);
    socket.message({
      type: 'PONG',
      payload: { t0: next, serverReceiveTimeNs: (next + 1005) * 1e6 },
    });
    socket.message({
      type: 'PONG',
      payload: { t0: retry, serverReceiveTimeNs: (retry + 1100) * 1e6 },
    });
    expect(snapshot()).toMatchObject({ rttMs: 10, offsetMs: 1000, error: undefined });
    expect(snapshot().deferredRttMs).toBeUndefined();
    client.disconnect();
  });

  it('keeps a live connection through delayed PONGs and updates the clock only after the route stabilizes', () => {
    const { client, socket, periodic, snapshot } = measuredRoom();
    const acceptedAt = Date.now();
    for (let i = 0; i < 7; i++) {
      periodic(200, 1100);
      expect(snapshot().clockUpdatedAtMs).toBe(acceptedAt);
      expect(client.clockOffsetMs).toBe(1000);
      expect(snapshot()).toMatchObject({
        connected: true,
        connectionState: 'joined',
        offsetMs: 1000,
        rttMs: 20,
      });
    }
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(snapshot().deferredRttMs).toBe(200);
    expect(
      envelopes(socket)
        .filter(({ type }) => type === 'REPORT_RTT')
        .map((m) => m.payload.rttMs),
    ).toEqual([20, ...Array<number>(7).fill(200)]);
    socket.message({
      type: 'TRANSPORT',
      payload: {
        roomId: 'room-1',
        repertoireId: 'piece',
        tempoMapRevision: 1,
        status: 'stopped',
        version: 7,
      },
    });
    expect(envelopes(socket).at(-1)).toMatchObject({
      type: 'REPORT_RTT',
      payload: { stoppedVersion: 7, rttMs: 200 },
    });
    periodic(200, 1100);
    expect(snapshot()).toMatchObject({ connected: true, rttMs: 200, offsetMs: 1020 });
    expect(snapshot().deferredRttMs).toBeUndefined();
    expect(client.clockOffsetMs).toBe(1020);
    expect(snapshot().clockUpdatedAtMs).toBe(Date.now());
    periodic(6, 1000);
    expect(snapshot()).toMatchObject({ rttMs: 6, offsetMs: 1016 });
    client.disconnect();
  });

  it('limits liveness to 32 seconds after the last valid reply, even with repeated, invalid or unrelated traffic', () => {
    const { client, socket, periodic, pingId, snapshot } = measuredRoom();
    periodic(160, 1440);
    const previous = pingId();
    vi.advanceTimersByTime(10_000);
    socket.message({ type: 'PONG', payload: { t0: previous, serverReceiveTimeNs: 1e12 } });
    vi.advanceTimersByTime(10_000);
    socket.message({
      type: 'PONG',
      payload: { t0: pingId(), serverReceiveTimeNs: 1e12, serverSendTimeNs: 1e12 + 5e9 },
    });
    vi.advanceTimersByTime(10_000);
    socket.message({ type: 'ROOM_ROSTER', payload: { members: [] } });
    vi.advanceTimersByTime(1999);
    expect(snapshot().connectionState).toBe('joined');
    expect(client.clockOffsetMs).toBe(1000);
    vi.advanceTimersByTime(1);
    expect(snapshot().connectionState).toBe('reconnecting');
    expect(snapshot().deferredRttMs).toBeUndefined();
    expect(snapshot().clockUpdatedAtMs).toBeUndefined();
    expect(client.clockOffsetMs).toBeNaN();
    expect(socket.readyState).toBe(3);
    vi.advanceTimersByTime(500);
    expect(FakeWebSocket.instances).toHaveLength(2);
    socket.message({ type: 'PONG', payload: { t0: pingId(), serverReceiveTimeNs: 1e12 } });
    expect(client.clockOffsetMs).toBeNaN();
    client.disconnect();
  });

  it('replaces an impossible startup measurement with a fresh probe before setting the clock', () => {
    let now = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const client = new RoomClient('room-1', 'token-1', { bluetooth: false });
    let snapshot: RoomSnapshot | undefined;
    client.subscribe((value) => {
      snapshot = value;
    });
    client.connect();
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ type: 'JOINED', payload: { userId: 'user-1', role: 'member' } });

    for (let index = 0; index <= 10; index++) {
      const delay = index === 10 ? 10_000 : 80;
      if (index > 0) {
        now += delay;
        vi.advanceTimersByTime(delay);
      }
      const t0 = Number(
        envelopes(socket)
          .filter((message) => message.type === 'PING')
          .at(-1)!.payload.t0,
      );
      now = t0 + 10;
      socket.message({
        type: 'PONG',
        payload: {
          t0,
          serverReceiveTimeNs: (t0 + 1_005) * 1_000_000,
          // The first server turnaround claims more time than elapsed on the client.
          serverSendTimeNs: (t0 + 1_005 + (index === 0 ? 20 : 0)) * 1_000_000,
        },
      });
      if (index === 9) expect(snapshot?.rttMs).toBe(Number.POSITIVE_INFINITY);
    }
    expect(snapshot).toMatchObject({ rttMs: 10, offsetMs: 1_000, error: undefined });
    expect(envelopes(socket).filter((message) => message.type === 'REPORT_RTT')).toHaveLength(1);
    client.disconnect();
  });

  it('orders empty and repopulated rosters without restoring old connection state', () => {
    const client = new RoomClient('room-1', 'token-1', { bluetooth: false });
    let snapshot: RoomSnapshot | undefined;
    client.subscribe((value) => {
      snapshot = value;
    });
    client.connect();
    const first = FakeWebSocket.instances[0]!;
    first.open();
    first.message({ type: 'JOINED', payload: { userId: 'u', role: 'member' } });
    const player = {
      userId: 'u',
      displayName: 'Player',
      role: 'member',
      ready: true,
      calibrated: false,
      bluetooth: false,
    };
    const roster = (members: unknown[], version?: number) => ({
      type: 'ROOM_ROSTER',
      payload: { members, version },
    });
    first.message(roster([player])); // Compatible with a server before roster versions.
    expect(snapshot?.roster[0]?.ready).toBe(true);
    first.message(roster([], 6));
    first.message(roster([player], 5));
    first.message(roster([player], 6));
    first.message(roster([player]));
    expect(snapshot?.roster).toEqual([]);
    first.message(roster([{ ...player, ready: false }], 7));
    expect(snapshot?.roster[0]?.ready).toBe(false);
    first.message(roster([], 7.5));
    expect(snapshot?.roster[0]?.ready).toBe(false);
    expect(snapshot?.error).toContain('참가자 목록');
    first.serverClose();
    vi.advanceTimersByTime(501);
    const next = FakeWebSocket.instances[1]!;
    next.open();
    next.message({ type: 'JOINED', payload: { userId: 'u', role: 'member' } });
    next.message(roster([player]));
    first.message(roster([], 100));
    expect(snapshot?.roster[0]?.ready).toBe(true);
    next.message(roster([], 1));
    expect(snapshot?.roster).toEqual([]);
    client.disconnect();
  });

  it('acknowledges an accepted ready change even when its roster arrived after a newer snapshot', () => {
    const client = new RoomClient('room-1', 'token-1', { bluetooth: false });
    let snapshot: RoomSnapshot | undefined;
    client.subscribe((value) => {
      snapshot = value;
    });
    client.connect();
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({ type: 'JOINED', payload: { userId: 'u', role: 'member' } });
    client.setReady(true);
    const readyId = client.lastCommandId;
    expect(readyId).toBeTruthy();
    const player = {
      userId: 'u',
      displayName: 'Player',
      role: 'member',
      ready: true,
      calibrated: false,
      bluetooth: false,
    };
    socket.message({ type: 'ROOM_ROSTER', payload: { members: [player], version: 3 } });
    socket.message({
      type: 'ROOM_ROSTER',
      requestId: readyId,
      payload: { members: [{ ...player, role: 'leader' }], version: 2 },
    });
    expect(snapshot?.responseId).toBe(readyId);
    expect(snapshot?.roster[0]?.role).toBe('member');
    client.disconnect();
  });

  it('requires the roster Bluetooth field instead of inventing a default', () => {
    const client = new RoomClient('room-1', 'token-1', { bluetooth: false });
    let snapshot: RoomSnapshot | undefined;
    client.subscribe((value) => {
      snapshot = value;
    });
    client.connect();
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({
      type: 'TRANSPORT',
      payload: {
        roomId: 'room-1',
        repertoireId: 'repertoire-1',
        tempoMapRevision: 1,
        status: 'idle',
        anchor: null,
        serverStartTimeNs: null,
        countIn: true,
        lateJoin: null,
      },
    });
    expect(snapshot?.transport).not.toHaveProperty('serverStartTime');
    socket.message({
      type: 'ROOM_ROSTER',
      payload: {
        members: [
          {
            userId: 'user-1',
            displayName: 'Player',
            role: 'member',
            ready: false,
            calibrated: true,
            bluetooth: true,
          },
        ],
      },
    });
    expect(snapshot?.roster[0]?.bluetooth).toBe(true);

    socket.message({
      type: 'ROOM_ROSTER',
      payload: {
        members: [
          {
            userId: 'user-1',
            displayName: 'Player',
            role: 'member',
            ready: false,
            calibrated: true,
          },
        ],
      },
    });
    expect(snapshot?.error).toBe('잘못된 참가자 목록 응답입니다.');
    client.disconnect();
  });

  it('reconnects on a silent JOIN or clock, but never reopens a revoked socket while offline', () => {
    const client = new RoomClient('room-1', 'token-1', { bluetooth: false });
    let latest: RoomSnapshot | undefined;
    client.subscribe((value) => {
      latest = value;
    });
    client.connect();
    FakeWebSocket.instances[0]!.open();
    vi.advanceTimersByTime(15_500);
    const second = FakeWebSocket.instances[1]!;
    second.open();
    second.message({ type: 'JOINED', payload: { userId: 'u', role: 'member' } });
    vi.advanceTimersByTime(20_500);
    const third = FakeWebSocket.instances[2]!;
    third.open();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    third.serverClose(4403);
    expect(latest?.connectionState).toBe('closed');
    expect(latest?.error).toContain('그룹 참가 권한');
    vi.advanceTimersByTime(100_000);
    expect(FakeWebSocket.instances).toHaveLength(3);
  });

  it.each([{ roomId: 'room-z' }, { repertoireId: 'other' }, { tempoMapRevision: 9 }])(
    'recovers after discarding mismatched transport metadata %o',
    (wrong) => {
      const client = new RoomClient(
        'room-1',
        'token-1',
        { bluetooth: false },
        { expected: { revision: 8, repertoireId: 'item' } },
      );
      let latest!: RoomSnapshot;
      client.subscribe((value) => {
        latest = value;
      });
      client.connect();
      const socket = FakeWebSocket.instances[0]!;
      socket.open();
      socket.message({ type: 'JOINED', payload: { userId: 'u', role: 'leader' } });
      const valid = {
        roomId: 'room-1',
        repertoireId: 'item',
        tempoMapRevision: 8,
        status: 'playing',
        anchor: { measure: 1, pass: 1 },
        serverStartTimeNs: 1e18,
        version: 2,
      };
      socket.message({ type: 'TRANSPORT', payload: { ...valid, ...wrong } });
      expect(latest.error).toContain('잘못된 재생 상태');
      expect(latest.transport).toBeNull();
      socket.message({ type: 'TRANSPORT', payload: valid });
      expect(latest.transport).toMatchObject({ status: 'playing', version: 2 });
      expect(latest.error).toBeUndefined();
      client.disconnect();
    },
  );

  it('ignores earlier runs and rejects mismatched pinned metadata, retaining the resume identity', () => {
    const client = new RoomClient(
      'room-1',
      'token-1',
      { bluetooth: false },
      { expected: { revision: 8, repertoireId: 'item' } },
    );
    let latest: RoomSnapshot | undefined;
    client.subscribe((value) => {
      latest = value;
    });
    client.connect();
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.message({
      type: 'JOINED',
      payload: { userId: 'u', role: 'leader', resumeId: 'connection-a' },
    });
    const state = {
      roomId: 'room-1',
      repertoireId: 'item',
      tempoMapRevision: 8,
      status: 'stopped',
      version: 6,
    };
    socket.message({ type: 'TRANSPORT', payload: state });
    socket.message({
      type: 'TRANSPORT',
      payload: {
        ...state,
        version: 5,
        status: 'playing',
        anchor: { measure: 2, pass: 1 },
        serverStartTimeNs: 1e18,
      },
    });
    expect(latest?.transport?.status).toBe('stopped');
    socket.message({ type: 'TRANSPORT', payload: { ...state, version: 7, tempoMapRevision: 9 } });
    expect(latest?.error).toContain('잘못된 재생 상태');
    expect(latest?.transport?.version).toBe(6);
    client.start({ measure: 1, pass: 1 });
    expect(envelopes(socket).at(-1)?.payload.expectedVersion).toBe(6);
    expect(latest?.error).toBeUndefined();
    socket.serverClose();
    vi.advanceTimersByTime(500);
    const resumed = FakeWebSocket.instances[1]!;
    resumed.open();
    expect(envelopes(resumed)[0]?.payload.resumeId).toBe('connection-a');
    client.disconnect();
  });

  it.each([true, false])(
    'sends a changed route only to a compatible server (%s) without resetting the connection',
    (outputReports) => {
      const { client, socket, periodic } = measuredRoom(outputReports);
      client.updateOutput({ bluetooth: true, locallyCalibrated: true });
      periodic(12, 1000);
      let latest = envelopes(socket)
        .filter((f) => f.type === 'REPORT_RTT')
        .at(-1)!;
      if (outputReports)
        expect(latest.payload).toMatchObject({ bluetooth: true, locallyCalibrated: true });
      else expect(latest.payload).toEqual({ rttMs: 12 });
      client.updateOutput({ bluetooth: false, locallyCalibrated: false });
      latest = envelopes(socket)
        .filter((f) => f.type === 'REPORT_RTT')
        .at(-1)!;
      if (outputReports)
        expect(latest.payload).toMatchObject({ bluetooth: false, locallyCalibrated: false });
      expect(FakeWebSocket.instances).toHaveLength(1);
      expect(envelopes(socket).filter((f) => f.type === 'JOIN_ROOM')).toHaveLength(1);
      socket.serverClose();
      vi.advanceTimersByTime(500);
      const next = FakeWebSocket.instances[1]!;
      next.open();
      expect(envelopes(next)[0]?.payload).toMatchObject({ bluetooth: false, calibrationId: null });
      expect(envelopes(next)[0]?.payload).not.toHaveProperty('locallyCalibrated');
      client.disconnect();
    },
  );

  it('retires a one-off command error after the next correlated clock sample without approving another request', () => {
    const { client, socket, periodic, snapshot } = measuredRoom();
    client.setReady(true);
    socket.message({
      type: 'ERROR',
      requestId: client.lastCommandId,
      payload: { code: 'ROOM_BUSY' },
    });
    expect(snapshot().error).toContain('다른 명령');
    periodic(12, 1000);
    expect(snapshot().error).toBeUndefined();
    expect(snapshot().responseId).toBeUndefined();
    client.start({ measure: 2, pass: 1 });
    const id = client.lastCommandId;
    periodic(15, 1000);
    expect(client.lastCommandId).toBe(id);
    expect(snapshot().responseId).toBeUndefined();
    client.disconnect();
  });

  it('waits for the current renewal before reconnecting after an offline/online pair', async () => {
    let online = true;
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
    let finish!: (value: string) => void;
    const onUnauthorized = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const client = new RoomClient('room', 'previous', { bluetooth: false }, { onUnauthorized });
    let state!: RoomSnapshot;
    client.subscribe((value) => {
      state = value;
    });
    try {
      client.connect();
      const first = FakeWebSocket.instances[0]!;
      first.open();
      first.serverClose(4401);
      expect(state.connectionState).toBe('authenticating');
      online = false;
      window.dispatchEvent(new Event('offline'));
      online = true;
      window.dispatchEvent(new Event('online'));
      expect(FakeWebSocket.instances).toHaveLength(1);
      expect(state.connectionState).toBe('authenticating');
      finish('updated');
      await vi.advanceTimersByTimeAsync(1);
      expect(FakeWebSocket.instances).toHaveLength(2);
      const second = FakeWebSocket.instances[1]!;
      second.open();
      expect(envelopes(second)[0]?.payload.accessToken).toBe('updated');
      second.message({ type: 'JOINED', payload: { userId: 'id', role: 'member' } });
      expect(state.connectionState).toBe('joined');
      expect(onUnauthorized).toHaveBeenCalledOnce();
    } finally {
      client.disconnect();
    }
  });

  it('passes the credential actually sent at JOIN even if another request has since refreshed it', async () => {
    const onUnauthorized = vi.fn().mockResolvedValue('current');
    const client = new RoomClient('room', 'old', { bluetooth: false }, { onUnauthorized });
    try {
      client.connect();
      const first = FakeWebSocket.instances[0]!;
      first.open();
      expect(envelopes(first)[0]?.payload.accessToken).toBe('old');
      client.updateToken('current');
      first.serverClose(4401);
      await vi.advanceTimersByTimeAsync(1);
      expect(onUnauthorized).toHaveBeenCalledExactlyOnceWith('old');
      const next = FakeWebSocket.instances[1]!;
      next.open();
      expect(envelopes(next)[0]?.payload.accessToken).toBe('current');
    } finally {
      client.disconnect();
    }
  });

  it('discards a late renewal from a connection the user left and reopened', async () => {
    let finish!: (value: string) => void;
    const onUnauthorized = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const client = new RoomClient('room', 'old', { bluetooth: false }, { onUnauthorized });
    let state!: RoomSnapshot;
    client.subscribe((value) => {
      state = value;
    });
    try {
      client.connect();
      const first = FakeWebSocket.instances[0]!;
      first.open();
      first.serverClose(4401);
      client.disconnect();
      client.updateToken('current');
      client.connect();
      const next = FakeWebSocket.instances[1]!;
      next.open();
      next.message({ type: 'JOINED', payload: { userId: 'id', role: 'member' } });
      finish('superseded');
      await vi.advanceTimersByTimeAsync(1);
      expect(state.connectionState).toBe('joined');
      next.serverClose();
      await vi.advanceTimersByTimeAsync(510);
      const retry = FakeWebSocket.instances[2]!;
      retry.open();
      expect(envelopes(retry)[0]?.payload.accessToken).toBe('current');
    } finally {
      client.disconnect();
    }
  });

  it('waits offline after a failed renewal, then retries only when connectivity returns', async () => {
    let online = true;
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
    let reject!: (reason: unknown) => void;
    const onUnauthorized = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<string>((_, fail) => {
            reject = fail;
          }),
      )
      .mockResolvedValueOnce('renewed');
    const client = new RoomClient('room', 'old', { bluetooth: false }, { onUnauthorized });
    let state!: RoomSnapshot;
    client.subscribe((value) => {
      state = value;
    });
    try {
      client.connect();
      const first = FakeWebSocket.instances[0]!;
      first.open();
      first.serverClose(4401);
      online = false;
      window.dispatchEvent(new Event('offline'));
      reject(new TypeError('lost connection'));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(state.connectionState).toBe('offline');
      expect(FakeWebSocket.instances).toHaveLength(1);
      online = true;
      window.dispatchEvent(new Event('online'));
      const retry = FakeWebSocket.instances[1]!;
      retry.open();
      retry.serverClose(4401);
      await vi.advanceTimersByTimeAsync(1);
      expect(onUnauthorized).toHaveBeenCalledTimes(2);
      const renewed = FakeWebSocket.instances[2]!;
      renewed.open();
      expect(envelopes(renewed)[0]?.payload.accessToken).toBe('renewed');
    } finally {
      client.disconnect();
    }
  });

  it('retries temporary authorization errors without requesting a new login', async () => {
    const onUnauthorized = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce('fresh');
    const client = new RoomClient('room-1', 'token-1', { bluetooth: false }, { onUnauthorized });
    client.connect();
    FakeWebSocket.instances[0]!.serverClose(4401);
    await vi.advanceTimersByTimeAsync(510);
    FakeWebSocket.instances[1]!.serverClose(4401);
    await vi.advanceTimersByTimeAsync(1);
    const refreshed = FakeWebSocket.instances[2]!;
    refreshed.open();
    expect(envelopes(refreshed)[0]?.payload.accessToken).toBe('fresh');
    client.disconnect();
  });
});
