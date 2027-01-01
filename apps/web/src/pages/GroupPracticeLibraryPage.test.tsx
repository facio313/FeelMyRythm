import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GroupPracticeLibraryPage } from './GroupPracticeLibraryPage';

const auth = vi.hoisted(() => ({
  user: { id: 'member' } as { id: string } | null,
  client: { get: vi.fn() },
}));
vi.mock('../lib/auth', () => ({ useAuth: () => auth }));

beforeEach(() => {
  auth.user = { id: 'member' };
  auth.client.get.mockReset();
});
afterEach(cleanup);

it('sends only the live search on remount and cancels the request when leaving', async () => {
  const requests: AbortSignal[] = [];
  auth.client.get.mockImplementation((_path: string, signal: AbortSignal) => {
    requests.push(signal);
    return new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), {
        once: true,
      });
    });
  });
  const view = render(
    <StrictMode>
      <MemoryRouter initialEntries={['/dashboard/groups/group/practice-versions?q=Spring']}>
        <Routes>
          <Route
            path="/dashboard/groups/:groupId/practice-versions"
            element={<GroupPracticeLibraryPage />}
          />
        </Routes>
      </MemoryRouter>
    </StrictMode>,
  );
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]?.aborted).toBe(false);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Summer' } });
  fireEvent.click(screen.getByRole('button', { name: '검색' }));
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[0]?.aborted).toBe(true);
  expect(requests[1]?.aborted).toBe(false);
  view.unmount();
  expect(requests[1]?.aborted).toBe(true);
});

it('carries the full filter and cursor query through sign-in', () => {
  auth.user = null;
  function LoginTarget() {
    const state: unknown = useLocation().state;
    return <output>{JSON.stringify(state)}</output>;
  }
  const path = '/dashboard/groups/group/practice-versions?q=Spring&kind=part&tag=night&cursor=next';
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/dashboard/groups/:groupId/practice-versions"
          element={<GroupPracticeLibraryPage />}
        />
        <Route path="/login" element={<LoginTarget />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('link', { name: '로그인' }));
  expect(screen.getByText(JSON.stringify({ returnTo: path }))).toBeVisible();
  expect(auth.client.get).not.toHaveBeenCalled();
});

it('distinguishes identically named versions in the accessible link names before opening', async () => {
  const entry = {
    name: 'Take',
    projectName: '합주',
    repertoireTitle: '여름',
    repertoireId: 'song',
    scoreId: 'part',
    scoreFilename: '여름.pdf',
    kind: 'part',
    instrument: 'Viola',
    hasSavedScoreMetadata: true,
    tags: ['오후'],
    selectedPartIds: ['P1'],
    selectedPartNames: { P1: '피아노' },
    createdAt: '2026-05-01T14:30:00Z',
    startMeasure: 2,
    practiceLoop: { startMeasure: 2, endMeasure: 6, times: 3 },
    practiceSpeedPercent: 75,
  };
  auth.client.get.mockResolvedValueOnce({
    groupName: 'Strings',
    versions: [
      { ...entry, id: 'a' },
      { ...entry, id: 'same-second' },
      {
        ...entry,
        id: 'b',
        startMeasure: 5,
        practiceLoop: { startMeasure: 5, endMeasure: 10, times: 2 },
        practiceSpeedPercent: 85,
      },
      {
        ...entry,
        id: 'c',
        repertoireTitle: '겨울',
        repertoireId: 'other',
        scoreId: 'otherPart',
        scoreFilename: '겨울.pdf',
        startMeasure: 7,
        practiceLoop: null,
        practiceSpeedPercent: 90,
      },
    ],
    nextCursor: null,
  });
  render(
    <MemoryRouter initialEntries={['/dashboard/groups/group/practice-versions']}>
      <Routes>
        <Route
          path="/dashboard/groups/:groupId/practice-versions"
          element={<GroupPracticeLibraryPage />}
        />
      </Routes>
    </MemoryRouter>,
  );
  const twins = await screen.findAllByRole('link', {
    name: /Take 연습 버전 열기.*여름.*2–6마디 · 3회 · 75%/,
  });
  expect(twins).toHaveLength(2);
  expect(new Set(twins.map((link) => link.getAttribute('aria-label'))).size).toBe(2);
  expect(new Set(twins.map((link) => link.closest('li')?.textContent)).size).toBe(2);
  for (const [pattern, url, file] of [
    [
      /Take 연습 버전 열기.*여름.*2–6마디 · 3회 · 75%.*동명 버전 1\/4/,
      'song/scores/part?sharedPractice=a',
      '여름',
    ],
    [
      /Take 연습 버전 열기.*여름.*2–6마디 · 3회 · 75%.*동명 버전 2\/4/,
      'song/scores/part?sharedPractice=same-second',
      '여름',
    ],
    [
      /Take 연습 버전 열기.*여름.*5–10마디 · 2회 · 85%/,
      'song/scores/part?sharedPractice=b',
      '여름',
    ],
    [
      /Take 연습 버전 열기.*겨울.*7마디부터 · 90%/,
      'other/scores/otherPart?sharedPractice=c',
      '겨울',
    ],
  ] as const) {
    const link = await screen.findByRole('link', { name: pattern });
    expect(link).toHaveAttribute('href', '/repertoire/' + url);
    expect(link).toHaveAccessibleDescription(new RegExp(file + '.pdf.*Viola.*피아노.*오후'));
  }
});

