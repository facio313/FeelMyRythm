import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@feelmyrythm/ui';
import { PracticePage } from './PracticePage';
import { connectionFailure } from '../lib/requestTransport';
import { ApiError } from '../lib/api';
import { localDb } from '../lib/localDb';
import { readJournal, saveJournalDraft, updateJournal } from '../lib/practiceJournal';

const auth = vi.hoisted(() => ({
  user: null as null | { id: string },
  client: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn(), request: vi.fn() },
}));
vi.mock('../lib/auth', () => ({ useAuth: () => auth }));
const key = 'fmr.practice.local';
const log = {
  id: 'original',
  bodyMarkdown: '첫 연습',
  createdAt: '2025-01-01T00:00:00Z',
  authorDisplayName: '나',
  todos: [],
};
const values = new Map<string, string>();
function renderJournal() {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <PracticePage />
      </ToastProvider>
    </MemoryRouter>,
  );
}
beforeEach(async () => {
  await localDb.readPersonalJournal('local');
  await new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('feelmyrythm');
    open.onsuccess = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains('practiceLogs')) {
        db.close();
        resolve();
        return;
      }
      const tx = db.transaction('practiceLogs', 'readwrite');
      tx.objectStore('practiceLogs').delete('personal:local');
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error('Personal journal cleanup was aborted'));
      };
    };
    open.onerror = () => reject(open.error ?? new Error('Could not open the journal database'));
  });
  auth.user = null;
  values.clear();
  vi.stubGlobal('localStorage', {
    getItem: (id: string) => values.get(id) ?? null,
    setItem: (id: string, value: string) => values.set(id, value),
    removeItem: (id: string) => values.delete(id),
  });
  vi.clearAllMocks();
});
it('preserves a shared journal link through sign-in without opening the personal editor', async () => {
  function LoginTarget() {
    const state: unknown = useLocation().state;
    return <output>{JSON.stringify(state)}</output>;
  }
  values.set(key, JSON.stringify([log]));
  render(
    <MemoryRouter initialEntries={['/practice/group-song?measure=5']}>
      <Routes>
        <Route path="/practice/:repertoireItemId" element={<PracticePage />} />
        <Route path="/login" element={<LoginTarget />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(screen.queryByText('첫 연습')).toBeNull();
  expect(screen.queryByLabelText('오늘의 메모 (Markdown)')).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: '로그인 후 팀 일지 열기' }));
  expect(screen.getByText('{"returnTo":"/practice/group-song?measure=5"}')).toBeVisible();
  expect(values.has('fmr.practice.group-song')).toBe(false);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe('journal integrity', () => {
  const pendingKey = 'fmr.practice.interrupted.v1';
  const guestKey = JSON.stringify([null, 'local']);
  function mayReload() {
    return window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  }

  afterEach(() => {
    sessionStorage.removeItem(pendingKey);
    saveJournalDraft(guestKey, { body: '', measure: '', todos: {} });
  });

  it('protects each in-flight local journal write until commit or failure', async () => {
    expect(mayReload()).toBe(true);
    const first = updateJournal('local', () => [log]);
    let abort!: () => void;
    const paused = vi.spyOn(localDb, 'updatePersonalJournal').mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          abort = () => reject(new Error('concurrent removal'));
        }),
    );
    const second = updateJournal('local', () => []);
    try {
      expect(mayReload()).toBe(false);
      await first;
      expect(mayReload()).toBe(false);
    } finally {
      paused.mockRestore();
      abort();
      await expect(second).rejects.toThrow('concurrent removal');
    }
    expect(mayReload()).toBe(true);
    expect(await readJournal('local')).toEqual([log]);
  });

  it('recovers an interrupted guest save once as a draft without submitting it', async () => {
    const page = renderJournal();
    await screen.findByText('아직 연습일지가 없습니다');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '다시 이어 쓸 메모' } });
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '6' } });
    let abort!: () => void;
    const paused = vi.spyOn(localDb, 'updatePersonalJournal').mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          abort = () => reject(new DOMException('Tab closed', 'AbortError'));
        }),
    );
    try {
      fireEvent.click(screen.getByText('일지 저장'));
      expect(mayReload()).toBe(false);
      expect(sessionStorage.getItem(pendingKey)).toBeNull();
      window.dispatchEvent(new Event('pagehide'));
      page.unmount();
      saveJournalDraft(guestKey, { body: '', measure: '', todos: {} });
      renderJournal();
      await screen.findByText('이 탭에 남은 일지 초안을 불러왔습니다.');
      expect(screen.getByRole('textbox')).toHaveValue('다시 이어 쓸 메모');
      expect(screen.getByRole('spinbutton')).toHaveValue(6);
      expect(sessionStorage.getItem(pendingKey)).toBeNull();
      expect(paused).toHaveBeenCalledTimes(1);
      expect(await readJournal('local')).toEqual([]);
    } finally {
      await act(async () => abort());
      paused.mockRestore();
    }
  });

  it('does not resurrect an already committed and then removed note after a reload', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(log.createdAt));
    try {
      await updateJournal('local', () => [log]);
      const snapshot = await localDb.readPersonalJournalSnapshot('local');
      sessionStorage.setItem(
        pendingKey,
        JSON.stringify({
          revision: snapshot?.updatedAt,
          body: '사라진 기록',
          measure: '',
        }),
      );
      await updateJournal('local', (rows) => [
        { ...log, id: 'newer', bodyMarkdown: '사라진 기록' },
        ...rows,
      ]);
      await updateJournal('local', () => [log]);
      const current = await localDb.readPersonalJournalSnapshot('local');
      if (!snapshot || !current) throw new Error('Missing personal journal snapshot');
      expect(Date.parse(current.updatedAt)).toBeGreaterThan(Date.parse(snapshot.updatedAt));
    } finally {
      clock.mockRestore();
    }
    renderJournal();
    await screen.findByText('첫 연습');
    expect(screen.getByLabelText('오늘의 메모 (Markdown)')).toHaveValue('');
    expect(sessionStorage.getItem(pendingKey)).toBeNull();
    expect(await readJournal('local')).toEqual([log]);
  });

  it('keeps interrupted personal notes out of signed-in accounts', async () => {
    sessionStorage.setItem(
      pendingKey,
      JSON.stringify({
        revision: null,
        body: '익명의 개인 일지',
        measure: '',
      }),
    );
    auth.user = { id: 'signed-in' };
    renderJournal();
    await screen.findByText('아직 연습일지가 없습니다');
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(sessionStorage.getItem(pendingKey)).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '계정에서 작성' } });
    fireEvent.click(screen.getByText('일지 저장'));
    expect(mayReload()).toBe(false);
    window.dispatchEvent(new Event('pagehide'));
    expect(sessionStorage.getItem(pendingKey)).toBeNull();
    await screen.findByText('연습일지를 저장했습니다.');
    expect(mayReload()).toBe(true);
  });

  it('still commits a personal note when temporary tab storage is blocked', async () => {
    renderJournal();
    await screen.findByText('아직 연습일지가 없습니다');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '기기만 사용' } });
    const denied = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('No space', 'QuotaExceededError');
    });
    try {
      fireEvent.click(screen.getByText('일지 저장'));
      window.dispatchEvent(new Event('pagehide'));
      await screen.findByText('연습일지를 저장했습니다.');
      expect(denied).toHaveBeenCalled();
      expect((await readJournal('local'))[0]?.bodyMarkdown).toBe('기기만 사용');
      expect(mayReload()).toBe(true);
    } finally {
      denied.mockRestore();
    }
  });

  it('keeps notes committed by another tab before this tab saves', async () => {
    values.set(key, JSON.stringify([log]));
    renderJournal();
    await screen.findByText('첫 연습');
    values.set(key, JSON.stringify([{ ...log, id: 'parallel', bodyMarkdown: '다른 탭' }, log]));
    fireEvent.change(screen.getByLabelText('오늘의 메모 (Markdown)'), {
      target: { value: '이번 탭' },
    });
    fireEvent.click(screen.getByText('일지 저장'));
    await waitFor(() =>
      expect(
        (JSON.parse(values.get(key)!) as (typeof log)[]).map((entry) => entry.bodyMarkdown),
      ).toEqual(['이번 탭', '다른 탭', '첫 연습']),
    );
  });
  it.each(['{bad', '{}', '[null]'])('preserves unreadable journals (%s)', async (raw) => {
    values.set(key, raw);
    renderJournal();
    await screen.findByText('연습일지를 불러오지 못했습니다.');
    expect(screen.getByText('일지 저장').closest('button')).toBeDisabled();
    expect(values.get(key)).toBe(raw);
  });
  it('keeps task snapshots when the score page only supplies practice markers', async () => {
    const scope = { userId: 'owner' };
    const record = {
      id: 'a',
      repertoireId: 'r',
      authorId: 'auth',
      authorName: '작곡가',
      content: 'note',
      anchors: [],
      createdAt: log.createdAt,
      updatedAt: log.createdAt,
    };
    const task = { id: 'task', content: '복습', completed: false };
    await localDb.putPracticeLogs('r', [{ ...record, todos: [task] }], scope, [
      { ...task, id: 'independent' },
    ]);
    await localDb.putPracticeLogs('r', [{ ...record, content: 'new' }], scope);
    expect(await localDb.getPracticeLogSnapshot('r', scope)).toMatchObject({
      logs: [{ content: 'new', todos: [task] }],
      unlinkedTodos: [{ id: 'independent' }],
    });
    await localDb.putPracticeLogs('r', [{ ...record, todos: [] }], scope, []);
    expect(await localDb.getPracticeLogSnapshot('r', scope)).toMatchObject({
      logs: [{ todos: [] }],
      unlinkedTodos: [],
    });
  });
  it('restores scoped drafts across score navigation and preserves edits during saving', async () => {
    auth.user = { id: 'one' };
    auth.client.get.mockResolvedValue([]);
    let finish!: () => void;
    auth.client.post.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const page = renderTeam();
    await screen.findByText('아직 연습일지가 없습니다');
    fireEvent.change(screen.getByLabelText('오늘의 메모 (Markdown)'), {
      target: { value: '작성 중' },
    });
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '4' } });
    page.unmount();
    auth.user = { id: 'two' };
    const other = renderTeam();
    await screen.findByText('아직 연습일지가 없습니다');
    expect(screen.getByRole('textbox')).toHaveValue('');
    other.unmount();
    auth.user = { id: 'one' };
    renderTeam();
    await screen.findByText('아직 연습일지가 없습니다');
    expect(screen.getByRole('textbox')).toHaveValue('작성 중');
    expect(screen.getByRole('spinbutton')).toHaveValue(4);
    fireEvent.click(screen.getByText('일지 저장'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '다음 기록' } });
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '5' } });
    finish();
    await screen.findByText('연습일지를 저장했습니다.');
    expect(screen.getByRole('textbox')).toHaveValue('다음 기록');
    expect(screen.getByRole('spinbutton')).toHaveValue(5);
  });
});

