import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiClient, ApiError } from '../lib/api';
import { sharedPracticeDescription, type SharedPracticeSummary } from '../lib/sharedPractice';
import { SharedPracticeLibrary } from './SharedPracticeLibrary';

type Props = ComponentProps<typeof SharedPracticeLibrary>;

const saved: SharedPracticeSummary = {
  id: 'saved',
  name: 'Spring',
  scoreId: 'score',
  createdAt: '2026-09-01T08:15:00Z',
  concertAHz: 440,
  practiceSpeedPercent: 75,
  startMeasure: 4,
  tempoMapRevision: 3,
  tags: ['합주'],
  tagRevision: 1,
  withBeatClicks: true,
  withCountIn: false,
};

function mount(overrides: Partial<Props> = {}, items: SharedPracticeSummary[] = [saved]) {
  const client = new ApiClient(() => null, vi.fn());
  const get = vi.spyOn(client, 'get').mockResolvedValue(items);
  const props = {
    scoreId: 'score',
    scoreName: 'Viola.pdf',
    client,
    offline: false,
    canManage: true,
    canSave: true,
    activeId: null,
    playing: false,
    withdrawn: false,
    unapprovedParts: false,
    withCountIn: false,
    onCountInChange: vi.fn(),
    onOpen: vi.fn(),
    onRetry: vi.fn(),
    onAccessDenied: vi.fn(),
    onRefresh: vi.fn(),
    snapshot: () => ({
      expectedMeasureMapId: null,
      expectedMeasureMapRevision: 0,
      tempoMapRevision: 3,
      selectedPartIds: [],
      practiceSpeedPercent: 75,
      withBeatClicks: true,
      withCountIn: false,
      startMeasure: 4,
    }),
    ...overrides,
  } satisfies Props;
  const mounted = render(<SharedPracticeLibrary {...props} />);
  const update = (changes: Partial<Props>) =>
    mounted.rerender(<SharedPracticeLibrary {...props} {...changes} />);
  fireEvent.click(screen.getByText('그룹 연습 버전'));
  return { client, get, props, update, unmount: mounted.unmount };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
});

it('keeps draft values on uncertain delivery and reuses only that attempt when retried', async () => {
  const { client } = mount({}, []);
  const send = vi
    .spyOn(client, 'post')
    .mockRejectedValueOnce(new TypeError('disconnected'))
    .mockResolvedValue(saved);
  await screen.findByText('이 악보에 저장된 그룹 연습 버전이 없습니다.');
  change('그룹 연습 버전 이름', 'Spring');
  change('그룹 연습 태그', '"1, 2악장", 합주');
  expect(screen.getByText('저장될 태그 · #1, 2악장 · #합주')).toBeVisible();
  fireEvent.click(button('그룹에 버전 저장'));
  expect(screen.getByLabelText('그룹 연습 버전 이름')).toBeDisabled();
  expect(screen.getByLabelText('그룹 연습 태그')).toBeDisabled();
  await screen.findByText(/저장 여부를 확인하지 못해/);
  expect(screen.getByLabelText('그룹 연습 버전 이름')).toHaveValue('Spring');
  fireEvent.click(button('그룹에 버전 저장'));
  await screen.findByText(/그룹 구성원이/);
  expect(send.mock.calls[0]?.[1]).toEqual(
    expect.objectContaining({
      name: 'Spring',
      tags: ['1, 2악장', '합주'],
      requestId: expect.any(String),
    }),
  );
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  change('그룹 연습 버전 이름', 'Spring');
  change('그룹 연습 태그', '"1, 2악장", 합주');
  fireEvent.click(button('그룹에 버전 저장'));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
  expect(send.mock.calls[2]).not.toEqual(send.mock.calls[0]);
});

