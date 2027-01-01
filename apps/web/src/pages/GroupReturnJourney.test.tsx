import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from '@feelmyrythm/ui';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../lib/api';
import { GroupPracticeLibraryPage } from './GroupPracticeLibraryPage';
import { LoginPage } from './LoginPage';
import { PracticePage } from './PracticePage';

const auth = vi.hoisted(() => ({
  user: null as null | { id: string },
  client: { get: vi.fn(), post: vi.fn() },
  login: vi.fn(),
}));
vi.mock('../lib/auth', () => ({ useAuth: () => auth }));
vi.mock('../components/GoogleSignInButton', () => ({ GoogleSignInButton: () => null }));

beforeEach(() => {
  vi.resetAllMocks();
  auth.user = null;
  auth.login.mockImplementation(async () => {
    auth.user = { id: 'group-journey-member' };
  });
});
afterEach(cleanup);

function CurrentPath() {
  const location = useLocation();
  return <output data-testid="current">{location.pathname + location.search}</output>;
}

async function loginFrom(url: string, link: string) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <ToastProvider>
        <CurrentPath />
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/dashboard/groups/:groupId/practice-versions"
            element={<GroupPracticeLibraryPage />}
          />
          <Route path="/practice/:repertoireItemId" element={<PracticePage />} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  );
  expect(auth.client.get).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: '일지 저장' })).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: link }));
  expect(screen.getByTestId('current')).toHaveTextContent('/login');
  fireEvent.change(screen.getByLabelText('이메일'), { target: { value: 'player@example.test' } });
  fireEvent.change(screen.getByLabelText('비밀번호'), { target: { value: 'example-only-412' } });
  fireEvent.click(screen.getByRole('button', { name: '로그인' }));
  await waitFor(() => expect(screen.getByTestId('current').textContent).toEqual(url));
  expect(auth.login).toHaveBeenCalledOnce();
}

it.each([200, 403, 404])(
  'restores the same group filters and cursor after login for a %i response',
  async (status) => {
    const query = '?q=Spring&kind=part&tag=night&cursor=next';
    if (status === 200)
      auth.client.get.mockResolvedValue({
        groupName: 'Chamber',
        availableTags: ['night'],
        versions: [],
        nextCursor: null,
      });
    else auth.client.get.mockRejectedValue(new ApiError(status, { detail: 'not permitted' }));
    await loginFrom('/dashboard/groups/group/practice-versions' + query, '로그인');
    if (status === 200) {
      expect(await screen.findByText('검색 조건에 맞는 연습 버전이 없습니다.')).toBeVisible();
      expect(screen.getByRole('searchbox')).toHaveValue('Spring');
      expect(screen.getByLabelText('악보 구분')).toHaveValue('part');
      expect(screen.getByRole('tab', { name: '#night' })).toHaveAttribute('aria-selected', 'true');
    } else {
      expect(await screen.findByRole('alert')).toHaveTextContent(
        '이 그룹의 연습 버전을 열 수 없습니다.',
      );
      expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
      expect(screen.queryByText('검색 조건에 맞는 연습 버전이 없습니다.')).toBeNull();
    }
    expect(auth.client.get).toHaveBeenCalledExactlyOnceWith(
      '/groups/group/practice-versions' + query,
      expect.any(AbortSignal),
    );
  },
);

it('posts a team journal entry only to the requested song after login', async () => {
  auth.client.get.mockImplementation(async (path: string) => {
    if (path === '/repertoire/group-song') return { projectId: 'project' };
    if (path === '/projects/project') return { groupId: 'group' };
    if (path === '/repertoire/group-song/access') return { role: 'member' };
    if (
      [
        '/repertoire/group-song/logs',
        '/repertoire/group-song/todos',
        '/groups/group/members',
      ].includes(path)
    )
      return [];
    throw new Error('unexpected journal path');
  });
  auth.client.post.mockResolvedValue({});
  await loginFrom('/practice/group-song?measure=5', '로그인 후 팀 일지 열기');
  await screen.findByText('아직 연습일지가 없습니다');
  fireEvent.change(screen.getByLabelText('오늘의 메모 (Markdown)'), {
    target: { value: '팀 메모' },
  });
  fireEvent.click(screen.getByRole('button', { name: '일지 저장' }));
  await screen.findByText('연습일지를 저장했습니다.');
  expect(auth.client.post).toHaveBeenCalledExactlyOnceWith('/repertoire/group-song/logs', {
    content: '팀 메모',
    anchors: [],
  });
});
