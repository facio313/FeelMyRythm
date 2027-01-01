import { websocketUrl } from './paths';
import {
  ClockSyncEstimator,
  estimateClockSample,
  type ClockSyncSample,
  type ClockSyncState,
} from '@feelmyrythm/core';

export interface TransportAnchor {
  measure: number;
  pass: number;
}

export interface TransportState {
  version?: number;
  roomId: string;
  repertoireId: string;
  revision: number;
  status: 'idle' | 'armed' | 'playing' | 'stopped';
  anchor?: TransportAnchor;
  serverStartTime?: number;
  countIn: boolean;
  lateJoin?: {
    serverNowNs: number;
    elapsedNs: number;
    strategy: 'next-measure-boundary';
  };
}

export interface RoomParticipant {
  userId: string;
  displayName: string;
  role: 'owner' | 'leader' | 'member';
  ready: boolean;
  rttMs?: number;
  stoppedVersion?: number;
  calibrated: boolean;
  bluetooth: boolean;
}

export type RoomConnectionState =
  'idle' | 'connecting' | 'authenticating' | 'joined' | 'reconnecting' | 'offline' | 'closed';

export interface RoomSnapshot {
  responseId?: string | undefined;
  transport: TransportState | null;
  roster: RoomParticipant[];
  connectionState: RoomConnectionState;
  connected: boolean;
  reconnecting: boolean;
  /** Non-finite until this socket has acquired its initial clock sample burst. */
  offsetMs: number;
  /** RTT of the last sample used to update the clock. */
  rttMs: number;
  /** Latest measured RTT only while that reply was too slow for the clock. */
  deferredRttMs?: number | undefined;
  /** Local wall time for display only. Scheduling uses the monotonic clock. */
  clockUpdatedAtMs?: number | undefined;
  error: string | undefined;
}

interface Envelope {
  type: string;
  requestId?: string;
  payload?: Record<string, unknown>;
}

type Listener = (snapshot: RoomSnapshot) => void;

interface ParticipantOutput {
  calibrationId?: string;
  locallyCalibrated?: boolean;
  bluetooth: boolean;
}

export interface RoomClientOptions {
  expected?: { repertoireId: string; revision: number };
  durationMs?: (anchor: TransportAnchor, countIn: boolean) => number;

  onUnauthorized?: (rejectedAccessToken: string) => Promise<string | null>;
}

const clientMonotonicNow = (): number => performance.now();
const CLOCK_SAMPLE_ERROR = '잘못된 시계 동기 응답입니다.';
const TRANSPORT_ERROR = '잘못된 재생 상태 응답입니다.';
const MAX_PENDING_PING_AGE_MS = 120_000;

export class RoomClient {
  private socket: WebSocket | null = null;
  private listener: Listener | null = null;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private latestPing: number | undefined;
  private closedByUser = false;
  private desiredReady = false;
  private acceptedReady = false;
  private stopReceipts = false;
  private outputReports = false;
  private commandError: string | undefined;
  private readyRequestId: string | undefined;
  private rosterVersion: number | undefined;
  private resumeId: string | undefined;
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private lastRequestId: string | undefined;

  get lastCommandId(): string | undefined {
    return this.lastRequestId;
  }

  updateToken(token: string): void {
    this.token = token;
  }

