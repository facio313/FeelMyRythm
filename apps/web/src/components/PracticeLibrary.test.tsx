import { act, cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { localDb, type PracticeVersionSummary } from '../lib/localDb';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';
import { PracticeLabelConflict } from '../lib/practiceLabels';
import { PracticeLibrary } from './PracticeLibrary';

const score = {
  id: 'score',
  repertoireItemId: 'local',
  name: 'Quartet',
  kind: 'part',
  instrument: '첼로',
  mimeType: 'application/pdf',
  updatedAt: '2026-11-01',
  uploadStatus: 'ready',
} as const;
const initial: PracticeVersionSummary = {
  id: 'old',
  scoreId: score.id,
  name: '초견',
  group: '합창단',
  tags: ['레슨', '1, 2악장'],
  kind: 'full',
  instrument: '바이올린',
  startMeasure: 3,
  practiceSpeedPercent: 65,
  createdAt: '2026-10-02T11:05:00Z',
};

const base = {
  selectedId: score.id,
  scores: [score, { ...score, id: 'other', name: 'Other' }],
  disabled: false,
  canSave: true,
  withCountIn: true,
  onCountInChange: vi.fn(),
  onRemember: vi.fn(),
  onOpen: vi.fn(),
  onActiveVersionRenamed: vi.fn(),
  snapshot: () => ({
    tempoMap: createDefaultTempoMap(),
    selectedPartIds: [],
    startMeasure: 3,
    withCountIn: true,
    practiceSpeedPercent: 65,
    measureMap: { scoreId: score.id, measureNumberOffset: 8, updatedAt: '2026-10-01', regions: [] },
  }),
};
type Props = ComponentProps<typeof PracticeLibrary>;
let versions: PracticeVersionSummary[] = [];
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const fill = (name: string, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
const open = async (props: Partial<Props> = {}) => {
  const view = render(<PracticeLibrary {...base} {...props} />);
  fireEvent.click(screen.getByText('내 연습 라이브러리'));
  await screen.findByRole('button', { name: '버전 목록 새로고침' });
  return view;
};
beforeEach(() => {
  versions = [initial];
  vi.spyOn(localDb, 'listPracticeVersions').mockImplementation(async () => [...versions]);
  vi.spyOn(localDb, 'createPracticeVersion').mockImplementation(async (version) => {
    versions.unshift(version);
  });
  vi.spyOn(localDb, 'organizePracticeVersion').mockImplementation(async (id, labels) => {
    versions = versions.map((item) => (item.id === id ? { ...item, ...labels } : item));
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it('copies the active metadata and historical map, including a deliberately empty instrument', async () => {
  await open({ activeVersionId: initial.id, activeVersion: initial });
  expect(screen.getByText(/필기는 원본 악보/)).toBeVisible();
  fill('연습 버전 이름', '두번째');
  fill('태그', '"1, 2악장", "A""반"');
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: '#레슨' } });
  expect(button('초견 버전 열기')).toBeDisabled();
  fireEvent.click(button('현재 설정을 버전으로 저장'));
  fireEvent.click(await screen.findByRole('button', { name: '저장한 버전 보기' }));
  expect(button('두번째 버전 열기')).toBeVisible();
  expect(versions[0]).toMatchObject({
    instrument: '바이올린',
    kind: 'full',
    startMeasure: 3,
    practiceSpeedPercent: 65,
    tags: ['1, 2악장', 'A"반'],
    measureMap: { measureNumberOffset: 8 },
  });
  fireEvent.click(button('이전 검색 결과로 돌아가기'));
  expect(screen.getByRole('searchbox')).toHaveValue('#레슨');
  cleanup();
  await open({ activeVersionId: initial.id, activeVersion: { kind: 'full', instrument: '' } });
  fill('연습 버전 이름', '악기 없음');
  fireEvent.click(button('현재 설정을 버전으로 저장'));
  await screen.findByRole('button', { name: '악기 없음 버전 열기' });
  expect(versions[0]).toMatchObject({ instrument: '', kind: 'full' });
});

it('marks legacy instrument and type as current and never silently backfills them', async () => {
  const legacy = {
    id: 'old',
    scoreId: score.id,
    name: '예전',
    group: '',
    tags: [],
    createdAt: initial.createdAt,
  };
  versions = [legacy];
  await open({ activeVersionId: legacy.id, activeVersion: {} });
  expect(
    within(screen.getByRole('listitem')).getByText(/현재 원본 악기 첼로 · 현재 원본 파트보/),
  ).toBeVisible();
  fill('연습 버전 이름', '새 설정');
  const save = button('현재 설정을 버전으로 저장');
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: /현재 원본에서 가져오기/ }));
  fireEvent.click(save);
  await screen.findByRole('button', { name: '새 설정 버전 열기' });
  expect(versions[0]).toMatchObject({ instrument: '첼로', kind: 'part' });
});

