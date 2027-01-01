import { connectionFailure } from '../lib/requestTransport';
import { editorAction, observeEditorJourney } from '../test/editorJourney';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type * as FeelMyRythmUi from '@feelmyrythm/ui';
import { assertPlayableTempoMap, expandTimeline, type TempoMap } from '@feelmyrythm/core';
import { createMemoryRouter, Link, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../lib/api';
import { LocalTempoMapConflict } from '../lib/tempoMapMerge';
import type { localDb } from '../lib/localDb';

const database = vi.hoisted(() => ({
  getTempoMapForRepertoire: vi.fn(),
  getTempoMap: vi.fn(),
  putTempoMap: vi.fn<typeof localDb.putTempoMap>(),
}));
const notify = vi.hoisted(() => vi.fn());
const authState = vi.hoisted(() => ({
  user: null as { id: string } | null,
  client: {
    get: vi.fn(),
    put: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock('../lib/auth', () => ({ useAuth: () => authState }));
vi.mock('../lib/localDb', () => ({ localDb: database }));
vi.mock('@feelmyrythm/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof FeelMyRythmUi>();
  return { ...actual, useToast: () => ({ notify }) };
});

import { EditorPage } from './EditorPage';

const storedMap: TempoMap = {
  id: 'map-1',
  repertoireItemId: 'local',
  revision: 3,
  totalMeasures: 16,
  sections: [
    {
      id: 'section-1',
      label: 'A',
      startMeasure: 1,
      endMeasure: 16,
      timeSignature: { num: 4, denom: 4 },
      bpm: 100,
      beatUnit: 'quarter',
      accentPattern: [2, 1, 1, 1],
      subdivision: 1,
    },
  ],
  jumps: [],
  countIn: { measures: 1, useSectionMeter: true },
};

function EditorRoute() {
  return (
    <>
      <Link to="/destination">다른 화면</Link>
      <Link to="/editor/map-2">다른 템포맵</Link>
      <EditorPage />
    </>
  );
}

function renderEditor(path = authState.user ? '/editor/map-1' : '/editor/map-1?source=local') {
  const router = createMemoryRouter(
    [
      { path: '/editor/:tempoMapId?', element: <EditorRoute /> },
      { path: '/destination', element: <h1>이동 완료</h1> },
      { path: '/', element: <h1>메트로놈</h1> },
    ],
    { initialEntries: [path] },
  );
  const phase = observeEditorJourney(router);
  const view = render(<RouterProvider router={router} />);
  phase('waiting for data');
  return { router, phase, ...view };
}

async function makeDirty() {
  const bpm = await screen.findByLabelText('BPM');
  fireEvent.change(bpm, { target: { value: '126' } });
  await screen.findByText('저장 안 됨', { exact: true });
}

function remoteMap(id: string, bpm = 100): TempoMap {
  return {
    ...storedMap,
    id,
    repertoireItemId: id,
    sections: storedMap.sections.map((section) => ({ ...section, bpm })),
  };
}

function serverResponse(map: TempoMap) {
  return {
    id: map.id,
    revision: map.revision,
    data: map,
  };
}

beforeEach(() => {
  window.sessionStorage.clear();
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('EditorPage tempo expressions and automatic breaths', () => {
  beforeEach(() => {
    database.getTempoMapForRepertoire.mockReset().mockResolvedValue(storedMap);
    database.getTempoMap.mockReset().mockResolvedValue(undefined);
    database.putTempoMap.mockReset().mockResolvedValue(undefined);
    authState.user = null;
    authState.client.get.mockReset();
    authState.client.put.mockReset();
    notify.mockReset();
  });

  afterEach(cleanup);

  it.each([
    ['classic', 86],
    ['full-range', 100],
  ] as const)('uses the same %s estimator and range as the home screen', async (mode, expected) => {
    localStorage.setItem('fmr.tapTempoMode', mode);
    renderEditor();
    const input = await screen.findByLabelText('BPM');
    const tap = screen.getByRole('button', { name: '탭 템포' });
    let now = 1000;
    const timing = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      for (const diff of [0, 500, 700]) {
        now += diff;
        fireEvent.click(tap);
      }
      expect(input).toHaveValue(expected);
      expect(screen.getByText('탭 측정 ' + expected + ' BPM')).toBeVisible();
      now += 4000;
      fireEvent.click(tap);
      now += 100;
      fireEvent.click(tap);
      expect(screen.getByText(/20–400 BPM 범위에서/)).toBeVisible();
      expect(input).toHaveValue(expected);
    } finally {
      timing.mockRestore();
    }
  });

  it.each([false, true])(
    'distinguishes a pristine local draft from a saved version and reopens the first save (signed in: %s)',
    async (signedIn) => {
      if (signedIn) authState.user = { id: 'person' };
      database.getTempoMapForRepertoire.mockResolvedValue(undefined);
      database.putTempoMap.mockImplementation(async (saved) => {
        database.getTempoMap.mockResolvedValue(saved);
      });
      const { router } = renderEditor('/editor');
      const bpm = await screen.findByLabelText('BPM');
      expect(screen.getByText('새 초안', { exact: true })).toBeVisible();
      expect(editorAction('메트로놈에서 열기')).toBeDisabled();
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      fireEvent.change(bpm, { target: { value: '126' } });
      expect(editorAction('메트로놈에서 열기')).toBeDisabled();
      fireEvent.click(editorAction('저장'));
      await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
      const saved = database.putTempoMap.mock.calls[0]![0];
      await waitFor(() => expect(router.state.location.pathname).toBe('/editor/' + saved.id));
      expect(router.state.location.search).toBe('?source=local');
      expect(router.state.historyAction).toBe('REPLACE');
      expect(await screen.findByLabelText('BPM')).toHaveValue(126);
      expect(screen.getByText('revision ' + saved.revision + ' 저장됨')).toBeVisible();
      expect(editorAction('저장')).toBeDisabled();
      fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '145' } });
      expect(editorAction('저장')).toBeEnabled();
      fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '126' } });
      expect(editorAction('저장')).toBeDisabled();
      expect(database.putTempoMap).toHaveBeenCalledOnce();
      fireEvent.click(editorAction('메트로놈에서 열기'));
      await waitFor(() => expect(router.state.location.search).toBe('?tempoMap=' + saved.id));
      expect(authState.client.put).not.toHaveBeenCalled();
    },
  );

  it('does not send a new draft to an uncreated playback link after discarding it', async () => {
    renderEditor('/editor');
    await makeDirty();
    expect(editorAction('메트로놈에서 열기')).toBeDisabled();
    fireEvent.click(screen.getByRole('link', { name: '다른 화면' }));
    fireEvent.click(await screen.findByRole('button', { name: '변경 버리고 이동' }));
    expect(await screen.findByText('이동 완료')).toBeVisible();
    expect(database.putTempoMap).not.toHaveBeenCalled();
  });

  it('shows invalid split input in the dialog and keeps the draft editable for a valid split', async () => {
    renderEditor();
    fireEvent.click(await screen.findByRole('button', { name: '구간 나누기' }));
    const dialog = within(screen.getByRole('dialog', { name: '구간 나누기' }));
    const input = dialog.getByRole('spinbutton');
    const split = dialog.getByRole('button', { name: '나누기' });
    for (const value of ['', '2.5', '1', '17']) {
      fireEvent.change(input, { target: { value } });
      expect(input).toHaveValue(value ? Number(value) : null);
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAccessibleDescription(/2.*16.*정수/);
      expect(split).toBeDisabled();
    }
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.click(split);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByLabelText('시작 마디')).toHaveValue(7);
    expect(screen.getByRole('button', { name: 'A · 1–6마디' })).toBeEnabled();
    expect(database.putTempoMap).not.toHaveBeenCalled();
  });

  it('previews the meter, tempo and accent replacement, permits cancellation and immediate merge undo', async () => {
    const first = storedMap.sections[0]!;
    database.getTempoMapForRepertoire.mockResolvedValue({
      ...storedMap,
      sections: [
        { ...first, endMeasure: 8 },
        {
          ...first,
          id: 'B',
          label: 'B',
          startMeasure: 9,
          bpm: 144,
          timeSignature: { num: 3, denom: 4 },
          accentPattern: [2, 0, 1],
          tempoChange: { type: 'rit', targetBpm: 90 },
          fermata: { extraBeats: 1, beat: 2 },
        },
      ],
    });
    renderEditor();
    fireEvent.click(await screen.findByRole('button', { name: 'B · 9–16마디' }));
    const merge = screen.getByRole('button', { name: '이전과 합치기' });
    fireEvent.click(merge);
    const confirm = screen.getByRole('dialog', { name: '이전 구간 설정으로 합칠까요?' });
    expect(confirm).toHaveTextContent('3/4');
    expect(confirm).toHaveTextContent('4/4');
    expect(confirm).toHaveTextContent('144 → 90');
    expect(confirm).toHaveTextContent('강·쉼·보통');
    fireEvent.click(within(confirm).getByText('취소'));
    expect(screen.getByLabelText('BPM')).toHaveValue(144);
    fireEvent.click(merge);
    fireEvent.click(screen.getByRole('button', { name: '이전 설정으로 합치기' }));
    expect(screen.getByLabelText('BPM')).toHaveValue(100);
    expect(screen.getByLabelText('추가로 늘일 박 수')).toHaveValue(1);
    fireEvent.click(screen.getByRole('button', { name: '합치기 취소' }));
    expect(screen.getByLabelText('BPM')).toHaveValue(144);
    expect(screen.getByLabelText('박자 분자')).toHaveValue(3);
    expect(editorAction('저장')).toBeDisabled();
  });

  it('does not offer a new ending if the existing ending fills every bar', async () => {
    database.getTempoMapForRepertoire.mockResolvedValue({
      ...storedMap,
      jumps: [
        {
          type: 'repeat',
          startMeasure: 1,
          endMeasure: 8,
          times: 3,
          endings: [{ measures: [1, 8], forPass: [1] }],
        },
      ],
    });
    renderEditor();
    expect(await screen.findByRole('button', { name: '볼타 엔딩 추가' })).toBeDisabled();
    expect(screen.getByText(/빈 마디가 없습니다/)).toBeVisible();
  });

  it('blocks invalid exports and keeps the current map when the JSON is malformed, oversized or unplayable', async () => {
    const { container } = renderEditor();
    const bpm = await screen.findByLabelText('BPM');
    const download = editorAction('내보내기');
    fireEvent.change(bpm, { target: { value: '410' } });
    expect(download).toBeDisabled();
    expect(download).toHaveAccessibleDescription(/오류를 고쳐야/);
    fireEvent.change(bpm, { target: { value: '100' } });
    expect(download).toBeEnabled();
    const oversized = { size: 8 * 1024 * 1024 + 1, text: vi.fn() };
    const unplayable = {
      ...storedMap,
      totalMeasures: 20_000,
      sections: [{ ...storedMap.sections[0]!, endMeasure: 20_000, subdivision: 4 }],
    };
    const input = container.querySelector('input[type="file"]')!;
    for (const [file, reason] of [
      [oversized, '8MB 이하'],
      [{ size: 12, text: async () => 'invalid json' }, '올바른 템포맵 JSON이 아닙니다.'],
      [
        { size: 1000, text: async () => JSON.stringify(unplayable) },
        '클릭이 250,000회를 넘습니다.',
      ],
    ] as const) {
      notify.mockClear();
      await act(async () => fireEvent.change(input, { target: { files: [file] } }));
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          title: '템포맵 파일을 가져오지 못했습니다.',
          description: expect.stringContaining(reason),
          tone: 'danger',
        }),
      );
      expect(bpm).toHaveValue(100);
      expect(screen.getByLabelText('총 마디 수')).toHaveValue(16);
      expect(editorAction('저장')).toBeDisabled();
    }
    expect(oversized.text).not.toHaveBeenCalled();
    expect(database.putTempoMap).not.toHaveBeenCalled();
  });

  it('locks edits during import and asks before replacing unsaved changes without copying another local identity', async () => {
    const { container } = renderEditor();
    await makeDirty();
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    let finish!: (text: string) => void;
    const content = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const file = { size: 10, text: () => content };
    const next = JSON.stringify({
      ...storedMap,
      id: 'foreign',
      name: 'other',
      sourceId: 'source',
      revision: 7,
      sections: [{ ...storedMap.sections[0]!, bpm: 154 }],
    });
    fireEvent.change(input, { target: { files: [file] } });
    expect(screen.getByLabelText('BPM')).toBeDisabled();
    expect(editorAction('가져오기')).toBeDisabled();
    await act(async () => finish(next));
    const prompt = await screen.findByRole('dialog', { name: '파일로 초안을 바꿀까요?' });
    fireEvent.click(within(prompt).getByText('취소'));
    expect(screen.getByLabelText('BPM')).toHaveValue(126);
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('button', { name: '초안 바꾸기' }));
    expect(screen.getByLabelText('BPM')).toHaveValue(154);
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
    const [saved, , expected] = database.putTempoMap.mock.calls[0]!;
    expect(saved).toMatchObject({ id: storedMap.id, revision: 4 });
    expect(saved).not.toHaveProperty('name');
    expect(saved).not.toHaveProperty('sourceId');
    expect(expected).toBe(storedMap.revision);
  });

  it('ignores a late import after opening a different map, even when reading it failed', async () => {
    const { router, container } = renderEditor();
    await screen.findByLabelText('BPM');
    let fail!: (error: Error) => void;
    const slow = new Promise<string>((_, reject) => {
      fail = reject;
    });
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [{ size: 3, text: () => slow }] },
    });
    database.getTempoMapForRepertoire.mockResolvedValue({
      ...storedMap,
      id: 'other',
      sections: [{ ...storedMap.sections[0]!, bpm: 162 }],
    });
    await act(async () => router.navigate('/editor/other?source=local'));
    expect(await screen.findByLabelText('BPM')).toHaveValue(162);
    await act(async () => fail(new Error('detached file')));
    expect(notify).not.toHaveBeenCalled();
    expect(editorAction('가져오기')).toBeEnabled();
    expect(editorAction('저장')).toBeDisabled();
  });

  it.each([8, 9])(
    'reopens, changes and saves the last accent of a %i/4 thirty-second-note JSON map',
    async (num) => {
      const beats = num * 8;
      const pattern = Array.from({ length: beats }, (_, i) => (i === 0 ? 2 : 1));
      const file = JSON.stringify({
        ...storedMap,
        sections: [
          {
            ...storedMap.sections[0]!,
            timeSignature: { num, denom: 4 },
            beatUnit: 'thirtySecond',
            accentPattern: pattern,
          },
        ],
      });
      const { container } = renderEditor();
      await screen.findByLabelText('BPM');
      fireEvent.change(container.querySelector('input[type="file"]')!, {
        target: { files: [{ size: file.length, text: async () => file }] },
      });
      fireEvent.click(await screen.findByText(num === 8 ? '49–64박' : '65–72박'));
      const last = await screen.findByLabelText(beats + '박');
      expect(last).toHaveValue('1');
      fireEvent.change(last, { target: { value: '0' } });
      fireEvent.click(editorAction('저장'));
      await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
      const saved = database.putTempoMap.mock.calls[0]![0];
      const restored: unknown = JSON.parse(JSON.stringify(saved));
      assertPlayableTempoMap(restored);
      const first = expandTimeline(restored).entries[0]!;
      expect(first.beats).toHaveLength(beats);
      expect(first.beats.at(-1)).toMatchObject({ beatIndex: beats - 1, accent: 0 });
    },
  );

  it('supports every primary beat in a 9/4 measure divided into 32nd notes', async () => {
    const { phase } = renderEditor();
    await screen.findByLabelText('BPM');
    phase('switching to a 72-beat measure');
    fireEvent.change(screen.getByLabelText('박자 분자'), { target: { value: '9' } });
    fireEvent.change(screen.getByLabelText('박 단위'), { target: { value: 'thirtySecond' } });
    const legend = screen.getByText('박별 강세 패턴', { selector: 'legend' });
    const accents = legend.closest('fieldset')!;
    expect(accents).toHaveRole('group');
    expect(accents).toHaveAccessibleName('박별 강세 패턴');
    phase('expanding the final group');
    fireEvent.click(within(accents).getByText('65–72박'));
    fireEvent.change(await within(accents).findByLabelText('72박'), { target: { value: '0' } });
    phase('saving the 72nd accent');
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
    const pattern = database.putTempoMap.mock.calls[0]?.[0].sections[0]?.accentPattern;
    expect(pattern).toHaveLength(72);
    expect(pattern?.[0]).toBe(2);
    expect(pattern?.[71]).toBe(0);
    await screen.findByText('저장됨', { exact: true });
    phase('checking the 72nd fermata option');
    const expression = addMeasureExpression(3);
    fireEvent.click(within(expression).getByRole('checkbox', { name: /페르마타/ }));
    const field = within(expression).getByLabelText('늘일 박');
    fireEvent.change(field, { target: { value: '72' } });
    expect(field).toHaveValue('72');
  });
  it('rounds total playback seconds before splitting a 59.56 second duration into minutes', async () => {
    database.getTempoMapForRepertoire.mockResolvedValueOnce({
      ...storedMap,
      totalMeasures: 34,
      sections: [{ ...storedMap.sections[0], endMeasure: 34, bpm: 137 }],
    });
    renderEditor();
    expect(await screen.findByText('1분 0초')).toBeVisible();
    expect(screen.queryByText('0분 60초')).toBeNull();
  });

  it.each([
    [59.49, '0분 59초'],
    [59.5, '1분 0초'],
    [59.99, '1분 0초'],
    [60, '1분 0초'],
    [119.9, '2분 0초'],
  ] as const)(
    'rounds a final breath to %s seconds without a 60-second field',
    async (seconds, label) => {
      database.getTempoMapForRepertoire.mockResolvedValueOnce({
        ...storedMap,
        totalMeasures: 1,
        sections: [
          {
            ...storedMap.sections[0]!,
            endMeasure: 1,
            bpm: 120,
            breath: { durationSec: seconds - 2, countIn: false },
          },
        ],
      });
      renderEditor();
      expect(await screen.findByText(label)).toBeVisible();
      expect(screen.queryByText(/분 60초/)).toBeNull();
    },
  );

  it('moves shared boundaries without dropping adjacent bars and exposes both section labels', async () => {
    database.getTempoMapForRepertoire.mockResolvedValueOnce({
      ...storedMap,
      sections: [
        { ...storedMap.sections[0]!, label: ' ', endMeasure: 8 },
        { ...storedMap.sections[0]!, id: 'second', startMeasure: 9 },
      ],
    });
    renderEditor();
    const first = await screen.findByRole('button', { name: '구간 1 · 1–8마디' });
    expect(first).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(screen.getByLabelText('끝 마디'), { target: { value: '7' } });
    fireEvent.blur(screen.getByLabelText('끝 마디'));
    fireEvent.click(screen.getByRole('button', { name: 'A · 8–16마디' }));
    fireEvent.change(screen.getByLabelText('시작 마디'), { target: { value: '5' } });
    fireEvent.keyDown(screen.getByLabelText('시작 마디'), { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: '표' }));
    expect(screen.queryByRole('button', { name: '확대' })).toBeNull();
    expect(screen.getByRole('button', { name: '구간 1 · 1–4마디' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByRole('button', { name: 'A · 5–16마디' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.change(screen.getByLabelText('시작 마디'), { target: { value: '1' } });
    fireEvent.blur(screen.getByLabelText('시작 마디'));
    expect(screen.getByLabelText('시작 마디')).toHaveValue(5);
  });
  it('keeps ending selections through a transient blank repeat count and flags excessive passes', async () => {
    renderEditor();
    fireEvent.click(await screen.findByRole('button', { name: '도돌이·볼타 추가' }));
    const add = screen.getByRole('button', { name: '볼타 엔딩 추가' });
    fireEvent.click(add);
    fireEvent.click(add);
    const endings = screen.getAllByLabelText('엔딩 시작 마디');
    expect(endings[0]).toHaveValue(15);
    expect(endings[1]).toHaveValue(16);
    const times = screen.getByLabelText('총 연주 횟수');
    fireEvent.change(times, { target: { value: '' } });
    fireEvent.change(times, { target: { value: '2' } });
    expect(screen.getAllByLabelText('2번째 패스')[1]).toBeChecked();
    fireEvent.change(times, { target: { value: '9' } });
    expect(times).toHaveAttribute('aria-invalid', 'true');
  });
  it.each([2, 3])(
    'suggests ascending endings for an eight-bar repeat played %i times and keeps every pass',
    async (times) => {
      database.getTempoMapForRepertoire.mockResolvedValueOnce({
        ...storedMap,
        totalMeasures: 8,
        sections: [{ ...storedMap.sections[0]!, endMeasure: 8 }],
      });
      renderEditor();
      fireEvent.click(await screen.findByRole('button', { name: '도돌이·볼타 추가' }));
      const input = screen.getByLabelText('총 연주 횟수');
      fireEvent.change(input, { target: { value: String(times) } });
      const add = screen.getByRole('button', { name: '볼타 엔딩 추가' });
      for (let index = 0; index < times; index++) fireEvent.click(add);
      expect(
        screen.getAllByLabelText('엔딩 시작 마디').map((node) => (node as HTMLInputElement).value),
      ).toEqual(times === 2 ? ['7', '8'] : ['6', '7', '8']);
      fireEvent.change(input, { target: { value: '' } });
      expect(input).toHaveValue(null);
      fireEvent.change(input, { target: { value: times === 2 ? '3' : '2' } });
      for (let i = 1; i <= times; i++) {
        const group = screen.getByRole('group', { name: i + '번 엔딩 패스' });
        expect(within(group).getByLabelText(i + '번째 패스')).toBeChecked();
      }
      if (times === 3) {
        fireEvent.click(editorAction('저장'));
        expect(database.putTempoMap).not.toHaveBeenCalled();
        expect(notify).toHaveBeenCalledWith(
          expect.objectContaining({ title: '템포맵 오류를 먼저 고쳐 주세요.' }),
        );
      }
      fireEvent.change(input, { target: { value: String(times) } });
      fireEvent.click(editorAction('저장'));
      await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
      const saved = database.putTempoMap.mock.calls[0]![0];
      expect(expandTimeline(saved).entries.map((entry) => entry.measureNumber)).toEqual(
        times === 2
          ? [1, 2, 3, 4, 5, 6, 7, 1, 2, 3, 4, 5, 6, 8]
          : [1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 7, 1, 2, 3, 4, 5, 8],
      );
    },
  );

  it('visits a repeated bar, separates nested repeat lanes and jumps from a translated error to its field', async () => {
    database.getTempoMapForRepertoire.mockResolvedValueOnce({
      ...storedMap,
      jumps: [
        { type: 'repeat', startMeasure: 1, endMeasure: 8, times: 2 },
        { type: 'repeat', startMeasure: 2, endMeasure: 6, times: 2 },
      ],
    });
    renderEditor();
    const inner = await screen.findByLabelText('2–6마디 2회 반복');
    expect(inner.style.top).not.toBe(screen.getByLabelText('1–8마디 2회 반복').style.top);
    fireEvent.click(screen.getByText('연주 순서와 회차 확인'));
    await screen.findByText(/6마디에서 이동 → 2마디 · 2회차/);
    const bpm = screen.getByLabelText('BPM');
    fireEvent.change(bpm, { target: { value: '401' } });
    fireEvent.click(screen.getByRole('button', { name: /A · 1–16마디 · BPM/ }));
    await waitFor(() => expect(bpm).toHaveFocus());
  });

  function addMeasureExpression(measure: number) {
    const panel = screen
      .getByText('마디별 연주 표현', { selector: 'h2' })
      .closest<HTMLElement>('[aria-label="마디별 연주 표현"]')!;
    expect(panel).toHaveRole('region');
    expect(panel).toHaveAccessibleName('마디별 연주 표현');
    fireEvent.change(within(panel).getByLabelText('표현을 추가할 마디'), {
      target: { value: String(measure) },
    });
    fireEvent.click(within(panel).getByRole('button', { name: '마디 표현 추가' }));
    return within(panel).getByRole('group', { name: `${measure}마디 연주 표현` });
  }

  it('reports a failed recent selection across the first save route change without losing the revision', async () => {
    database.getTempoMapForRepertoire.mockResolvedValue(undefined);
    database.putTempoMap.mockImplementation(async (saved) => {
      database.getTempoMap.mockResolvedValue(saved);
    });
    const original = localStorage.setItem.bind(localStorage);
    const storage = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === 'fmr.activeTempoMap') throw new DOMException('denied', 'SecurityError');
      original(key, value);
    });
    const { router } = renderEditor('/editor');
    fireEvent.change(await screen.findByLabelText('BPM'), { target: { value: '113' } });
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(router.state.location.search).toBe('?source=local'));
    expect(await screen.findByLabelText('BPM')).toHaveValue(113);
    expect(await screen.findByText('저장됨', { exact: true })).toBeVisible();
    expect(database.putTempoMap).toHaveBeenCalledOnce();
    const saved = database.putTempoMap.mock.calls[0]![0];
    expect(router.state.location.pathname).toBe('/editor/' + saved.id);
    expect(notify).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: expect.stringContaining('맵은 저장했지만 최근 사용 기록'),
        tone: 'info',
      }),
    );
    storage.mockRestore();
    fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '114' } });
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(localStorage.getItem('fmr.activeTempoMap')).toBe(saved.id));
    expect(database.putTempoMap.mock.calls[1]?.[0].revision).toBe(saved.revision + 1);
    expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ tone: 'success' }));
  });

  it('preserves the committed map revision when only the recent selection fails', async () => {
    const { unmount } = renderEditor('/editor/map-1?source=local');
    const bpm = await screen.findByLabelText('BPM');
    fireEvent.change(bpm, { target: { value: '109' } });
    const realSet = localStorage.setItem.bind(localStorage);
    const storage = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === 'fmr.activeTempoMap') throw new DOMException('no space', 'QuotaExceededError');
      realSet(key, value);
    });
    fireEvent.click(editorAction('저장'));
    expect(await screen.findByText(/맵은 저장했지만 최근 사용 기록/)).toBeVisible();
    expect(database.putTempoMap).toHaveBeenCalledOnce();
    const saved = database.putTempoMap.mock.calls[0]![0] as TempoMap;
    expect(saved.sections[0]?.bpm).toBe(109);
    unmount();
    database.getTempoMapForRepertoire.mockResolvedValue(saved);
    renderEditor('/editor/map-1?source=local');
    expect(await screen.findByLabelText('BPM')).toHaveValue(109);
    fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '110' } });
    fireEvent.click(editorAction('저장'));
    expect(await screen.findByText(/맵은 저장했지만 최근 사용 기록/)).toBeVisible();
    storage.mockRestore();
    fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '111' } });
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(localStorage.getItem('fmr.activeTempoMap')).toBe(saved.id));
    expect(screen.queryByText(/맵은 저장했지만 최근 사용 기록/)).toBeNull();
  });

  it('edits arbitrary measures and a specific fermata beat without splitting the section, then reloads exact settings', async () => {
    const { unmount } = renderEditor('/editor/map-1?source=local');
    await screen.findByLabelText('BPM');
    const rit = addMeasureExpression(3);
    fireEvent.change(within(rit).getByLabelText('템포 변화'), { target: { value: 'rit' } });
    fireEvent.change(within(rit).getByLabelText('도착 BPM'), { target: { value: '80' } });
    fireEvent.change(within(rit).getByLabelText('변화 끝 마디'), { target: { value: '4' } });
    const aTempo = addMeasureExpression(5);
    fireEvent.change(within(aTempo).getByLabelText('템포 변화'), { target: { value: 'aTempo' } });
    expect(within(aTempo).getByLabelText('복귀 BPM')).toHaveValue(100);
    expect(within(aTempo).queryByLabelText('변화 끝 마디')).not.toBeInTheDocument();
    const fermata = addMeasureExpression(7);
    fireEvent.click(within(fermata).getByRole('checkbox', { name: /페르마타/ }));
    fireEvent.change(within(fermata).getByLabelText('늘일 박'), { target: { value: '2' } });
    fireEvent.change(within(fermata).getByLabelText('추가로 늘일 박 수'), {
      target: { value: '1.5' },
    });
    const breath = addMeasureExpression(8);
    fireEvent.click(within(breath).getByRole('checkbox', { name: /쉼표 · 숨 고르기/ }));
    fireEvent.change(within(breath).getByLabelText('쉬는 시간 (초)'), { target: { value: '2.5' } });
    fireEvent.click(within(breath).getByRole('checkbox', { name: /재개 전 예비박/ }));
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
    const saved = database.putTempoMap.mock.calls[0]![0] as TempoMap;
    expect(saved.sections).toEqual(storedMap.sections);
    expect(saved.measureExpressions).toEqual([
      { measure: 3, tempoChange: { type: 'rit', targetBpm: 80, endMeasure: 4 } },
      { measure: 5, tempoChange: { type: 'aTempo', targetBpm: 100 } },
      { measure: 7, fermata: { extraBeats: 1.5, beat: 2 } },
      { measure: 8, breath: { durationSec: 2.5, countIn: false } },
    ]);
    unmount();
    database.getTempoMapForRepertoire.mockResolvedValue(saved);
    renderEditor('/editor/map-1?source=local');
    const reopened = await screen.findByRole('group', { name: '8마디 연주 표현' });
    expect(within(reopened).getByLabelText('쉬는 시간 (초)')).toHaveValue(2.5);
    expect(within(reopened).getByRole('checkbox', { name: /재개 전 예비박/ })).not.toBeChecked();
    expect(
      within(screen.getByRole('group', { name: '7마디 연주 표현' })).getByLabelText('늘일 박'),
    ).toHaveValue('2');
  });

  it('keeps absolute measure expressions through section split, move and merge, and exposes rows beyond a shortened score', async () => {
    database.getTempoMapForRepertoire.mockResolvedValue({
      ...storedMap,
      measureExpressions: [{ measure: 7, fermata: { extraBeats: 1, beat: 2 } }],
    });
    renderEditor();
    await screen.findByLabelText('BPM');
    fireEvent.click(screen.getByRole('button', { name: '구간 나누기' }));
    const dialog = screen.getByRole('dialog', { name: '구간 나누기' });
    fireEvent.change(within(dialog).getByRole('spinbutton'), { target: { value: '8' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '나누기' }));
    fireEvent.click(screen.getByRole('button', { name: '구간 위로 이동' }));
    fireEvent.click(screen.getByRole('button', { name: '표' }));
    fireEvent.click(screen.getByRole('button', { name: /^A · [0-9]+–[0-9]+마디$/ }));
    fireEvent.click(screen.getByRole('button', { name: '이전과 합치기' }));
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
    const saved = database.putTempoMap.mock.calls[0]![0] as TempoMap;
    expect(saved.sections).toHaveLength(1);
    expect(saved.measureExpressions).toEqual([{ measure: 7, fermata: { extraBeats: 1, beat: 2 } }]);
    const length = screen.getByLabelText('총 마디 수');
    fireEvent.change(length, { target: { value: '6' } });
    fireEvent.blur(length);
    let confirmation = await screen.findByRole('dialog', { name: '마디 수를 줄일까요?' });
    expect(confirmation).toHaveTextContent('7마디 표현');
    fireEvent.click(within(confirmation).getByRole('button', { name: '취소' }));
    expect(length).toHaveValue(16);
    fireEvent.change(length, { target: { value: '6' } });
    fireEvent.blur(length);
    confirmation = await screen.findByRole('dialog', { name: '마디 수를 줄일까요?' });
    fireEvent.click(within(confirmation).getByRole('button', { name: '마디 줄이기' }));
    const outside = screen.getByRole('group', { name: '7마디 연주 표현' });
    expect(within(outside).getByLabelText('표현 마디')).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(editorAction('저장'));
    expect(database.putTempoMap).toHaveBeenCalledOnce();
    fireEvent.change(within(outside).getByLabelText('표현 마디'), { target: { value: '6' } });
    expect(screen.getByText('유효함', { exact: true })).toBeVisible();
  });

  it('restores the actual earlier ramp when a measure span overrides a later section ramp', async () => {
    const opening = storedMap.sections[0]!;
    database.getTempoMapForRepertoire.mockResolvedValue({
      ...storedMap,
      sections: [
        { ...opening, endMeasure: 3 },
        {
          ...opening,
          id: 'section-2',
          label: 'B',
          startMeasure: 4,
          bpm: 140,
          tempoChange: { type: 'rit', targetBpm: 120 },
        },
      ],
      measureExpressions: [
        { measure: 2, tempoChange: { type: 'rit', targetBpm: 80, endMeasure: 5 } },
      ],
    });
    renderEditor();
    await screen.findByLabelText('BPM');
    const row = addMeasureExpression(6);
    fireEvent.change(within(row).getByLabelText('템포 변화'), { target: { value: 'aTempo' } });
    expect(within(row).getByLabelText('복귀 BPM')).toHaveValue(100);
  });

  it('seeds section-end defaults, preserves an explicit empty override and restores inheritance when the row is deleted', async () => {
    const section = {
      ...storedMap.sections[0]!,
      fermata: { extraBeats: 1.5 },
      breath: { durationSec: 3, countIn: false },
    };
    database.getTempoMapForRepertoire.mockResolvedValue({ ...storedMap, sections: [section] });
    renderEditor();
    await screen.findByLabelText('BPM');
    const row = addMeasureExpression(16);
    expect(within(row).getByLabelText('추가로 늘일 박 수')).toHaveValue(1.5);
    expect(within(row).getByLabelText('쉬는 시간 (초)')).toHaveValue(3);
    expect(within(row).getByRole('checkbox', { name: /재개 전 예비박/ })).not.toBeChecked();
    fireEvent.click(within(row).getByRole('checkbox', { name: /페르마타/ }));
    fireEvent.click(within(row).getByRole('checkbox', { name: /쉼표 · 숨 고르기/ }));
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
    const saved = database.putTempoMap.mock.calls[0]![0] as TempoMap;
    expect(saved.measureExpressions).toEqual([{ measure: 16 }]);
    expect(saved.sections).toEqual([section]);
    fireEvent.click(within(row).getByRole('button', { name: '16마디 표현 삭제' }));
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledTimes(2));
    expect((database.putTempoMap.mock.calls[1]![0] as TempoMap).measureExpressions).toEqual([]);
  });

  it('offers only the nominal primary beats actually played in a pickup measure', async () => {
    database.getTempoMapForRepertoire.mockResolvedValue({ ...storedMap, anacrusis: { beats: 2 } });
    renderEditor();
    await screen.findByLabelText('BPM');
    const row = addMeasureExpression(1);
    fireEvent.click(within(row).getByRole('checkbox', { name: /페르마타/ }));
    const beat = within(row).getByLabelText('늘일 박');
    expect(within(beat).queryByRole('option', { name: '1박' })).not.toBeInTheDocument();
    expect(within(beat).queryByRole('option', { name: '2박' })).not.toBeInTheDocument();
    expect(within(beat).getByRole('option', { name: '3박' })).toBeInTheDocument();
    fireEvent.change(beat, { target: { value: '3' } });
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
    expect((database.putTempoMap.mock.calls[0]![0] as TempoMap).measureExpressions).toEqual([
      { measure: 1, fermata: { extraBeats: 1, beat: 3 } },
    ]);
  });

  it('persists measure-level breaths through the remote revision response and user cache', async () => {
    authState.user = { id: 'user-1' };
    authState.client.get.mockImplementation((path: string) =>
      Promise.resolve(
        path.endsWith('/access') ? { role: 'leader' } : serverResponse(remoteMap('map-1')),
      ),
    );
    authState.client.put.mockImplementation((_path: string, body: { data: TempoMap }) =>
      Promise.resolve(serverResponse({ ...body.data, revision: 4 })),
    );
    renderEditor();
    await screen.findByLabelText('BPM');
    const row = addMeasureExpression(8);
    fireEvent.click(within(row).getByRole('checkbox', { name: /쉼표 · 숨 고르기/ }));
    fireEvent.click(within(row).getByRole('checkbox', { name: /재개 전 예비박/ }));
    fireEvent.click(editorAction('저장'));
    const expressions = [{ measure: 8, breath: { durationSec: 2, countIn: false } }];
    await waitFor(() =>
      expect(authState.client.put).toHaveBeenCalledWith('/repertoire/map-1/tempomap', {
        expectedRevision: 3,
        data: expect.objectContaining({
          measureExpressions: expressions,
          sections: storedMap.sections,
        }),
      }),
    );
    await waitFor(() =>
      expect(database.putTempoMap).toHaveBeenLastCalledWith(
        expect.objectContaining({ revision: 4, measureExpressions: expressions }),
        { userId: 'user-1' },
      ),
    );
  });

  it('saves fractional fermatas and silent automatic breaths, reopens them and opens the exact map for playback', async () => {
    const { router, unmount } = renderEditor('/editor/map-1?source=local');
    await screen.findByLabelText('BPM');
    fireEvent.click(screen.getByRole('checkbox', { name: /페르마타/ }));
    fireEvent.change(screen.getByLabelText('추가로 늘일 박 수'), { target: { value: '0.5' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /쉼표 · 숨 고르기/ }));
    fireEvent.change(screen.getByLabelText('쉬는 시간 (초)'), { target: { value: '2.5' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /재개 전 예비박/ }));
    fireEvent.click(editorAction('저장'));

    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
    const saved = database.putTempoMap.mock.calls[0]![0] as TempoMap;
    expect(saved).toMatchObject({
      id: 'map-1',
      revision: 4,
      sections: [
        {
          fermata: { extraBeats: 0.5 },
          breath: { durationSec: 2.5, countIn: false },
        },
      ],
    });
    await screen.findByText('저장됨', { exact: true });
    fireEvent.click(editorAction('메트로놈에서 열기'));
    await screen.findByRole('heading', { name: '메트로놈' });
    expect(router.state.location.search).toBe('?tempoMap=map-1');

    unmount();
    database.getTempoMapForRepertoire.mockResolvedValue(saved);
    renderEditor('/editor/map-1?source=local');
    expect(await screen.findByLabelText('추가로 늘일 박 수')).toHaveValue(0.5);
    expect(screen.getByLabelText('쉬는 시간 (초)')).toHaveValue(2.5);
    expect(screen.getByRole('checkbox', { name: /재개 전 예비박/ })).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: /페르마타/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /쉼표 · 숨 고르기/ }));
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledTimes(2));
    const cleared = database.putTempoMap.mock.calls[1]![0] as TempoMap;
    expect(cleared.sections[0]).not.toHaveProperty('fermata');
    expect(cleared.sections[0]).not.toHaveProperty('breath');
  });

  it.each([
    { label: '추가로 늘일 박 수', toggle: /페르마타/, invalid: '0', valid: '0.5' },
    { label: '추가로 늘일 박 수', toggle: /페르마타/, invalid: '17', valid: '16' },
    { label: '쉬는 시간 (초)', toggle: /쉼표 · 숨 고르기/, invalid: '-1', valid: '0.5' },
    { label: '쉬는 시간 (초)', toggle: /쉼표 · 숨 고르기/, invalid: '301', valid: '300' },
  ])('rejects $label=$invalid and accepts $valid', async ({ label, toggle, invalid, valid }) => {
    const { phase } = renderEditor();
    await screen.findByLabelText('BPM');
    phase('checking invalid expression');
    fireEvent.click(screen.getByRole('checkbox', { name: toggle }));
    const input = screen.getByLabelText(label);
    fireEvent.change(input, { target: { value: invalid } });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(editorAction('저장'));
    expect(database.putTempoMap).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: '템포맵 오류를 먼저 고쳐 주세요.' }),
    );
    phase('applying valid duration');
    fireEvent.change(input, { target: { value: valid } });
    expect(input).toHaveAttribute('aria-invalid', 'false');
    phase('saving valid duration');
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
  });

  it('keeps section-end instructions at the original end through split and merge', async () => {
    const { phase } = renderEditor();
    await screen.findByLabelText('BPM');
    fireEvent.click(screen.getByRole('checkbox', { name: /페르마타/ }));
    fireEvent.change(screen.getByLabelText('추가로 늘일 박 수'), { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /쉼표 · 숨 고르기/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /재개 전 예비박/ }));
    phase('splitting at measure 9');
    fireEvent.click(screen.getByRole('button', { name: '구간 나누기' }));
    const dialog = screen.getByRole('dialog', { name: '구간 나누기' });
    fireEvent.change(within(dialog).getByRole('spinbutton'), { target: { value: '9' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '나누기' }));
    expect(screen.getByLabelText('추가로 늘일 박 수')).toHaveValue(1.5);
    expect(screen.getByRole('checkbox', { name: /재개 전 예비박/ })).not.toBeChecked();
    phase('saving section change');
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
    const split = database.putTempoMap.mock.calls[0]![0] as TempoMap;
    expect(split.sections[0]).toMatchObject({ startMeasure: 1, endMeasure: 8 });
    expect(split.sections[0]).not.toHaveProperty('fermata');
    expect(split.sections[0]).not.toHaveProperty('breath');
    expect(split.sections[1]).toMatchObject({
      startMeasure: 9,
      endMeasure: 16,
      fermata: { extraBeats: 1.5 },
      breath: { durationSec: 2, countIn: false },
    });

    fireEvent.click(screen.getByRole('button', { name: '이전과 합치기' }));
    expect(screen.getByLabelText('추가로 늘일 박 수')).toHaveValue(1.5);
    expect(screen.getByRole('checkbox', { name: /재개 전 예비박/ })).not.toBeChecked();
    phase('saving section change');
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledTimes(2));
    const merged = database.putTempoMap.mock.calls[1]![0] as TempoMap;
    expect(merged.sections).toHaveLength(1);
    expect(merged.sections[0]).toMatchObject({
      startMeasure: 1,
      endMeasure: 16,
      fermata: { extraBeats: 1.5 },
      breath: { durationSec: 2, countIn: false },
    });
  });

  it('sends expressions to the remote revision endpoint and keeps count-in false in the saved cache', async () => {
    authState.user = { id: 'user-1' };
    authState.client.get.mockImplementation((path: string) =>
      Promise.resolve(
        path.endsWith('/access') ? { role: 'leader' } : serverResponse(remoteMap('map-1')),
      ),
    );
    authState.client.put.mockImplementation((_path: string, body: { data: TempoMap }) =>
      Promise.resolve(serverResponse({ ...body.data, revision: 4 })),
    );
    renderEditor();
    await screen.findByLabelText('BPM');
    fireEvent.change(screen.getByLabelText('템포 변화'), { target: { value: 'aTempo' } });
    fireEvent.change(screen.getByLabelText('복귀 BPM'), { target: { value: '108' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /페르마타/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /쉼표 · 숨 고르기/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /재개 전 예비박/ }));
    fireEvent.click(editorAction('저장'));
    const section = {
      bpm: 108,
      tempoChange: { type: 'aTempo', targetBpm: 108 },
      fermata: { extraBeats: 1 },
      breath: { durationSec: 2, countIn: false },
    };
    await waitFor(() =>
      expect(authState.client.put).toHaveBeenCalledWith('/repertoire/map-1/tempomap', {
        expectedRevision: 3,
        data: expect.objectContaining({
          sections: [expect.objectContaining(section)],
        }),
      }),
    );
    await waitFor(() =>
      expect(database.putTempoMap).toHaveBeenLastCalledWith(
        expect.objectContaining({ revision: 4, sections: [expect.objectContaining(section)] }),
        { userId: 'user-1' },
      ),
    );
    expect(screen.getByRole('checkbox', { name: /재개 전 예비박/ })).not.toBeChecked();
  });

  it('prevents merging across a fermata or breath at the preceding boundary', async () => {
    const opening = storedMap.sections[0]!;
    database.getTempoMapForRepertoire.mockResolvedValue({
      ...storedMap,
      sections: [
        { ...opening, endMeasure: 8, breath: { durationSec: 2, countIn: true } },
        { ...opening, id: 'section-2', label: 'B', startMeasure: 9 },
      ],
    });
    renderEditor();
    await screen.findByLabelText('BPM');
    fireEvent.click(screen.getByRole('button', { name: '표' }));
    fireEvent.click(screen.getByRole('button', { name: /^B · [0-9]+–[0-9]+마디$/ }));
    expect(screen.getByRole('button', { name: '이전과 합치기' })).toBeDisabled();
    expect(screen.getByText(/이전 구간 끝의 페르마타·쉼표를 먼저 해제/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /^A · [0-9]+–[0-9]+마디$/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /쉼표 · 숨 고르기/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /페르마타/ }));
    fireEvent.click(screen.getByRole('button', { name: /^B · [0-9]+–[0-9]+마디$/ }));
    expect(screen.getByRole('button', { name: '이전과 합치기' })).toBeDisabled();
  });

  it.each(['rit', 'accel', 'none'] as const)(
    'defaults a tempo to the preceding %s reference, allows an explicit BPM and preserves it on save',
    async (type) => {
      const opening = storedMap.sections[0]!;
      database.getTempoMapForRepertoire.mockResolvedValue({
        ...storedMap,
        sections: [
          {
            ...opening,
            endMeasure: 4,
            ...(type !== 'none'
              ? { tempoChange: { type, targetBpm: type === 'rit' ? 80 : 120 } }
              : {}),
          },
          { ...opening, id: 'section-2', label: 'B', startMeasure: 5, endMeasure: 8, bpm: 90 },
          { ...opening, id: 'section-3', label: 'C', startMeasure: 9, bpm: 80 },
        ],
      });
      renderEditor();
      await screen.findByLabelText('BPM');
      fireEvent.click(screen.getByRole('button', { name: '표' }));
      fireEvent.click(screen.getByRole('button', { name: 'C · 9–16마디' }));
      fireEvent.change(screen.getByLabelText('템포 변화'), { target: { value: 'aTempo' } });
      expect(screen.getByLabelText('복귀 BPM')).toHaveValue(type === 'none' ? 90 : 100);
      fireEvent.change(screen.getByLabelText('복귀 BPM'), { target: { value: '110' } });
      fireEvent.click(editorAction('저장'));
      await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
      const saved = database.putTempoMap.mock.calls[0]![0] as TempoMap;
      expect(saved.sections[2]?.tempoChange).toEqual({ type: 'aTempo', targetBpm: 110 });
      expect(screen.getByRole('table', { name: '템포 구간' })).toHaveTextContent('아 템포 110');
    },
  );
});

