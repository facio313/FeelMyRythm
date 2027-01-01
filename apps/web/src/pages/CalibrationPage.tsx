import { canScheduleAudioBatch } from '@feelmyrythm/audio';
import { Link, useInRouterContext, useLocation } from 'react-router-dom';
import { readPracticeDefaults } from '../lib/practiceDefaults';
import {
  outputInstallation,
  outputKey,
  belongsToOutputOwner,
  validCalibration,
  selectCalibration,
  readActiveCalibration,
  type ActiveCalibration,
} from '../lib/outputCalibration';
import { median } from '@feelmyrythm/core';
import { Button, Card, Field, StatusBadge, useToast } from '@feelmyrythm/ui';
import {
  Bluetooth,
  CheckCircle2,
  Headphones,
  Radio,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader } from '../components/PageHeader';
import { useAuth } from '../lib/auth';
import { createPlatformAudioEngine, type ManagedAudioEngine } from '../lib/audioEngine';
import { localDb, type DeviceCalibration } from '../lib/localDb';
import { useAsync } from '../lib/useAsync';

interface ServerCalibration {
  userId: string;
  id: string;
  deviceFingerprint: string;
  outputLabel: string;
  offsetMs: number;
  updatedAt: string;
}

interface CalibrationLoadResult {
  items: DeviceCalibration[];
  previous: DeviceCalibration[];
  syncWarning: string | null;
}

type CalibrationPhase = 'idle' | 'starting' | 'running' | 'saving' | 'complete' | 'error';
type CalibrationAction = 'start' | 'save' | 'measure';
type BluetoothDetectionStatus = 'unknown' | 'detected' | 'not-detected';

const BLUETOOTH_COMPATIBILITY_KEY = 'fmr.bluetoothDetected';
const BLUETOOTH_STATUS_KEY = 'fmr.bluetoothDetectionStatus';
const BLUETOOTH_MANUAL_KEY = 'fmr.bluetoothManualWireless';
const WIRELESS_DEVICE_PATTERN = /bluetooth|airpods|buds|wireless|beats|freebuds|galaxy buds/i;

const TAP_COUNT = 9;
const FIRST_CLICK_MS = 800;
const CLICK_INTERVAL_MS = 1000;
const EARLY_MS = 200;
const LATE_MS = 450;
const MAX_SPREAD_MS = 200;

// Keep inclusive tap windows stable when two fractional clock readings differ
// by a whole number of milliseconds. Round the difference, never either clock.
function differenceMs(at: number, reference: number) {
  return Math.round((at - reference) * 1_000_000) / 1_000_000;
}

function SessionReturn() {
  const state: unknown = useLocation().state;
  const path =
    state && typeof state === 'object' && 'returnTo' in state ? state.returnTo : undefined;
  return typeof path === 'string' && /^\/session(?:\/[a-zA-Z0-9_-]+)?$/.test(path) ? (
    <Link className="fmr-button" to={path} replace>
      합주방으로 돌아가기
    </Link>
  ) : null;
}

function offsetDescription(offset: number) {
  const rounded = Number(offset.toFixed(1));
  return rounded === 0
    ? '수동 측정값을 사용하며 추가 보정은 없습니다.'
    : '클릭을 ' +
        Math.abs(rounded).toFixed(1) +
        'ms ' +
        (rounded > 0 ? '앞당겨 예약합니다.' : '늦춰 예약합니다.');
}

function fromServer(
  item: ServerCalibration,
  ownerId: string,
  previous?: DeviceCalibration,
): DeviceCalibration {
  if (item.userId !== ownerId || !validCalibration(item) || !item.id)
    throw new Error('계정과 보정 기록을 확인할 수 없습니다.');
  const same = previous?.offsetMs === item.offsetMs;
  return {
    ownerId,
    id: outputKey(item.deviceFingerprint, item.outputLabel, ownerId),
    serverCalibrationId: item.id,
    outputLabel: item.outputLabel,
    offsetMs: item.offsetMs,
    updatedAt: item.updatedAt,
    deviceFingerprint: item.deviceFingerprint,
    samples: same ? previous.samples : [],
    ...(same && previous.outputLatencySec !== undefined
      ? { outputLatencySec: previous.outputLatencySec }
      : {}),
  };
}

