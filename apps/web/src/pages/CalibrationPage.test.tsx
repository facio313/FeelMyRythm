import { readActiveCalibration, outputKey } from '../lib/outputCalibration';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as UiPackage from '@feelmyrythm/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const audio = vi.hoisted(() => ({
  now: vi.fn(() => 0),
  outputLatency: vi.fn(() => 0),
  scheduleClick: vi.fn(),
  start: vi.fn<() => Promise<void>>(),
  stop: vi.fn(),
  create: vi.fn(),
  dispose: vi.fn(async () => undefined),
  engine: null as { onStopped?: (() => void) | null; onInterrupted?: (() => void) | null } | null,
}));
const database = vi.hoisted(() => ({
  listCalibrations: vi.fn(),
  putCalibration: vi.fn(),
}));
const auth = vi.hoisted(() => ({
  client: {
    get: vi.fn(),
    put: vi.fn(),
  },
  user: null as null | { id: string },
}));
const notify = vi.hoisted(() => vi.fn());

vi.mock('@feelmyrythm/audio', () => ({
  canScheduleAudioBatch: (engine: object) => 'scheduleClicks' in engine,
  WebAudioEngine: class {
    onStopped: (() => void) | null = null;
    onInterrupted: (() => void) | null = null;
    constructor(options: unknown) {
      audio.create(options);
      audio.engine = this;
    }
    dispose = audio.dispose;
    now = audio.now;
    outputLatency = audio.outputLatency;
    scheduleClick = audio.scheduleClick;
    start = audio.start;
    stop = audio.stop;
  },
}));

vi.mock('../lib/localDb', () => ({
  localDb: database,
}));

vi.mock('../lib/auth', () => ({
  useAuth: () => auth,
}));

vi.mock('@feelmyrythm/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof UiPackage>();
  return {
    ...actual,
    useToast: () => ({ notify }),
  };
});

import { CalibrationPage } from './CalibrationPage';

interface MediaDeviceHarness {
  addEventListener: ReturnType<typeof vi.fn>;
  enumerateDevices: ReturnType<typeof vi.fn>;
  getUserMedia: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
}

function device(label: string): MediaDeviceInfo {
  return {
    deviceId: label || 'hidden-output',
    groupId: 'group-1',
    kind: 'audiooutput',
    label,
    toJSON: () => ({}),
  };
}

