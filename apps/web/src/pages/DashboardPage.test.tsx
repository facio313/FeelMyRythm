import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type * as UiPackage from '@feelmyrythm/ui';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectionFailure } from '../lib/requestTransport';
import { ApiError } from '../lib/api';

const notify = vi.hoisted(() => vi.fn());
const database = vi.hoisted(() => ({
  listTempoMaps: vi.fn(),
  listDownloads: vi.fn(),
}));
const auth = vi.hoisted(() => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
  user: null as { id: string; email: string; displayName: string } | null,
}));

vi.mock('../lib/localDb', () => ({
  localDb: database,
  listDownloads: database.listDownloads,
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

import { DashboardPage } from './DashboardPage';

afterEach(cleanup);

function renderPage() {
  return render(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

interface MemberFixture {
  userId: string;
  displayName: string;
  email: string;
  role: 'owner' | 'leader' | 'member';
  joinedAt: string;
}

function installMemberWorkspace(initialMembers: MemberFixture[]) {
  auth.user = {
    id: 'owner-1',
    email: 'owner@example.test',
    displayName: 'Owner',
  };
  let myRole: 'owner' | 'leader' | 'member' = 'owner';
  let members = initialMembers;
  auth.client.get.mockImplementation((path: string) => {
    if (path === '/groups') {
      return Promise.resolve([
        {
          id: 'group-1',
          name: 'Quartet',
          description: '',
          myRole,
          createdAt: '2026-08-14T00:00:00Z',
          updatedAt: '2026-08-14T00:00:00Z',
        },
      ]);
    }
    if (path === '/groups/group-1/members') {
      return Promise.resolve(members.map((member) => ({ ...member })));
    }
    if (path === '/groups/group-1/projects') return Promise.resolve([]);
    return Promise.reject(new Error(`Unexpected API path: ${path}`));
  });
  return {
    setMemberRole(userId: string, role: 'leader' | 'member') {
      members = members.map((member) => (member.userId === userId ? { ...member, role } : member));
    },
    setMyRole(role: 'owner' | 'leader' | 'member') {
      myRole = role;
    },
  };
}

it('lists just the active account downloads on transport failure and rechecks on reconnect', async () => {
  installMemberWorkspace([]);
  auth.client.get.mockRejectedValueOnce(connectionFailure(new TypeError('')));
  database.listDownloads.mockResolvedValueOnce([
    { id: 'map-1', tempo: 'Lento', scores: [], journal: false },
  ]);
  renderPage();
  expect(await screen.findByRole('link', { name: '템포맵 연습' })).toHaveAttribute(
    'href',
    '/?repertoire=map-1',
  );
  expect(database.listDownloads).toHaveBeenCalledWith({ userId: 'owner-1' });
  expect(screen.queryByRole('link', { name: /악보 [0-9]/ })).not.toBeInTheDocument();
  fireEvent(window, new Event('online'));
  expect(await screen.findByText('Quartet')).toBeVisible();
  expect(screen.queryByRole('link', { name: '템포맵 연습' })).not.toBeInTheDocument();
});

it.each([403, 404, 500])(
  'does not replace a workspace response %i with downloaded files',
  async (status) => {
    installMemberWorkspace([]);
    database.listDownloads.mockClear();
    auth.client.get.mockRejectedValueOnce(new ApiError(status, { detail: 'denied' }));
    renderPage();
    expect(await screen.findByText('denied')).toBeVisible();
    expect(database.listDownloads).not.toHaveBeenCalled();
  },
);

async function openMemberManager() {
  fireEvent.click(await screen.findByRole('button', { name: '멤버 관리' }));
  return screen.findByRole('dialog', { name: '멤버 관리' });
}

describe('DashboardPage local data states', () => {
  beforeEach(() => {
    database.listTempoMaps.mockReset();
    database.listTempoMaps.mockResolvedValue([]);
    auth.user = null;
    auth.client.get.mockReset();
    auth.client.post.mockReset();
    auth.client.patch.mockReset();
    auth.client.delete.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows a labelled loading state instead of a false zero before IndexedDB resolves', async () => {
    let resolveMaps: (maps: unknown[]) => void = () => undefined;
    database.listTempoMaps.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveMaps = resolve;
        }),
    );

    renderPage();
    expect(screen.getByText('이 기기의 연습 데이터를 확인하고 있습니다.')).toBeInTheDocument();
    expect(
      screen.getByText('저장된 템포맵 확인 중…').closest('[role="status"]'),
    ).not.toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('0')).not.toBeInTheDocument();

    await act(async () => resolveMaps([{}, {}]));
    expect(await screen.findByText('이 기기에서 확인한 개인 템포맵입니다.')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('로그인하지 않음')).toBeVisible();
    expect(screen.getByText(/JSON 파일로 백업하세요/)).toBeVisible();
    fireEvent(window, new Event('offline'));
    expect(screen.getByText(/네트워크 연결 끊김/)).toBeVisible();
  });

  it('shows the IndexedDB error inline and retries without requiring login', async () => {
    database.listTempoMaps
      .mockRejectedValueOnce(new Error('IndexedDB blocked'))
      .mockResolvedValueOnce([]);

    renderPage();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('IndexedDB blocked');
    expect(screen.getByText('이 기기의 연습 데이터를 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.getByText('개수를 확인할 수 없음')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(database.listTempoMaps).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('이 기기에서 확인한 개인 템포맵입니다.')).toBeInTheDocument();
    expect(screen.getByText('0')).toBeInTheDocument();
  });

  it('keeps healthy repertoire visible and retries only after reporting partial workspace data', async () => {
    auth.user = {
      id: 'user-1',
      email: 'player@example.test',
      displayName: 'Player',
    };
    let rootAttempts = 0;
    auth.client.get.mockImplementation((path: string) => {
      if (path === '/groups') {
        rootAttempts += 1;
        return Promise.resolve([
          {
            id: 'group-1',
            name: 'Quartet',
            description: '',
            myRole: 'owner',
            createdAt: '2026-08-14T00:00:00Z',
            updatedAt: '2026-08-14T00:00:00Z',
          },
        ]);
      }
      if (path === '/groups/group-1/members') return Promise.resolve([]);
      if (path === '/groups/group-1/projects') {
        return Promise.resolve([
          {
            id: 'project-good',
            groupId: 'group-1',
            name: 'Concert',
            description: '',
            createdAt: '2026-08-14T00:00:00Z',
            updatedAt: '2026-08-14T00:00:00Z',
          },
          {
            id: 'project-retry',
            groupId: 'group-1',
            name: 'Chamber',
            description: '',
            createdAt: '2026-08-14T00:00:00Z',
            updatedAt: '2026-08-14T00:00:00Z',
          },
        ]);
      }
      if (path === '/projects/project-good/repertoire') {
        return Promise.resolve([
          {
            id: 'repertoire-good',
            projectId: 'project-good',
            title: 'Healthy suite',
            composer: 'Composer',
            notes: '',
            currentTempoMapRevision: 1,
            scoreCount: 0,
            openTodoCount: 0,
            createdAt: '2026-08-14T00:00:00Z',
            updatedAt: '2026-08-14T00:00:00Z',
          },
        ]);
      }
      if (path === '/projects/project-retry/repertoire') {
        if (rootAttempts === 1) return Promise.reject(new Error('503 Service Unavailable'));
        return Promise.resolve([
          {
            id: 'repertoire-recovered',
            projectId: 'project-retry',
            title: 'Recovered quartet',
            composer: 'Composer',
            notes: '',
            currentTempoMapRevision: 1,
            scoreCount: 0,
            openTodoCount: 0,
            createdAt: '2026-08-14T00:00:00Z',
            updatedAt: '2026-08-14T00:00:00Z',
          },
        ]);
      }
      return Promise.reject(new Error(`Unexpected API path: ${path}`));
    });

    renderPage();

    expect(await screen.findByText('Healthy suite')).toBeInTheDocument();
    expect(screen.getByText('Chamber의 레퍼토리를 불러오지 못했습니다.')).toBeInTheDocument();
    const partialHeading = screen.getByRole('heading', {
      name: '일부 프로젝트 정보를 불러오지 못했습니다.',
    });
    const partialAlert = partialHeading.closest<HTMLElement>('[role="alert"]');
    expect(partialAlert).not.toBeNull();

    fireEvent.click(within(partialAlert!).getByRole('button', { name: '누락된 정보 다시 시도' }));

    expect(await screen.findByText('Recovered quartet')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: '일부 프로젝트 정보를 불러오지 못했습니다.' }),
      ).not.toBeInTheDocument(),
    );
    expect(auth.client.get.mock.calls.filter(([path]) => path === '/groups')).toHaveLength(2);
  });
});