it('does not allow a stale selection without its accompaniment or accept incomplete quoted tags', async () => {
  await open({ snapshot: () => ({ ...base.snapshot(), selectedPartIds: ['P2'] }) });
  fill('연습 버전 이름', '리허설');
  fill('태그', '"솔로, 합주');
  expect(button('현재 설정을 버전으로 저장')).toBeDisabled();
  expect(screen.getByText(/따옴표를 닫아/)).toBeVisible();
  fill('태그', '"솔로, 합주"');
  fireEvent.click(button('현재 설정을 버전으로 저장'));
  expect(await screen.findByText(/파트를 다시 선택하세요/)).toHaveTextContent('P2');
  expect(versions).toEqual([initial]);
});

it('distinguishes loading, failure, empty data, retry and changes made while collapsed', async () => {
  let finish = () => {};
  vi.spyOn(localDb, 'listPracticeVersions').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve([]);
      }),
  );
  render(<PracticeLibrary {...base} />);
  const summary = screen.getByText('내 연습 라이브러리');
  fireEvent.click(summary);
  await screen.findByText(/목록을 불러오는 중/);
  expect(screen.queryByText(/아직 이 기기/)).toBeNull();
  await act(async () => finish());
  await screen.findByText(/아직 이 기기/);
  vi.spyOn(localDb, 'listPracticeVersions').mockRejectedValueOnce(new Error('기기 오류'));
  fireEvent.click(button('버전 목록 새로고침'));
  expect(await screen.findByRole('alert')).toHaveTextContent('기기 오류');
  fireEvent.click(button('다시 시도'));
  await screen.findByRole('button', { name: '초견 버전 열기' });
  fireEvent.click(summary);
  await waitFor(() => expect(screen.queryByText('초견')).toBeNull());
  versions = [{ ...initial, name: '다른 창' }];
  fireEvent.click(summary);
  await screen.findByRole('button', { name: '다른 창 버전 열기' });
});

it('keeps a pending dialog escapable and a failed organization editable inside the dialog', async () => {
  let aborted = false;
  vi.spyOn(localDb, 'organizePracticeVersion')
    .mockRejectedValueOnce(new Error('다른 창이 지웠습니다.'))
    .mockImplementationOnce(
      (_id, _labels, _original, signal) =>
        new Promise<void>((_, reject) => {
          signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('cancelled'));
          });
        }),
    );
  await open();
  fireEvent.click(button('초견 버전 정리'));
  const dialog = screen.getByRole('dialog');
  fill('바꿀 버전 이름', '수정본');
  fireEvent.click(button('분류 저장'));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('다른 창이 지웠습니다.');
  expect(within(dialog).getByRole('textbox', { name: '바꿀 버전 이름' })).toHaveValue('수정본');
  fireEvent.click(button('분류 저장'));
  expect(within(dialog).getByRole('textbox', { name: '바꿀 태그' })).toBeDisabled();
  fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(aborted).toBe(true);
  await screen.findByText(/실제 저장 결과를 확인하세요/);
});

it('retains edits on a competing rename and requires an explicit field choice', async () => {
  const latest = { name: '다른 이름', group: '다른 그룹', tags: initial.tags };
  vi.spyOn(localDb, 'organizePracticeVersion').mockRejectedValueOnce(
    new PracticeLabelConflict(latest, { ...latest, name: '내 이름' }, ['name']),
  );
  await open();
  fireEvent.click(button('초견 버전 정리'));
  fill('바꿀 버전 이름', '내 이름');
  fireEvent.click(button('분류 저장'));
  await screen.findByRole('button', { name: /다른 창 값 사용 · 다른 이름/ });
  expect(button('분류 저장')).toBeDisabled();
  fireEvent.click(button('내 입력 사용 · 내 이름'));
  fireEvent.click(button('분류 저장'));
  await screen.findByRole('button', { name: '내 이름 버전 열기' });
  expect(versions[0]).toMatchObject({ name: '내 이름', group: '다른 그룹', tags: initial.tags });
});