function readBluetoothStatus(): BluetoothDetectionStatus {
  try {
    const stored = localStorage.getItem(BLUETOOTH_STATUS_KEY);
    if (stored === 'detected' || stored === 'not-detected' || stored === 'unknown') return stored;
    return localStorage.getItem(BLUETOOTH_COMPATIBILITY_KEY) === 'true' ? 'detected' : 'unknown';
  } catch {
    return 'unknown';
  }
}

function readManualWirelessSelection(): boolean {
  try {
    return localStorage.getItem(BLUETOOTH_MANUAL_KEY) === 'true';
  } catch {
    return false;
  }
}

function persistBluetoothState(status: BluetoothDetectionStatus, manualWireless: boolean): void {
  try {
    localStorage.setItem(BLUETOOTH_STATUS_KEY, status);
    localStorage.setItem(BLUETOOTH_MANUAL_KEY, String(manualWireless));
    localStorage.setItem(BLUETOOTH_COMPATIBILITY_KEY, String(manualWireless));
  } catch {
    // Storage may be unavailable in a private browsing context. The current page state still works.
  }
}

async function inspectBluetoothOutput(
  requestPermission: boolean,
): Promise<BluetoothDetectionStatus> {
  const mediaDevices = navigator.mediaDevices;
  if (!mediaDevices?.enumerateDevices) {
    throw new Error('이 브라우저에서는 오디오 출력 장치 목록을 확인할 수 없습니다.');
  }

  if (requestPermission) {
    if (!mediaDevices.getUserMedia) {
      throw new Error('장치 이름을 확인할 권한을 요청할 수 없습니다.');
    }
    const stream = await mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
  }

  const outputs = (await mediaDevices.enumerateDevices()).filter(
    (device) => device.kind === 'audiooutput',
  );
  const labelledOutputs = outputs.filter((device) => device.label.trim().length > 0);
  if (labelledOutputs.length === 0) return 'unknown';
  return labelledOutputs.some((device) => WIRELESS_DEVICE_PATTERN.test(device.label))
    ? 'detected'
    : 'not-detected';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function CalibrationPage() {
  const { user } = useAuth();
  return <CalibrationWorkspace key={user?.id ?? 'guest'} />;
}

function CalibrationWorkspace() {
  const { notify } = useToast();
  const { user, client } = useAuth();
  const engineRef = useRef<ManagedAudioEngine | undefined>(undefined);
  const engineGenerationRef = useRef(0);
  const bluetoothGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const savePendingRef = useRef(false);
  const expectedRef = useRef<number[]>([]);
  const tapsRef = useRef<number[]>([]);
  const baselineRef = useRef(0);
  const deviceGeneration = useRef(0);
  const [tapMessage, setTapMessage] = useState('');
  const hasRouter = useInRouterContext();
  const [volume, setVolume] = useState(() => readPracticeDefaults().volume);
  const [activeCalibration, setActiveCalibration] = useState<ActiveCalibration | null>(() =>
    readActiveCalibration(user?.id),
  );
  const [outputLabel, setOutputLabel] = useState(activeCalibration?.outputLabel ?? '내장 스피커');
  const [phase, setPhase] = useState<CalibrationPhase>('idle');
  const [operationError, setOperationError] = useState<{
    action: CalibrationAction;
    message: string;
  } | null>(null);
  const [samples, setSamples] = useState<number[]>([]);
  const [bluetoothStatus, setBluetoothStatus] =
    useState<BluetoothDetectionStatus>(readBluetoothStatus);
  const [manualWireless, setManualWireless] = useState(readManualWirelessSelection);
  const [bluetoothChecking, setBluetoothChecking] = useState(false);
  const [bluetoothError, setBluetoothError] = useState<string | null>(null);
  const offset = useMemo(() => (samples.length > 1 ? median(samples.slice(1)) : 0), [samples]);
  const calibrations = useAsync<CalibrationLoadResult>(async () => {
    const deviceFingerprint = outputInstallation();
    const stored = (await localDb.listCalibrations()).filter((item) =>
      belongsToOutputOwner(item, user?.id),
    );
    const local = stored.filter((item) => item.deviceFingerprint === deviceFingerprint);
    const previous = stored.filter((item) => item.deviceFingerprint !== deviceFingerprint);
    if (!user) return { items: local, previous, syncWarning: null };
    try {
      const remote = await client.get<ServerCalibration[]>('/calibrations');
      const merged = new Map(
        local.map((item) => [outputKey(deviceFingerprint, item.outputLabel, user.id), item]),
      );
      const other = new Map(previous.map((item) => [item.id, item]));
      for (const record of remote) {
        if (record.userId !== user.id || !validCalibration(record)) continue;
        const key = outputKey(record.deviceFingerprint, record.outputLabel, user.id);
        if (record.deviceFingerprint !== deviceFingerprint) {
          other.set(key, fromServer(record, user.id));
          continue;
        }
        const saved = merged.get(key);
        if (
          saved &&
          (saved.pendingSync || Date.parse(saved.updatedAt) >= Date.parse(record.updatedAt))
        )
          continue;
        const item = fromServer(record, user.id, saved);
        merged.set(key, item);
        await localDb.putCalibration(item, { source: 'refresh' });
      }
      return { items: [...merged.values()], previous: [...other.values()], syncWarning: null };
    } catch (error) {
      return {
        items: local,
        previous,
        syncWarning: '서버 보정값을 동기화하지 못했습니다. ' + errorMessage(error),
      };
    }
  }, [client, user?.id]);

  const measuring = phase === 'starting' || phase === 'running';
  const busy = measuring || phase === 'saving';
  const wirelessOutput = manualWireless;
  const canSave =
    samples.length === TAP_COUNT &&
    (phase === 'complete' || (phase === 'error' && operationError?.action === 'save')) &&
    !!outputLabel.trim();
  const retire = useCallback(() => {
    engineGenerationRef.current += 1;
    const engine = engineRef.current;
    engineRef.current = undefined;
    expectedRef.current = [];
    tapsRef.current = [];
    if (!engine) return;
    engine.onStopped = null;
    engine.onInterrupted = null;
    engine.stop();
    void engine.dispose().catch((error) => {
      if (mountedRef.current)
        notify({
          title: '오디오 종료를 확인할 수 없습니다.',
          description: errorMessage(error),
          tone: 'danger',
        });
    });
  }, [notify]);
  const invalidate = useCallback(
    (message: string) => {
      retire();
      setSamples([]);
      setTapMessage('');
      setOperationError({ action: 'measure', message });
      setPhase('error');
    },
    [retire],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      bluetoothGenerationRef.current += 1;
      retire();
    };
  }, [retire]);

  useEffect(() => {
    persistBluetoothState(bluetoothStatus, manualWireless);
  }, [bluetoothStatus, manualWireless]);

  useEffect(() => {
    let active = true;
    const mediaDevices = navigator.mediaDevices;

    const refresh = async () => {
      const generation = bluetoothGenerationRef.current + 1;
      bluetoothGenerationRef.current = generation;
      try {
        const status = await inspectBluetoothOutput(false);
        if (active && bluetoothGenerationRef.current === generation) {
          setBluetoothStatus(status);
          setBluetoothError(null);
        }
      } catch (error) {
        if (active && bluetoothGenerationRef.current === generation) {
          setBluetoothStatus('unknown');
          setBluetoothError(errorMessage(error));
        }
      }
    };

    void refresh();
    const handleDeviceChange = () => {
      deviceGeneration.current += 1;
      setManualWireless(false);
      setActiveCalibration(null);
      setOutputLabel('');
      const nextStep = '새 출력 장치 이름을 입력하거나 저장된 보정을 적용하세요.';
      if (engineRef.current) invalidate('출력 장치가 변경되었습니다. ' + nextStep);
      else {
        setSamples([]);
        setOperationError(null);
        setPhase('idle');
        setTapMessage('출력 장치가 변경되어 자동 보정으로 돌아갔습니다. ' + nextStep);
      }
      void refresh();
    };
    mediaDevices?.addEventListener?.('devicechange', handleDeviceChange);
    return () => {
      active = false;
      mediaDevices?.removeEventListener?.('devicechange', handleDeviceChange);
    };
  }, [invalidate]);

  async function requestBluetoothPermission() {
    const generation = bluetoothGenerationRef.current + 1;
    bluetoothGenerationRef.current = generation;
    setBluetoothChecking(true);
    setBluetoothError(null);
    try {
      const status = await inspectBluetoothOutput(true);
      if (mountedRef.current && bluetoothGenerationRef.current === generation) {
        setBluetoothStatus(status);
      }
    } catch (error) {
      if (mountedRef.current && bluetoothGenerationRef.current === generation) {
        setBluetoothStatus('unknown');
        setBluetoothError(errorMessage(error));
      }
    } finally {
      if (mountedRef.current) setBluetoothChecking(false);
    }
  }

  async function begin() {
    if (busy || volume === 0 || !outputLabel.trim()) return;
    retire();
    setSamples([]);
    setPhase('starting');
    setOperationError(null);
    setTapMessage('');
    const generation = engineGenerationRef.current;
    try {
      const engine = createPlatformAudioEngine(volume);
      engineRef.current = engine;
      const interrupted = () => {
        if (mountedRef.current && engineRef.current === engine)
          invalidate('측정 중 오디오가 중단되었습니다. 출력을 확인한 뒤 다시 측정하세요.');
      };
      engine.onInterrupted = interrupted;
      engine.onStopped = () => {
        // Native drivers may report natural completion immediately after the
        // final click, before its corresponding human response arrives.
        const end = expectedRef.current[TAP_COUNT - 1];
        const now = performance.now();
        if (
          tapsRef.current.length === TAP_COUNT - 1 &&
          end !== undefined &&
          differenceMs(now, end) >= -EARLY_MS &&
          differenceMs(now, end) <= LATE_MS
        )
          return;
        interrupted();
      };
      await engine.start();
      if (!mountedRef.current || engineGenerationRef.current !== generation) {
        engine.stop();
        return;
      }
      const latency = engine.outputLatency();
      if (!Number.isFinite(latency) || latency < 0 || latency > 1)
        throw new Error('출력 지연 시간을 확인할 수 없습니다.');
      baselineRef.current = latency;
      const audioNow = engine.now();
      const performanceNow = performance.now();
      const delays = Array.from(
        { length: TAP_COUNT },
        (_, index) => FIRST_CLICK_MS + index * CLICK_INTERVAL_MS,
      );
      const clicks = delays.map((delayMs) => ({
        atAudioTime: audioNow + delayMs / 1000,
        kind: 'countIn' as const,
      }));
      expectedRef.current = delays.map((delayMs) => performanceNow + delayMs + latency * 1000);
      if (canScheduleAudioBatch(engine))
        engine.scheduleClicks(clicks, clicks.at(-1)!.atAudioTime + latency + LATE_MS / 1000);
      else for (const click of clicks) engine.scheduleClick(click.atAudioTime, click.kind);
      setPhase('running');
      notify({
        title: '테스트 클릭을 시작합니다.',
        description: '소리가 들리는 순간마다 아래 큰 버튼을 누르세요.',
        tone: 'info',
      });
    } catch (error) {
      if (mountedRef.current && engineGenerationRef.current === generation) {
        retire();
        setPhase('error');
        setOperationError({ action: 'start', message: errorMessage(error) });
      }
    }
  }

  // This timeout only bounds input. The audio engine schedules every click.
  useEffect(() => {
    if (phase !== 'running') return;
    const expected = expectedRef.current[samples.length];
    if (expected === undefined) return;
    const generation = engineGenerationRef.current;
    const timer = window.setTimeout(
      () => {
        if (generation === engineGenerationRef.current && tapsRef.current.length === samples.length)
          invalidate(
            String(samples.length + 1) + '번째 클릭의 입력을 놓쳤습니다. 처음부터 다시 측정하세요.',
          );
      },
      Math.max(0, Math.ceil(expected + LATE_MS - performance.now()) + 1),
    );
    return () => window.clearTimeout(timer);
  }, [phase, samples.length, invalidate]);

  function tap(at = performance.now()) {
    if (phase !== 'running') return;
    const index = tapsRef.current.length;
    const expected = expectedRef.current[index];
    if (expected === undefined) return;
    const residual = differenceMs(at, expected);
    if (residual < -EARLY_MS) {
      setTapMessage(
        index === 0 ? '첫 클릭을 기다려 주세요.' : '이미 입력했습니다. 다음 클릭을 기다려 주세요.',
      );
      return;
    }
    if (!Number.isFinite(residual) || residual > LATE_MS) {
      invalidate(String(index + 1) + '번째 클릭의 입력을 놓쳤습니다. 처음부터 다시 측정하세요.');
      return;
    }
    setTapMessage('');
    const next = [...tapsRef.current, residual];
    tapsRef.current = next;
    if (next.length === TAP_COUNT) {
      const valid = next.slice(1);
      if (differenceMs(Math.max(...valid), Math.min(...valid)) > MAX_SPREAD_MS) {
        invalidate('탭 시점의 차이가 너무 큽니다. 같은 박에 맞춰 다시 측정하세요.');
        return;
      }
      retire();
      setPhase('complete');
    }
    setSamples(next);
  }

  function cancel() {
    retire();
    setSamples([]);
    setPhase('idle');
    setOperationError(null);
    setTapMessage('');
  }

  function apply(item: ActiveCalibration | null) {
    try {
      selectCalibration(item, user?.id);
      setActiveCalibration(item);
      if (item) setOutputLabel(item.outputLabel);
      cancel();
    } catch (error) {
      notify({
        title: '보정을 적용하지 못했습니다.',
        description: errorMessage(error),
        tone: 'danger',
      });
    }
  }

  async function persist(item: DeviceCalibration, retry = false) {
    if (savePendingRef.current || !validCalibration(item)) return;
    savePendingRef.current = true;
    const route = deviceGeneration.current;
    setPhase('saving');
    setOperationError(null);
    try {
      if (!retry) await localDb.putCalibration(item);
      if (!mountedRef.current) return;
      let stored = item;
      if (user) {
        try {
          const remote = await client.put<ServerCalibration>('/calibrations', {
            deviceFingerprint: item.deviceFingerprint,
            outputLabel: item.outputLabel,
            offsetMs: item.offsetMs,
          });
          stored = fromServer(remote, user.id, item);
          if (stored.id !== item.id || stored.offsetMs !== item.offsetMs)
            throw new Error('서버에서 다른 보정값을 반환했습니다.');
          await localDb.putCalibration(stored, { source: 'ack', expectedAt: item.updatedAt });
        } catch (error) {
          stored = item;
          if (mountedRef.current)
            notify({
              title: '이 기기에는 저장했지만 서버와 동기하지 못했습니다.',
              description: errorMessage(error),
              tone: 'info',
            });
        }
      }
      if (!mountedRef.current) return;
      calibrations.reload();
      if (route !== deviceGeneration.current) return;
      if (!retry || activeCalibration?.outputLabel === item.outputLabel) {
        selectCalibration(stored, user?.id);
        setActiveCalibration(stored);
      }
      setPhase('idle');
      setSamples([]);
      setTapMessage('');
      notify({
        title: '출력 지연 보정을 저장했습니다.',
        description: offsetDescription(stored.offsetMs),
        tone: 'success',
      });
    } catch (error) {
      if (mountedRef.current && route === deviceGeneration.current) {
        setPhase('error');
        if (retry || samples.length !== TAP_COUNT) {
          notify({
            title: '보정을 저장하지 못했습니다.',
            description: errorMessage(error),
            tone: 'danger',
          });
        } else setOperationError({ action: 'save', message: errorMessage(error) });
      }
    } finally {
      savePendingRef.current = false;
    }
  }

  function save(previous?: DeviceCalibration) {
    if (!previous && !canSave) return;
    try {
      const deviceFingerprint = outputInstallation();
      const label = previous?.outputLabel ?? outputLabel.trim();
      const id = outputKey(deviceFingerprint, label, user?.id);
      const existing = calibrations.data?.items.find((item) => item.id === id);
      if (
        previous &&
        existing &&
        !window.confirm('같은 이름의 출력 장치에 저장된 보정값을 교체할까요?')
      )
        return;
      return persist({
        id,
        deviceFingerprint,
        ownerId: user?.id ?? null,
        outputLabel: existing?.outputLabel ?? label,
        offsetMs: previous?.offsetMs ?? offset,
        samples: previous?.samples ?? samples,
        updatedAt: new Date().toISOString(),
        ...(user ? { pendingSync: true } : {}),
        ...(!previous
          ? { outputLatencySec: baselineRef.current }
          : previous.outputLatencySec !== undefined
            ? { outputLatencySec: previous.outputLatencySec }
            : {}),
      });
    } catch (error) {
      setPhase('error');
      if (previous)
        notify({
          title: '보정을 연결하지 못했습니다.',
          description: errorMessage(error),
          tone: 'danger',
        });
      else setOperationError({ action: 'save', message: errorMessage(error) });
    }
  }

  const bluetoothLabel =
    bluetoothStatus === 'detected'
      ? '무선 장치 감지됨'
      : bluetoothStatus === 'not-detected'
        ? '무선 장치 없음'
        : '확인 필요';
  const bluetoothDescription =
    bluetoothStatus === 'detected'
      ? '목록에 무선 장치가 있습니다. 실제 출력이 무선이면 아래에서 직접 선택하세요.'
      : bluetoothStatus === 'not-detected'
        ? '권한이 허용된 출력 목록에서 무선 장치를 찾지 못했습니다.'
        : '장치 이름이 가려져 있거나 이 브라우저가 출력 목록을 제공하지 않았습니다.';

  return (
    <div className="page page--narrow calibration-page">
      <PageHeader
        eyebrow="Device latency"
        title="출력 지연 보정"
        description="기기와 출력 장치가 만드는 지연을 측정해 앙상블 클릭 시점을 보정합니다."
      />

      {hasRouter ? <SessionReturn /> : null}
      <Card className="calibration-device" aria-labelledby="calibration-device-title">
        <div className="calibration-device__heading">
          <Radio size={24} aria-hidden />
          <div>
            <div className="cluster">
              <h2 id="calibration-device-title">출력 장치 확인</h2>
              <StatusBadge
                tone={
                  bluetoothStatus === 'detected'
                    ? 'warning'
                    : bluetoothStatus === 'not-detected'
                      ? 'success'
                      : 'neutral'
                }
              >
                {bluetoothLabel}
              </StatusBadge>
            </div>
            <p className="subtle">{bluetoothDescription}</p>
            <p className="subtle">
              출력 이름 확인에는 마이크 권한이 필요할 수 있습니다. 확인 후 마이크를 바로 끄며
              녹음하지 않습니다.
            </p>
          </div>
        </div>
        {bluetoothError ? (
          <p className="calibration-device__error" role="alert">
            {bluetoothError}
          </p>
        ) : null}
        <div className="calibration-device__actions">
          <Button
            onClick={() => void requestBluetoothPermission()}
            disabled={bluetoothChecking || busy}
          >
            <RotateCcw size={17} aria-hidden />
            {bluetoothChecking ? '장치 확인 중…' : '권한 허용 후 다시 확인'}
          </Button>
          <label className="calibration-wireless-toggle">
            <input
              type="checkbox"
              checked={manualWireless}
              disabled={busy}
              onChange={(event) => setManualWireless(event.target.checked)}
            />
            <span>
              <strong>무선 출력 사용 중</strong>
              <small>이 기기의 현재 출력에 맞춰 선택하세요.</small>
            </span>
          </label>
        </div>
      </Card>

      {wirelessOutput ? (
        <div className="bluetooth-warning" role="alert">
          <Bluetooth aria-hidden />
          <div>
            <strong>무선 오디오 출력으로 설정되었습니다.</strong>
            <span>
              블루투스는 보통 100–300ms 지연됩니다. 합주에는 유선 또는 내장 스피커를 권장합니다.
            </span>
          </div>
        </div>
      ) : null}

      <Card className="calibration-card" aria-busy={phase === 'starting' || phase === 'saving'}>
        <div className="calibration-card__heading">
          <Headphones size={28} aria-hidden />
          <div>
            <h2>탭 캘리브레이션</h2>
            <p className="subtle">
              클릭을 듣고 9회 누르세요. 첫 탭을 제외한 중앙값으로 계산하며 사람의 반응 시간이 포함된
              추정치입니다.
            </p>
          </div>
        </div>
        <Field
          label="출력 장치 이름"
          value={outputLabel}
          onChange={(event) => {
            if (samples.length) cancel();
            setOutputLabel(event.target.value);
          }}
          disabled={busy}
        />
        <label>
          테스트 클릭 음량 {Math.round(volume * 100)}%
          <input
            aria-label="테스트 클릭 음량"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            disabled={busy}
            onChange={(event) => setVolume(Number(event.target.value))}
          />
        </label>
        {volume === 0 ? (
          <p role="status">현재 음소거 상태입니다. 테스트 음량을 높인 뒤 시작하세요.</p>
        ) : null}
        <div className="cluster calibration-actions">
          <Button
            variant="primary"
            onClick={() => void begin()}
            disabled={busy || volume === 0 || !outputLabel.trim()}
          >
            <RotateCcw size={18} aria-hidden />
            {phase === 'starting' ? '오디오 시작 중…' : samples.length ? '다시 측정' : '측정 시작'}
          </Button>
          <Button onClick={() => void save()} disabled={!canSave}>
            <CheckCircle2 size={18} aria-hidden />
            {phase === 'saving' ? '저장 중…' : '이 장치에 저장'}
          </Button>
          <Button variant="ghost" onClick={cancel} disabled={!measuring}>
            측정 취소
          </Button>
        </div>
        {phase === 'starting' || phase === 'running' || phase === 'saving' ? (
          <p className="calibration-operation-status" role="status" aria-live="polite">
            {phase === 'starting'
              ? '오디오 엔진을 시작하는 중…'
              : phase === 'running'
                ? '측정 중입니다. 클릭이 들릴 때마다 탭 버튼을 누르세요.'
                : '보정값을 이 기기에 저장하는 중…'}
          </p>
        ) : null}
        {operationError ? (
          <div className="calibration-operation-error" role="alert">
            <span>
              {operationError.action === 'start'
                ? '오디오 엔진을 시작하지 못했습니다.'
                : operationError.action === 'measure'
                  ? '측정을 완료하지 못했습니다.'
                  : '보정값을 저장하지 못했습니다.'}{' '}
              {operationError.message}
            </span>
            <Button
              size="compact"
              disabled={
                operationError.action === 'save' ? !canSave : volume === 0 || !outputLabel.trim()
              }
              onClick={() => (operationError.action === 'save' ? void save() : void begin())}
            >
              다시 시도
            </Button>
          </div>
        ) : null}
        {tapMessage ? <p role="status">{tapMessage}</p> : null}
        {phase === 'complete' ? <p role="status">{offsetDescription(offset)}</p> : null}
        <button
          className={
            phase === 'running' ? 'calibration-tap calibration-tap--running' : 'calibration-tap'
          }
          type="button"
          onPointerDown={(event) => {
            if (event.isPrimary === false || event.button !== 0) return;
            tap(
              event.timeStamp > 0 && event.timeStamp <= performance.now()
                ? event.timeStamp
                : performance.now(),
            );
          }}
          onPointerCancel={(event) => {
            if (event.isPrimary !== false && phase === 'running')
              invalidate('입력이 취소되었습니다. 다시 측정하세요.');
          }}
          onKeyDown={(event) => {
            if (event.key !== ' ' && event.key !== 'Enter') return;
            event.preventDefault();
            if (!event.repeat)
              tap(
                event.timeStamp > 0 && event.timeStamp <= performance.now()
                  ? event.timeStamp
                  : performance.now(),
              );
          }}
          onClick={(event) => {
            if (event.detail === 0) tap();
          }}
          disabled={phase !== 'running'}
        >
          <span className="fmr-tabular">{phase === 'running' ? samples.length + 1 : 'TAP'}</span>
          <small>
            {phase === 'running' ? '클릭이 들릴 때 누르세요' : '먼저 측정을 시작하세요'}
          </small>
        </button>
        <div
          className="calibration-result"
          role="progressbar"
          aria-label="캘리브레이션 진행률"
          aria-valuemin={0}
          aria-valuemax={9}
          aria-valuenow={samples.length}
          aria-valuetext={`${samples.length} / 9 탭, 유효 표본 ${Math.max(0, samples.length - 1)} / 8`}
        >
          <div>
            <span>유효 표본</span>
            <strong className="fmr-tabular">{Math.max(0, samples.length - 1)} / 8</strong>
          </div>
          <div>
            <span>중앙값 보정</span>
            <strong className="fmr-tabular">{offset.toFixed(1)} ms</strong>
          </div>
        </div>
      </Card>

      <section className="saved-calibrations" aria-labelledby="saved-calibrations-title">
        <h2 id="saved-calibrations-title">저장된 보정</h2>
        <p>
          {activeCalibration
            ? '현재 적용 중 · ' +
              activeCalibration.outputLabel +
              ' · ' +
              activeCalibration.offsetMs.toFixed(1) +
              'ms'
            : '현재 자동 보정 사용 중'}
        </p>
        <Button disabled={busy || !activeCalibration} onClick={() => apply(null)}>
          자동 보정 사용
        </Button>
        <p className="subtle">
          실제 출력 장치가 바뀌면 확인 후 다시 선택하세요. 장치 목록 변경을 감지하면 자동 보정으로
          돌아갑니다.
        </p>
        {calibrations.loading && calibrations.data === null ? (
          <div className="loading-panel" role="status" aria-live="polite" aria-busy="true">
            이 기기의 보정값을 불러오는 중…
          </div>
        ) : null}
        {calibrations.error ? (
          <Card className="error-panel" role="alert">
            <h3>저장된 보정값을 불러오지 못했습니다.</h3>
            <p>{calibrations.error.message}</p>
            <Button onClick={calibrations.reload}>다시 시도</Button>
          </Card>
        ) : null}
        {calibrations.data?.syncWarning ? (
          <p className="calibration-sync-warning" role="status">
            {calibrations.data.syncWarning}
          </p>
        ) : null}
        {calibrations.data && calibrations.data.items.length === 0 ? (
          <p className="subtle">이 기기에 저장된 출력 장치 보정이 없습니다.</p>
        ) : null}
        {calibrations.data?.items.map((item) => (
          <Card key={item.id} className="saved-calibration">
            <SlidersHorizontal aria-hidden />
            <span>
              <strong>{item.outputLabel}</strong>
              <small>{new Date(item.updatedAt).toLocaleDateString('ko-KR')}</small>
            </span>
            <StatusBadge tone="success">{item.offsetMs.toFixed(1)}ms</StatusBadge>
            <Button
              onClick={() => apply(item)}
              disabled={busy}
              aria-label={item.outputLabel + ' 보정 적용'}
            >
              적용
            </Button>
            {item.pendingSync ? (
              <Button disabled={busy} onClick={() => void persist(item, true)}>
                동기화 대기 · 다시 시도
              </Button>
            ) : null}
          </Card>
        ))}
        {calibrations.data?.previous.length ? (
          <details>
            <summary>이전 설치 또는 다른 기기의 보정값 연결</summary>
            <p>
              현재 출력과 같은 장치인지 이름과 측정일을 확인하세요. 예전 기록은 기준 지연이 없으면
              현재 기기의 추정치를 사용합니다.
            </p>
            {calibrations.data.previous.map((item) => (
              <Card key={item.id}>
                <p>
                  {item.outputLabel} · {new Date(item.updatedAt).toLocaleString('ko-KR')} ·{' '}
                  {item.offsetMs.toFixed(1)}ms
                </p>
                <Button disabled={busy} onClick={() => void save(item)}>
                  이 기기에 연결하고 적용
                </Button>
              </Card>
            ))}
          </details>
        ) : null}
      </section>
    </div>
  );
}
