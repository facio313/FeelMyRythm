import { ToastProvider } from '@feelmyrythm/ui';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { openDB } from 'idb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';
import { localDb, type DeviceCalibration } from '../lib/localDb';
import {
  outputInstallation,
  outputKey,
  readActiveCalibration,
  selectCalibration,
} from '../lib/outputCalibration';
import { useMetronome } from '../lib/useMetronome';
import { CalibrationPage } from './CalibrationPage';

const auth = vi.hoisted(() => ({
  user: null as null | { id: string },
  client: { get: vi.fn(), put: vi.fn() },
}));
const engine = vi.hoisted(() => ({
  now: () => 5,
  outputLatency: () => 0.025,
  outputTimestamp: vi.fn(() => ({ audioTimeSec: 4.8, performanceTimeMs: 990 })),
  start: async () => undefined,
  stop: vi.fn(),
  dispose: async () => undefined,
  scheduleClick: vi.fn<(time: number, kind: string) => void>(),
  cancelScheduledFrom: vi.fn(),
  setVolume: vi.fn(),
}));
vi.mock('../lib/audioEngine', () => ({ createPlatformAudioEngine: () => engine }));
vi.mock('../lib/auth', () => ({ useAuth: () => auth }));
vi.mock('@feelmyrythm/mobile', () => ({
  nativeBridge: {
    native: false,
    keepAwake: async () => undefined,
    allowSleep: async () => undefined,
  },
}));

beforeEach(async () => {
  auth.user = null;
  auth.client.get.mockReset().mockResolvedValue([]);
  auth.client.put.mockReset();
  engine.scheduleClick.mockClear();
  engine.outputTimestamp.mockClear();
  localStorage.clear();
  vi.stubGlobal('navigator', {
    mediaDevices: Object.assign(new EventTarget(), { enumerateDevices: async () => [] }),
  });
  // The test environment supplies fake-indexeddb. Clear only this feature's store.
  await localDb.listCalibrations();
  const db = await openDB('feelmyrythm');
  await db.clear('calibrations');
  db.close();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function page() {
  return (
    <ToastProvider>
      <CalibrationPage />
    </ToastProvider>
  );
}

async function saved(label: string, offsetMs: number, baseline = 0.025) {
  const device = outputInstallation();
  const item: DeviceCalibration = {
    id: outputKey(device, label),
    ownerId: null,
    deviceFingerprint: device,
    outputLabel: label,
    offsetMs,
    samples: [],
    outputLatencySec: baseline,
    updatedAt: new Date().toISOString(),
  };
  await localDb.putCalibration(item);
  return item;
}

const applyButton = (label: string) => screen.findByRole('button', { name: label + ' 보정 적용' });
const saveButton = () => screen.getByRole('button', { name: '이 장치에 저장' });
const progress = () => screen.getByRole('progressbar');

async function startMeasurement() {
  vi.useFakeTimers();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '측정 시작' }));
  });
  expect(engine.scheduleClick).toHaveBeenCalledTimes(9);
  engine.scheduleClick.mock.calls.forEach(([at, kind], i) => {
    expect(at).toBeCloseTo(5.8 + i, 10);
    expect(kind).toBe('countIn');
  });
  const pad = screen.getByRole('button', { name: /클릭이 들릴 때/ });
  return async (at: number, tap = true) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(at - performance.now());
    });
    if (tap) fireEvent.click(pad);
  };
}

it.each(['early', 'missed', 'double', 'spread'])(
  'protects the prior device offset after %s taps',
  async (scenario) => {
    const original = await saved('내장 스피커', 37);
    selectCalibration(original);
    render(page());
    await applyButton('내장 스피커');
    const tap = await startMeasurement();
    if (scenario === 'early') {
      for (let i = 0; i < 9; i++) await tap(i * 78);
      expect(screen.getByText('첫 클릭을 기다려 주세요.')).toBeVisible();
    } else if (scenario === 'spread') {
      for (let i = 0; i < 9; i++) await tap(825 + i * 1000 + (i === 4 ? 201 : 0));
      expect(screen.getByRole('alert')).toHaveTextContent('탭 시점의 차이가 너무 큽니다.');
    } else {
      await tap(825);
      if (scenario === 'double') {
        await tap(835);
        expect(progress()).toHaveAttribute('aria-valuenow', '1');
        expect(screen.getByText(/이미 입력했습니다/)).toBeVisible();
      }
      await tap(2276, false);
      expect(screen.getByRole('alert')).toHaveTextContent('2번째 클릭의 입력을 놓쳤습니다.');
    }
    expect(progress()).toHaveAttribute('aria-valuenow', '0');
    expect(saveButton()).toBeDisabled();
    fireEvent.click(saveButton());
    vi.useRealTimers();
    expect(readActiveCalibration()).toMatchObject({ offsetMs: 37, outputLabel: '내장 스피커' });
    expect(await localDb.listCalibrations()).toEqual([original]);
  },
);