it('keeps delete actions distinct when whitespace collapses in their accessible names', async () => {
  versions = [
    { ...initial, name: '두 번째' },
    { ...initial, id: 'space', name: '두  번째' },
  ];
  await open();
  expect(button(/두 번째 버전 삭제.*동명 버전 1\/2/)).toBeVisible();
  expect(button(/두 번째 버전 삭제.*동명 버전 2\/2/)).toBeVisible();
});

it('distinguishes two personal copies saved at the same instant before confirming deletion', async () => {
  versions = [initial, { ...initial, id: 'second', tags: ['공연'] }];
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  const remove = vi.spyOn(localDb, 'deletePracticeVersion').mockResolvedValue(undefined);
  await open();
  const first = await screen.findByRole('button', {
    name: /초견 버전 삭제.*동명 버전 1\/2.*#레슨/,
  });
  fireEvent.click(first);
  expect(confirm.mock.calls[0]?.[0]).toMatch(/동명 버전 1\/2.*#레슨/);
  expect(remove).not.toHaveBeenCalled();
  const second = button(/초견 버전 삭제.*동명 버전 2\/2.*#공연/);
  expect(screen.getAllByRole('button', { name: '초견 버전 열기' })[1]).toHaveAccessibleDescription(
    /동명 버전 2\/2.*#공연/,
  );
  fireEvent.click(second);
  expect(confirm.mock.calls[1]?.[0]).toMatch(/동명 버전 2\/2.*#공연/);
  expect(remove).toHaveBeenCalledExactlyOnceWith('second');
});

it('locks the input while creating and never navigates after a pending deletion is left behind', async () => {
  let finish = () => {};
  vi.spyOn(localDb, 'createPracticeVersion').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const view = await open({ activeVersionId: initial.id, activeVersion: initial });
  fill('연습 버전 이름', '합주');
  fireEvent.click(button('현재 설정을 버전으로 저장'));
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: '연습 버전 이름' })).toBeDisabled(),
  );
  expect(screen.getByRole('textbox', { name: '태그' })).toBeDisabled();
  await act(async () => finish());
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  const remove = vi.spyOn(localDb, 'deletePracticeVersion').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const target = await screen.findByRole('button', {
    name: /초견 버전 삭제 · Quartet.*3마디부터 · 속도 65%/,
  });
  fireEvent.click(target);
  expect(confirm.mock.calls[0]?.[0]).toContain('3마디부터 · 속도 65%');
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(target);
  expect(remove).toHaveBeenCalledExactlyOnceWith('old');
  view.unmount();
  await act(async () => finish());
  expect(base.onOpen).not.toHaveBeenCalled();
});

it('remembers the focused result and filters across scores without carrying the save form', async () => {
  versions = Array.from({ length: 26 }, (_, i) => ({
    ...initial,
    name: '모음 ' + i,
    id: 'v' + i,
    scoreId: i === 25 ? 'other' : 'score',
  }));
  let saved: Props['initialPosition'];
  const view = await open({
    onRemember: (p) => {
      saved = p;
    },
  });
  fill('연습 버전 이름', '다른 악보 이름');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '모음' } });
  fireEvent.click(screen.getByRole('tab', { name: '#레슨' }));
  fireEvent.click(button('다음 결과'));
  fireEvent.click(button('모음 25 버전 열기'));
  expect(base.onOpen).toHaveBeenCalledWith('other', 'v25');
  view.unmount();
  if (!saved) throw new Error('Result position was not retained');
  render(<PracticeLibrary {...base} selectedId="other" initialPosition={saved} />);
  await screen.findByRole('button', { name: '모음 25 버전 열기' });
  expect(screen.getByRole('listitem')).toHaveFocus();
  expect(screen.getByRole('searchbox')).toHaveValue('모음');
  expect(screen.getByRole('tab', { name: '#레슨' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('textbox', { name: '연습 버전 이름' })).toHaveValue('');
});
