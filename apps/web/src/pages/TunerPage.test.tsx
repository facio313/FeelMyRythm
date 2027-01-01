import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type * as Audio from '@feelmyrythm/audio';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const tunerEngine = vi.hoisted(() => ({
  onReading: null as ((reading: Audio.TunerReading | null) => void) | null,
  setA4: vi.fn(),
  onLost: null as ((reason: 'ended' | 'stalled' | 'processor') => void) | null,
  setInputPaused: vi.fn(),
  playTone: vi.fn(),
  start: vi.fn<() => Promise<void>>(),
  stop: vi.fn(),
}));

const platform = vi.hoisted(() => ({ native: false, platform: 'web' }));
vi.mock('@feelmyrythm/mobile', () => ({ nativeBridge: platform }));

vi.mock('@feelmyrythm/audio', async (importOriginal) => ({
  ...(await importOriginal<typeof Audio>()),
  REFERENCE_TONE_SECONDS: 4,
  playTunerReferenceTone: tunerEngine.playTone,
  TUNER_A4_PRESETS: [415, 430, 440, 442, 443],
  TunerEngine: class {
    set onReading(handler: ((reading: Audio.TunerReading | null) => void) | null) {
      tunerEngine.onReading = handler;
    }

    set onInputLost(callback: Audio.TunerEngine['onInputLost']) {
      tunerEngine.onLost = callback;
    }
    setA4 = tunerEngine.setA4;
    setInputPaused = tunerEngine.setInputPaused;
    start = tunerEngine.start;
    stop = tunerEngine.stop;
  },
}));

import { TunerPage } from './TunerPage';

const concertA: Audio.TunerReading = {
  a4: 440,
  cents: 0,
  clarity: 0.98,
  frequency: 440,
  midi: 69,
  name: 'A',
  octave: 4,
  periodSamples: 109,
  rms: 0.1,
  timestampMs: 0,
};