describe('EditorPage unsaved navigation', () => {
  beforeEach(() => {
    database.getTempoMapForRepertoire.mockReset().mockResolvedValue(storedMap);
    database.getTempoMap.mockReset().mockResolvedValue(undefined);
    database.putTempoMap.mockReset().mockResolvedValue(undefined);
    authState.user = null;
    authState.client.get.mockReset();
    authState.client.put.mockReset();
    notify.mockReset();
  });

  afterEach(cleanup);

  it('preserves the later section when typing a larger score length one digit at a time', async () => {
    database.getTempoMapForRepertoire.mockResolvedValueOnce({
      ...storedMap,
      sections: [
        { ...storedMap.sections[0], endMeasure: 8 },
        { ...storedMap.sections[0], id: 'second', startMeasure: 9, bpm: 135 },
      ],
    });
    renderEditor();
    const field = await screen.findByLabelText('총 마디 수');
    for (const value of ['1', '12', '128']) fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
    expect(database.putTempoMap.mock.calls[0]![0].sections).toMatchObject([
      { startMeasure: 1, endMeasure: 8, bpm: 100 },
      { startMeasure: 9, endMeasure: 128, bpm: 135 },
    ]);
  });

  it('previews a real shortening and restores the original 64 bars after a paste, cancel and retry', async () => {
    database.getTempoMapForRepertoire.mockResolvedValueOnce({
      ...storedMap,
      totalMeasures: 64,
      sections: [
        { ...storedMap.sections[0]!, endMeasure: 32 },
        {
          ...storedMap.sections[0]!,
          id: 'second',
          label: 'B',
          startMeasure: 33,
          endMeasure: 64,
          bpm: 135,
        },
      ],
      jumps: [{ type: 'repeat', startMeasure: 33, endMeasure: 64, times: 2 }],
    });
    renderEditor();
    const field = await screen.findByLabelText('총 마디 수');
    const change = (value: string) => {
      fireEvent.change(field, { target: { value } });
      fireEvent.blur(field);
    };
    change('128');
    expect(screen.getByRole('button', { name: 'B · 33–128마디' })).toBeEnabled();
    change('64');
    expect(field).toHaveValue(64);
    change('12');
    const banner = screen.getByRole('dialog', { name: '마디 수를 줄일까요?' });
    fireEvent.click(within(banner).getByText('취소'));
    expect(field).toHaveValue(64);
    change('12');
    fireEvent.click(screen.getByRole('button', { name: '마디 줄이기' }));
    expect(field).toHaveValue(12);
    fireEvent.click(editorAction('저장'));
    expect(database.putTempoMap).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: '템포맵 오류를 먼저 고쳐 주세요.' }),
    );
    fireEvent.click(screen.getByRole('button', { name: '마디 수 복원' }));
    expect(field).toHaveValue(64);
    fireEvent.click(screen.getByRole('button', { name: 'B · 33–64마디' }));
    expect(screen.getByLabelText('BPM')).toHaveValue(135);
    expect(screen.getByLabelText('반복 끝 마디')).toHaveValue(64);
    expect(database.putTempoMap).not.toHaveBeenCalled();
  });

  it('allows a second tab to merge disjoint work without replacing the winning local revision', async () => {
    const base = {
      ...storedMap,
      sections: [
        { ...storedMap.sections[0]!, endMeasure: 8 },
        { ...storedMap.sections[0]!, id: 'second', label: 'B', startMeasure: 9, bpm: 135 },
      ],
    };
    const latest = {
      ...base,
      revision: 4,
      measureExpressions: [{ measure: 7, breath: { durationSec: 1, countIn: false } }],
    };
    database.getTempoMapForRepertoire.mockResolvedValueOnce(base);
    database.putTempoMap.mockRejectedValueOnce(new LocalTempoMapConflict(latest));
    renderEditor();
    fireEvent.click(await screen.findByRole('button', { name: 'B · 9–16마디' }));
    fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '141' } });
    fireEvent.click(editorAction('저장'));
    const dialog = await screen.findByRole('dialog', { name: '저장 충돌을 해결하세요' });
    expect(dialog).toHaveTextContent('7마디 표현');
    expect(dialog).toHaveTextContent('141');
    expect(dialog).toHaveTextContent('내 초안 전체로 교체');
    fireEvent.click(within(dialog).getByRole('button', { name: '겹치지 않는 변경 합치기' }));
    expect(database.putTempoMap).toHaveBeenCalledTimes(1);
    fireEvent.click(editorAction('재기준 초안 저장'));
    await screen.findByText('저장됨', { exact: true });
    const [saved, , expected] = database.putTempoMap.mock.calls[1]!;
    expect(expected).toBe(4);
    expect(saved.revision).toBe(5);
    expect(saved.measureExpressions).toEqual(latest.measureExpressions);
    expect(saved.sections.map((section) => section.bpm)).toEqual([100, 141]);
    expect(latest.sections[1]?.bpm).toBe(135);
  });

  it('discards a stale deletion undo after replacing the map from a file', async () => {
    database.getTempoMapForRepertoire.mockResolvedValueOnce({
      ...storedMap,
      sections: [
        { ...storedMap.sections[0]!, endMeasure: 8 },
        { ...storedMap.sections[0]!, id: 'second', startMeasure: 9 },
      ],
    });
    const { container } = renderEditor();
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    expect(screen.getByRole('button', { name: '삭제 취소' })).toBeEnabled();
    const incoming = {
      ...storedMap,
      sections: [{ ...storedMap.sections[0]!, id: 'second', bpm: 145 }],
    };
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [{ size: 400, text: async () => JSON.stringify(incoming) }] },
    });
    fireEvent.click(await screen.findByRole('button', { name: '초안 바꾸기' }));
    expect(screen.getByLabelText('BPM')).toHaveValue(145);
    expect(screen.queryByRole('button', { name: '삭제 취소' })).toBeNull();
  });

  it('undoes only the section deletion and keeps later edits', async () => {
    database.getTempoMapForRepertoire.mockResolvedValueOnce({
      ...storedMap,
      sections: [
        { ...storedMap.sections[0], endMeasure: 8 },
        { ...storedMap.sections[0], id: 'second', startMeasure: 9, bpm: 135 },
      ],
    });
    renderEditor();
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '117' } });
    fireEvent.click(screen.getByRole('button', { name: '삭제 취소' }));
    fireEvent.click(editorAction('저장'));
    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
    expect(database.putTempoMap.mock.calls[0]![0].sections).toMatchObject([
      { startMeasure: 1, endMeasure: 8, bpm: 100 },
      { startMeasure: 9, endMeasure: 16, bpm: 117 },
    ]);
    expect(database.putTempoMap.mock.calls[0]![2]).toBe(3);
  });

  it('keeps editing or discards through an accessible navigation dialog', async () => {
    renderEditor();
    await makeDirty();

    fireEvent.click(screen.getByRole('link', { name: '다른 화면' }));
    const firstDialog = await screen.findByRole('dialog', {
      name: '저장하지 않은 변경이 있습니다',
    });
    fireEvent.click(screen.getByRole('button', { name: '계속 편집' }));
    await waitFor(() => expect(firstDialog).not.toBeInTheDocument());
    expect(screen.queryByRole('heading', { name: '이동 완료' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: '다른 화면' }));
    await screen.findByRole('dialog', { name: '저장하지 않은 변경이 있습니다' });
    fireEvent.click(screen.getByRole('button', { name: '변경 버리고 이동' }));
    expect(await screen.findByRole('heading', { name: '이동 완료' })).toBeInTheDocument();
  });

  it('continues only after an asynchronous save succeeds', async () => {
    let completeSave: (() => void) | undefined;
    database.putTempoMap.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          completeSave = resolve;
        }),
    );
    renderEditor();
    await makeDirty();

    fireEvent.click(screen.getByRole('link', { name: '다른 화면' }));
    const dialog = await screen.findByRole('dialog', {
      name: '저장하지 않은 변경이 있습니다',
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '저장 후 이동' }));

    await waitFor(() => expect(database.putTempoMap).toHaveBeenCalledOnce());
    expect(screen.queryByRole('heading', { name: '이동 완료' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '저장 중…' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '저장 중…' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    expect(document.querySelector('.editor-page .page-header button[aria-busy=true]')).toBeTruthy();
    expect(document.querySelector('.editor-save-bar button[aria-busy=true]')).toBeTruthy();
    await act(async () => completeSave?.());
    expect(await screen.findByRole('heading', { name: '이동 완료' })).toBeInTheDocument();
  });

  it('does not navigate when saving fails', async () => {
    database.putTempoMap.mockRejectedValueOnce(new Error('disk unavailable'));
    renderEditor();
    await makeDirty();

    fireEvent.click(screen.getByRole('link', { name: '다른 화면' }));
    await screen.findByRole('dialog', { name: '저장하지 않은 변경이 있습니다' });
    fireEvent.click(screen.getByRole('button', { name: '저장 후 이동' }));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ title: '저장하지 못했습니다.', tone: 'danger' }),
      ),
    );
    expect(
      screen.getByRole('dialog', { name: '저장하지 않은 변경이 있습니다' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '이동 완료' })).not.toBeInTheDocument();
  });

  it('registers beforeunload only while the loaded map is dirty', async () => {
    renderEditor();
    await screen.findByText('저장됨', { exact: true });

    const cleanEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanEvent);
    expect(cleanEvent.defaultPrevented).toBe(false);

    await makeDirty();
    const dirtyEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyEvent);
    expect(dirtyEvent.defaultPrevented).toBe(true);
  });
});