it.each([
  [409, 'practice_tempo_changed', '템포맵 버전', '템포맵 다시 읽기', 'tempo'],
  [409, 'practice_mapping_changed', '마디 위치', '악보 설정 다시 읽기', 'settings'],
  [409, 'practice_audio_changed', '그룹 반주가 교체', '그룹 반주 다시 읽기', 'audio'],
  [409, 'practice_source_changed', '반주 원본', '그룹 반주 다시 읽기', 'audio'],
  [422, 'practice_missing_part', '파트가 그룹 반주에 없습니다', '그룹 반주 다시 읽기', 'audio'],
] as const)(
  'routes %s %s to only the requested refresh',
  async (status, code, message, action, source) => {
    const { client, props } = mount();
    await screen.findByRole('button', { name: 'Spring' });
    vi.spyOn(client, 'post').mockRejectedValueOnce(new ApiError(status, { detail: { code } }));
    change('그룹 연습 버전 이름', 'Autumn');
    fireEvent.click(button('그룹에 버전 저장'));
    expect(await screen.findByText(new RegExp(message))).toBeVisible();
    expect(screen.getAllByRole('button', { name: /다시 읽기$/ })).toHaveLength(1);
    fireEvent.click(button(action));
    expect(props.onRefresh).toHaveBeenCalledExactlyOnceWith(source);
    expect(screen.getByLabelText('그룹 연습 버전 이름')).toHaveValue('Autumn');
  },
);

it('offers an explicit separate copy only after a conflicting request id', async () => {
  const { client, props, get } = mount();
  await screen.findByRole('button', { name: 'Spring' });
  const send = vi
    .spyOn(client, 'post')
    .mockRejectedValueOnce(new ApiError(409, { detail: { code: 'practice_request_changed' } }))
    .mockResolvedValueOnce(saved);
  change('그룹 연습 버전 이름', 'Autumn');
  change('그룹 연습 태그', '가을');
  fireEvent.click(button('그룹에 버전 저장'));
  await screen.findByText(/다른 내용이 이미 저장됐습니다/);
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(props.onRefresh).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: /다시 읽기$/ })).toBeNull();
  expect(send).toHaveBeenCalledTimes(1);
  fireEvent.click(button('별도 사본으로 저장'));
  await screen.findByText(/그룹 구성원이/);
  expect(send).toHaveBeenCalledTimes(2);
  for (const call of send.mock.calls)
    expect(call[1]).toEqual(
      expect.objectContaining({ name: 'Autumn', tags: ['가을'], requestId: expect.any(String) }),
    );
  expect(send.mock.calls[1]).not.toEqual(send.mock.calls[0]);
  expect(button('그룹에 버전 저장')).toBeVisible();
});

it('rechecks the list when the version conflicts without blaming an accompaniment', async () => {
  const { client, get } = mount();
  await screen.findByRole('button', { name: 'Spring' });
  vi.spyOn(client, 'post').mockRejectedValueOnce(
    new ApiError(409, { detail: { code: 'practice_version_conflict' } }),
  );
  change('그룹 연습 버전 이름', 'Autumn');
  fireEvent.click(button('그룹에 버전 저장'));
  await screen.findByText(/버전 목록을 확인하고 다시 저장/);
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('button', { name: /다시 읽기$/ })).toBeNull();
  expect(screen.getByLabelText('그룹 연습 버전 이름')).toHaveValue('Autumn');
});

it('selectively refreshes a conflicting source and relocks controls on demotion without discarding drafts', async () => {
  const { client, props } = mount();
  await screen.findByRole('button', { name: 'Spring' });
  vi.spyOn(client, 'post')
    .mockRejectedValueOnce(new ApiError(409, { detail: { code: 'practice_mapping_changed' } }))
    .mockRejectedValueOnce(new ApiError(403, {}));
  change('그룹 연습 버전 이름', 'Autumn');
  change('그룹 연습 태그', '가을');
  fireEvent.click(button('그룹에 버전 저장'));
  fireEvent.click(await screen.findByRole('button', { name: '악보 설정 다시 읽기' }));
  expect(props.onRefresh).toHaveBeenCalledWith('settings');
  fireEvent.click(button('그룹에 버전 저장'));
  await waitFor(() => expect(props.onAccessDenied).toHaveBeenCalledOnce());
  expect(screen.getByLabelText('그룹 연습 버전 이름')).toHaveValue('Autumn');
  expect(screen.getByLabelText('그룹 연습 태그')).toHaveAttribute('readonly');
  expect(screen.queryByRole('button', { name: /Spring 삭제/ })).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: 'Spring' }));
  expect(props.onOpen).toHaveBeenCalledWith('saved');
});