it.each([
  { name: 'normal', expected: 50, samples: [320, 0, 20, 20, 40, 60, 60, 100, 190] },
  { name: 'inclusive 450 ms late', expected: 50, samples: [450, 0, 20, 20, 40, 60, 60, 100, 190] },
  { name: 'inclusive 200 ms spread', expected: 50, samples: [0, 200, 20, 20, 40, 60, 60, 100, 0] },
  {
    name: 'inclusive 200 ms early',
    expected: -105,
    samples: [0, 0, -100, -100, -150, -200, -180, -110, -80],
  },
])(
  'accepts all nine $name taps, ignores a duplicate and saves the median of the last eight',
  async ({ samples, expected }) => {
    render(page());
    await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');
    const tap = await startMeasurement();
    for (const [i, sample] of samples.entries()) {
      const at = 825 + i * 1000 + sample;
      await tap(at);
      if (i === 1) await tap(at + 10);
      expect(progress()).toHaveAttribute('aria-valuenow', String(i + 1));
    }
    expect(saveButton()).toBeEnabled();
    vi.useRealTimers();
    fireEvent.click(saveButton());
    await applyButton('내장 스피커');
    expect(readActiveCalibration()).toMatchObject({
      outputLabel: '내장 스피커',
      outputLatencySec: 0.025,
      offsetMs: expect.closeTo(expected, 8),
    });
    const [item] = await localDb.listCalibrations();
    expect(item?.samples).toEqual(samples);
  },
);

// Only the device and Worker loop are virtual. The hook maps the server clock
// and the real scheduler submits its first batch to this device immediately.
function clockHarness() {
  vi.stubGlobal(
    'Worker',
    class {
      postMessage() {}
      terminate() {}
    },
  );
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = () => 'blob:clock';
      static override revokeObjectURL = () => undefined;
    },
  );
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1),
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.spyOn(performance, 'now').mockReturnValue(1000);
  const map = createDefaultTempoMap();
  return async (expected: number, manual: boolean) => {
    engine.scheduleClick.mockClear();
    engine.outputTimestamp.mockClear();
    const app = renderHook(() => useMetronome(map, 'settings', undefined, auth.user?.id));
    await act(async () =>
      app.result.current.startSynchronized({
        measure: 1,
        pass: 1,
        withCountIn: false,
        serverStartTimeMs: 2100,
        serverOffsetMs: 100,
      }),
    );
    expect(app.result.current.playing).toBe(true);
    expect(engine.scheduleClick.mock.calls[0]?.[0]).toBeCloseTo(expected, 8);
    expect(engine.outputTimestamp).toHaveBeenCalledTimes(manual ? 0 : 1);
    app.unmount();
  };
}

it('schedules using the selected output, including measured zero, and restores automatic timing on route change', async () => {
  const checkFirst = clockHarness();
  await saved('내장 스피커', 0);
  await saved('무선 이어폰', 45, 0.035);
  const view = render(page());
  const builtIn = await applyButton('내장 스피커');
  const wireless = await applyButton('무선 이어폰');
  expect(readActiveCalibration()).toBeNull();
  await checkFirst(5.81, false);
  for (const [button, label, offset, scheduled] of [
    [builtIn, '내장 스피커', 0, 5.975],
    [wireless, '무선 이어폰', 45, 5.92],
    [builtIn, '내장 스피커', 0, 5.975],
  ] as const) {
    fireEvent.click(button);
    expect(readActiveCalibration()).toMatchObject({ outputLabel: label, offsetMs: offset });
    expect(screen.getByLabelText('출력 장치 이름')).toHaveValue(label);
    expect(
      screen.getByText('현재 적용 중 · ' + label + ' · ' + offset.toFixed(1) + 'ms'),
    ).toBeVisible();
    await checkFirst(scheduled, true);
    await act(async () => {
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    });
    expect(readActiveCalibration()).toBeNull();
    expect(screen.getByText('현재 자동 보정 사용 중')).toBeVisible();
    await checkFirst(5.81, false);
  }
  fireEvent.click(wireless);
  fireEvent.click(screen.getByRole('button', { name: '자동 보정 사용' }));
  expect(readActiveCalibration()).toBeNull();
  await checkFirst(5.81, false);
  view.unmount();
});