describe('EditorPage remote cache boundary', () => {
  beforeEach(() => {
    database.getTempoMapForRepertoire.mockReset().mockResolvedValue(undefined);
    database.getTempoMap.mockReset().mockResolvedValue(undefined);
    database.putTempoMap.mockReset().mockResolvedValue(undefined);
    authState.user = { id: 'user-1' };
    authState.client.get.mockReset();
    authState.client.put.mockReset();
    notify.mockReset();
  });

  afterEach(cleanup);

  function staleHistory() {
    const latest = { ...remoteMap('map-1', 160), revision: 4 };
    const base = remoteMap('map-1');
    authState.client.post.mockReset();
    authState.client.get.mockImplementation(async (path: string) => {
      if (path.endsWith('/access')) return { role: 'owner' };
      if (path.endsWith('/history'))
        return [4, 3, 2].map((revision) => ({ revision, createdAt: '2026-02-01T12:00:00Z' }));
      if (path.endsWith('/revisions/4'))
        return { ...serverResponse(latest), repertoireId: 'map-1' };
      if (path.endsWith('/revisions/2')) throw new Error('이전 버전 없음');
      return serverResponse(base);
    });
    renderEditor();
  }

  it('preserves the practice view and room version when a comparison fails', async () => {
    staleHistory();
    fireEvent.click((await screen.findAllByRole('button', { name: '버전 기록' }))[0]!);
    const history = within(await screen.findByRole('dialog', { name: '템포맵 버전 기록' }));
    const practice = await history.findByRole('button', { name: '버전 4 혼자 연습' });
    fireEvent.change(history.getByLabelText('비교할 버전'), { target: { value: '2' } });
    await history.findByRole('button', { name: '비교 다시 시도' });
    expect(history.getByRole('button', { name: '버전 4 혼자 연습' })).toBe(practice);
    const room = history.getByRole('button', { name: '버전 4 합주방 열기' });
    authState.client.post
      .mockRejectedValueOnce(new TypeError('응답 손실'))
      .mockResolvedValueOnce({ repertoireId: 'map-1', tempoMapRevision: 3, roomId: 'wrong' });
    fireEvent.click(room);
    await screen.findByText(/응답 손실/);
    fireEvent.click(room);
    await screen.findByText(/선택한 곡과 생성된 합주방/);
    expect(authState.client.post.mock.calls[0]![1]).toEqual({
      repertoireId: 'map-1',
      tempoMapRevision: 4,
      requestId: expect.any(String),
    });
    expect(authState.client.post.mock.calls[1]![1]).toEqual(
      authState.client.post.mock.calls[0]![1],
    );
  });
  it('opens a newer head directly and bases a historical draft on the current head', async () => {
    staleHistory();
    authState.client.put.mockImplementation(async (_path: string, body: { data: TempoMap }) =>
      serverResponse({ ...body.data, revision: 5 }),
    );
    fireEvent.click((await screen.findAllByRole('button', { name: '버전 기록' }))[0]!);
    await screen.findByRole('button', { name: '최신본 열기' });
    expect(screen.queryByRole('button', { name: '복원 초안 열기' })).toBeNull();
    fireEvent.change(screen.getByLabelText('연습할 버전'), { target: { value: '3' } });
    fireEvent.click(await screen.findByRole('button', { name: '복원 초안 열기' }));
    await screen.findByText('저장 안 됨', { exact: true });
    expect(screen.getByLabelText('BPM')).toHaveValue(100);
    fireEvent.click(editorAction('저장'));
    await waitFor(() =>
      expect(authState.client.put).toHaveBeenCalledWith(
        '/repertoire/map-1/tempomap',
        expect.objectContaining({ expectedRevision: 4 }),
      ),
    );
    await screen.findByText('저장됨', { exact: true });
  });
  it('keeps the newer server edit visible when another leader saves during a historical restoration', async () => {
    staleHistory();
    authState.client.put.mockRejectedValue(new ApiError(409, { detail: 'conflict' }));
    fireEvent.click((await screen.findAllByRole('button', { name: '버전 기록' }))[0]!);
    await screen.findByRole('button', { name: '최신본 열기' });
    fireEvent.change(screen.getByLabelText('연습할 버전'), { target: { value: '3' } });
    fireEvent.click(await screen.findByRole('button', { name: '복원 초안 열기' }));
    await screen.findByText('저장 안 됨', { exact: true });
    const newest = { ...remoteMap('map-1', 175), revision: 5 };
    authState.client.get.mockResolvedValueOnce(serverResponse(newest));
    fireEvent.click(editorAction('저장'));
    const dialog = await screen.findByRole('dialog', { name: '저장 충돌을 해결하세요' });
    expect(dialog).toHaveTextContent('서버 최신본 · revision 5');
    expect(database.putTempoMap).toHaveBeenLastCalledWith(newest, { userId: 'user-1' });
    expect(authState.client.put).toHaveBeenCalledTimes(1);
    expect(authState.client.put.mock.calls[0]![1]).toMatchObject({ expectedRevision: 4 });
  });

  it('does not submit a revision for a remote draft with no net change', async () => {
    const map = remoteMap('map-1');
    authState.client.get
      .mockResolvedValueOnce({ role: 'owner' })
      .mockResolvedValueOnce(serverResponse(map));
    renderEditor();
    const input = await screen.findByLabelText('BPM');
    expect(editorAction('저장')).toBeDisabled();
    fireEvent.change(input, { target: { value: '130' } });
    expect(editorAction('저장')).toBeEnabled();
    fireEvent.change(input, { target: { value: '100' } });
    expect(editorAction('저장')).toBeDisabled();
    expect(authState.client.put).not.toHaveBeenCalled();
  });

  it('requires an explicit repair action before replacing an unreadable legacy revision', async () => {
    authState.client.get.mockResolvedValueOnce({ role: 'owner' }).mockRejectedValueOnce(
      new ApiError(422, {
        detail: {
          code: 'tempo_map_recovery_required',
          actualRevision: 3,
          message: '미지원 구간',
        },
      }),
    );
    authState.client.put.mockImplementation(async (_path: string, body: { data: TempoMap }) =>
      serverResponse({ ...body.data, revision: 4 }),
    );
    renderEditor();
    const repair = await screen.findByRole('button', { name: /원본을 보존하고 새 버전 작성/ });
    expect(screen.queryByLabelText('BPM')).not.toBeInTheDocument();
    fireEvent.click(repair);
    expect(database.putTempoMap).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '110' } });
    fireEvent.click(editorAction('저장'));
    await waitFor(() =>
      expect(authState.client.put).toHaveBeenCalledWith(
        '/repertoire/map-1/tempomap',
        expect.objectContaining({ expectedRevision: 3 }),
      ),
    );
    await screen.findByText('저장됨', { exact: true });
  });

  it('never resolves a signed-out project link to a local map of the same name', async () => {
    authState.user = null;
    database.getTempoMapForRepertoire.mockResolvedValue(storedMap);
    renderEditor('/editor/map-1');
    expect(await screen.findByRole('alert')).toHaveTextContent('로그인');
    expect(database.getTempoMapForRepertoire).not.toHaveBeenCalled();
  });

  it('offers tab recovery only to the same authorized editor and removes it on discard', async () => {
    authState.client.get.mockImplementation(async (path: string) =>
      path.endsWith('/access') ? { role: 'leader' } : serverResponse(remoteMap('map-1')),
    );
    const first = renderEditor();
    await makeDirty();
    first.unmount();
    authState.user = { id: 'user-2' };
    const other = renderEditor();
    expect(await screen.findByLabelText('BPM')).toHaveValue(100);
    expect(screen.queryByText('임시 초안 복구')).not.toBeInTheDocument();
    other.unmount();
    authState.user = { id: 'user-1' };
    authState.client.get.mockResolvedValueOnce({ role: 'member' });
    const member = renderEditor();
    expect(await screen.findByLabelText('BPM')).toBeDisabled();
    expect(screen.queryByText('임시 초안 복구')).not.toBeInTheDocument();
    member.unmount();
    const returned = renderEditor();
    fireEvent.click(await screen.findByText('임시 초안 복구'));
    expect(screen.getByLabelText('BPM')).toHaveValue(126);
    expect(database.putTempoMap).toHaveBeenLastCalledWith(remoteMap('map-1'), { userId: 'user-1' });
    fireEvent.click(screen.getByRole('link', { name: '다른 화면' }));
    fireEvent.click(await screen.findByText('변경 버리고 이동'));
    await screen.findByText('이동 완료');
    returned.unmount();
    renderEditor();
    expect(await screen.findByLabelText('BPM')).toHaveValue(100);
    expect(screen.queryByText('임시 초안 복구')).not.toBeInTheDocument();
  });

  it('compares a newer approved revision before recovering an older tab draft', async () => {
    authState.client.get
      .mockResolvedValueOnce({ role: 'leader' })
      .mockResolvedValueOnce(serverResponse(remoteMap('map-1')))
      .mockResolvedValueOnce({ role: 'leader' })
      .mockResolvedValueOnce(serverResponse({ ...remoteMap('map-1', 150), revision: 4 }));
    const first = renderEditor();
    await makeDirty();
    first.unmount();
    renderEditor();
    fireEvent.click(await screen.findByText('임시 초안 복구'));
    expect(await screen.findByRole('dialog', { name: '저장 충돌을 해결하세요' })).toHaveTextContent(
      '150 BPM',
    );
    expect(authState.client.put).not.toHaveBeenCalled();
  });

  it.each(['escape', 'close', 'review'])(
    'keeps the working draft after dismissing a conflict via %s',
    async (how) => {
      authState.client.get
        .mockResolvedValueOnce({ role: 'leader' })
        .mockResolvedValueOnce(serverResponse(remoteMap('map-1')))
        .mockResolvedValueOnce(serverResponse({ ...remoteMap('map-1', 136), revision: 4 }));
      authState.client.put.mockRejectedValue(new ApiError(409, { detail: 'conflict' }));
      renderEditor();
      await makeDirty();
      fireEvent.click(editorAction('저장'));
      const dialog = await screen.findByRole('dialog', { name: '저장 충돌을 해결하세요' });
      if (how === 'escape') fireEvent.keyDown(dialog, { key: 'Escape' });
      else
        fireEvent.click(
          within(dialog).getByRole('button', {
            name: how === 'review' ? '내 초안 계속 검토' : '닫기',
          }),
        );
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(screen.getByLabelText('BPM')).toHaveValue(126);
      expect(authState.client.put).toHaveBeenCalledTimes(1);
      expect(editorAction('저장')).toBeEnabled();
    },
  );

  it('keeps server-approved content in the cache before and after choosing a conflicting draft', async () => {
    const server = remoteMap('map-1');
    const latest = { ...remoteMap('map-1', 136), revision: 4 };
    authState.client.get
      .mockResolvedValueOnce({ role: 'leader' })
      .mockResolvedValueOnce(serverResponse(server))
      .mockResolvedValueOnce(serverResponse(latest));
    authState.client.put.mockRejectedValue(new ApiError(409, { detail: 'conflict' }));
    renderEditor();
    await makeDirty();
    fireEvent.click(editorAction('저장'));
    const dialog = await screen.findByRole('dialog', { name: '저장 충돌을 해결하세요' });
    expect(database.putTempoMap).toHaveBeenLastCalledWith(latest, { userId: 'user-1' });
    fireEvent.click(within(dialog).getByRole('button', { name: /내 초안을 최신/ }));
    expect(database.putTempoMap).toHaveBeenLastCalledWith(latest, { userId: 'user-1' });
    expect(screen.getByLabelText('BPM')).toHaveValue(126);
    expect(screen.getByText('저장 안 됨')).toBeVisible();
  });

  it.each(['conflict', 'rebased', 'save failure'])(
    'opens only the approved snapshot offline immediately after %s',
    async (stage) => {
      const initial = remoteMap('map-1');
      const latest = { ...remoteMap('map-1', 158), revision: 4 };
      database.putTempoMap.mockImplementation(async (saved, scope) => {
        if (scope?.userId === 'user-1') database.getTempoMapForRepertoire.mockResolvedValue(saved);
      });
      authState.client.get
        .mockResolvedValueOnce({ role: 'leader' })
        .mockResolvedValueOnce(serverResponse(initial))
        .mockResolvedValueOnce(serverResponse(latest));
      authState.client.put
        .mockRejectedValueOnce(new ApiError(409, { detail: 'conflict' }))
        .mockRejectedValueOnce(new ApiError(500, { detail: 'not saved' }));
      const view = renderEditor();
      await makeDirty();
      fireEvent.click(editorAction('저장'));
      const dialog = await screen.findByRole('dialog', { name: '저장 충돌을 해결하세요' });
      expect(within(dialog).queryByRole('button', { name: '겹치지 않는 변경 합치기' })).toBeNull();
      if (stage !== 'conflict') {
        fireEvent.click(within(dialog).getByRole('button', { name: /내 초안을 최신/ }));
        expect(screen.getByLabelText('BPM')).toHaveValue(126);
      }
      if (stage === 'save failure') {
        fireEvent.click(editorAction('재기준 초안 저장'));
        await waitFor(() =>
          expect(notify).toHaveBeenCalledWith(
            expect.objectContaining({ title: '저장하지 못했습니다.' }),
          ),
        );
        expect(screen.getByLabelText('BPM')).toHaveValue(126);
      }
      view.unmount();
      authState.client.get.mockRejectedValue(connectionFailure(new TypeError('offline')));
      renderEditor();
      await screen.findByText('오프라인 읽기 전용으로 열었습니다.');
      expect(screen.getByLabelText('BPM')).toHaveValue(158);
      expect(screen.getByLabelText('BPM')).toBeDisabled();
      expect(screen.queryByText('임시 초안 복구')).toBeNull();
      expect(database.putTempoMap).toHaveBeenLastCalledWith(latest, { userId: 'user-1' });
    },
  );

  it('locks all draft changes while awaiting a remote save', async () => {
    const server = remoteMap('map-1');
    authState.client.get
      .mockResolvedValueOnce({ role: 'leader' })
      .mockResolvedValueOnce(serverResponse(server));
    let finish: ((data: unknown) => void) | undefined;
    authState.client.put.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderEditor();
    await makeDirty();
    fireEvent.click(editorAction('저장'));
    expect(screen.getByLabelText('BPM')).toBeDisabled();
    expect(screen.getByRole('button', { name: '가져오기' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '구간 나누기' })).toBeDisabled();
    await act(async () => finish?.(serverResponse({ ...remoteMap('map-1', 126), revision: 4 })));
    expect(screen.getByLabelText('BPM')).toBeEnabled();
    expect(screen.getByText('저장됨')).toBeVisible();
  });

  it('uses the authoritative server map when IndexedDB fails and only shows a nonblocking notice', async () => {
    const server = remoteMap('map-1', 144);
    database.getTempoMapForRepertoire.mockRejectedValue(new Error('IndexedDB unavailable'));
    database.getTempoMap.mockRejectedValue(new Error('IndexedDB unavailable'));
    database.putTempoMap.mockRejectedValue(new Error('IndexedDB unavailable'));
    authState.client.get.mockImplementation((path: string) =>
      Promise.resolve(path.endsWith('/access') ? { role: 'leader' } : serverResponse(server)),
    );

    renderEditor();

    expect((await screen.findByLabelText('BPM')) as HTMLInputElement).toHaveValue(144);
    expect(await screen.findByText(/로컬 사본을 읽거나 갱신하지 못했습니다/)).toBeVisible();
    expect(screen.queryByText('오프라인 읽기 전용으로 열었습니다.')).not.toBeInTheDocument();
    // Confirmed maps have no write to perform until a value changes.
    expect(editorAction('저장')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '161' } });
    for (const button of screen.getAllByRole('button', { name: '저장' })) {
      expect(button).toBeEnabled();
    }
  });

  it('opens a valid current-user cache as read-only only after a network TypeError', async () => {
    const cached = remoteMap('map-1', 132);
    database.getTempoMapForRepertoire.mockResolvedValue(cached);
    authState.client.get.mockRejectedValue(connectionFailure(new TypeError('연결 불가')));

    renderEditor();

    expect((await screen.findByLabelText('BPM')) as HTMLInputElement).toHaveValue(132);
    expect(await screen.findByText('오프라인 읽기 전용으로 열었습니다.')).toBeVisible();
    expect(screen.getByRole('button', { name: '가져오기' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '내보내기' })).toBeEnabled();
    for (const button of screen.getAllByRole('button', { name: '저장' })) {
      expect(button).toBeDisabled();
    }
    expect(screen.getByLabelText('BPM')).toBeDisabled();

    fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '180' } });
    expect(screen.getByLabelText('BPM')).toHaveValue(132);
    expect(authState.client.put).not.toHaveBeenCalled();
  });

  it('does not hide an HTTP error with the local cache', async () => {
    database.getTempoMapForRepertoire.mockResolvedValue(remoteMap('map-1', 132));
    authState.client.get.mockRejectedValue(new ApiError(403, { detail: 'Forbidden' }));

    renderEditor();

    expect(await screen.findByRole('alert')).toHaveTextContent('템포맵을 불러오지 못했습니다.');
    expect(screen.queryByText('오프라인 읽기 전용으로 열었습니다.')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('BPM')).not.toBeInTheDocument();
  });

  it('clears the offline read-only state after route navigation succeeds online', async () => {
    database.getTempoMapForRepertoire.mockResolvedValue(remoteMap('map-1', 132));
    authState.client.get.mockImplementation((path: string) => {
      if (path.includes('/map-1/'))
        return Promise.reject(connectionFailure(new TypeError('연결 불가')));
      return Promise.resolve(
        path.endsWith('/access') ? { role: 'leader' } : serverResponse(remoteMap('map-2', 156)),
      );
    });

    renderEditor();
    await screen.findByText('오프라인 읽기 전용으로 열었습니다.');
    fireEvent.click(screen.getByRole('link', { name: '다른 템포맵' }));

    await waitFor(() => expect(screen.getByLabelText('BPM')).toHaveValue(156));
    expect(screen.queryByText('오프라인 읽기 전용으로 열었습니다.')).not.toBeInTheDocument();
    // Confirmed maps have no write to perform until a value changes.
    expect(editorAction('저장')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '161' } });
    for (const button of screen.getAllByRole('button', { name: '저장' })) {
      expect(button).toBeEnabled();
    }
  });

  it.each(['owner', 'leader'])(
    'allows a %s to create the first map only after confirming an empty revision history',
    async (role) => {
      authState.client.get.mockImplementation((path: string) => {
        if (path.endsWith('/access')) return Promise.resolve({ role });
        if (path.endsWith('/revisions')) return Promise.resolve([]);
        return Promise.reject(new ApiError(404, { detail: 'tempo map not found' }));
      });
      authState.client.put.mockImplementation((_path: string, body: { data: TempoMap }) =>
        Promise.resolve(serverResponse({ ...body.data, revision: 1 })),
      );

      renderEditor();
      const bpm = await screen.findByLabelText('BPM');
      expect(bpm).toBeEnabled();
      expect(screen.getByText('새 초안')).toBeVisible();
      expect(editorAction('저장')).toBeEnabled();
      expect(editorAction('메트로놈에서 열기')).toBeDisabled();
      expect(database.putTempoMap).not.toHaveBeenCalled();
      fireEvent.change(bpm, { target: { value: '150' } });
      fireEvent.click(editorAction('저장'));

      await waitFor(() =>
        expect(authState.client.put).toHaveBeenCalledWith(
          '/repertoire/map-1/tempomap',
          expect.objectContaining({
            expectedRevision: 0,
            data: expect.objectContaining({ repertoireItemId: 'map-1', revision: 0 }),
          }),
        ),
      );
      expect(await screen.findByText('저장됨', { exact: true })).toBeVisible();
    },
  );

  it.each([403, 404])('does not create a map when repertoire access returns %s', async (status) => {
    authState.client.get.mockRejectedValue(
      new ApiError(status, { detail: 'repertoire unavailable' }),
    );
    renderEditor();

    expect(await screen.findByRole('alert')).toHaveTextContent('repertoire unavailable');
    expect(screen.queryByLabelText('BPM')).not.toBeInTheDocument();
    expect(authState.client.get).toHaveBeenCalledExactlyOnceWith(
      '/repertoire/map-1/access',
      expect.any(AbortSignal),
    );
    expect(authState.client.put).not.toHaveBeenCalled();
  });

  it('does not replace an existing history with a new map after an inconsistent latest-map 404', async () => {
    authState.client.get.mockImplementation((path: string) => {
      if (path.endsWith('/access')) return Promise.resolve({ role: 'leader' });
      if (path.endsWith('/revisions')) return Promise.resolve([serverResponse(remoteMap('map-1'))]);
      return Promise.reject(new ApiError(404, { detail: 'tempo map not found' }));
    });
    renderEditor();

    expect(await screen.findByRole('alert')).toHaveTextContent('tempo map not found');
    expect(screen.queryByLabelText('BPM')).not.toBeInTheDocument();
    expect(database.putTempoMap).not.toHaveBeenCalled();
  });

  it('does not hide a latest-map 404 with cached data when checking the empty history fails', async () => {
    database.getTempoMapForRepertoire.mockResolvedValue(remoteMap('map-1', 132));
    authState.client.get.mockImplementation((path: string) => {
      if (path.endsWith('/access')) return Promise.resolve({ role: 'leader' });
      if (path.endsWith('/revisions'))
        return Promise.reject(connectionFailure(new TypeError('연결 불가')));
      return Promise.reject(new ApiError(404, { detail: 'tempo map not found' }));
    });
    renderEditor();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '첫 템포맵을 만들 수 있는지 확인하지 못했습니다',
    );
    expect(screen.queryByText('오프라인 읽기 전용으로 열었습니다.')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('BPM')).not.toBeInTheDocument();
  });

  it.each(['member', 'offline'])(
    'inspects every section through both views with %s read-only access',
    async (mode) => {
      const map = remoteMap('map-1');
      const source = map.sections[0]!;
      map.sections = [
        { ...source, label: ' ', endMeasure: 8 },
        { ...source, id: 'part-2', startMeasure: 9, bpm: 153 },
      ];
      if (mode === 'offline') {
        database.getTempoMapForRepertoire.mockResolvedValue(map);
        authState.client.get.mockRejectedValue(connectionFailure(new TypeError('offline')));
      } else {
        authState.client.get
          .mockResolvedValueOnce({ role: 'member' })
          .mockResolvedValueOnce(serverResponse(map));
      }
      renderEditor();
      const right = await screen.findByRole('button', { name: 'A · 9–16마디' });
      expect(right).toBeEnabled();
      fireEvent.click(right);
      expect(right).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByLabelText('BPM')).toHaveValue(153);
      fireEvent.click(screen.getByRole('button', { name: '표' }));
      const table = within(screen.getByRole('table', { name: '템포 구간' }));
      expect(table.getByRole('button', { name: 'A · 9–16마디' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      const left = table.getByRole('button', { name: '구간 1 · 1–8마디' });
      fireEvent.click(left);
      expect(left).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByLabelText('BPM')).toHaveValue(100);
      expect(screen.getByLabelText('BPM')).toBeDisabled();
      expect(editorAction('저장')).toBeDisabled();
      expect(authState.client.put).not.toHaveBeenCalled();
    },
  );

  it.each(['204', 'incomplete', '500'])(
    'does not use cached data after a %s remote response',
    async (result) => {
      database.getTempoMapForRepertoire.mockResolvedValue(remoteMap('map-1', 132));
      authState.client.get.mockResolvedValueOnce({ role: 'leader' });
      if (result === '500')
        authState.client.get.mockRejectedValueOnce(new ApiError(500, { detail: 'server error' }));
      else
        authState.client.get.mockResolvedValueOnce(
          result === '204' ? undefined : { id: 'map-1', revision: 3 },
        );
      renderEditor();
      expect(await screen.findByRole('alert')).toHaveTextContent('템포맵을 불러오지 못했습니다.');
      expect(screen.queryByLabelText('BPM')).toBeNull();
      expect(authState.client.put).not.toHaveBeenCalled();
    },
  );

  it('keeps a member read-only and exposes playback and score navigation', async () => {
    authState.client.get.mockImplementation((path: string) =>
      Promise.resolve(
        path.endsWith('/access') ? { role: 'member' } : serverResponse(remoteMap('map-1')),
      ),
    );
    renderEditor('/editor/map-1?score=score-1');

    expect(await screen.findByLabelText('BPM')).toBeDisabled();
    expect(screen.getByRole('button', { name: '가져오기' })).toBeDisabled();
    expect(editorAction('메트로놈에서 열기')).toBeEnabled();
    expect(screen.getByRole('button', { name: '악보로 돌아가기' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '180' } });
    expect(screen.getByLabelText('BPM')).toHaveValue(100);
    expect(authState.client.put).not.toHaveBeenCalled();
  });

  it('does not open an unsaved first-map draft for a member', async () => {
    authState.client.get.mockImplementation((path: string) => {
      if (path.endsWith('/access')) return Promise.resolve({ role: 'member' });
      if (path.endsWith('/revisions')) return Promise.resolve([]);
      return Promise.reject(new ApiError(404, { detail: 'tempo map not found' }));
    });
    renderEditor();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '프로젝트 리더에게 첫 템포맵 작성을 요청',
    );
    expect(screen.queryByLabelText('BPM')).not.toBeInTheDocument();
    expect(database.putTempoMap).not.toHaveBeenCalled();
  });
});