it('revalidates membership on an authoritative list denial without sending another mutation', async () => {
  const { get, props } = mount();
  await screen.findByRole('button', { name: 'Spring' });
  change('그룹 연습 버전 이름', '작성 중');
  get.mockRejectedValueOnce(new ApiError(403, {}));
  fireEvent.click(button('그룹 버전 새로고침'));
  await screen.findByText(/목록에 접근할 수 없습니다/);
  expect(props.onAccessDenied).toHaveBeenCalledOnce();
  expect(screen.getByLabelText('그룹 연습 버전 이름')).toHaveAttribute('readonly');
  expect(screen.getByLabelText('그룹 연습 버전 이름')).toHaveValue('작성 중');
  expect(button('그룹에 버전 저장')).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Spring' })).toBeNull();
});

it('retains a rejected tag draft for copying while removing leader actions', async () => {
  const { client, update, props } = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Spring 태그 편집' }));
  vi.spyOn(client, 'request').mockRejectedValueOnce(new ApiError(403, {}));
  change('바꿀 그룹 태그', '편집 중');
  fireEvent.click(button('태그 저장'));
  await screen.findByText(/관리 권한을 다시 확인합니다/);
  expect(props.onAccessDenied).toHaveBeenCalledOnce();
  update({ canManage: false });
  expect(screen.getByLabelText('바꿀 그룹 태그')).toHaveValue('편집 중');
  expect(screen.getByLabelText('바꿀 그룹 태그')).toHaveAttribute('readonly');
  expect(button('태그 저장')).toBeDisabled();
  fireEvent.click(button('편집 닫기'));
  expect(screen.queryByRole('button', { name: /Spring (삭제|태그 편집)/ })).toBeNull();
  // A rejected edit triggers a fresh list request. Check permissions again after it resolves.
  expect(await screen.findByRole('button', { name: 'Spring' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: /Spring (삭제|태그 편집)/ })).toBeNull();
});

it('does not send unchanged tags and reconciles a concurrent edit with the newer revision', async () => {
  const { client, get } = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Spring 태그 편집' }));
  const put = vi
    .spyOn(client, 'request')
    .mockRejectedValueOnce(new ApiError(409, {}))
    .mockResolvedValue(saved);
  change('바꿀 그룹 태그', ' 합주 ,합주');
  expect(button('태그 저장')).toBeDisabled();
  get.mockResolvedValue([{ ...saved, tags: ['최신'], tagRevision: 2 }]);
  change('바꿀 그룹 태그', '개인 초안');
  fireEvent.click(button('태그 저장'));
  await screen.findByText('최신 태그 · #최신');
  expect(screen.getByLabelText('바꿀 그룹 태그')).toHaveValue('개인 초안');
  expect(screen.getByText(/추가 · #개인 초안.*삭제 · #최신/)).toBeVisible();
  expect(button('태그 저장')).toBeDisabled();
  fireEvent.click(button('내 입력 유지'));
  fireEvent.click(button('태그 저장'));
  await screen.findByText('그룹 연습 버전의 태그를 저장했습니다.');
  expect(put.mock.calls[1]?.[1]?.body).toEqual(
    JSON.stringify({ tags: ['개인 초안'], expectedTagRevision: 2 }),
  );
});

it('allows escape from pending tag edits and checks the server instead of reporting a rollback', async () => {
  const { client, get } = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Spring 태그 편집' }));
  const put = vi.spyOn(client, 'request').mockImplementation(() => new Promise(() => {}));
  change('바꿀 그룹 태그', '실내악');
  fireEvent.click(button('태그 저장'));
  expect(button('태그 저장 중…')).toBeDisabled();
  fireEvent.keyDown(document, { key: 'Escape' });
  await screen.findByText(/태그 저장 여부를 확인하기/);
  expect(put.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(get).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps the timed-out draft and ignores a late response after reloading authoritative tags', async () => {
  const { client, get } = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Spring 태그 편집' }));
  let finish!: () => void;
  const put = vi.spyOn(client, 'request').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(saved);
      }),
  );
  get.mockResolvedValue([{ ...saved, tags: ['봄'], tagRevision: 2 }]);
  change('바꿀 그룹 태그', '여름');
  vi.useFakeTimers();
  fireEvent.click(button('태그 저장'));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(12000);
  });
  vi.useRealTimers();
  expect(put.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(screen.getByText(/저장 시간이 초과/)).toBeVisible();
  expect(screen.getByText('최신 태그 · #봄')).toBeVisible();
  expect(screen.getByLabelText('바꿀 그룹 태그')).toHaveValue('여름');
  await act(async () => finish());
  expect(screen.getByRole('dialog')).toBeVisible();
  expect(button('태그 저장')).toBeDisabled();
  fireEvent.click(button('편집 닫기'));
  expect(screen.getByText('#봄')).toBeVisible();
});