  private watch(socket: WebSocket, timeoutMs: number): void {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {
      if (this.socket !== socket || this.closedByUser) return;
      this.socket = null;
      socket.close(4001, 'clock or join timeout');
      this.stopProbes();
      this.patch({
        connectionState: 'reconnecting',
        connected: false,
        reconnecting: true,
        error: '서버 응답이 지연되어 다시 연결합니다.',
      });
      this.scheduleReconnect();
    }, timeoutMs);
  }

  private pingSamples: ClockSyncSample[] = [];
  private readonly pendingPings = new Map<number, { sentAt: number; retry: boolean }>();
  private readonly clockEstimator = new ClockSyncEstimator();
  private networkListenersAttached = false;
  private authRefreshAttempted = false;
  private pendingAuthorization: symbol | undefined;
  private snapshot: RoomSnapshot = {
    transport: null,
    roster: [],
    connectionState: 'idle',
    connected: false,
    reconnecting: false,
    offsetMs: Number.NaN,
    rttMs: Number.POSITIVE_INFINITY,
    error: undefined,
  };

  constructor(
    private readonly roomId: string,
    private token: string,
    private participant: ParticipantOutput,
    private readonly options: RoomClientOptions = {},
  ) {}

  subscribe(listener: Listener): () => void {
    this.listener = listener;
    listener(this.snapshot);
    return () => {
      if (this.listener === listener) this.listener = null;
    };
  }

  connect(): void {
    if (this.socket || this.reconnectTimer || this.pendingAuthorization) return;
    this.closedByUser = false;
    this.attachNetworkListeners();
    if (!this.isOnline()) {
      this.patch({
        connectionState: 'offline',
        connected: false,
        reconnecting: false,
        error: '네트워크가 오프라인입니다. 연결이 복구되면 자동으로 다시 시도합니다.',
      });
      return;
    }
    this.patch({
      connectionState: 'connecting',
      connected: false,
      reconnecting: false,
      error: undefined,
    });
    this.openSocket();
  }

  disconnect(): void {
    this.pendingAuthorization = undefined;
    this.authRefreshAttempted = false;
    clearTimeout(this.watchdog);
    this.closedByUser = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.stopProbes();
    this.reconnectTimer = null;
    this.socket?.close(1000, 'client disconnect');
    this.socket = null;
    this.detachNetworkListeners();
    this.patch({
      connectionState: 'idle',
      connected: false,
      reconnecting: false,
      error: undefined,
    });
  }

  start(anchor: TransportAnchor, countIn = true): boolean {
    return this.sendControl('CMD_START', {
      measure: anchor.measure,
      pass: anchor.pass,
      countIn,
      ...(this.options.durationMs ? { durationMs: this.options.durationMs(anchor, countIn) } : {}),
    });
  }

  stop(): boolean {
    return this.sendControl('CMD_STOP', {});
  }

  seek(anchor: TransportAnchor): boolean {
    return this.sendControl('CMD_SEEK', {
      measure: anchor.measure,
      pass: anchor.pass,
      ...(this.options.durationMs
        ? { durationMs: this.options.durationMs(anchor, this.snapshot.transport?.countIn ?? true) }
        : {}),
    });
  }

  setReady(ready: boolean): boolean {
    this.desiredReady = ready;
    return this.sendControl('READY', { ready });
  }

  serverNow(): number {
    return clientMonotonicNow() + this.snapshot.offsetMs;
  }

  get clockOffsetMs(): number {
    return this.snapshot.offsetMs;
  }

  private openSocket(): void {
    if (this.closedByUser || this.socket) return;
    if (!this.isOnline()) {
      this.patch({
        connectionState: 'offline',
        connected: false,
        reconnecting: false,
        error: '네트워크가 오프라인입니다. 연결이 복구되면 자동으로 다시 시도합니다.',
      });
      return;
    }
    this.patch({
      connectionState: this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting',
      connected: false,
      reconnecting: this.reconnectAttempt > 0,
      error: undefined,
    });
    const url = new URL(websocketUrl(`/rooms/${this.roomId}`));
    url.searchParams.set('clock', '4');
    const socket = new WebSocket(url);
    this.socket = socket;
    this.watch(socket, 15_000);
    let joinToken = this.token;

    socket.addEventListener('open', () => {
      if (this.socket !== socket) return;
      this.pingSamples = [];
      this.pendingPings.clear();
      this.rosterVersion = undefined;
      this.clockEstimator.reset();
      this.patch({
        connected: false,
        transport: null,
        offsetMs: Number.NaN,
        rttMs: Number.POSITIVE_INFINITY,
        error: undefined,
      });
      joinToken = this.token;
      this.send('JOIN_ROOM', {
        roomId: this.roomId,
        accessToken: joinToken,
        calibrationId: this.participant.calibrationId ?? null,
        ...(this.participant.locallyCalibrated ? { locallyCalibrated: true } : {}),
        ...(this.resumeId ? { resumeId: this.resumeId } : {}),
        bluetooth: this.participant.bluetooth,
      });
    });

    socket.addEventListener('message', (event) => {
      if (this.socket !== socket) return;
      const receivedAt = clientMonotonicNow();
      try {
        this.handle(JSON.parse(String(event.data)) as Envelope, receivedAt);
      } catch (error) {
        this.patch({ error: error instanceof Error ? error.message : '잘못된 실시간 메시지' });
      }
    });

    socket.addEventListener('close', (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.stopProbes();
      if (this.closedByUser) return;
      clearTimeout(this.watchdog);
      const terminalMessage = this.terminalCloseMessage(event.code);
      if (terminalMessage) {
        this.closeTerminal(terminalMessage);
        return;
      }
      const online = this.isOnline();
      if (!online) {
        this.patch({
          connectionState: 'offline',
          connected: false,
          reconnecting: false,
          error: '네트워크가 오프라인입니다. 연결이 복구되면 자동으로 다시 시도합니다.',
        });
        return;
      }
      if (event.code === 4401) {
        void this.refreshAuthorization(joinToken);
        return;
      }
      this.patch({
        connectionState: 'reconnecting',
        connected: false,
        reconnecting: true,
        error:
          event.code === 1000
            ? '세션 연결이 종료되었습니다. 다시 연결하는 중입니다.'
            : '세션 연결이 끊겼습니다. 다시 연결하는 중입니다.',
      });
      this.scheduleReconnect();
    });

    socket.addEventListener('error', () => {
      if (this.socket !== socket) return;
      this.patch({ error: '동기 세션 서버에 연결하지 못했습니다.' });
    });
  }

  private stopProbes(): void {
    if (this.pingTimer !== null) clearTimeout(this.pingTimer);
    clearTimeout(this.retryTimer);
    this.pingTimer = null;
    this.retryTimer = undefined;
    this.latestPing = undefined;
    this.pendingPings.clear();
  }

  private sendClockProbe(remaining: number, retry = false): void {
    if (this.snapshot.connectionState !== 'joined') return;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const sentAt = clientMonotonicNow();
    for (const [key, previous] of this.pendingPings) {
      if (sentAt - previous.sentAt <= MAX_PENDING_PING_AGE_MS) break;
      this.pendingPings.delete(key);
    }
    // Older servers require an integer echo. Keep the full local timestamp for the calculation.
    const t0 = Math.round(sentAt);
    if (!this.pendingPings.has(t0) && this.send('PING', { t0 })) {
      this.pendingPings.set(t0, { sentAt, retry });
      this.latestPing = t0;
    }
    if (retry) return;
    if (remaining > 1 && !this.clockEstimator.initialized) {
      this.pingTimer = setTimeout(() => this.sendClockProbe(remaining - 1), 80);
      return;
    }
    this.pingTimer = setTimeout(() => {
      this.sendClockProbe(
        this.clockEstimator.initialized ? 1 : this.clockEstimator.initialBurstSize,
      );
    }, 10_000);
  }

  private recordPong(payload: Record<string, unknown>, receivedAt: number): void {
    const { t0, serverReceiveTimeNs, serverSendTimeNs } = payload;
    if (typeof t0 !== 'number') throw new Error(CLOCK_SAMPLE_ERROR);
    const pending = this.pendingPings.get(t0);
    this.pendingPings.delete(t0);
    if (
      pending === undefined ||
      receivedAt - pending.sentAt > MAX_PENDING_PING_AGE_MS ||
      typeof serverReceiveTimeNs !== 'number' ||
      (serverSendTimeNs !== undefined && typeof serverSendTimeNs !== 'number')
    ) {
      throw new Error(CLOCK_SAMPLE_ERROR);
    }
    const { sentAt, retry } = pending;
    if (retry && t0 !== this.latestPing) return;
    const sample: ClockSyncSample = {
      clientSendTimeMs: sentAt,
      clientReceiveTimeMs: receivedAt,
      serverTimeMs: serverReceiveTimeNs / 1_000_000,
      ...(serverSendTimeNs === undefined ? {} : { serverSendTimeMs: serverSendTimeNs / 1_000_000 }),
    };
    let state: ClockSyncState | undefined;
    let deferredRttMs: number | undefined;
    try {
      if (this.clockEstimator.initialized) {
        const observation = this.clockEstimator.observe(sample, { retryOfLastInterval: retry });
        state = observation.state;
        if (!observation.accepted) {
          deferredRttMs = observation.estimate.rttMs;
          // One additional measurement only. The ten-second heartbeat stays
          // anchored to the first request even if this response never arrives.
          if (!retry && t0 === this.latestPing) {
            this.retryTimer = setTimeout(() => this.sendClockProbe(1, true), 300);
          }
        }
      } else {
        // Reject invalid intervals before they can enter the initial minimum-RTT selection.
        estimateClockSample(sample);
        this.pingSamples.push(sample);
        if (this.pingSamples.length >= this.clockEstimator.initialBurstSize) {
          state = this.clockEstimator.initialize(this.pingSamples);
          this.pingSamples = [];
        }
      }
    } catch (error) {
      if (error instanceof RangeError) throw new Error(CLOCK_SAMPLE_ERROR, { cause: error });
      throw error;
    }
    // Only a correlated, valid PONG proves liveness. Even a slow PONG does
    // that, although it must not move the clock or masquerade as a fast RTT.
    if (this.socket) this.watch(this.socket, 32_000);
    if (!state) return;
    if (import.meta.env.MODE === 'e2e') {
      window.dispatchEvent(
        new CustomEvent('fmr:test-pong', {
          detail: {
            receivedAt,
            retry,
            offsetMs: state.offsetMs,
            rttMs: deferredRttMs ?? state.latestRttMs,
            accepted: deferredRttMs === undefined,
          },
        }),
      );
    }
    if (!Number.isFinite(this.snapshot.offsetMs) && this.desiredReady) this.setReady(true);
    this.patch({
      offsetMs: state.offsetMs,
      rttMs: state.latestRttMs,
      deferredRttMs,
      ...(deferredRttMs === undefined ? { clockUpdatedAtMs: Date.now() } : {}),
      ...(this.snapshot.error === CLOCK_SAMPLE_ERROR ||
      (this.commandError && this.snapshot.error === this.commandError)
        ? { error: undefined }
        : {}),
    });
    this.commandError = undefined;
    this.reportLatency();
  }

  updateOutput(output: ParticipantOutput): void {
    this.participant = output;
    if (this.outputReports && this.snapshot.connectionState === 'joined') this.reportLatency();
  }

  private reportLatency() {
    const rttMs = this.snapshot.deferredRttMs ?? this.snapshot.rttMs;
    const transport = this.snapshot.transport;
    if (!Number.isFinite(rttMs)) return;
    this.send('REPORT_RTT', {
      rttMs,
      ...(this.outputReports
        ? {
            bluetooth: this.participant.bluetooth,
            ...(this.participant.locallyCalibrated === undefined
              ? {}
              : { locallyCalibrated: this.participant.locallyCalibrated }),
          }
        : {}),
      ...(this.stopReceipts && transport?.status === 'stopped' && transport.version !== undefined
        ? { stoppedVersion: transport.version }
        : {}),
    });
  }

  private handle(message: Envelope, receivedAt: number): void {
    const payload = message.payload ?? {};
    switch (message.type) {
      case 'JOINED':
        this.stopReceipts = payload.stopReceipts === true;
        this.outputReports = payload.outputReports === true;
        this.reconnectAttempt = 0;
        this.resumeId = typeof payload.resumeId === 'string' ? payload.resumeId : undefined;
        if (this.socket) this.watch(this.socket, 20_000);
        this.authRefreshAttempted = false;
        this.patch({
          connectionState: 'joined',
          connected: true,
          reconnecting: false,
          error: undefined,
        });
        if (!this.desiredReady) this.send('READY', { ready: false });
        this.stopProbes();
        this.sendClockProbe(this.clockEstimator.initialBurstSize);
        break;
      case 'PONG':
        this.recordPong(payload, receivedAt);
        break;
      case 'TRANSPORT': {
        const anchor = payload.anchor as TransportAnchor | undefined;
        const serverStartTimeNs =
          typeof payload.serverStartTimeNs === 'number' ? payload.serverStartTimeNs : Number.NaN;
        const status = payload.status;
        const version = payload.version ?? 0;
        if (
          payload.roomId !== this.roomId ||
          (this.options.expected &&
            (this.options.expected.repertoireId !== payload.repertoireId ||
              this.options.expected.revision !== payload.tempoMapRevision)) ||
          typeof version !== 'number' ||
          !Number.isSafeInteger(version) ||
          version < 0 ||
          ((status === 'armed' || status === 'playing') &&
            (!Number.isFinite(serverStartTimeNs) ||
              !anchor ||
              !Number.isInteger(anchor.measure) ||
              !Number.isInteger(anchor.pass) ||
              anchor.measure < 1 ||
              anchor.pass < 1)) ||
          typeof payload.repertoireId !== 'string' ||
          typeof payload.tempoMapRevision !== 'number' ||
          (status !== 'idle' && status !== 'armed' && status !== 'playing' && status !== 'stopped')
        ) {
          this.patch({ error: TRANSPORT_ERROR });
          break;
        }
        const previous = this.snapshot.transport;
        if (
          previous?.version !== undefined &&
          (version < previous.version ||
            (version === previous.version && previous.status === 'playing' && status === 'armed'))
        )
          break;
        this.patch({
          responseId: message.requestId,
          ...(this.snapshot.error === TRANSPORT_ERROR ? { error: undefined } : {}),
          transport: {
            version,
            roomId: payload.roomId,
            repertoireId: payload.repertoireId,
            revision: payload.tempoMapRevision,
            status,
            countIn: payload.countIn !== false,
            ...(anchor ? { anchor } : {}),
            ...(Number.isFinite(serverStartTimeNs)
              ? { serverStartTime: serverStartTimeNs / 1_000_000 }
              : {}),
            ...(payload.lateJoin
              ? { lateJoin: payload.lateJoin as NonNullable<TransportState['lateJoin']> }
              : {}),
          },
        });
        // Subscribers synchronously stop their local queues before the receipt.
        // Repeat the version on subsequent RTT reports in case of reconnect.
        if (
          this.stopReceipts &&
          status === 'stopped' &&
          (previous?.status !== 'stopped' || previous.version !== version)
        )
          this.reportLatency();
        break;
      }
      case 'ROOM_ROSTER': {
        const version = payload.version ?? undefined;
        if (
          !Array.isArray(payload.members) ||
          (version !== undefined &&
            (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0))
        ) {
          this.patch({ error: '잘못된 참가자 목록 응답입니다.' });
          break;
        }
        const roster = payload.members.map(parseParticipant);
        const acknowledgesReady = message.requestId && message.requestId === this.readyRequestId;
        if (acknowledgesReady) {
          this.acceptedReady = this.desiredReady;
          this.readyRequestId = undefined;
        }
        // Older servers have no counter. Once this connection has a numbered
        // snapshot, only a newer one may update it, even after an empty roster.
        if (
          this.rosterVersion !== undefined &&
          (version === undefined || version <= this.rosterVersion)
        ) {
          if (acknowledgesReady) this.patch({ responseId: message.requestId });
          break;
        }
        this.rosterVersion = version;
        this.patch({ roster, responseId: message.requestId });
        break;
      }
      case 'TEMPOMAP_UPDATED':
        window.dispatchEvent(new CustomEvent('fmr:tempomap-updated', { detail: payload }));
        break;
      case 'ERROR': {
        const detail = payload.message ?? payload.code;
        const error =
          typeof detail === 'string' || typeof detail === 'number' ? String(detail) : '세션 오류';
        if (message.requestId && message.requestId === this.readyRequestId) {
          this.desiredReady = this.acceptedReady;
          this.readyRequestId = undefined;
        }
        const errors: Record<string, string> = {
          STALE_TRANSPORT: '다른 진행자가 연주 상태를 변경했습니다. 현재 상태를 확인해 주세요.',
          INVALID_ANCHOR: '시작할 마디와 반복 차수를 확인해 주세요.',
          ROOM_BUSY: '서버가 다른 명령을 처리하고 있습니다. 잠시 후 다시 시도해 주세요.',
          FORBIDDEN: '그룹의 소유자와 리더만 연주를 진행할 수 있습니다.',
          MEMBERSHIP_ENDED: '이 그룹의 참가 권한이 없습니다.',
        };
        const reason = errors[String(payload.code)] ?? error;
        this.commandError = message.requestId ? reason : undefined;
        this.patch({ error: reason, responseId: message.requestId });
        break;
      }
    }
  }

  private sendControl(type: string, payload: Record<string, unknown>): boolean {
    if (this.snapshot.connectionState !== 'joined') return false;
    const requestId = crypto.randomUUID();
    const data =
      type === 'READY'
        ? payload
        : { ...payload, expectedVersion: this.snapshot.transport?.version ?? 0 };
    if (!this.send(type, data, requestId)) return false;
    this.lastRequestId = requestId;
    if (type === 'READY') this.readyRequestId = requestId;
    if (this.snapshot.error) this.patch({ error: undefined });
    return true;
  }

  private async refreshAuthorization(rejectedAccessToken: string): Promise<void> {
    if (this.authRefreshAttempted || !this.options.onUnauthorized) {
      this.closeTerminal('세션 인증이 만료되었거나 참가 권한이 없습니다. 다시 로그인해 주세요.');
      return;
    }
    this.authRefreshAttempted = true;
    const request = Symbol();
    this.pendingAuthorization = request;
    this.patch({
      connectionState: 'authenticating',
      connected: false,
      reconnecting: false,
      error: '세션 인증을 갱신하는 중입니다.',
    });
    let accessToken: string | null;
    try {
      // A different API request may already have rotated the token used for JOIN.
      accessToken = await this.options.onUnauthorized(rejectedAccessToken);
    } catch (error) {
      if (this.pendingAuthorization !== request) return;
      this.pendingAuthorization = undefined;
      if (error instanceof DOMException && error.name === 'AbortError') {
        this.closeTerminal('로그인 계정이 바뀌었습니다. 세션을 다시 열어 주세요.');
        return;
      }
      this.authRefreshAttempted = false;
      if (!this.isOnline()) {
        this.onOffline();
        return;
      }
      this.patch({
        connectionState: 'reconnecting',
        connected: false,
        reconnecting: true,
        error: '인증 서버에 연결하지 못했습니다. 잠시 후 다시 시도합니다.',
      });
      this.scheduleReconnect();
      return;
    }
    if (this.pendingAuthorization !== request) return;
    this.pendingAuthorization = undefined;
    if (!accessToken) {
      this.closeTerminal('세션 인증을 갱신하지 못했습니다. 다시 로그인해 주세요.');
      return;
    }
    this.token = accessToken;
    this.openSocket();
  }

  private terminalCloseMessage(code: number): string | undefined {
    switch (code) {
      case 4000:
        return '더 새 탭 또는 기기의 연결이 이 세션 연결을 대체했습니다.';
      case 4400:
        return '세션 연결 요청이 올바르지 않아 서버가 연결을 종료했습니다.';
      case 4403:
        return '그룹 참가 권한이 없습니다. 그룹 소유자에게 초대를 요청해 주세요.';
      case 4404:
        return '세션을 찾을 수 없거나 세션이 만료되었습니다.';
      default:
        return undefined;
    }
  }

  private closeTerminal(message: string): void {
    this.pendingAuthorization = undefined;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.stopProbes();
    this.reconnectTimer = null;
    clearTimeout(this.watchdog);
    this.closedByUser = true;
    this.detachNetworkListeners();
    this.patch({
      connectionState: 'closed',
      connected: false,
      reconnecting: false,
      error: message,
    });
  }

  private send(
    type: string,
    payload: Record<string, unknown>,
    requestId: string = crypto.randomUUID(),
  ): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    const envelope: Envelope = {
      type,
      requestId,
      payload,
    };
    try {
      this.socket.send(JSON.stringify(envelope));
    } catch {
      return false;
    }
    return true;
  }

  private scheduleReconnect(): void {
    this.reconnectAttempt += 1;
    const delay = Math.min(10_000, 500 * 2 ** (this.reconnectAttempt - 1));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }

  private readonly onOnline = (): void => {
    if (this.closedByUser || this.socket || this.reconnectTimer) return;
    if (this.pendingAuthorization) {
      // The pending refresh owns the next connection, even across a network change.
      this.patch({ connectionState: 'authenticating', error: '세션 인증을 갱신하는 중입니다.' });
      return;
    }
    this.patch({
      connectionState: this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting',
      connected: false,
      reconnecting: this.reconnectAttempt > 0,
      error: undefined,
    });
    this.openSocket();
  };

  private readonly onOffline = (): void => {
    if (this.closedByUser) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.stopProbes();
    this.reconnectTimer = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close(4000, 'network offline');
    this.patch({
      connectionState: 'offline',
      connected: false,
      reconnecting: false,
      error: '네트워크가 오프라인입니다. 연결이 복구되면 자동으로 다시 시도합니다.',
    });
  };

  private isOnline(): boolean {
    return typeof navigator === 'undefined' || navigator.onLine !== false;
  }

  private attachNetworkListeners(): void {
    if (this.networkListenersAttached) return;
    window.addEventListener('online', this.onOnline);
    window.addEventListener('offline', this.onOffline);
    this.networkListenersAttached = true;
  }

  private detachNetworkListeners(): void {
    if (!this.networkListenersAttached) return;
    window.removeEventListener('online', this.onOnline);
    window.removeEventListener('offline', this.onOffline);
    this.networkListenersAttached = false;
  }

  private patch(patch: Partial<RoomSnapshot>): void {
    this.snapshot = { ...this.snapshot, responseId: undefined, ...patch };
    if (patch.connectionState && patch.connectionState !== 'joined') {
      this.snapshot = {
        ...this.snapshot,
        roster: [],
        deferredRttMs: undefined,
        clockUpdatedAtMs: undefined,
        rttMs: Number.POSITIVE_INFINITY,
        offsetMs: Number.NaN,
      };
      if (patch.connectionState === 'closed') this.snapshot.transport = null;
    }
    this.listener?.(this.snapshot);
  }
}

function parseParticipant(value: unknown): RoomParticipant {
  if (typeof value !== 'object' || value === null) {
    throw new Error('잘못된 참가자 목록 응답입니다.');
  }
  const member = value as Record<string, unknown>;
  const role = member.role;
  if (
    typeof member.userId !== 'string' ||
    typeof member.displayName !== 'string' ||
    (role !== 'owner' && role !== 'leader' && role !== 'member') ||
    typeof member.ready !== 'boolean' ||
    typeof member.calibrated !== 'boolean' ||
    typeof member.bluetooth !== 'boolean' ||
    (member.rttMs !== undefined && member.rttMs !== null && typeof member.rttMs !== 'number')
  ) {
    throw new Error('잘못된 참가자 목록 응답입니다.');
  }
  return {
    userId: member.userId,
    displayName: member.displayName,
    role,
    ready: member.ready,
    calibrated: member.calibrated,
    bluetooth: member.bluetooth,
    ...(typeof member.stoppedVersion === 'number' &&
    Number.isSafeInteger(member.stoppedVersion) &&
    member.stoppedVersion >= 0
      ? { stoppedVersion: member.stoppedVersion }
      : {}),
    ...(typeof member.rttMs === 'number' ? { rttMs: member.rttMs } : {}),
  };
}
