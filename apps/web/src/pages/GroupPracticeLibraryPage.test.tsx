import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GroupPracticeLibraryPage } from './GroupPracticeLibraryPage';

const auth = vi.hoisted(() => ({ user: { id: 'member' }, client: { get: vi.fn() } }));
vi.mock('../lib/auth', () => ({ useAuth: () => auth }));

beforeEach(() => {
  auth.client.get.mockReset();
});
afterEach(cleanup);

it('submits one group summary search and links directly to the matched saved version', async () => {
  const row = {
    id: 'saved',
    name: 'Finale',
    projectName: 'Quartet',
    repertoireTitle: 'Spring',
    repertoireId: 'piece',
    scoreId: 'score',
    scoreFilename: 'Spring.pdf',
    kind: 'part',
    instrument: 'Viola',
    hasSavedScoreMetadata: true,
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
  expect(auth.client.get.mock.calls).toEqual([
    ['/groups/group/practice-versions'],
    ['/groups/group/practice-versions?q=%ED%94%BC%EC%95%84%EB%85%B8&kind=part'],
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
  fireEvent.click(ensemble);
  await waitFor(() =>
    expect(auth.client.get).toHaveBeenLastCalledWith(
      '/groups/group/practice-versions?q=Finale&kind=part&tag=%ED%95%A9%EC%A3%BC',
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
      '/groups/group/practice-versions?tag=%ED%95%A9%EC%A3%BC&q=%ED%94%BC%EC%95%84%EB%85%B8&kind=part',
    ),
  );
});