it.each([1, 25, 100])(
  'finds and restores focus to the oldest of %i summaries after a tag update',
  async (length) => {
    const items = Array.from({ length }, (_, i) => ({
      ...saved,
      id: String(i),
      name: i === length - 1 ? 'Last take' : 'Take ' + i,
    }));
    const { client, get } = mount({}, items);
    await screen.findByRole('button', { name: items[0]!.name });
    expect(screen.getAllByRole('listitem')).toHaveLength(Math.min(length, 10));
    change('이 악보에서 버전 찾기', 'Last');
    const edit = button('Last take 태그 편집');
    edit.focus();
    fireEvent.click(edit);
    vi.spyOn(client, 'request').mockResolvedValue(saved);
    let refresh!: () => void;
    get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          refresh = () => resolve([{ ...items[length - 1]!, tags: ['마지막'], tagRevision: 2 }]);
        }),
    );
    change('바꿀 그룹 태그', '마지막');
    fireEvent.click(button('태그 저장'));
    await screen.findByText('그룹 연습 버전을 불러오는 중…');
    await act(async () => refresh());
    expect(screen.getByText('#마지막')).toBeVisible();
    expect(button('Last take 태그 편집')).toHaveFocus();
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls.every(([path]) => path === '/scores/score/practice-versions')).toBe(true);
  },
);