describe('CalibrationPage device and persistence states', () => {
  let values: Map<string, string>;
  let mediaDevices: MediaDeviceHarness;
  let deviceChangeListener: EventListener | null;
  let stopTrack: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    values = new Map();
    deviceChangeListener = null;
    stopTrack = vi.fn();
    mediaDevices = {
      addEventListener: vi.fn((event: string, listener: EventListener) => {
        if (event === 'devicechange') deviceChangeListener = listener;
      }),
      enumerateDevices: vi.fn().mockResolvedValue([device('')]),
      getUserMedia: vi.fn().mockResolvedValue({
        getTracks: () => [{ stop: stopTrack }],
      }),
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal('localStorage', {
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, value),
    });
    vi.stubGlobal('navigator', {
      mediaDevices,
      platform: 'test-platform',
      userAgent: 'test-agent',
    });
    vi.stubGlobal('crypto', {
      randomUUID: () => '000000000000000000000000',
      subtle: {
        digest: vi.fn().mockResolvedValue(new Uint8Array(32).buffer),
      },
    });
    auth.user = null;
    auth.client.get.mockReset().mockResolvedValue([]);
    auth.client.put.mockReset();
    database.listCalibrations.mockReset().mockResolvedValue([]);
    database.putCalibration.mockReset().mockResolvedValue(undefined);
    audio.start.mockReset().mockResolvedValue(undefined);
    audio.stop.mockReset();
    audio.create.mockReset();
    audio.dispose.mockClear();
    audio.engine = null;
    audio.scheduleClick.mockReset();
    audio.now.mockReset().mockReturnValue(0);
    audio.outputLatency.mockReset().mockReturnValue(0);
    notify.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows IndexedDB loading and an inline retry without rendering a false empty state', async () => {
    let rejectLoad: (reason: Error) => void = () => undefined;
    database.listCalibrations.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectLoad = reject;
        }),
    );
    database.listCalibrations.mockResolvedValueOnce([
      {
        deviceFingerprint: '000000000000000000000000',
        id: 'saved-speaker',
        ownerId: null,
        offsetMs: 18.5,
        outputLabel: '외장 스피커',
        samples: [0, 18, 19],
        updatedAt: '2026-08-14T00:00:00.000Z',
      },
    ]);

    render(<CalibrationPage />);
    expect(screen.getByText('이 기기의 보정값을 불러오는 중…')).toHaveAttribute(
      'aria-busy',
      'true',
    );
    expect(
      screen.queryByText('이 기기에 저장된 출력 장치 보정이 없습니다.'),
    ).not.toBeInTheDocument();

    await waitFor(() => expect(database.listCalibrations).toHaveBeenCalledOnce());
    await act(async () => rejectLoad(new Error('IndexedDB unavailable')));
    expect(await screen.findByRole('alert')).toHaveTextContent('IndexedDB unavailable');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByText('외장 스피커')).toBeInTheDocument();
    expect(database.listCalibrations).toHaveBeenCalledTimes(2);
    expect(values.get('fmr.outputInstallation.v1')).toBe('000000000000000000000000');
  });

  it('surfaces audio-engine startup failure, retries inline, and stops on unmount', async () => {
    let rejectStart: (reason: Error) => void = () => undefined;
    audio.start
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectStart = reject;
          }),
      )
      .mockResolvedValueOnce(undefined);

    const { unmount } = render(<CalibrationPage />);
    await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');
    fireEvent.click(screen.getByRole('button', { name: '측정 시작' }));
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('오디오 엔진을 시작하는 중');

    await act(async () => rejectStart(new Error('AudioContext blocked')));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('AudioContext blocked');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByRole('button', { name: /클릭이 들릴 때 누르세요/ })).toBeEnabled();
    unmount();
    expect(audio.stop).toHaveBeenCalled();
  });

  it('does not treat repeated taps before the first click as calibration samples', async () => {
    render(<CalibrationPage />);
    await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');
    fireEvent.click(screen.getByRole('button', { name: '측정 시작' }));
    const pad = await screen.findByRole('button', { name: /클릭이 들릴 때 누르세요/ });
    for (let i = 0; i < 9; i++) fireEvent.click(pad);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
    expect(screen.getByRole('button', { name: '이 장치에 저장' })).toBeDisabled();
    expect(database.putCalibration).not.toHaveBeenCalled();
  });

  it('surfaces local save failure and makes the save operation retryable', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    let rejectSave: (reason: Error) => void = () => undefined;
    database.putCalibration
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectSave = reject;
          }),
      )
      .mockResolvedValueOnce(undefined);
    render(<CalibrationPage />);
    await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');

    fireEvent.click(screen.getByRole('button', { name: '측정 시작' }));
    const tapButton = await screen.findByRole('button', { name: /클릭이 들릴 때 누르세요/ });
    for (let index = 0; index < 9; index += 1) {
      clock.mockReturnValue(1810 + index * 1000);
      fireEvent.click(tapButton);
    }

    fireEvent.click(screen.getByRole('button', { name: '이 장치에 저장' }));
    expect(screen.getByText('보정값을 이 기기에 저장하는 중…')).toBeInTheDocument();
    await waitFor(() => expect(database.putCalibration).toHaveBeenCalledOnce());
    await act(async () => rejectSave(new Error('quota exceeded')));
    expect(await screen.findByRole('alert')).toHaveTextContent('quota exceeded');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    await waitFor(() => expect(readActiveCalibration()?.offsetMs).toBeCloseTo(10));
    expect(database.putCalibration).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: '출력 지연 보정을 저장했습니다.' }),
    );
  });

  it('keeps unknown distinct until permission reveals a labelled wireless output', async () => {
    mediaDevices.enumerateDevices
      .mockResolvedValueOnce([device('')])
      .mockResolvedValueOnce([device('AirPods Pro')]);
    render(<CalibrationPage />);

    expect(await screen.findByText('확인 필요')).toBeInTheDocument();
    expect(values.get('fmr.bluetoothDetectionStatus')).toBe('unknown');
    fireEvent.click(screen.getByRole('button', { name: /권한 허용 후 다시 확인/ }));

    expect(await screen.findByText('무선 장치 감지됨')).toBeInTheDocument();
    expect(stopTrack).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(values.get('fmr.bluetoothDetectionStatus')).toBe('detected');
      expect(values.get('fmr.bluetoothDetected')).toBe('false');
    });
  });

  it('supports not-detected, manual override, and devicechange while preserving the legacy key', async () => {
    mediaDevices.enumerateDevices.mockResolvedValue([device('MacBook Speakers')]);
    render(<CalibrationPage />);

    expect(await screen.findByText('무선 장치 없음')).toBeInTheDocument();
    const manual = screen.getByRole('checkbox', { name: /무선 출력 사용 중/ });
    fireEvent.click(manual);
    await waitFor(() => expect(values.get('fmr.bluetoothDetected')).toBe('true'));
    expect(values.get('fmr.bluetoothManualWireless')).toBe('true');
    expect(screen.getByText('무선 오디오 출력으로 설정되었습니다.')).toBeInTheDocument();

    fireEvent.click(manual);
    await waitFor(() => expect(values.get('fmr.bluetoothDetected')).toBe('false'));
    mediaDevices.enumerateDevices.mockResolvedValue([device('Bluetooth Headphones')]);
    await act(async () => deviceChangeListener?.(new Event('devicechange')));

    expect(await screen.findByText('무선 장치 감지됨')).toBeInTheDocument();
    await waitFor(() => expect(values.get('fmr.bluetoothDetected')).toBe('false'));
    expect(screen.queryByText('무선 오디오 출력으로 설정되었습니다.')).not.toBeInTheDocument();
    cleanup();
    expect(mediaDevices.removeEventListener).toHaveBeenCalledWith(
      'devicechange',
      expect.any(Function),
    );
  });

  it('ignores duplicates and repeated keys and invalidates a missed click', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    render(<CalibrationPage />);
    await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');
    fireEvent.click(screen.getByRole('button', { name: '측정 시작' }));
    const pad = await screen.findByRole('button', { name: /클릭이 들릴 때/ });
    clock.mockReturnValue(1810);
    fireEvent.keyDown(pad, { key: 'Enter' });
    fireEvent.click(pad);
    clock.mockReturnValue(2810);
    fireEvent.keyDown(pad, { key: 'Enter', repeat: true });
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '1');
    clock.mockReturnValue(3810);
    fireEvent.click(pad);
    expect(screen.getByRole('alert')).toHaveTextContent('2번째');
    expect(audio.dispose).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: '이 장치에 저장' })).toBeDisabled();
  });

  it('expires a missed tap with no subsequent input', async () => {
    render(<CalibrationPage />);
    await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');
    vi.useFakeTimers();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '측정 시작' })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('놓쳤습니다');
    expect(audio.dispose).toHaveBeenCalledOnce();
  });

  it.each([1, 8, 9])(
    'finishes or requests a retry after %i taps without further input',
    async (count) => {
      render(<CalibrationPage />);
      await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');
      vi.useFakeTimers();
      await act(async () => fireEvent.click(screen.getByRole('button', { name: '측정 시작' })));
      const pad = screen.getByRole('button', { name: /클릭이 들릴 때/ });
      for (let i = 0; i < count; i++) {
        await act(async () => vi.advanceTimersByTimeAsync(i === 0 ? 800 : 1000));
        fireEvent.click(pad);
      }
      await act(async () => vi.advanceTimersByTimeAsync(10000));
      const save = screen.getByRole('button', { name: '이 장치에 저장' });
      if (count === 9) {
        expect(screen.getByText(/추가 보정은 없습니다/)).toBeVisible();
        expect(save).toBeEnabled();
        fireEvent.change(screen.getByLabelText('출력 장치 이름'), { target: { value: '새 장치' } });
        expect(save).toBeDisabled();
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
      } else {
        expect(screen.getByRole('alert')).toHaveTextContent(String(count + 1) + '번째');
        expect(save).toBeDisabled();
      }
      expect(audio.dispose).toHaveBeenCalledOnce();
    },
  );

  it('uses the first pointer-down time for short and long presses and ignores non-primary input', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    render(<CalibrationPage />);
    await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');
    fireEvent.click(screen.getByRole('button', { name: '측정 시작' }));
    const pad = await screen.findByRole('button', { name: /클릭이 들릴 때/ });
    for (let i = 0; i < 9; i++) {
      const time = 1820 + 1000 * i;
      clock.mockReturnValue(time + 40);
      if (i === 0) {
        fireEvent.pointerDown(pad, { isPrimary: false, button: 0, pointerId: 2 });
        fireEvent.pointerCancel(pad, { isPrimary: false, pointerId: 2 });
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
      }
      const event = new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, button: 0 });
      Object.defineProperty(event, 'timeStamp', { value: time });
      fireEvent(pad, event);
      clock.mockReturnValue(time + (i % 2 === 0 ? 60 : 350));
      fireEvent.pointerUp(pad, { isPrimary: true, button: 0 });
      fireEvent.click(pad, { detail: 1 });
    }
    expect(screen.getByText(/20.0ms 앞당겨/)).toBeVisible();
    const save = screen.getByRole('button', { name: '이 장치에 저장' });
    expect(save).toBeEnabled();
    let finish!: () => void;
    audio.start.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: '다시 측정' }));
    fireEvent.click(screen.getByRole('button', { name: '측정 취소' }));
    await act(async () => finish());
    expect(save).toBeDisabled();
    expect(screen.getByRole('button', { name: '측정 시작' })).toBeEnabled();
    expect(audio.scheduleClick).toHaveBeenCalledTimes(9);
  });

  it('invalidates an inconsistent run and prevents saving a previous run after failed restart', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    render(<CalibrationPage />);
    await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');
    fireEvent.click(screen.getByRole('button', { name: '측정 시작' }));
    const pad = await screen.findByRole('button', { name: /클릭이 들릴 때/ });
    for (let i = 0; i < 9; i++) {
      clock.mockReturnValue(1800 + i * 1000 + (i === 2 ? 300 : 0));
      fireEvent.click(pad);
    }
    expect(screen.getByRole('alert')).toHaveTextContent('차이가 너무 큽니다');
    clock.mockReturnValue(11000);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await screen.findByRole('button', { name: /클릭이 들릴 때/ });
    for (let i = 0; i < 9; i++) {
      clock.mockReturnValue(11780 + i * 1000);
      fireEvent.click(pad);
    }
    expect(screen.getByText(/20.0ms 늦춰/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '이 장치에 저장' })).toBeEnabled();
    audio.start.mockRejectedValueOnce(new Error('blocked'));
    fireEvent.click(screen.getByRole('button', { name: '다시 측정' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('blocked');
    expect(screen.getByRole('button', { name: '이 장치에 저장' })).toBeDisabled();
  });

  it('accepts only the last timely response after native natural completion', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    render(<CalibrationPage />);
    await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');
    fireEvent.click(screen.getByRole('button', { name: '측정 시작' }));
    const pad = await screen.findByRole('button', { name: /클릭이 들릴 때/ });
    for (let i = 0; i < 8; i++) {
      clock.mockReturnValue(1820 + i * 1000);
      fireEvent.click(pad);
    }
    clock.mockReturnValue(9810);
    act(() => audio.engine?.onStopped?.());
    clock.mockReturnValue(9820);
    fireEvent.click(pad);
    expect(screen.getByRole('button', { name: '이 장치에 저장' })).toBeEnabled();
  });

  it.each(['onInterrupted', 'onStopped'] as const)(
    'stops measuring and retires the engine after %s',
    async (event) => {
      values.set('fmr.volume', '0.1');
      render(<CalibrationPage />);
      await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');
      fireEvent.click(screen.getByRole('button', { name: '측정 시작' }));
      await screen.findByRole('button', { name: /클릭이 들릴 때/ });
      expect(audio.create).toHaveBeenCalledWith({ volume: 0.1, latencyHint: 'interactive' });
      act(() => audio.engine?.[event]?.());
      expect(screen.getByRole('alert')).toHaveTextContent('중단');
      expect(audio.dispose).toHaveBeenCalledOnce();
    },
  );

  it('requires an audible test volume and cancels on device change', async () => {
    values.set('fmr.volume', '0');
    render(<CalibrationPage />);
    await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');
    const begin = screen.getByRole('button', { name: '측정 시작' });
    expect(begin).toBeDisabled();
    fireEvent.change(screen.getByRole('slider'), { target: { value: '1' } });
    fireEvent.click(begin);
    await screen.findByRole('button', { name: /클릭이 들릴 때/ });
    expect(audio.create).toHaveBeenCalledWith({ volume: 1, latencyHint: 'interactive' });
    await act(async () => deviceChangeListener?.(new Event('devicechange')));
    expect(screen.getByRole('alert')).toHaveTextContent('장치가 변경');
    expect(audio.dispose).toHaveBeenCalledOnce();
  });

  it('separates installations, keeps the local choice across browser changes, and asks before restoring', async () => {
    const localId = 'device-1';
    const otherId = 'device-2';
    const local = {
      id: outputKey(localId, 'Speaker'),
      ownerId: null,
      deviceFingerprint: localId,
      outputLabel: 'Speaker',
      samples: [],
      offsetMs: 10,
      updatedAt: '2026-12-02T00:00:00Z',
    };
    values.set('fmr.outputInstallation.v1', localId);
    database.listCalibrations.mockResolvedValue([
      local,
      {
        ...local,
        id: outputKey(otherId, 'speaker'),
        deviceFingerprint: otherId,
        outputLabel: 'speaker',
        offsetMs: 32,
      },
    ]);
    const view = render(<CalibrationPage />);
    const activate = await screen.findByRole('button', { name: 'Speaker 보정 적용' });
    fireEvent.click(activate);
    expect(readActiveCalibration()?.offsetMs).toBe(10);
    view.unmount();
    vi.stubGlobal('devicePixelRatio', 3);
    vi.stubGlobal('navigator', {
      mediaDevices,
      platform: 'new-platform',
      userAgent: 'updated-browser',
    });
    render(<CalibrationPage />);
    await screen.findByText('Speaker');
    expect(readActiveCalibration()?.offsetMs).toBe(10);
    fireEvent.click(screen.getByText('이전 설치 또는 다른 기기의 보정값 연결'));
    const useOther = screen.getByRole('button', { name: '이 기기에 연결하고 적용' });
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(useOther);
    expect(database.putCalibration).not.toHaveBeenCalled();
    expect(readActiveCalibration()?.offsetMs).toBe(10);
    fireEvent.click(useOther);
    await waitFor(() => expect(readActiveCalibration()?.offsetMs).toBe(32));
    expect(database.putCalibration).toHaveBeenCalledWith(
      expect.objectContaining({
        id: local.id,
        deviceFingerprint: localId,
        outputLabel: 'Speaker',
        offsetMs: 32,
      }),
    );
    values.set('fmr.outputInstallation.v1', otherId);
    expect(readActiveCalibration()).toBeNull();
  });

  it('isolates accounts, preserves the offline edit and resynchronizes the chosen profile', async () => {
    const deviceFingerprint = '000000000000000000000000';
    const saved = {
      ownerId: 'A',
      deviceFingerprint,
      id: outputKey(deviceFingerprint, 'Speaker', 'A'),
      pendingSync: true,
      outputLabel: 'Speaker',
      samples: [],
      offsetMs: 45,
      updatedAt: '2026-12-03T00:00:00Z',
    };
    const remote = {
      userId: 'A',
      id: 'record_A',
      deviceFingerprint,
      outputLabel: 'speaker',
      offsetMs: 20,
      updatedAt: '2026-12-01T00:00:00Z',
    };
    database.listCalibrations.mockResolvedValue([
      saved,
      { ...saved, id: 'old-server', ownerId: undefined, outputLabel: 'unscoped' },
    ]);
    auth.user = { id: 'A' };
    auth.client.get.mockResolvedValue([remote]);
    auth.client.put.mockResolvedValue({
      ...remote,
      outputLabel: 'Speaker',
      offsetMs: 45,
      updatedAt: '2026-12-04T00:00:00Z',
    });
    const { rerender } = render(<CalibrationPage />);
    expect(await screen.findByText('45.0ms')).toBeInTheDocument();
    expect(screen.queryByText('20.0ms')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Speaker 보정 적용' }));
    expect(readActiveCalibration('A')?.offsetMs).toBe(45);
    expect(readActiveCalibration('B')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /동기화 대기/ }));
    await waitFor(() => expect(readActiveCalibration('A')?.serverCalibrationId).toBe('record_A'));
    fireEvent.click(screen.getByRole('button', { name: '자동 보정 사용' }));
    expect(readActiveCalibration('A')).toBeNull();
    auth.user = { id: 'B' };
    rerender(<CalibrationPage />);
    await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');
    expect(screen.queryByText('Speaker')).not.toBeInTheDocument();
    auth.user = null;
    rerender(<CalibrationPage />);
    await screen.findByText('이 기기에 저장된 출력 장치 보정이 없습니다.');
    expect(screen.queryByText('unscoped')).not.toBeInTheDocument();
  });
});