it('reopens the active device as the measurement target and does not overwrite it after an output change', async () => {
  const builtIn = await saved('내장 스피커', 0);
  const wireless = await saved('무선 이어폰', 45, 0.035);
  selectCalibration(wireless);
  render(page());
  await applyButton('무선 이어폰');
  expect(screen.getByLabelText('출력 장치 이름')).toHaveValue('무선 이어폰');
  await act(async () => {
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
  });
  expect(screen.getByLabelText('출력 장치 이름')).toHaveValue('');
  expect(screen.getByRole('button', { name: '측정 시작' })).toBeDisabled();
  fireEvent.click(await applyButton('내장 스피커'));
  expect(screen.getByLabelText('출력 장치 이름')).toHaveValue('내장 스피커');
  expect(screen.getByRole('button', { name: '측정 시작' })).toBeEnabled();
  expect(await localDb.listCalibrations()).toEqual(expect.arrayContaining([builtIn, wireless]));
});

it('isolates a server-only output from guests and the next account, keeping explicit local saves offline', async () => {
  const device = outputInstallation();
  const view = render(page());
  await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');
  fireEvent.change(screen.getByLabelText('출력 장치 이름'), { target: { value: '기기에 보관' } });
  const tap = await startMeasurement();
  for (let i = 0; i < 9; i++) await tap(813 + i * 1000);
  vi.useRealTimers();
  fireEvent.click(saveButton());
  await applyButton('기기에 보관');
  const [guest] = await localDb.listCalibrations();
  expect(guest).toMatchObject({ ownerId: null, outputLabel: '기기에 보관', offsetMs: -12 });
  const checkFirst = clockHarness();
  const remote = {
    userId: 'account-a',
    deviceFingerprint: device,
    id: 'remote-a',
    outputLabel: 'A 전용 출력',
    offsetMs: 35,
    updatedAt: '2025-05-01T00:00:00Z',
  };
  expect(await localDb.listCalibrations()).toEqual([guest]);
  auth.user = { id: 'account-a' };
  auth.client.get.mockResolvedValueOnce([remote]);
  view.rerender(page());
  fireEvent.click(await applyButton(remote.outputLabel));
  expect(auth.client.get).toHaveBeenCalledWith('/calibrations');
  expect(readActiveCalibration('account-a')).toMatchObject({
    serverCalibrationId: 'remote-a',
    offsetMs: 35,
  });
  await checkFirst(5.94, true);
  auth.user = null;
  view.rerender(page());
  await applyButton('기기에 보관');
  expect(view.container.textContent).not.toContain(remote.outputLabel);
  expect(readActiveCalibration()).toMatchObject({ outputLabel: '기기에 보관', offsetMs: -12 });
  await checkFirst(5.987, true);
  auth.user = { id: 'account-b' };
  view.rerender(page());
  await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');
  expect(view.container.textContent).not.toContain(remote.outputLabel);
  expect(readActiveCalibration('account-b')).toBeNull();
  await checkFirst(5.81, false);
  auth.client.get.mockRejectedValue(new TypeError('offline'));
  view.unmount();
  const offline = render(page());
  await screen.findByText(/서버 보정값을 동기화하지 못했습니다/);
  expect(offline.container.textContent).not.toContain(remote.outputLabel);
  expect(screen.getByLabelText('출력 장치 이름')).not.toHaveValue(remote.outputLabel);
  await checkFirst(5.81, false);
  auth.user = { id: 'account-a' };
  offline.rerender(page());
  await screen.findByText(/서버 보정값을 동기화하지 못했습니다/);
  await applyButton(remote.outputLabel);
  expect(screen.getByText(/현재 적용 중 · A 전용 출력/)).toBeVisible();
  await checkFirst(5.94, true);
  expect(await localDb.listCalibrations()).toEqual(
    expect.arrayContaining([
      guest,
      expect.objectContaining({ ownerId: 'account-a', serverCalibrationId: 'remote-a' }),
    ]),
  );
});
