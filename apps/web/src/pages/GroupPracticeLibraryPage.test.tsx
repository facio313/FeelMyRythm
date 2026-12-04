import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { GroupPracticeLibraryPage } from './GroupPracticeLibraryPage';

const auth = vi.hoisted(() => ({ user: { id: 'member' }, client: { get: vi.fn() } }));
vi.mock('../lib/auth', () => ({ useAuth: () => auth }));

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
  expect(auth.client.get.mock.calls).toEqual([
    ['/groups/group/practice-versions'],
    ['/groups/group/practice-versions?q=%ED%94%BC%EC%95%84%EB%85%B8&kind=part'],
  ]);
});