it('submits one group summary search and links directly to the matched saved version', async () => {
  const row = {
    id: 'saved',
    name: 'Finale',
    startMeasure: 4,
    practiceLoop: { startMeasure: 4, endMeasure: 8, times: 2 },
    practiceSpeedPercent: 75,
    createdAt: '2026-05-01T14:30:00Z',
    projectName: 'Quartet',
    repertoireTitle: 'Spring',
    repertoireId: 'piece',
    scoreId: 'score',
    scoreFilename: 'Spring.pdf',
    kind: 'part',
    instrument: 'Viola',
    hasSavedScoreMetadata: true,
    tags: ['야간'],
    selectedPartIds: ['P2', 'legacy'],
    selectedPartNames: { P2: '피아노' },
  };
  auth.client.get
    .mockResolvedValueOnce({ groupName: 'Strings', versions: [], nextCursor: null })
    .mockResolvedValueOnce({ groupName: 'Strings', versions: [row], nextCursor: null });
  render(
    <MemoryRouter initialEntries={['/dashboard/groups/group/practice-versions']}>
      <Routes>
        <Route
          path="/dashboard/groups/:groupId/practice-versions"
          element={<GroupPracticeLibraryPage />}
        />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByText('이 그룹에 저장한 연습 버전이 없습니다.');
  fireEvent.change(screen.getByRole('searchbox', { name: '검색어' }), {
    target: { value: '피아노' },
  });
  fireEvent.change(screen.getByLabelText('악보 구분'), { target: { value: 'part' } });
  expect(auth.client.get).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '검색' }));
  await waitFor(() =>
    expect(screen.getByRole('link', { name: 'Finale 연습 버전 열기' })).toHaveAttribute(
      'href',
      '/repertoire/piece/scores/score?sharedPractice=saved',
    ),
  );
  expect(screen.getByText('반주 파트 · 피아노 (P2), legacy')).toBeVisible();
  expect(screen.getByText(/저장 당시 · 파트보 · Viola/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Finale 연습 버전 열기' })).toHaveAccessibleDescription(
    /Spring.*4–8마디 · 2회 · 75%.*2026.*Spring.pdf/,
  );
  expect(auth.client.get.mock.calls).toEqual([
    ['/groups/group/practice-versions', expect.any(AbortSignal)],
    [
      '/groups/group/practice-versions?q=%ED%94%BC%EC%95%84%EB%85%B8&kind=part',
      expect.any(AbortSignal),
    ],
  ]);
  auth.client.get.mockResolvedValueOnce({
    groupName: 'Strings',
    versions: [row],
    nextCursor: null,
  });
  fireEvent.change(screen.getByRole('searchbox', { name: '검색어' }), {
    target: { value: 'Spring' },
  });
  fireEvent.change(screen.getByLabelText('악보 구분'), { target: { value: 'full' } });
  fireEvent.click(screen.getByRole('button', { name: '야간 태그로 찾기' }));
  await screen.findByRole('link', { name: 'Finale 연습 버전 열기' });
  const expected =
    '/groups/group/practice-versions?q=Spring&kind=full&tag=' + encodeURIComponent('야간');
  expect(auth.client.get.mock.calls[2]).toEqual([expected, expect.any(AbortSignal)]);
  auth.client.get.mockResolvedValueOnce({ groupName: 'Strings', versions: [], nextCursor: null });
  fireEvent.click(screen.getByRole('button', { name: '검색' }));
  await screen.findByText('검색 조건에 맞는 연습 버전이 없습니다.');
  expect(auth.client.get.mock.calls.slice(2)).toEqual([
    [expected, expect.any(AbortSignal)],
    [expected, expect.any(AbortSignal)],
  ]);
});

it('browses tags with the keyboard, keeps focus during loading and clears the old page cursor', async () => {
  const data = {
    groupName: 'Strings',
    availableTags: ['합주', '봄'],
    versions: [],
    nextCursor: null,
  };
  let finish!: (value: typeof data) => void;
  auth.client.get
    .mockResolvedValueOnce(data)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(data);
  render(
    <MemoryRouter
      initialEntries={['/dashboard/groups/group/practice-versions?q=Finale&kind=part&cursor=old']}
    >
      <Routes>
        <Route
          path="/dashboard/groups/:groupId/practice-versions"
          element={<GroupPracticeLibraryPage />}
        />
      </Routes>
    </MemoryRouter>,
  );
  const all = await screen.findByRole('tab', { name: '전체' });
  const ensemble = screen.getByRole('tab', { name: '#합주' });
  act(() => all.focus());
  fireEvent.keyDown(all, { key: 'ArrowRight' });
  expect(ensemble).toHaveFocus();
  expect(auth.client.get).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByRole('searchbox', { name: '검색어' }), {
    target: { value: 'Rondo' },
  });
  fireEvent.change(screen.getByLabelText('악보 구분'), { target: { value: 'full' } });
  fireEvent.click(ensemble);
  await waitFor(() =>
    expect(auth.client.get).toHaveBeenLastCalledWith(
      '/groups/group/practice-versions?q=Rondo&kind=full&tag=%ED%95%A9%EC%A3%BC',
      expect.any(AbortSignal),
    ),
  );
  expect(ensemble).toHaveFocus();
  expect(ensemble).toHaveAttribute('aria-selected', 'true');
  await act(async () => finish(data));
  expect(screen.getByRole('tabpanel', { name: '#합주' })).toHaveTextContent('검색 조건에 맞는');
  fireEvent.change(screen.getByRole('searchbox', { name: '검색어' }), {
    target: { value: '피아노' },
  });
  fireEvent.click(screen.getByRole('button', { name: '검색' }));
  await waitFor(() =>
    expect(auth.client.get).toHaveBeenLastCalledWith(
      '/groups/group/practice-versions?tag=%ED%95%A9%EC%A3%BC&q=%ED%94%BC%EC%95%84%EB%85%B8&kind=full',
      expect.any(AbortSignal),
    ),
  );
});