describe('DashboardPage member mutation gate', () => {
  const alice: MemberFixture = {
    userId: 'member-alice',
    displayName: 'Alice',
    email: 'alice@example.test',
    role: 'member',
    joinedAt: '2026-08-14T00:00:00Z',
  };
  const bob: MemberFixture = {
    userId: 'member-bob',
    displayName: 'Bob',
    email: 'bob@example.test',
    role: 'leader',
    joinedAt: '2026-08-14T00:00:00Z',
  };

  beforeEach(() => {
    database.listTempoMaps.mockReset();
    database.listTempoMaps.mockResolvedValue([]);
    auth.client.get.mockReset();
    auth.client.post.mockReset();
    auth.client.patch.mockReset();
    auth.client.delete.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('keeps a failed creation inside the form until the input changes or is retried', async () => {
    installMemberWorkspace([alice]);
    auth.client.post
      .mockRejectedValueOnce(new Error('연결을 확인하세요.'))
      .mockResolvedValueOnce({});
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '새 그룹' }));
    const input = screen.getByLabelText('그룹 이름');
    fireEvent.change(input, { target: { value: '새 앙상블' } });
    fireEvent.click(screen.getByRole('button', { name: '만들기' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('연결을 확인하세요.');
    expect(input).toHaveAccessibleDescription(/연결을 확인하세요/);
    expect(input).toHaveValue('새 앙상블');
    fireEvent.change(input, { target: { value: '날개 앙상블' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(auth.client.post).toHaveBeenCalledTimes(2);
  });

  it.each([
    [new ApiError(503, { detail: 'untranslated upstream error' }), '서버'],
    [connectionFailure(new TypeError('Failed to fetch')), '연결'],
    [new ApiError(422, { detail: 'invalid value' }), '입력'],
  ] as const)('keeps an actionable creation error for %s', async (failure, reason) => {
    installMemberWorkspace([]);
    auth.client.post.mockRejectedValueOnce(failure).mockResolvedValueOnce({});
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '새 그룹' }));
    const input = screen.getByLabelText('그룹 이름');
    fireEvent.change(input, { target: { value: '나무 앙상블' } });
    const save = screen.getByRole('button', { name: '만들기' });
    fireEvent.click(save);
    const error = await screen.findByRole('alert');
    expect(error).toHaveTextContent(reason);
    expect(error).not.toHaveTextContent(failure.message);
    expect(input).toHaveAccessibleDescription(/다시/);
    expect(input).toHaveValue('나무 앙상블');
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(auth.client.post.mock.calls).toEqual([
      ['/groups', { name: '나무 앙상블' }],
      ['/groups', { name: '나무 앙상블' }],
    ]);
  });

  it('keeps editing the same project after a service failure, including the memo', async () => {
    installMemberWorkspace([]);
    auth.client.get.mockImplementation(async (path: string) => {
      if (path === '/groups')
        return [{ id: 'group', name: 'Quartet', myRole: 'owner', description: '' }];
      if (path === '/groups/group/projects')
        return [{ id: 'one', groupId: 'group', name: '합주', description: '봄' }];
      return [];
    });
    auth.client.patch
      .mockRejectedValueOnce(new ApiError(503, { detail: 'service down' }))
      .mockResolvedValueOnce({});
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '합주 설정' }));
    const name = screen.getByLabelText('이름');
    const memo = screen.getByLabelText('설명 / 메모');
    const save = screen.getByRole('button', { name: '저장' });
    fireEvent.change(name, { target: { value: '정기 연주회' } });
    fireEvent.change(memo, { target: { value: '가을' } });
    fireEvent.click(save);
    expect(await screen.findByRole('alert')).toHaveTextContent(/서버.*다시/);
    expect(name).toHaveAccessibleDescription(/서버/);
    expect(memo).toHaveAccessibleDescription(/서버/);
    expect(name).toHaveValue('정기 연주회');
    expect(memo).toHaveValue('가을');
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(auth.client.patch).toHaveBeenCalledTimes(2);
    expect(auth.client.patch).toHaveBeenLastCalledWith('/projects/one', {
      name: '정기 연주회',
      description: '가을',
    });
  });

  it('confirms the immediate grant with identity, group and role and preserves a cancelled form', async () => {
    installMemberWorkspace([alice]);
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    auth.client.post.mockResolvedValue({});
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '멤버 즉시 추가' }));
    fireEvent.change(screen.getByLabelText('멤버 이메일'), {
      target: { value: 'player@example.test' },
    });
    fireEvent.change(screen.getByLabelText('역할'), { target: { value: 'leader' } });
    const submit = screen.getByRole('button', { name: '이메일과 역할 확인' });
    fireEvent.click(submit);
    expect(confirm.mock.calls[0]?.[0]).toMatch(/player@example.test.*Quartet.*리더.*즉시/);
    expect(auth.client.post).not.toHaveBeenCalled();
    fireEvent.click(submit);
    await waitFor(() =>
      expect(auth.client.post).toHaveBeenCalledWith('/groups/group-1/members', {
        email: 'player@example.test',
        role: 'leader',
      }),
    );
  });

  it.each(['success', 'denied', 'failure'])(
    'keeps a different editor usable before and after a late %s',
    async (outcome) => {
      installMemberWorkspace([]);
      const first = deferred<unknown>();
      auth.client.patch.mockReturnValueOnce(first.promise);
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: '그룹 설정' }));
      fireEvent.click(screen.getByRole('button', { name: '저장' }));
      fireEvent.keyDown(document, { key: 'Escape' });
      fireEvent.click(await screen.findByRole('button', { name: '그룹 설정' }));
      expect(screen.getByLabelText('이름')).toBeDisabled();
      fireEvent.keyDown(document, { key: 'Escape' });
      fireEvent.click(await screen.findByRole('button', { name: '첫 프로젝트 만들기' }));
      const project = screen.getByLabelText('이름');
      expect(project).toBeEnabled();
      fireEvent.change(project, { target: { value: '다음 프로젝트' } });
      const save = screen.getByRole('button', { name: '저장' });
      expect(save).toBeEnabled();
      project.focus();
      await act(async () => {
        if (outcome === 'success') first.resolve({});
        else if (outcome === 'denied') first.reject(new ApiError(403, {}));
        else first.reject(new Error('다른 요청의 실패'));
      });
      expect(project).toHaveFocus();
      expect(project).toHaveValue('다음 프로젝트');
      expect(project).toBeEnabled();
      expect(save).toBeEnabled();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(auth.client.patch).toHaveBeenCalledOnce();
    },
  );

  it('releases only the completed edit when a second submission is still in flight', async () => {
    installMemberWorkspace([]);
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    auth.client.patch.mockReturnValueOnce(first.promise);
    auth.client.post.mockReturnValueOnce(second.promise);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '그룹 설정' }));
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: '첫 프로젝트 만들기' }));
    const project = screen.getByLabelText('이름');
    fireEvent.change(project, { target: { value: '새 연주' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(auth.client.post).toHaveBeenCalledWith(
      '/groups/group-1/projects',
      expect.objectContaining({ name: '새 연주' }),
    );
    await act(async () => first.resolve({}));
    expect(project).toBeDisabled();
    fireEvent.submit(project.closest('form')!);
    expect(auth.client.post).toHaveBeenCalledOnce();
    await act(async () => second.resolve({}));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    [404, 'registered user not found', '가입한 계정을 찾지 못했습니다'],
    [409, 'user must verify their email before joining a group', '이메일 인증을 마친 뒤'],
    [409, 'user is already a member', '이미 참여 중인 멤버'],
  ] as const)(
    'explains member addition failure %s %s and keeps the address for retry',
    async (status, detail, hint) => {
      installMemberWorkspace([]);
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      notify.mockClear();
      auth.client.post
        .mockRejectedValueOnce(new ApiError(status, { detail }))
        .mockResolvedValueOnce({});
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: '멤버 즉시 추가' }));
      const email = screen.getByLabelText('멤버 이메일');
      fireEvent.change(email, { target: { value: 'candidate@example.test' } });
      fireEvent.click(screen.getByRole('button', { name: '이메일과 역할 확인' }));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(hint);
      expect(alert).not.toHaveTextContent('candidate@example.test');
      expect(email).toHaveValue('candidate@example.test');
      fireEvent.click(screen.getByRole('button', { name: '이메일과 역할 확인' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(notify).toHaveBeenCalledWith({ title: '멤버를 즉시 추가했습니다.', tone: 'success' });
    },
  );

  it('labels duplicate project names and only deletes the confirmed project once', async () => {
    installMemberWorkspace([]);
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const deletion = deferred<void>();
    auth.client.delete.mockReturnValue(deletion.promise);
    let projects = ['one', 'two'];
    auth.client.get.mockImplementation(async (url: string) => {
      if (url === '/groups')
        return [{ id: 'group-1', name: 'Quartet', myRole: 'owner', description: '' }];
      if (url.endsWith('/projects'))
        return projects.map((id) => ({ id, groupId: 'group-1', name: '합주', description: '' }));
      if (url.endsWith('/members') || url.endsWith('/repertoire')) return [];
      throw new Error(url);
    });
    renderPage();
    const second = await screen.findByRole('button', { name: '합주 (2/2) 삭제' });
    const first = screen.getByRole('button', { name: '합주 (1/2) 삭제' });
    fireEvent.click(second);
    expect(auth.client.delete).not.toHaveBeenCalled();
    expect(confirm.mock.calls[0]?.[0]).toMatch(
      /Quartet › 합주 \(2\/2\)[\s\S]*악보.*일지.*할 일.*필기.*반주.*그룹 연습 버전/,
    );
    fireEvent.click(second);
    expect(second).toBeDisabled();
    expect(first).toBeEnabled();
    fireEvent.click(second);
    expect(auth.client.delete).toHaveBeenCalledExactlyOnceWith('/projects/two');
    projects = ['one'];
    await act(async () => deletion.resolve());
    expect(await screen.findByRole('button', { name: '합주 삭제' })).toBeEnabled();
  });

  it.each(['owner', 'leader', 'member'])(
    'offers only available next actions for empty %s workspaces',
    async (role) => {
      installMemberWorkspace([]);
      auth.client.get.mockImplementation(async (url: string) => {
        if (url === '/groups')
          return ['empty', 'with'].map((id) => ({ id, name: id, myRole: role, description: '' }));
        if (url === '/groups/with/projects')
          return [{ id: 'concert', groupId: 'with', name: 'Concert', description: '' }];
        return [];
      });
      renderPage();
      await screen.findByText('Concert');
      if (role === 'member') {
        expect(screen.getByText(/리더가 프로젝트를 만들면/)).toBeVisible();
        expect(screen.getByText(/리더가 첫 곡을 추가하면/)).toBeVisible();
        expect(
          screen.queryByRole('button', { name: /첫 프로젝트 만들기|첫 레퍼토리 추가/ }),
        ).toBeNull();
      } else {
        fireEvent.click(screen.getByRole('button', { name: '첫 프로젝트 만들기' }));
        expect(screen.getByRole('dialog', { name: '새 프로젝트' })).toBeVisible();
        fireEvent.keyDown(document, { key: 'Escape' });
        fireEvent.click(screen.getByRole('button', { name: '첫 레퍼토리 추가' }));
        expect(screen.getByLabelText('작곡가')).toBeEnabled();
      }
    },
  );

  it('labels missing composers and counts mixed project, title and composer text by code point', async () => {
    installMemberWorkspace([]);
    auth.client.get.mockImplementation(async (url: string) => {
      if (url === '/groups')
        return [{ id: 'group', name: 'Group', myRole: 'leader', description: '' }];
      if (url === '/groups/group/projects')
        return [{ id: 'concert', groupId: 'group', name: 'Concert', description: '' }];
      if (url === '/projects/concert/repertoire')
        return ['', '    ', '  작곡자  '].map((composer, i) => ({
          id: 's' + i,
          projectId: 'concert',
          title: '곡' + i,
          composer,
          scoreCount: 0,
          openTodoCount: 0,
          notes: '',
        }));
      return [];
    });
    renderPage();
    await screen.findByText('곡2');
    expect(screen.getAllByText('작곡가 미입력 · 악보 0 · 할 일 0')).toHaveLength(2);
    expect(screen.getByText('작곡자 · 악보 0 · 할 일 0')).toBeVisible();
    const checkLength = (label: string, n: number) => {
      const field = screen.getByLabelText(label);
      const save = screen.getByRole('button', { name: '저장' });
      const limit = '한'.repeat(n - 3) + '음\u0301🎵';
      fireEvent.change(field, { target: { value: limit + 'x' } });
      expect(save).toBeDisabled();
      fireEvent.change(field, { target: { value: ' ' + limit + ' ' } });
      expect(save).toBeEnabled();
    };
    fireEvent.click(screen.getByRole('button', { name: 'Concert 설정' }));
    checkLength('이름', 180);
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: '곡1 설정' }));
    checkLength('이름', 255);
    checkLength('작곡가', 180);
  });

  it('keeps the member address out of permission alerts and refreshes group access', async () => {
    installMemberWorkspace([]);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const email = 'candidate@example.test';
    notify.mockClear();
    auth.client.post.mockRejectedValueOnce(new ApiError(403, { detail: email }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '멤버 즉시 추가' }));
    fireEvent.change(screen.getByLabelText('멤버 이메일'), { target: { value: email } });
    fireEvent.click(screen.getByRole('button', { name: '이메일과 역할 확인' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(auth.client.get.mock.calls.filter(([url]) => url === '/groups')).toHaveLength(2),
    );
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ description: expect.stringContaining('그룹 소유자 권한') }),
    );
    expect(JSON.stringify(notify.mock.calls)).not.toContain(email);
  });

  it('lets the owner act on a healthy group while another is pending, then cancels on exit', async () => {
    installMemberWorkspace([]);
    let delayed: AbortSignal | undefined;
    auth.client.get.mockImplementation(async (url: string, signal: AbortSignal) => {
      if (url === '/groups')
        return ['late', 'ready'].map((id) => ({ id, name: id, myRole: 'owner', description: '' }));
      if (url === '/groups/late/projects') {
        delayed = signal;
        return new Promise(() => {});
      }
      return [];
    });
    const view = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '그룹 설정' }));
    expect(screen.getByLabelText('이름')).toHaveValue('ready');
    expect(delayed?.aborted).toBe(false);
    view.unmount();
    expect(delayed?.aborted).toBe(true);
  });

  async function startDeletion(path: string, button: string) {
    installMemberWorkspace([]);
    notify.mockClear();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const response = deferred<void>();
    auth.client.delete.mockReturnValue(response.promise);
    let gone = false;
    auth.client.get.mockImplementation(async (url: string) => {
      if (url === '/groups')
        return gone && path.startsWith('/groups/')
          ? []
          : [{ id: 'group-1', name: 'Quartet', description: '', myRole: 'owner' }];
      if (url.endsWith('/members')) return [];
      if (url.endsWith('/projects'))
        return gone && path.startsWith('/projects/')
          ? []
          : [{ id: 'project-1', groupId: 'group-1', name: '합주', description: '' }];
      if (url.endsWith('/repertoire'))
        return gone
          ? []
          : [
              {
                id: 'song-1',
                projectId: 'project-1',
                title: '사중주',
                notes: '',
                composer: '',
                scoreCount: 0,
                openTodoCount: 0,
              },
            ];
      throw new Error(url);
    });
    renderPage();
    await screen.findByText('사중주');
    if (button === '그룹 삭제') fireEvent.click(screen.getByRole('button', { name: '그룹 설정' }));
    fireEvent.click(screen.getByRole('button', { name: button }));
    expect(auth.client.delete).toHaveBeenCalledWith(path);
    expect(screen.getByRole('button', { name: button })).toBeDisabled();
    return async () => {
      gone = true;
      await act(async () => response.reject(new ApiError(404, { detail: 'already absent' })));
    };
  }

  it.each([
    ['/groups/group-1', '그룹 삭제'],
    ['/projects/project-1', '합주 삭제'],
    ['/repertoire/song-1', '사중주 삭제'],
  ])('drops the stale editor and refreshes on an already removed %s', async (path, button) => {
    const finish = await startDeletion(path, button);
    if (button !== '그룹 삭제')
      fireEvent.click(screen.getByRole('button', { name: button.replace('삭제', '설정') }));
    expect(screen.getByRole('dialog')).toBeVisible();
    await finish();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText('사중주')).toBeNull();
    expect(auth.client.get.mock.calls.filter(([url]) => url === '/groups')).toHaveLength(2);
    expect(auth.client.delete).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ tone: 'info', title: expect.stringContaining('목록을 다시 확인') }),
    );
  });

  it('keeps an unrelated edit opened while a project deletion is pending', async () => {
    const finish = await startDeletion('/projects/project-1', '합주 삭제');
    fireEvent.click(screen.getByRole('button', { name: '그룹 설정' }));
    fireEvent.change(screen.getByDisplayValue('Quartet'), { target: { value: '수정 중' } });
    await finish();
    await waitFor(() => expect(screen.queryByText('사중주')).toBeNull());
    expect(screen.getByDisplayValue('수정 중')).toBeVisible();
    expect(screen.getByRole('button', { name: '그룹 삭제' })).toBeEnabled();
  });

  it('keeps a current group form retryable after a failed delete', async () => {
    installMemberWorkspace([]);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    auth.client.delete.mockRejectedValueOnce(new ApiError(500, { detail: 'server busy' }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '그룹 설정' }));
    fireEvent.click(screen.getByRole('button', { name: '그룹 삭제' }));
    await waitFor(() =>
      expect(auth.client.get.mock.calls.filter(([path]) => path === '/groups')).toHaveLength(2),
    );
    expect(screen.getByRole('button', { name: '그룹 삭제' })).toBeEnabled();
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ tone: 'danger', description: 'server busy' }),
    );
  });

  it('guards deletion and ownership transfer, then offers the former owner a voluntary exit', async () => {
    const workspace = installMemberWorkspace([alice]);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const transfer = deferred<unknown>();
    auth.client.post.mockReturnValueOnce(transfer.promise);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '그룹 설정' }));
    fireEvent.click(screen.getByRole('button', { name: '그룹 삭제' }));
    expect(confirm.mock.calls[0]?.[0]).toMatch(/Quartet.*\n.*악보.*연습 일지.*그룹 연습 버전/);
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(auth.client.delete).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    await openMemberManager();
    const give = screen.getByRole('button', { name: 'Alice에게 소유권 이전' });
    fireEvent.click(give);
    expect(auth.client.post).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(give);
    expect(give).toBeDisabled();
    expect(auth.client.post).toHaveBeenCalledWith('/groups/group-1/ownership', {
      newOwnerId: 'member-alice',
    });
    workspace.setMyRole('leader');
    await act(async () => transfer.resolve({ myRole: 'leader' }));
    fireEvent.click(await screen.findByRole('button', { name: '그룹 나가기' }));
    await waitFor(() =>
      expect(auth.client.delete).toHaveBeenCalledWith('/groups/group-1/membership'),
    );
  });

  it('keeps the next editor open when an earlier response arrives and counts Unicode code points', async () => {
    installMemberWorkspace([alice]);
    const save = deferred<unknown>();
    auth.client.patch.mockReturnValueOnce(save.promise);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '그룹 설정' }));
    fireEvent.change(screen.getByLabelText('이름'), { target: { value: '🎵'.repeat(161) } });
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('이름'), { target: { value: '🎵'.repeat(160) } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(screen.getByRole('button', { name: '그룹 삭제' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: '첫 프로젝트 만들기' }));
    await act(async () => save.resolve({}));
    expect(screen.getByRole('dialog', { name: '새 프로젝트' })).toBeVisible();
    expect(screen.getByLabelText('이름')).toBeEnabled();
  });

  it('runs only one slow mutation for the same member and marks the whole row busy', async () => {
    const workspace = installMemberWorkspace([alice]);
    const request = deferred<void>();
    auth.client.patch.mockReturnValue(request.promise);

    renderPage();
    const dialog = await openMemberManager();
    const roleSelect = within(dialog).getByRole('combobox', { name: 'Alice 역할' });

    fireEvent.change(roleSelect, { target: { value: 'leader' } });

    const row = within(dialog).getByRole('group', { name: 'Alice 멤버 관리' });
    expect(row).toHaveAttribute('aria-busy', 'true');
    expect(within(row).getByRole('status')).toHaveTextContent('업데이트 중…');
    expect(roleSelect).toBeDisabled();
    expect(within(row).getByRole('button', { name: 'Alice 멤버 정보 업데이트 중' })).toBeDisabled();

    fireEvent.change(roleSelect, { target: { value: 'member' } });
    expect(auth.client.patch).toHaveBeenCalledTimes(1);
    expect(auth.client.patch).toHaveBeenCalledWith('/groups/group-1/members/member-alice', {
      role: 'leader',
    });

    workspace.setMemberRole('member-alice', 'leader');
    await act(async () => request.resolve());

    const reloadedSelect = await screen.findByRole('combobox', { name: 'Alice 역할' });
    await waitFor(() => expect(reloadedSelect).toBeEnabled());
    expect(reloadedSelect).toHaveValue('leader');
  });

  it('allows mutations for different members to remain concurrent', async () => {
    const workspace = installMemberWorkspace([alice, bob]);
    const aliceRequest = deferred<void>();
    const bobRequest = deferred<void>();
    auth.client.patch.mockImplementation((path: string) =>
      path.endsWith('member-alice') ? aliceRequest.promise : bobRequest.promise,
    );

    renderPage();
    const dialog = await openMemberManager();
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Alice 역할' }), {
      target: { value: 'leader' },
    });
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Bob 역할' }), {
      target: { value: 'member' },
    });

    expect(auth.client.patch).toHaveBeenCalledTimes(2);
    expect(within(dialog).getByRole('combobox', { name: 'Alice 역할' })).toBeDisabled();
    expect(within(dialog).getByRole('combobox', { name: 'Bob 역할' })).toBeDisabled();

    workspace.setMemberRole('member-alice', 'leader');
    workspace.setMemberRole('member-bob', 'member');
    await act(async () => {
      aliceRequest.resolve();
      bobRequest.resolve();
    });

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Alice 역할' })).toBeEnabled();
      expect(screen.getByRole('combobox', { name: 'Bob 역할' })).toBeEnabled();
    });
  });

  it('releases a failed member gate so the same action can be retried', async () => {
    const workspace = installMemberWorkspace([alice]);
    const firstRequest = deferred<void>();
    const retryRequest = deferred<void>();
    auth.client.patch
      .mockReturnValueOnce(firstRequest.promise)
      .mockReturnValueOnce(retryRequest.promise);

    renderPage();
    await openMemberManager();
    fireEvent.change(screen.getByRole('combobox', { name: 'Alice 역할' }), {
      target: { value: 'leader' },
    });

    await act(async () => firstRequest.reject(new Error('network unavailable')));
    const retrySelect = await screen.findByRole('combobox', { name: 'Alice 역할' });
    await waitFor(() => expect(retrySelect).toBeEnabled());

    fireEvent.change(retrySelect, { target: { value: 'leader' } });
    expect(auth.client.patch).toHaveBeenCalledTimes(2);

    workspace.setMemberRole('member-alice', 'leader');
    await act(async () => retryRequest.resolve());
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Alice 역할' })).toHaveValue('leader'),
    );
  });

  it('closes member management and reloads authority after a permission failure', async () => {
    const workspace = installMemberWorkspace([alice]);
    auth.client.patch.mockImplementationOnce(() => {
      workspace.setMyRole('member');
      return Promise.reject(new ApiError(403, { detail: 'Permission changed' }));
    });

    renderPage();
    await openMemberManager();
    fireEvent.change(screen.getByRole('combobox', { name: 'Alice 역할' }), {
      target: { value: 'leader' },
    });

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '멤버 관리' })).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(auth.client.get.mock.calls.filter(([path]) => path === '/groups')).toHaveLength(2),
    );
    expect(screen.queryByRole('button', { name: '멤버 관리' })).not.toBeInTheDocument();
  });
});