describe('TunerPage accessibility', () => {
  beforeEach(() => {
    platform.native = false;
    tunerEngine.setA4.mockReset();
    tunerEngine.playTone
      .mockReset()
      .mockReturnValue({ setFrequency: vi.fn(), stop: vi.fn(), dispose: vi.fn() });
    tunerEngine.start.mockReset().mockResolvedValue(undefined);
    tunerEngine.stop.mockReset();
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
      clear: () => values.clear(),
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('only shows a measurement during a signal and describes how to tune without relying on color', async () => {
    const { container } = render(<TunerPage />);
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
    expect(container.querySelector('.tuner-needle')).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '튜닝 시작' })));
    expect(container.querySelector('.tuner-reading strong')).toHaveTextContent(
      '한 음을 길게 연주하세요',
    );
    for (const [cents, expected] of [
      [-5, '조금 높이세요'],
      [-3, '음정이 맞아요'],
      [3, '음정이 맞아요'],
      [5, '조금 낮추세요'],
    ] as const) {
      act(() => tunerEngine.onReading?.({ ...concertA, cents }));
      expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', String(cents));
      expect(container.querySelector('.tuner-reading strong')).toHaveTextContent(expected);
    }
    act(() => tunerEngine.onReading?.(null));
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
    expect(container.querySelector('.tuner-needle')).toBeNull();
  });

  it('announces sustained direction changes without queuing cents, brief silence or threshold crossings', async () => {
    vi.useFakeTimers();
    const { container } = render(<TunerPage />);
    const live = screen.getByRole('status', { name: '조율 안내' });
    const advance = (ms: number) =>
      act(() => {
        vi.advanceTimersByTime(ms);
      });
    const measure = (cents: number) => act(() => tunerEngine.onReading?.({ ...concertA, cents }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '튜닝 시작' })));
    expect(live).toHaveTextContent('한 음을 길게 연주하세요');
    measure(1);
    advance(500);
    expect(live).toHaveTextContent('A4 기준. 음정이 맞아요');
    for (const cents of [4.5, 1.5, 4.5, 1.5, 4.5, 1.5]) {
      measure(cents);
      advance(200);
      expect(live).toHaveTextContent('A4 기준. 음정이 맞아요');
    }
    act(() => tunerEngine.onReading?.(null));
    advance(200);
    expect(live).toHaveTextContent('A4 기준. 음정이 맞아요');
    measure(-8);
    advance(499);
    expect(container.querySelector('.tuner-reading strong')).toHaveTextContent('조금 높이세요');
    expect(live).toHaveTextContent('음정이 맞아요');
    advance(1);
    expect(live).toHaveTextContent('A4 기준. 조금 높이세요');
    measure(-8.5);
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuetext', 'A4 기준 -8.5센트');
    measure(20);
    advance(1499);
    expect(live).toHaveTextContent('조금 높이세요');
    advance(1);
    expect(live).toHaveTextContent('A4 기준. 조금 낮추세요');
    measure(0);
    fireEvent.click(screen.getByRole('button', { name: '마이크 끄기' }));
    expect(live).toHaveTextContent('튜닝 시작을 누르세요');
    advance(1500);
    expect(live).toHaveTextContent('튜닝 시작을 누르세요');
  });

  it('keeps a selected open string as the reference when the nearest chromatic note changes', async () => {
    const { container } = render(<TunerPage />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '튜닝 시작' })));
    fireEvent.change(screen.getByRole('combobox', { name: '목표음 (실제 울리는 음)' }), {
      target: { value: '바이올린-A4' },
    });
    act(() =>
      tunerEngine.onReading?.({
        a4: 440,
        cents: -48,
        clarity: 1,
        frequency: 453.4,
        midi: 70,
        name: 'A♯',
        octave: 4,
        periodSamples: 106,
        rms: 0.1,
        timestampMs: 0,
      }),
    );
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuetext', 'A4 기준 +52.0센트');
    expect(container.querySelector('.tuner-reading strong')).toHaveTextContent('조금 낮추세요');
    fireEvent.change(screen.getByRole('combobox', { name: '목표음 (실제 울리는 음)' }), {
      target: { value: 'auto' },
    });
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuetext', 'A 샵 4 기준 -48.0센트');
    expect(container.querySelector('.tuner-reading strong')).toHaveTextContent('조금 높이세요');
    fireEvent.click(screen.getByRole('radio', { name: '442' }));
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
  });

  it('uses concert notes for an unknown stored notation and never changes a fixed-string target', async () => {
    localStorage.setItem('fmr.tuner.notation', 'unknown');
    const { container } = render(<TunerPage />);
    fireEvent.click(screen.getByText('측정 상세 · 기보음 설정'));
    const notation = screen.getByLabelText('음이름 표시');
    expect(notation).toHaveValue('concert');
    fireEvent.change(notation, { target: { value: 'bb-tenor' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '튜닝 시작' })));
    act(() => tunerEngine.onReading?.({ ...concertA, cents: -8 }));
    expect(container.querySelector('.tuner-note__name')).toHaveTextContent('B');
    expect(container.querySelector('.tuner-note__octave')).toHaveTextContent('5');
    expect(screen.getByRole('meter')).toHaveAttribute(
      'aria-valuetext',
      '기보 B5 · 실음 A4 기준 -8.0센트',
    );
    fireEvent.change(screen.getByLabelText('목표음 (실제 울리는 음)'), {
      target: { value: '바이올린-A4' },
    });
    expect(screen.queryByLabelText('음이름 표시')).toBeNull();
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuetext', 'A4 기준 -8.0센트');
    expect(localStorage.getItem('fmr.tuner.notation')).toBe('bb-tenor');
  });

  it('spells automatic concert and written notes with the preferred accidental while fixed targets keep concert labels', async () => {
    localStorage.setItem('fmr.tuner.accidental', 'obsolete');
    const { container } = render(<TunerPage />);
    fireEvent.click(screen.getByText('측정 상세 · 기보음 설정'));
    const spelling = screen.getByLabelText('임시표 표기');
    expect(spelling).toHaveValue('sharp');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '튜닝 시작' })));
    fireEvent.change(spelling, { target: { value: 'flat' } });
    for (const [midi, name, flat] of [
      [61, 'C♯', 'D♭'],
      [63, 'D♯', 'E♭'],
      [66, 'F♯', 'G♭'],
      [68, 'G♯', 'A♭'],
      [70, 'A♯', 'B♭'],
    ] as const) {
      act(() =>
        tunerEngine.onReading?.({
          ...concertA,
          midi,
          name,
          cents: 5,
          frequency: 440 * 2 ** ((midi - 69) / 12 + 5 / 1200),
        }),
      );
      expect(container.querySelector('.tuner-note__name')).toHaveTextContent(flat);
      expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '5');
    }
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuetext', 'B 플랫 4 기준 +5.0센트');
    expect(screen.getByText('B♭4 기준 +5.0센트')).toBeVisible();
    fireEvent.change(screen.getByLabelText('음이름 표시'), { target: { value: 'bb' } });
    act(() => tunerEngine.onReading?.({ ...concertA, midi: 71, name: 'B', frequency: 493.88 }));
    expect(container.querySelector('.tuner-note__name')).toHaveTextContent('D♭');
    expect(screen.getByRole('meter')).toHaveAttribute(
      'aria-valuetext',
      '기보 D 플랫 5 · 실음 B4 기준 0.0센트',
    );
    fireEvent.change(screen.getByLabelText('목표음 (실제 울리는 음)'), {
      target: { value: '첼로-A3' },
    });
    act(() =>
      tunerEngine.onReading?.({ ...concertA, midi: 58, name: 'A♯', octave: 3, frequency: 233.08 }),
    );
    expect(screen.queryByLabelText('임시표 표기')).toBeNull();
    expect(container.querySelector('.tuner-note__name')).toHaveTextContent('A♯');
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuetext', 'A3 기준 +100.0센트');
    expect(localStorage.getItem('fmr.tuner.accidental')).toBe('flat');
  });

  it('uses roving focus and arrow/Home/End keys for the A4 radio group', () => {
    render(<TunerPage />);

    const selected = screen.getByRole('radio', { name: '440' });
    const next = screen.getByRole('radio', { name: '442' });
    const first = screen.getByRole('radio', { name: '415' });
    const last = screen.getByRole('radio', { name: '443' });
    expect(selected).toHaveAttribute('tabindex', '0');
    expect(next).toHaveAttribute('tabindex', '-1');

    selected.focus();
    fireEvent.keyDown(selected, { key: 'ArrowRight' });
    expect(next).toHaveFocus();
    expect(next).toHaveAttribute('aria-checked', 'true');
    expect(selected).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(next, { key: 'Home' });
    expect(first).toHaveFocus();
    expect(first).toHaveAttribute('aria-checked', 'true');

    fireEvent.keyDown(first, { key: 'End' });
    expect(last).toHaveFocus();
    expect(last).toHaveAttribute('aria-checked', 'true');
  });

  it('gives distinct next steps for a missing microphone and a blocked permission', async () => {
    tunerEngine.start
      .mockRejectedValueOnce(
        new Error('start failed', { cause: new DOMException('no device', 'NotFoundError') }),
      )
      .mockRejectedValueOnce(
        new Error('start failed', { cause: new DOMException('denied', 'NotAllowedError') }),
      );
    render(<TunerPage />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '튜닝 시작' })));
    expect(screen.getByRole('alert')).toHaveTextContent('마이크를 연결');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '다시 시도' })));
    expect(screen.getByRole('alert')).toHaveTextContent('마이크 권한을 허용');
  });

  it('shows a pending request and cleans up after a late approval on unmount', async () => {
    let approveMicrophone: (() => void) | undefined;
    tunerEngine.start.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        approveMicrophone = resolve;
      }),
    );
    const { unmount } = render(<TunerPage />);
    const startButton = screen.getByRole('button', { name: '튜닝 시작' });

    fireEvent.click(startButton);
    expect(tunerEngine.start).toHaveBeenCalledOnce();
    expect(screen.getByText('마이크 권한 확인 중…')).toBeVisible();
    expect(screen.getByRole('button', { name: '마이크 요청 취소' })).toBeEnabled();

    unmount();
    await act(async () => {
      approveMicrophone?.();
      await Promise.resolve();
    });
    expect(tunerEngine.stop).toHaveBeenCalledTimes(2);
  });
  it('cancels an unanswered microphone request, including when starting a reference tone', async () => {
    const resolve: (() => void)[] = [];
    tunerEngine.start.mockImplementation(
      () =>
        new Promise<void>((accept) => {
          resolve.push(accept);
        }),
    );
    render(<TunerPage />);
    fireEvent.click(screen.getByRole('button', { name: '튜닝 시작' }));
    fireEvent.click(screen.getByRole('button', { name: '마이크 요청 취소' }));
    expect(tunerEngine.stop).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '튜닝 시작' }));
    fireEvent.click(screen.getByRole('button', { name: '기준음 듣기' }));
    expect(tunerEngine.playTone).toHaveBeenCalledWith(440, expect.any(Function));
    await act(async () => {
      resolve.forEach((approve) => approve());
    });
    expect(screen.queryByText('마이크 사용 중')).toBeNull();
    expect(screen.getByRole('button', { name: '기준음 끄기' })).toBeEnabled();
  });
  it('explains a blocked read and replaces the fallback after a successful selection', async () => {
    localStorage.setItem('fmr.tuner.a4', '415');
    vi.spyOn(localStorage, 'getItem').mockImplementationOnce(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const view = render(<TunerPage />);
    expect(screen.getByText(/저장한 기준음을 읽지 못해 440 Hz/)).toBeVisible();
    expect(screen.getByRole('radio', { name: '440' })).toHaveAttribute('aria-checked', 'true');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '튜닝 시작' })));
    expect(tunerEngine.setA4).toHaveBeenLastCalledWith(440);
    fireEvent.click(screen.getByRole('radio', { name: '442' }));
    expect(screen.queryByText(/저장한 기준음을 읽지/)).toBeNull();
    expect(tunerEngine.setA4).toHaveBeenLastCalledWith(442);
    fireEvent.click(screen.getByRole('button', { name: '기준음 듣기' }));
    expect(tunerEngine.playTone).toHaveBeenCalledWith(442, expect.any(Function));
    view.unmount();
    render(<TunerPage />);
    expect(screen.getByRole('radio', { name: '442' })).toHaveAttribute('aria-checked', 'true');
  });
  it('returns to the last saved reference when a temporary change could not be saved', async () => {
    localStorage.setItem('fmr.tuner.a4', '430');
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    const view = render(<TunerPage />);
    expect(screen.getByRole('radio', { name: '430' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('radio', { name: '443' }));
    expect(screen.getByText(/이번 사용 중/)).toBeVisible();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '튜닝 시작' })));
    expect(tunerEngine.setA4).toHaveBeenLastCalledWith(443);
    fireEvent.click(screen.getByRole('button', { name: '기준음 듣기' }));
    expect(tunerEngine.playTone).toHaveBeenCalledWith(443, expect.any(Function));
    view.unmount();
    render(<TunerPage />);
    expect(screen.getByRole('radio', { name: '430' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByText(/이번 사용 중/)).toBeNull();
  });
  it('uses the same A4 for detection and reference playback even when storage is denied', async () => {
    vi.stubGlobal('localStorage', {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('quota');
      },
    });
    render(<TunerPage />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '튜닝 시작' })));
    fireEvent.click(screen.getByRole('radio', { name: '442' }));
    expect(tunerEngine.setA4).toHaveBeenLastCalledWith(442);
    expect(screen.getByText(/이번 사용 중/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '기준음 듣기' }));
    expect(tunerEngine.playTone).toHaveBeenCalledWith(442, expect.any(Function));
  });
  it('uses displayed tenths at both positive and negative cent thresholds', async () => {
    const { container } = render(<TunerPage />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '튜닝 시작' })));
    fireEvent.change(screen.getByLabelText('목표음 (실제 울리는 음)'), {
      target: { value: '바이올린-A4' },
    });
    for (const value of [2.96, 3, 3.04, 3.06, 99.96, 100, 100.04]) {
      for (const sign of [1, -1]) {
        const offset = Math.round(value / 100) * sign;
        act(() =>
          tunerEngine.onReading?.({
            ...concertA,
            midi: 69 + offset,
            cents: sign * value - 100 * offset,
          }),
        );
        const text = container.querySelector('.tuner-reading strong');
        expect(text).toHaveTextContent(
          value < 3.05
            ? '음정이 맞아요'
            : value >= 99.95
              ? '줄과 옥타브'
              : sign > 0
                ? '조금 낮추세요'
                : '조금 높이세요',
        );
        expect(!!container.querySelector('.tuner-needle--in-tune')).toBe(value < 3.05);
      }
    }
  });

  it.each(['ios', 'android'])(
    'directs denied microphone requests to app permissions on %s',
    async (os) => {
      platform.native = true;
      platform.platform = os;
      tunerEngine.start.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
      render(<TunerPage />);
      fireEvent.click(screen.getByRole('button', { name: '튜닝 시작' }));
      const error = await screen.findByRole('alert');
      expect(error).toHaveTextContent(os === 'ios' ? '개인정보 보호 및 보안' : '앱 목록');
      expect(error).toHaveTextContent('마이크 없이');
      expect(error).not.toHaveTextContent('이 사이트');
    },
  );
  it('clears the reading and offers retry after track loss', async () => {
    render(<TunerPage />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '튜닝 시작' })));
    act(() => tunerEngine.onReading?.(concertA));
    expect(screen.getByRole('meter')).toBeVisible();
    act(() => tunerEngine.onLost?.('ended'));
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeEnabled();
    expect(screen.getByText('마이크 꺼짐')).toBeVisible();
  });
});