it('pins an older active version, pages summaries, finds visible hashtags, and reloads after reopening', async () => {
  const items = Array.from({ length: 14 }, (_, i) => ({
    ...saved,
    name: 'Take ' + i,
    id: String(i),
    tags: [i === 10 ? '연습' : '합주'],
  }));
  const { get } = mount({ activeId: '13', activeName: 'Take 13' }, items);
  await screen.findByRole('button', { name: 'Take 13' });
  expect(button('Take 13')).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Take 10' })).toBeNull();
  fireEvent.click(button('그룹 버전 더 보기'));
  expect(button('Take 10')).toBeVisible();
  change('이 악보에서 버전 찾기', '#연습');
  expect(button('Take 10')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Take 1' })).toBeNull();
  fireEvent.click(screen.getByText('그룹 연습 버전'));
  await waitFor(() => expect(screen.queryByText('Take 10')).toBeNull());
  get.mockResolvedValue([{ ...saved, tags: ['연습'] }]);
  fireEvent.click(screen.getByText('그룹 연습 버전'));
  await screen.findByRole('button', { name: 'Spring' });
  expect(get).toHaveBeenCalledTimes(2);
  expect(screen.getByLabelText('이 악보에서 버전 찾기')).toHaveValue('#연습');
});

it('skips offline queries and lets members retry details after reconnecting', async () => {
  const { get, update, props } = mount({ offline: true, activeId: 'saved', canManage: false });
  await screen.findByText(/기기에 저장한 원본만/);
  expect(get).not.toHaveBeenCalled();
  update({ offline: false, activeError: '조회 실패' });
  fireEvent.click(await screen.findByRole('button', { name: 'Spring' }));
  expect(props.onRetry).toHaveBeenCalledOnce();
  expect(props.onOpen).not.toHaveBeenCalled();
});

it('identifies equal server save times across explicit offsets and local SQLite responses', () => {
  const utc = sharedPracticeDescription(saved);
  for (const createdAt of ['2026-09-01T08:15:00.000000', '2026-09-01T17:15:00+09:00']) {
    expect(sharedPracticeDescription({ ...saved, createdAt })).toBe(utc);
  }
});

it('keeps same-second copies distinct even after selecting and filtering the second copy', async () => {
  const other = { ...saved, id: 'different', tags: ['리허설'] };
  const { client } = mount({ activeId: other.id, activeName: other.name }, [saved, other]);
  const remove = vi.spyOn(client, 'delete').mockResolvedValue(undefined);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  const first = await screen.findByRole('button', { name: /Spring 삭제.*동명 버전 1\/2.*#합주/ });
  fireEvent.click(first);
  expect(remove).not.toHaveBeenCalled();
  expect(confirm.mock.calls[0]?.[0]).toMatch(/동명 버전 1\/2.*#합주/);
  change('이 악보에서 버전 찾기', '#리허설');
  expect(first).not.toBeInTheDocument();
  expect(button('Spring')).toHaveAccessibleDescription(/동명 버전 2\/2/);
  fireEvent.click(button(/Spring 삭제.*동명 버전 2\/2.*#리허설/));
  expect(confirm.mock.calls[1]?.[0]).toMatch(/동명 버전 2\/2.*#리허설/);
  expect(remove).toHaveBeenCalledExactlyOnceWith('/scores/score/practice-versions/different');
});

it('uses full deletion details and rechecks absence before leaving the currently active version', async () => {
  const { get, client, props } = mount({ activeId: 'saved', activeName: 'Spring' });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  const remove = vi.spyOn(client, 'delete').mockRejectedValue(new ApiError(404, {}));
  const deletion = await screen.findByRole('button', {
    name: /Spring 삭제 · Viola.pdf · 4마디부터 · 75% · 2026/,
  });
  fireEvent.click(deletion);
  expect(remove).not.toHaveBeenCalled();
  expect(confirm.mock.calls[0]?.[0]).toContain('모든 단원');
  get.mockResolvedValue([]);
  fireEvent.click(deletion);
  await waitFor(() => expect(props.onOpen).toHaveBeenCalledWith());
  expect(get.mock.calls[1]?.[0]).toBe('/scores/score/practice-versions');
});

it('keeps the active version after an unconfirmed deletion when the next list still contains it', async () => {
  const { client, props } = mount({ activeId: 'saved', activeName: 'Spring' });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  vi.spyOn(client, 'delete').mockRejectedValue(new ApiError(500, {}));
  fireEvent.click(await screen.findByRole('button', { name: /Spring 삭제/ }));
  await screen.findByText(/아직 목록에 남아 있습니다/);
  expect(await screen.findByRole('button', { name: 'Spring' })).toBeDisabled();
  expect(props.onOpen).not.toHaveBeenCalled();
});

it('never returns to a previous score when its pending delete response arrives after unmount', async () => {
  const { client, props, unmount } = mount({ activeId: 'saved', activeName: 'Spring' });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  let finish!: () => void;
  vi.spyOn(client, 'delete').mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(await screen.findByRole('button', { name: /Spring 삭제/ }));
  unmount();
  await act(async () => finish());
  expect(props.onOpen).not.toHaveBeenCalled();
});

it('never navigates back when a delayed deletion finishes after a different version opens', async () => {
  const { client, props, update } = mount({ activeId: 'saved', activeName: 'Spring' });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  let finish!: () => void;
  vi.spyOn(client, 'delete').mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(await screen.findByRole('button', { name: /Spring 삭제/ }));
  update({ activeId: 'new', activeName: 'Different' });
  await act(async () => finish());
  expect(props.onOpen).not.toHaveBeenCalled();
});