it('edits a local journal and one task without replacing other work, then deletes only that task', async () => {
  const first = {
    id: 't1',
    content: '활',
    dueDate: '2027-02-01',
    assigneeDisplayName: '나',
    completed: true,
  };
  const other = { id: 't2', content: '박자', completed: false };
  values.set(key, JSON.stringify([{ ...log, measureNumber: 2, todos: [first, other] }]));
  renderJournal();
  fireEvent.click(await screen.findByLabelText(/일지 수정 ·/));
  fireEvent.change(screen.getByLabelText('연습 메모 수정'), { target: { value: '바른 연습' } });
  fireEvent.change(screen.getByLabelText('연결 마디 1'), { target: { value: '22' } });
  fireEvent.click(screen.getByText('수정 저장'));
  expect(await screen.findByRole('link', { name: '22마디를 악보에서 보기' })).toHaveAttribute(
    'href',
    '/scores?measure=22',
  );
  fireEvent.click(screen.getByLabelText('할 일 수정 · 활'));
  fireEvent.change(screen.getByLabelText('할 일 내용 수정'), { target: { value: '활 방향' } });
  fireEvent.change(screen.getByLabelText('기한 변경'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('담당자 변경'), { target: { value: '' } });
  fireEvent.click(screen.getByText('수정 저장'));
  const remove = await screen.findByLabelText('할 일 삭제 · 활 방향');
  const updated = { ...log, measureNumber: 22, bodyMarkdown: '바른 연습' };
  expect(JSON.parse(values.get(key)!)).toEqual([
    { ...updated, todos: [{ id: 't1', content: '활 방향', completed: true }, other] },
  ]);
  fireEvent.click(remove);
  fireEvent.click(screen.getByRole('button', { name: '삭제' }));
  await waitFor(() =>
    expect(JSON.parse(values.get(key)!)).toEqual([{ ...updated, todos: [other] }]),
  );
});

const shared = {
  id: 'journal-1',
  authorId: 'writer',
  authorName: '작성자',
  createdAt: log.createdAt,
  updatedAt: log.createdAt,
  content: '합주 연습',
  anchors: [
    { measureNumber: 1 },
    { measureNumber: 5, scoreId: 'horn', note: '다시' },
    { scoreId: 'flute', page: 3, x: 0, y: 0.6, note: '시작' },
  ],
};
function renderTeam(repertoireId = 'song-1') {
  return render(
    <MemoryRouter initialEntries={['/practice/' + repertoireId]}>
      <ToastProvider>
        <Routes>
          <Route path="/practice/:repertoireItemId" element={<PracticePage />} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  );
}
function setupTeam(id: string, role = 'member', completed = () => false) {
  auth.user = { id };
  auth.client.get.mockImplementation(async (path: string) => {
    if (path.endsWith('/logs')) return [shared];
    if (path.endsWith('/todos'))
      return [
        {
          id: 't',
          content: '숙제',
          createdById: 'writer',
          practiceLogId: shared.id,
          done: completed(),
          assigneeId: 'assignee',
          updatedAt: shared.updatedAt,
        },
        {
          id: 'past',
          content: '이전 숙제',
          createdById: 'writer',
          practiceLogId: null,
          done: false,
          legacyAssignee: '옛 이름',
          updatedAt: shared.updatedAt,
        },
      ];
    if (path.endsWith('/access')) return { role, groupId: 'g' };
    if (path === '/users/me') return { id, displayName: '현재 단원' };
    if (path === '/groups/g') return { id: 'g', name: '앙상블' };
    if (path === '/projects/p') return { id: 'p', groupId: 'g', name: '여름 연주회' };
    if (path === '/repertoire/song-1') return { id: 'song-1', projectId: 'p', title: '소나타' };
    if (path.endsWith('/members'))
      return [{ userId: 'assignee', displayName: '담당 단원', email: 'a@example.test' }];
    return { projectId: 'p', groupId: 'g' };
  });
}

it('preserves part, page and secondary anchor details during edits and offline reads', async () => {
  setupTeam('writer');
  const view = renderTeam();
  async function checkLinks() {
    expect(await screen.findByText('합주 연습')).toBeVisible();
    expect(screen.getByText('다시').parentElement?.querySelector('a')).toHaveAttribute(
      'href',
      '/repertoire/song-1/scores/horn?measure=5',
    );
    expect(screen.getByText('시작').parentElement?.querySelector('a')).toHaveAttribute(
      'href',
      '/repertoire/song-1/scores/flute?page=3&x=0&y=0.6',
    );
    expect(screen.getByText('이전 담당 옛 이름 · 재지정 필요')).toBeVisible();
  }
  await checkLinks();
  fireEvent.click(screen.getByLabelText(/일지 수정 ·/));
  fireEvent.change(screen.getByLabelText('연결 마디 2'), { target: { value: '8' } });
  fireEvent.click(screen.getByText('수정 저장'));
  await waitFor(() =>
    expect(auth.client.patch).toHaveBeenCalledWith('/logs/journal-1', {
      content: shared.content,
      expectedUpdatedAt: shared.updatedAt,
      anchors: [shared.anchors[0], { ...shared.anchors[1], measureNumber: 8 }, shared.anchors[2]],
    }),
  );
  view.unmount();
  auth.client.get.mockRejectedValue(connectionFailure(new TypeError('offline')));
  renderTeam();
  await checkLinks();
  expect(screen.getByText('담당자 정보 확인 불가')).toBeVisible();
  expect(screen.queryByLabelText(/일지 수정 ·/)).toBeNull();
  expect(screen.queryByLabelText('할 일 수정 · 숙제')).toBeNull();
  expect(screen.getByRole('button', { name: '개인 메모 가져오기' })).toBeDisabled();
});

it.each(['members first', 'tasks first'] as const)(
  'keeps the reassigned name on linked and independent offline rows (%s)',
  async (order) => {
    const id = 'owner-' + order;
    auth.user = { id };
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let settled = false;
    auth.client.get.mockImplementation(async (path: string) => {
      if (path.endsWith('/logs')) return [shared];
      if (path.endsWith('/access')) return { role: 'owner', groupId: 'g' };
      if (path.endsWith('/members')) {
        if (order === 'tasks first') await held;
        else settled = true;
        return [{ userId: 'target', displayName: '새 담당', email: 'member@example.test' }];
      }
      if (path.endsWith('/todos')) {
        if (order === 'members first') await held;
        else settled = true;
        return [
          {
            id: 'a',
            content: '독립 과제',
            assigneeId: 'target',
            assigneeDisplayName: '새 담당',
            done: false,
            practiceLogId: null,
          },
          {
            id: 'b',
            content: '일지 과제',
            assigneeId: 'target',
            assigneeDisplayName: '새 담당',
            done: false,
            practiceLogId: shared.id,
          },
        ];
      }
      return { projectId: 'project', groupId: 'g' };
    });
    const online = renderTeam();
    await waitFor(() => expect(settled).toBe(true));
    if (order === 'tasks first') {
      expect(await screen.findAllByText('담당자 확인 중…')).toHaveLength(2);
      expect(screen.queryByText('탈퇴한 멤버')).toBeNull();
    }
    release();
    await waitFor(() => expect(screen.getAllByText('새 담당')).toHaveLength(2));
    online.unmount();
    auth.client.get.mockRejectedValue(connectionFailure(new TypeError('offline')));
    renderTeam();
    expect(await screen.findAllByText('새 담당 (저장 당시)')).toHaveLength(2);
    expect(screen.getByRole('button', { name: /독립 과제/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /일지 과제/ })).toBeDisabled();
    expect(screen.queryByText('탈퇴한 멤버')).toBeNull();
    expect(screen.queryByText(/이전 담당/)).toBeNull();
    expect(screen.queryByText(/할일은 저장할 수 있지만/)).toBeNull();
    expect(
      JSON.stringify(await localDb.getPracticeLogSnapshot('song-1', { userId: id })),
    ).not.toContain('member@example.test');
  },
);

it.each([
  ['todos', 403, 'group membership required', true],
  ['logs', 404, 'repertoire item not found', true],
  ['access', 403, 'group membership required', true],
  ['access', 404, 'group not found', true],
  ['todos', 404, 'Not Found', false],
  ['logs', 403, 'leader role required', false],
  ['todos', 500, 'unavailable', false],
] as const)(
  'does not hide %s %i %s behind earlier network errors',
  async (endpoint, status, detail, revoked) => {
    const scope = { userId: 'reader-' + detail };
    const other = { userId: 'someone-else' };
    const task = { id: 'previous', content: '지난 과제', completed: false };
    for (const [song, owner] of [
      ['song-1', scope],
      ['song-2', scope],
      ['song-1', other],
    ] as const) {
      await localDb.putPracticeLogs(song, [], owner, [task]);
    }
    auth.user = { id: scope.userId };
    auth.client.get.mockImplementation(async (path: string) => {
      if (path.endsWith('/' + endpoint)) {
        await Promise.resolve();
        throw new ApiError(status, { detail });
      }
      throw connectionFailure(new TypeError('offline'));
    });
    renderTeam();
    await screen.findByText('연습일지를 불러오지 못했습니다.');
    expect(screen.queryByText('지난 과제')).toBeNull();
    const current = await localDb.getPracticeLogSnapshot('song-1', scope);
    expect(Boolean(current)).toBe(!revoked);
    expect((await localDb.getPracticeLogSnapshot('song-2', scope))?.unlinkedTodos).toEqual([task]);
    expect((await localDb.getPracticeLogSnapshot('song-1', other))?.unlinkedTodos).toEqual([task]);
  },
);

it('does not let delayed denials and successful responses replace a newer journal in another tab', async () => {
  const owner = { userId: 'ordered-reader' };
  const song = 'song-1';
  const task = { id: 't', content: '처음 과제', completed: false };
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2025-09-01T00:00:00Z'));
  try {
    await localDb.putPracticeLogs(song, [], owner, [task]);
    const old = await localDb.getPracticeLogSnapshot(song, owner);
    if (!old) throw new Error('First snapshot missing');
    await localDb.putPracticeLogs(song, [], owner, [{ ...task, content: '새 과제' }]);
    const signal = new AbortController().signal;
    await localDb.deletePracticeLogSnapshot(song, owner, old.updatedAt, signal);
    await localDb.putPracticeLogs(song, [], owner, [task], { previousAt: old.updatedAt, signal });
    const active = await localDb.getPracticeLogSnapshot(song, owner);
    if (!active) throw new Error('Current snapshot missing');
    expect(active.unlinkedTodos[0]?.content).toBe('새 과제');
    await localDb.deletePracticeLogSnapshot(song, owner, active.updatedAt, AbortSignal.abort());
    expect(await localDb.getPracticeLogSnapshot(song, owner)).toEqual(active);
    await localDb.deletePracticeLogSnapshot(song, owner, active.updatedAt, signal);
    expect(await localDb.getPracticeLogSnapshot(song, owner)).toBeUndefined();
  } finally {
    now.mockRestore();
  }
});

it('opens and edits the original device journal after login without team requests', async () => {
  values.set(key, JSON.stringify([log]));
  auth.user = { id: 'signed' };
  renderTeam('local');
  fireEvent.click(await screen.findByLabelText(/일지 수정 ·/));
  fireEvent.change(screen.getByLabelText('연습 메모 수정'), { target: { value: '개인 수정' } });
  fireEvent.click(screen.getByText('수정 저장'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await screen.findByText('개인 수정');
  fireEvent.change(screen.getByLabelText('오늘의 메모 (Markdown)'), {
    target: { value: '기기 전용' },
  });
  fireEvent.click(screen.getByText('일지 저장'));
  await screen.findByText('연습일지를 저장했습니다.');
  expect(await screen.findByText('기기 전용')).toBeVisible();
  expect((await readJournal('local')).map((note) => note.bodyMarkdown)).toEqual([
    '기기 전용',
    '개인 수정',
  ]);
  expect(screen.getByRole('link', { name: '다른 일지 선택' })).toHaveAttribute('href', '/practice');
  expect(screen.queryByText('개인 메모 가져오기')).toBeNull();
  for (const method of Object.values(auth.client)) expect(method).not.toHaveBeenCalled();
});

const personalNotes = [
  { ...log, id: 'other', bodyMarkdown: '비공개 연습' },
  {
    ...log,
    bodyMarkdown: '**강약**\n두 번째 줄',
    measureNumber: 8,
    todos: [{ id: 'private', content: '나의 할 일', completed: false }],
  },
];

async function chooseNote() {
  fireEvent.click(screen.getByRole('button', { name: '개인 메모 가져오기' }));
  const select = await screen.findByRole('combobox', { name: '복사할 개인 메모' });
  const confirm = screen.getByRole('button', { name: '이 곡에 복사' });
  expect(confirm).toBeDisabled();
  fireEvent.change(select, { target: { value: 'original' } });
  expect(screen.getByLabelText('메모 원문')).toHaveValue('**강약**\n두 번째 줄');
  expect(screen.getByText(/메모 원문 · 8마디/)).toBeVisible();
  expect(screen.getByText(/앙상블 \/ 여름 연주회 \/ 소나타/)).toHaveTextContent(
    '작성자 · 현재 단원',
  );
  return confirm;
}

it('copies only the chosen text and measure after confirmation and retains notes, tasks and team drafts', async () => {
  await updateJournal('local', () => personalNotes);
  setupTeam('copy-writer');
  renderTeam();
  await screen.findByText('합주 연습');
  expect(screen.queryByText(/비공개 연습/)).toBeNull();
  fireEvent.change(screen.getByLabelText('오늘의 메모 (Markdown)'), {
    target: { value: '팀 초안' },
  });
  await chooseNote();
  fireEvent.click(screen.getByRole('button', { name: '취소' }));
  expect(auth.client.request).not.toHaveBeenCalled();
  expect(auth.client.post).not.toHaveBeenCalled();
  const confirm = await chooseNote();
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await screen.findByText(/개인 메모 한 건을 팀 일지에 복사했습니다/);
  expect(auth.client.request).toHaveBeenCalledExactlyOnceWith('/repertoire/song-1/logs', {
    method: 'POST',
    signal: expect.any(AbortSignal),
    body: JSON.stringify({ content: '**강약**\n두 번째 줄', anchors: [{ measureNumber: 8 }] }),
  });
  expect(auth.client.post).not.toHaveBeenCalled();
  expect(await readJournal('local')).toEqual(personalNotes);
  expect(screen.getByLabelText('오늘의 메모 (Markdown)')).toHaveValue('팀 초안');
});

it('does not retry an unconfirmed copy and leaves an unanchored note on the device', async () => {
  await updateJournal('local', () => [log]);
  setupTeam('copy-unknown');
  auth.client.request.mockRejectedValueOnce(connectionFailure(new TypeError('disconnected')));
  renderTeam();
  await screen.findByText('합주 연습');
  fireEvent.click(screen.getByRole('button', { name: '개인 메모 가져오기' }));
  fireEvent.change(await screen.findByRole('combobox', { name: '복사할 개인 메모' }), {
    target: { value: 'original' },
  });
  fireEvent.click(screen.getByRole('button', { name: '이 곡에 복사' }));
  await screen.findByText(/복사 결과를 확인하지 못했습니다/);
  expect(auth.client.request).toHaveBeenCalledExactlyOnceWith('/repertoire/song-1/logs', {
    method: 'POST',
    signal: expect.any(AbortSignal),
    body: JSON.stringify({ content: log.bodyMarkdown, anchors: [] }),
  });
  expect(await readJournal('local')).toEqual([log]);
});

it.each(['source', 'account', 'access', 'connection'])(
  'stops copying after a change of %s',
  async (change) => {
    await updateJournal('local', () => personalNotes);
    setupTeam('copy-reviewer');
    renderTeam();
    await screen.findByText('합주 연습');
    const confirm = await chooseNote();
    if (change === 'source') {
      await updateJournal('local', (notes) =>
        notes.map((note) => ({ ...note, measureNumber: 10 })),
      );
    } else if (change === 'account') {
      setupTeam('replacement');
    } else if (change === 'access') {
      auth.client.get.mockRejectedValueOnce(new ApiError(403, {}));
    } else {
      vi.stubGlobal('navigator', { onLine: false });
    }
    fireEvent.click(confirm);
    if (change === 'source') {
      await screen.findByText(/복사할 메모나 대상이 달라졌습니다/);
      expect(await screen.findByRole('combobox', { name: '복사할 개인 메모' })).toHaveValue('');
    } else if (change === 'connection') {
      await screen.findByText(/개인 메모나 복사 대상을 확인하지 못했습니다/);
    } else {
      await screen.findByText(/계정이나 곡의 접근 권한을 확인하지 못해/);
    }
    expect(auth.client.request).not.toHaveBeenCalled();
    expect(auth.client.post).not.toHaveBeenCalled();
  },
);
it.each([
  ['assignee', 'member', false, true, false],
  ['guest', 'member', false, false, false],
  ['director', 'leader', true, true, true],
  ['writer', 'member', true, true, true],
] as const)(
  'applies the independent journal, task edit and delete permissions for %s',
  async (id, role, edit, task, remove) => {
    setupTeam(id, role);
    renderTeam();
    await screen.findByText('합주 연습');
    expect(!!screen.queryByLabelText(/일지 수정 ·/)).toBe(edit);
    expect(!!screen.queryByLabelText('할 일 수정 · 숙제')).toBe(task);
    expect(!!screen.queryByLabelText('할 일 삭제 · 숙제')).toBe(remove);
  },
);
it('keeps the pending change in the editor when another writer wins', async () => {
  setupTeam('director', 'leader');
  auth.client.patch.mockRejectedValueOnce(new ApiError(409, {}));
  renderTeam();
  fireEvent.click(await screen.findByLabelText('할 일 수정 · 이전 숙제'));
  fireEvent.change(screen.getByLabelText('할 일 내용 수정'), { target: { value: '바꾼 숙제' } });
  fireEvent.change(screen.getByLabelText('담당자 변경'), { target: { value: 'assignee' } });
  fireEvent.click(screen.getByText('수정 저장'));
  expect(await screen.findByText(/다른 사람이 먼저 수정했습니다/)).toBeVisible();
  expect(auth.client.patch).toHaveBeenCalledWith('/todos/past', {
    assigneeId: 'assignee',
    content: '바꾼 숙제',
    expectedUpdatedAt: shared.updatedAt,
  });
  expect(screen.getByLabelText('할 일 내용 수정')).toHaveValue('바꾼 숙제');
});

it.each(['stay', 'other control', 'pointer', 'tab', 'account', 'song'])(
  'restores the task after a keyboard toggle only in its original journal (%s)',
  async (destination) => {
    let complete = false;
    setupTeam('writer', 'member', () => complete);
    let finish!: () => void;
    auth.client.patch.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const journal = () => (
      <MemoryRouter initialEntries={['/practice/song-1']}>
        <ToastProvider>
          <Link to="/practice/song-2">다른 곡</Link>
          <Routes>
            <Route path="/practice/:repertoireItemId" element={<PracticePage />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    );
    const view = render(journal());
    const before = await screen.findByRole('button', { name: /^숙제, 미완료/ });
    before.focus();
    fireEvent.click(before);
    expect(before).toBeDisabled();
    expect(auth.client.patch).toHaveBeenCalledOnce();
    const link = screen.getByRole('link', { name: '다른 곡' });
    if (destination === 'other control') link.focus();
    if (destination === 'pointer') fireEvent.pointerDown(document.body);
    if (destination === 'tab') fireEvent.keyDown(document.body, { key: 'Tab' });
    if (destination === 'account') {
      setupTeam('assignee');
      view.rerender(journal());
    }
    if (destination === 'song') fireEvent.click(link);
    if (destination === 'account' || destination === 'song') {
      expect(before).not.toBeInTheDocument();
      await screen.findByRole('button', { name: /^숙제, 미완료/ });
    }
    complete = true;
    await act(async () => finish());
    const after = await screen.findByRole('button', { name: /^숙제,/ });
    if (destination !== 'song' && destination !== 'account') {
      expect(after).toHaveAttribute('aria-pressed', 'true');
      expect(after).toBeEnabled();
    }
    if (destination === 'stay') expect(after).toHaveFocus();
    else expect(after).not.toHaveFocus();
    if (destination === 'other control') expect(link).toHaveFocus();
  },
);

it.each([0, 1])(
  'isolates both task submissions when request %i completes first and preserves newer drafts',
  async (first) => {
    auth.user = { id: 'parallel-' + first };
    const records = [
      { ...shared, id: 'first', content: '첫 악장' },
      { ...shared, id: 'last', content: '둘째 악장' },
    ];
    auth.client.get.mockImplementation(async (path: string) => {
      if (path.endsWith('/logs')) return records;
      if (path.endsWith('/access')) return { role: 'leader', groupId: 'g' };
      if (path.endsWith('/todos') || path.endsWith('/members')) return [];
      return { projectId: 'p', groupId: 'g' };
    });
    const done: Array<() => void> = [];
    auth.client.post.mockImplementation(() => new Promise<void>((resolve) => done.push(resolve)));
    renderTeam();
    const inputs = await screen.findAllByPlaceholderText('할일 추가');
    const forms = inputs.map((input) => input.closest('form')!);
    for (const [i, input] of inputs.entries()) {
      fireEvent.change(input, { target: { value: '연습 ' + i } });
      fireEvent.submit(forms[i]!);
      fireEvent.submit(forms[i]!);
      fireEvent.change(input, { target: { value: '다음 ' + i } });
    }
    expect(auth.client.post).toHaveBeenCalledTimes(2);
    const second = 1 - first;
    done[first]!();
    // A successful POST reloads the authoritative list and replaces the forms.
    const submit = (index: number) => screen.getAllByRole('button', { name: '할일 추가' })[index]!;
    await waitFor(() => expect(submit(first)).toBeEnabled());
    expect(submit(second)).toBeDisabled();
    fireEvent.submit(submit(second).closest('form')!);
    expect(auth.client.post).toHaveBeenCalledTimes(2);
    done[second]!();
    await waitFor(() => expect(submit(second)).toBeEnabled());
    for (let i = 0; i < 2; i++) {
      expect(auth.client.post).toHaveBeenNthCalledWith(i + 1, '/repertoire/song-1/todos', {
        content: '연습 ' + i,
        practiceLogId: records[i]!.id,
      });
      expect(screen.getAllByPlaceholderText('할일 추가')[i]).toHaveValue('다음 ' + i);
    }
    auth.client.post.mockReset();
  },
);
