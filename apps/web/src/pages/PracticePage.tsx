import { storageErrorMessage } from '../components/StoragePressureNotice';
import { isNetworkFailure } from '../lib/requestTransport';
import { Button, Card, EmptyState, Field, Modal, StatusBadge, useToast } from '@feelmyrythm/ui';
import type { components } from '@feelmyrythm/protocol';
import { Check, Circle, ClipboardCheck, FilePenLine, MapPin, Plus, Trash2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { JournalItemEditor, type JournalEdit } from '../components/JournalItemEditor';
import { CopyPersonalNote } from '../components/CopyPersonalNote';
import { MarkdownContent } from '../components/MarkdownContent';
import { PageHeader } from '../components/PageHeader';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { localDb, type CachedPracticeLog } from '../lib/localDb';
import { useAsync } from '../lib/useAsync';

import {
  anchorPath,
  journalAnchors,
  updateLocalTask,
  changeLog,
  getJournalDraft,
  readPersonalJournalForEditing,
  takeInterruptedGuestNote,
  subscribeJournal,
  saveJournalDraft,
  updateJournal,
  type Todo,
  type TodoDraft,
  type PracticeLog,
} from '../lib/practiceJournal';

interface PracticeLoadResult {
  items: PracticeLog[];
  personalRevision?: string | null;
  unlinkedTodos: Todo[];
  offline: boolean;
  access?: components['schemas']['RepertoireAccessOut'];
  accessUnavailable?: boolean;
}

type ServerPracticeLog = components['schemas']['PracticeLogOut'];
type ServerTodo = components['schemas']['TodoOut'];
type ServerRepertoire = components['schemas']['RepertoireOut'];
type ServerProject = components['schemas']['ProjectOut'];
type ServerGroupMember = components['schemas']['GroupMemberOut'];

const EMPTY_TODO_DRAFT: TodoDraft = { content: '', assigneeId: '', dueDate: '' };

function journalNoLongerAvailable(error: unknown): error is ApiError {
  if (!(error instanceof ApiError)) return false;
  const detail = error.payload.detail;
  if (error.status === 403) return detail === 'group membership required';
  return (
    error.status === 404 &&
    (detail === 'repertoire item not found' ||
      detail === 'project not found' ||
      detail === 'group not found')
  );
}

function fromServerTask(todo: ServerTodo): Todo {
  return {
    id: todo.id,
    content: todo.content,
    createdById: todo.createdById,
    updatedAt: todo.updatedAt,
    ...(todo.legacyAssignee ? { legacyAssignee: todo.legacyAssignee } : {}),
    ...(todo.assigneeId ? { assigneeId: todo.assigneeId } : {}),
    ...(todo.assigneeId && todo.assigneeDisplayName
      ? { assigneeDisplayName: todo.assigneeDisplayName }
      : {}),
    ...(todo.dueDate ? { dueDate: todo.dueDate } : {}),
    completed: todo.done,
  };
}

function practiceLogFromCache(log: CachedPracticeLog): PracticeLog {
  return {
    id: log.id,
    anchors: log.anchors,
    authorId: log.authorId,
    bodyMarkdown: log.content,
    ...(log.anchors[0]?.measureNumber === undefined
      ? {}
      : { measureNumber: log.anchors[0].measureNumber }),
    createdAt: log.createdAt,
    updatedAt: log.updatedAt,
    authorDisplayName: log.authorName,
    todos: log.todos ?? [],
  };
}

export function PracticePage() {
  const { repertoireItemId = 'local' } = useParams();
  const { user } = useAuth();
  const location = useLocation();
  if (!user && repertoireItemId !== 'local') {
    return (
      <div className="page">
        <PageHeader title="프로젝트 연습 일지" />
        <Card>
          <p>이 곡의 팀 일지를 보거나 작성하려면 그룹에 참여한 계정으로 로그인하세요.</p>
          <Link
            className="fmr-button fmr-button--primary fmr-button--default"
            to="/login"
            state={{ returnTo: location.pathname + location.search }}
          >
            로그인 후 팀 일지 열기
          </Link>
        </Card>
      </div>
    );
  }
  const draftKey = JSON.stringify([user?.id ?? null, repertoireItemId]);
  return <Journal key={draftKey} draftKey={draftKey} repertoireItemId={repertoireItemId} />;
}

function Journal({ draftKey, repertoireItemId }: { draftKey: string; repertoireItemId: string }) {
  const { user: account, client } = useAuth();
  const user = repertoireItemId === 'local' ? null : account;
  const { notify } = useToast();
  const [draft, setDraft] = useState(() => getJournalDraft(draftKey));
  const { body, measure, todos: todoDrafts } = draft;
  const [restored, setRestored] = useState(() => Boolean(draft.body || draft.measure));
  function updateDraft(patch: Partial<typeof draft>) {
    if (patch.body !== undefined || patch.measure !== undefined) setRestored(false);
    const next = { ...getJournalDraft(draftKey), ...patch };
    saveJournalDraft(draftKey, next);
    setDraft(next);
  }
  const submittingLogRef = useRef(false);
  const [submittingLog, setSubmittingLog] = useState(false);
  const pendingTasks = useRef(new Set<string>());
  const taskFocus = useRef<{
    logId: string;
    taskId: string;
    button: HTMLButtonElement | null;
  } | null>(null);
  const [submittingTasks, setSubmittingTasks] = useState<ReadonlySet<string>>(new Set());
  function setTaskPending(id: string, pending: boolean) {
    if (pending) pendingTasks.current.add(id);
    else pendingTasks.current.delete(id);
    setSubmittingTasks(new Set(pendingTasks.current));
  }
  const [announcement, announce] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PracticeLog>();
  const [deleteTask, setDeleteTask] = useState<{ todo: Todo; logId: string }>();
  const [editing, setEditing] = useState<JournalEdit>();

  const members = useAsync(
    async (signal) => {
      if (!user) return [];
      const repertoire = await client.get<ServerRepertoire>(
        `/repertoire/${repertoireItemId}`,
        signal,
      );
      const project = await client.get<ServerProject>(`/projects/${repertoire.projectId}`, signal);
      return client.get<ServerGroupMember[]>(`/groups/${project.groupId}/members`, signal);
    },
    [client, user?.id, repertoireItemId],
  );
  const logs = useAsync<PracticeLoadResult>(
    async (signal) => {
      if (!user) {
        const { items, revision } = await readPersonalJournalForEditing(repertoireItemId);
        signal.throwIfAborted();
        const interrupted = takeInterruptedGuestNote(revision);
        const current = getJournalDraft(draftKey);
        if (interrupted && !account && !current.body && !current.measure) {
          const next = { ...current, ...interrupted };
          saveJournalDraft(draftKey, next);
          setDraft(next);
          setRestored(true);
        }
        return { items, personalRevision: revision, unlinkedTodos: [], offline: false };
      }
      const remoteCacheScope = { userId: user.id };
      try {
        const root = `/repertoire/${encodeURIComponent(repertoireItemId)}`;
        // Capture the previous cache revision before the network replies. A denial must win over
        // an earlier network failure, but must not delete a newer response from another tab.
        const [previous, journal, tasks, permission] = await Promise.allSettled([
          localDb.getPracticeLogSnapshot(repertoireItemId, remoteCacheScope),
          client.get<ServerPracticeLog[]>(root + '/logs', signal),
          client.get<ServerTodo[]>(root + '/todos', signal),
          client.get<components['schemas']['RepertoireAccessOut']>(root + '/access', signal),
        ]);
        signal.throwIfAborted();
        const failures: unknown[] = [];
        for (const result of [journal, tasks, permission]) {
          if (result.status === 'rejected') failures.push(result.reason);
        }
        const denied = failures.find(journalNoLongerAvailable);
        if (denied) {
          if (previous.status === 'fulfilled' && previous.value) {
            await localDb.deletePracticeLogSnapshot(
              repertoireItemId,
              remoteCacheScope,
              previous.value.updatedAt,
              signal,
            );
          }
          throw denied;
        }
        if (journal.status === 'rejected' || tasks.status === 'rejected') {
          throw failures.find((failure) => !isNetworkFailure(failure)) ?? failures[0];
        }
        const serverLogs = journal.value;
        const serverTodos = tasks.value;
        const unlinkedTodos = serverTodos
          .filter((todo) => todo.practiceLogId == null)
          .map(fromServerTask);
        const cachedLogs = serverLogs.map((log): CachedPracticeLog => ({
          id: log.id,
          repertoireId: log.repertoireId,
          authorId: log.authorId,
          authorName: log.authorName,
          content: log.content,
          anchors: log.anchors.map((anchor) => ({
            ...(anchor.measureNumber == null ? {} : { measureNumber: anchor.measureNumber }),
            ...(anchor.scoreId == null ? {} : { scoreId: anchor.scoreId }),
            ...(anchor.page == null ? {} : { page: anchor.page }),
            ...(anchor.x == null ? {} : { x: anchor.x }),
            ...(anchor.y == null ? {} : { y: anchor.y }),
            ...(anchor.note == null ? {} : { note: anchor.note }),
          })),
          createdAt: log.createdAt,
          updatedAt: log.updatedAt,
          todos: serverTodos.filter((todo) => todo.practiceLogId === log.id).map(fromServerTask),
        }));
        const items = cachedLogs.map(practiceLogFromCache);
        try {
          if (previous.status === 'rejected') throw previous.reason;
          await localDb.putPracticeLogs(
            repertoireItemId,
            cachedLogs,
            remoteCacheScope,
            unlinkedTodos,
            { previousAt: previous.value?.updatedAt, signal },
          );
        } catch (error) {
          if (!signal.aborted)
            notify({
              title: '팀 일지는 열었지만 기기의 사본을 갱신하지 못했습니다.',
              description: storageErrorMessage(error),
              tone: 'info',
            });
        }
        return {
          items,
          unlinkedTodos,
          offline: false,
          ...(permission.status === 'fulfilled'
            ? { access: permission.value }
            : { accessUnavailable: true }),
        };
      } catch (error) {
        signal.throwIfAborted();
        if (!isNetworkFailure(error)) throw error;
        const cached = await localDb.getPracticeLogSnapshot(repertoireItemId, remoteCacheScope);
        if (!cached) throw error;
        return {
          items: cached.logs.map(practiceLogFromCache),
          unlinkedTodos: cached.unlinkedTodos,
          offline: true,
        };
      }
    },
    [client, user?.id, repertoireItemId],
  );

  const reloadLogs = logs.reload;
  // Reloading removes the old rows. Only return to a focused task in this journal
  // if the user hasn't moved on while the update and the new list were pending.
  useLayoutEffect(() => {
    const target = taskFocus.current;
    if (!target) return;
    if (!submittingTasks.has('toggle:' + target.taskId) && !logs.loading) {
      taskFocus.current = null;
      if (
        document.activeElement === document.body &&
        target.button?.isConnected &&
        !target.button.disabled
      )
        target.button.focus();
      return;
    }
    function cancel() {
      taskFocus.current = null;
    }
    const events = ['focusin', 'pointerdown', 'keydown'];
    for (const event of events) document.addEventListener(event, cancel, true);
    window.addEventListener('blur', cancel);
    return () => {
      for (const event of events) document.removeEventListener(event, cancel, true);
      window.removeEventListener('blur', cancel);
    };
  }, [logs.loading, submittingTasks]);

  useEffect(() => {
    if (user) return;
    return subscribeJournal(repertoireItemId, reloadLogs);
  }, [user, repertoireItemId, reloadLogs]);
  const memberNameById = new Map(
    (members.data ?? []).map((member) => [member.userId, member.displayName]),
  );
  const access = logs.data?.access;
  const canManagePractice = !user || access?.role === 'owner' || access?.role === 'leader';
  const offlineReadOnly = logs.data?.offline === true;
  const editingDisabled = offlineReadOnly || logs.loading || !logs.data || Boolean(logs.error);

  function updateTodoDraft(logId: string, update: Partial<TodoDraft>) {
    const current = getJournalDraft(draftKey).todos;
    updateDraft({
      todos: { ...current, [logId]: { ...(current[logId] ?? EMPTY_TODO_DRAFT), ...update } },
    });
  }

  async function createLog(event: FormEvent) {
    event.preventDefault();
    if (editingDisabled || submittingLogRef.current) return;
    const content = body.trim();
    if (!content) {
      notify({ title: '연습 메모를 입력해 주세요.', tone: 'danger' });
      setPreviewing(false);
      return;
    }
    if (measure && (!Number.isSafeInteger(Number(measure)) || Number(measure) < 1)) {
      notify({ title: '마디는 1 이상의 정수로 입력해 주세요.', tone: 'danger' });
      return;
    }
    announce('');
    submittingLogRef.current = true;
    setSubmittingLog(true);
    const localPayload = {
      bodyMarkdown: content,
      ...(measure ? { measureNumber: Number(measure) } : {}),
    };
    try {
      if (user) {
        await client.post(`/repertoire/${repertoireItemId}/logs`, {
          content,
          anchors: measure ? [{ measureNumber: Number(measure) }] : [],
        });
      } else {
        const revision = logs.data?.personalRevision;
        await updateJournal(
          repertoireItemId,
          (rows) => [
            {
              id: crypto.randomUUID(),
              ...localPayload,
              createdAt: new Date().toISOString(),
              authorDisplayName: '나',
              todos: [],
            },
            ...rows,
          ],
          !account && revision !== undefined ? { body, measure, revision } : undefined,
        );
      }
      const latest = getJournalDraft(draftKey);
      if (latest.body === body && latest.measure === measure) {
        updateDraft({ body: '', measure: '' });
        setPreviewing(false);
      }
      logs.reload();
      announce('연습일지를 저장했습니다.');
    } catch (error) {
      notify({
        title: '연습일지를 저장하지 못했습니다.',
        description: storageErrorMessage(error),
        tone: 'danger',
      });
    } finally {
      submittingLogRef.current = false;
      setSubmittingLog(false);
    }
  }

  async function addTodo(logId: string) {
    if (editingDisabled) return;
    const draft = todoDrafts[logId] ?? EMPTY_TODO_DRAFT;
    const content = draft.content.trim();
    if (!content) return;
    if (pendingTasks.current.has(logId)) return;
    announce('');
    setTaskPending(logId, true);
    try {
      if (user) {
        await client.post(`/repertoire/${repertoireItemId}/todos`, {
          content,
          practiceLogId: logId,
          ...(draft.assigneeId ? { assigneeId: draft.assigneeId } : {}),
          ...(draft.dueDate ? { dueDate: draft.dueDate } : {}),
        });
      } else {
        await changeLog(repertoireItemId, logId, (log) => ({
          ...log,
          todos: [
            ...log.todos,
            {
              id: crypto.randomUUID(),
              content,
              ...(draft.assigneeId === 'local' ? { assigneeDisplayName: '나' } : {}),
              ...(draft.dueDate ? { dueDate: draft.dueDate } : {}),
              completed: false,
            },
          ],
        }));
      }
      if (getJournalDraft(draftKey).todos[logId] === draft)
        updateTodoDraft(logId, EMPTY_TODO_DRAFT);
      logs.reload();
      announce('할 일을 추가했습니다.');
    } catch (error) {
      notify({
        title: '할일을 추가하지 못했습니다.',
        description: storageErrorMessage(error),
        tone: 'danger',
      });
    } finally {
      setTaskPending(logId, false);
    }
  }

  async function toggleTodo(logId: string, todo: Todo, button: HTMLButtonElement) {
    if (editingDisabled) return;
    if (user && !canManagePractice && todo.createdById !== user.id && todo.assigneeId !== user.id)
      return;
    const key = 'toggle:' + todo.id;
    if (pendingTasks.current.has(key)) return;
    taskFocus.current =
      document.activeElement === button ? { logId, taskId: todo.id, button } : null;
    setTaskPending(key, true);
    try {
      if (user) {
        await client.patch(`/todos/${encodeURIComponent(todo.id)}`, {
          done: !todo.completed,
          expectedUpdatedAt: todo.updatedAt,
        });
      } else {
        await updateLocalTask(repertoireItemId, logId, todo, (row) => ({
          ...row,
          completed: !row.completed,
        }));
      }
      logs.reload();
    } catch (error) {
      notify({
        title: '할 일을 수정하지 못했습니다. 최신 목록을 확인해 주세요.',
        ...(!user && error instanceof Error ? { description: error.message } : {}),
        tone: 'danger',
      });
      logs.reload();
    } finally {
      setTaskPending(key, false);
    }
  }

  async function deleteLog(target: PracticeLog) {
    if (editingDisabled) return;
    const logId = target.id;
    if (user && target.authorId !== user.id && !canManagePractice) return;
    try {
      if (user) {
        await client.delete(`/logs/${encodeURIComponent(logId)}`, {
          expectedUpdatedAt: target.updatedAt,
          expectedTodos: Object.fromEntries(target.todos.map((todo) => [todo.id, todo.updatedAt])),
        });
      } else {
        await changeLog(repertoireItemId, logId, (log) => {
          if (JSON.stringify(log) !== JSON.stringify(target))
            throw new Error('다른 탭에서 일지를 수정했습니다. 새 내용을 먼저 확인해 주세요.');
          return null;
        });
      }
      logs.reload();
      notify({ title: '일지를 삭제했습니다.' });
    } catch (error) {
      logs.reload();
      notify({
        title: '일지를 삭제하지 못했습니다.',
        description:
          error instanceof ApiError && error.status === 409
            ? '일지나 연결된 할 일이 변경되었습니다. 최신 목록을 확인해 주세요.'
            : storageErrorMessage(error),
        tone: 'danger',
      });
    }
  }

  function taskAssignee(todo: Todo) {
    if (todo.legacyAssignee) return `이전 담당 ${todo.legacyAssignee} · 재지정 필요`;
    if (!user) return todo.assigneeDisplayName;
    if (!todo.assigneeId) return undefined;
    if (offlineReadOnly) {
      return todo.assigneeDisplayName
        ? `${todo.assigneeDisplayName} (저장 당시)`
        : '담당자 정보 확인 불가';
    }
    if (members.loading) return '담당자 확인 중…';
    if (members.error) return '담당자 정보 확인 불가';
    return memberNameById.get(todo.assigneeId) ?? '탈퇴한 멤버';
  }

  function renderTasks(todos: Todo[], logId = '') {
    return (
      <>
        {' '}
        {todos.length === 0 ? (
          <p className="todo-list__empty">아직 할일이 없습니다.</p>
        ) : (
          todos.map((todo) => {
            const canUpdateTodo =
              !user ||
              canManagePractice ||
              todo.createdById === user.id ||
              todo.assigneeId === user.id;
            const taskBusy = editingDisabled || submittingTasks.has('toggle:' + todo.id);
            const assigneeName = taskAssignee(todo);
            const dueDateLabel = todo.dueDate
              ? `${new Date(`${todo.dueDate}T00:00:00`).toLocaleDateString('ko-KR')}까지`
              : null;
            return (
              <div className="journal-task" key={todo.id}>
                <button
                  className="todo-row"
                  ref={(button) => {
                    const target = taskFocus.current;
                    if (target?.taskId === todo.id && target.logId === logId)
                      target.button = button;
                  }}
                  type="button"
                  aria-pressed={todo.completed}
                  aria-label={[
                    todo.content,
                    todo.completed ? '완료됨' : '미완료',
                    assigneeName ? `담당 ${assigneeName}` : null,
                    dueDateLabel,
                    canUpdateTodo ? null : '수정 권한 없음',
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  disabled={!canUpdateTodo || taskBusy}
                  onClick={(event) => void toggleTodo(logId, todo, event.currentTarget)}
                >
                  {todo.completed ? (
                    <Check className="todo-row__done" size={18} aria-hidden />
                  ) : (
                    <Circle size={18} aria-hidden />
                  )}
                  <span className={todo.completed ? 'todo-row__content--done' : ''}>
                    {todo.content}
                  </span>
                  {assigneeName ? <small>{assigneeName}</small> : null}
                  {dueDateLabel ? <small>{dueDateLabel}</small> : null}
                </button>
                {canUpdateTodo && !offlineReadOnly && (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    disabled={taskBusy}
                    aria-label={`할 일 수정 · ${todo.content}`}
                    onClick={() => setEditing({ todo, logId })}
                  >
                    <FilePenLine size={18} aria-hidden />
                  </Button>
                )}
                {!offlineReadOnly &&
                  (!user || canManagePractice || todo.createdById === user.id) && (
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`할 일 삭제 · ${todo.content}`}
                      disabled={taskBusy}
                      onClick={() => setDeleteTask({ todo, logId })}
                    >
                      <Trash2 size={18} aria-hidden />
                    </Button>
                  )}
              </div>
            );
          })
        )}
      </>
    );
  }
  async function removeTask({ todo, logId }: { todo: Todo; logId: string }) {
    if (editingDisabled || (user && !canManagePractice && todo.createdById !== user.id)) return;
    setDeleteTask(undefined);
    try {
      if (user)
        await client.delete(`/todos/${encodeURIComponent(todo.id)}`, {
          expectedUpdatedAt: todo.updatedAt,
        });
      else await updateLocalTask(repertoireItemId, logId, todo, () => null);
      logs.reload();
    } catch (error) {
      logs.reload();
      notify({
        title: '할 일을 삭제하지 못했습니다.',
        description:
          error instanceof ApiError && error.status === 409
            ? '할 일이 변경되었습니다. 최신 목록을 확인해 주세요.'
            : storageErrorMessage(error),
        tone: 'danger',
      });
    }
  }
  return (
    <div className="page page--narrow practice-page">
      <PageHeader
        eyebrow="Practice journal"
        title="연습일지"
        description={
          user
            ? '이 곡의 메모와 할 일은 그룹 단원이 볼 수 있습니다.'
            : '이 기기에 저장하는 개인 일지입니다. 같은 기기에서 이 앱을 쓰는 사람은 볼 수 있습니다. 로그인해도 그룹에 자동으로 공유되지 않습니다.'
        }
        actions={
          account ? (
            <Link className="fmr-button fmr-button--secondary fmr-button--default" to="/practice">
              다른 일지 선택
            </Link>
          ) : null
        }
      />
      <Card className="practice-compose">
        {restored && (
          <div className="cluster">
            <span role="status">이 탭에 남은 일지 초안을 불러왔습니다.</span>
            <Button
              variant="ghost"
              disabled={submittingLog}
              onClick={() => {
                updateDraft({ body: '', measure: '' });
                setPreviewing(false);
              }}
            >
              불러온 초안 지우기
            </Button>
          </div>
        )}
        <form className="practice-form" onSubmit={(event) => void createLog(event)}>
          <div className="practice-form__memo">
            <span className="practice-form__label-row">
              <label htmlFor="practice-note" className="fmr-field__label">
                오늘의 메모 (Markdown)
              </label>
              <button
                type="button"
                className="practice-preview-toggle"
                aria-pressed={previewing}
                onClick={() => setPreviewing((current) => !current)}
              >
                {previewing ? '편집' : '미리보기'}
              </button>
            </span>
            {previewing ? (
              <div className="practice-form__preview" aria-label="Markdown 미리보기">
                {body.trim() ? (
                  <MarkdownContent>{body}</MarkdownContent>
                ) : (
                  <span className="subtle">내용을 입력하면 미리보기가 표시됩니다.</span>
                )}
              </div>
            ) : (
              <textarea
                id="practice-note"
                onFocus={(event) => {
                  const input = event.currentTarget;
                  requestAnimationFrame(() => {
                    if (document.activeElement !== input || !input.isConnected) return;
                    const bounds = input.closest('main')?.getBoundingClientRect();
                    if (!bounds) return;
                    const rect = input.getBoundingClientRect();
                    const viewport = window.visualViewport;
                    const top = Math.max(bounds.top, viewport?.offsetTop ?? 0);
                    const bottom = Math.min(
                      bounds.bottom,
                      viewport ? viewport.offsetTop + viewport.height : window.innerHeight,
                    );
                    if (rect.top < top || rect.bottom > bottom)
                      input.scrollIntoView({
                        block: rect.height <= bottom - top ? 'center' : 'start',
                        inline: 'nearest',
                      });
                  });
                }}
                className="fmr-input practice-form__body"
                disabled={editingDisabled}
                value={body}
                onChange={(event) => updateDraft({ body: event.target.value })}
                placeholder="26마디 crescendo의 시작을 더 분명하게…"
                required
              />
            )}
          </div>
          <Field
            label="연결할 마디 (선택)"
            type="number"
            min={1}
            disabled={editingDisabled}
            value={measure}
            onChange={(event) => updateDraft({ measure: event.target.value })}
          />
          <Button variant="primary" type="submit" disabled={editingDisabled || submittingLog}>
            <FilePenLine size={18} aria-hidden /> {submittingLog ? '저장 중…' : '일지 저장'}
          </Button>
        </form>
        {user && (
          <CopyPersonalNote
            repertoireId={repertoireItemId}
            groupId={access?.groupId}
            disabled={editingDisabled || submittingLog || !access?.role}
            onResult={(message) => {
              announce(message);
              logs.reload();
            }}
          />
        )}
        <div role="status" className="subtle">
          {announcement}
        </div>
      </Card>

      {logs.loading && !logs.data ? (
        <Card className="loading-panel practice-data-message" role="status">
          연습일지를 불러오는 중…
        </Card>
      ) : null}
      {logs.error ? (
        <Card className="error-panel practice-data-message" role="alert">
          <strong>연습일지를 불러오지 못했습니다.</strong>
          <span>{logs.error.message}</span>
          <Button size="compact" onClick={logs.reload}>
            다시 시도
          </Button>
        </Card>
      ) : null}
      {logs.data?.offline ? (
        <Card className="score-data-message practice-data-message" role="status">
          <strong>저장된 오프라인 연습일지를 표시합니다.</strong>
          <span>네트워크가 복구될 때까지 일지와 할일은 읽기 전용입니다.</span>
          <Button
            size="compact"
            onClick={() => {
              logs.reload();
              members.reload();
            }}
          >
            다시 연결
          </Button>
        </Card>
      ) : null}
      {user && logs.data && !offlineReadOnly && members.error ? (
        <Card className="error-panel practice-data-message" role="alert">
          <strong>그룹 멤버를 불러오지 못했습니다.</strong>
          <span>할일은 저장할 수 있지만 담당자는 지정할 수 없습니다.</span>
          <Button size="compact" onClick={members.reload}>
            멤버 다시 불러오기
          </Button>
        </Card>
      ) : null}
      {user && logs.data?.accessUnavailable ? (
        <Card className="error-panel practice-data-message" role="alert">
          <strong>연습일지 권한을 확인하지 못했습니다.</strong>
          <span>본인이 만든 일지와 할일만 수정할 수 있습니다.</span>
          <Button size="compact" onClick={logs.reload}>
            권한 다시 확인
          </Button>
        </Card>
      ) : null}
      {user &&
      logs.data &&
      !offlineReadOnly &&
      !members.loading &&
      !members.error &&
      members.data?.length === 0 ? (
        <p className="subtle practice-member-empty" role="status">
          지정할 수 있는 그룹 멤버가 없습니다. 그룹에 멤버를 초대하면 담당자를 선택할 수 있습니다.
        </p>
      ) : null}

      <div className="practice-log-list">
        {logs.data?.unlinkedTodos.length ? (
          <Card className="practice-log">
            <h2>일지에 연결되지 않은 할 일</h2>
            <div className="todo-list">{renderTasks(logs.data.unlinkedTodos)}</div>
          </Card>
        ) : null}
        {!logs.loading && logs.data?.items.length === 0 ? (
          <Card>
            <EmptyState
              icon={<ClipboardCheck size={36} aria-hidden />}
              title="아직 연습일지가 없습니다"
              description="오늘 발견한 한 가지부터 기록해 보세요."
            />
          </Card>
        ) : null}
        {logs.data?.items.map((log) => (
          <Card key={log.id} className="practice-log">
            <header>
              <div className="cluster">
                <strong>{log.authorDisplayName}</strong>
                <span className="subtle">{new Date(log.createdAt).toLocaleString('ko-KR')}</span>
              </div>
              {(!user || log.authorId === user.id || canManagePractice) && !offlineReadOnly && (
                <Button
                  variant="ghost"
                  size="compact"
                  type="button"
                  disabled={editingDisabled}
                  aria-label={`일지 수정 · ${log.authorDisplayName} · ${log.bodyMarkdown.slice(0, 40)}`}
                  onClick={() => setEditing({ log })}
                >
                  <FilePenLine size={18} aria-hidden />
                  일지 수정
                </Button>
              )}
            </header>
            {journalAnchors(log).length > 0 && (
              <div className="journal-positions">
                {journalAnchors(log).map((anchor, i, all) => {
                  const place = [
                    anchor.measureNumber ? `${anchor.measureNumber}마디` : null,
                    anchor.page ? `${anchor.page}쪽` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <div key={i}>
                      <Link
                        className="practice-anchor-link"
                        to={anchorPath(repertoireItemId, anchor)}
                        aria-label={`${all.length > 1 ? `위치 ${i + 1} · ` : ''}${place}를 악보에서 보기`}
                      >
                        <StatusBadge tone="info">
                          <MapPin size={13} aria-hidden />
                          {all.length > 1 && `위치 ${i + 1} · `}
                          {place} · 악보에서 보기
                        </StatusBadge>
                      </Link>
                      {anchor.note && <span>{anchor.note}</span>}
                    </div>
                  );
                })}
              </div>
            )}
            <MarkdownContent>{log.bodyMarkdown}</MarkdownContent>
            <div className="todo-list">
              {renderTasks(log.todos, log.id)}
              <form
                className="todo-adder"
                onSubmit={(event) => {
                  event.preventDefault();
                  void addTodo(log.id);
                }}
              >
                <label>
                  <span>할일</span>
                  <input
                    className="fmr-input"
                    disabled={editingDisabled}
                    value={(todoDrafts[log.id] ?? EMPTY_TODO_DRAFT).content}
                    onChange={(event) => updateTodoDraft(log.id, { content: event.target.value })}
                    placeholder="할일 추가"
                    required
                  />
                </label>
                <label>
                  <span>담당자 (선택)</span>
                  <select
                    className="fmr-input"
                    value={(todoDrafts[log.id] ?? EMPTY_TODO_DRAFT).assigneeId}
                    onChange={(event) =>
                      updateTodoDraft(log.id, { assigneeId: event.target.value })
                    }
                    disabled={
                      editingDisabled ||
                      (user
                        ? members.loading || Boolean(members.error) || members.data?.length === 0
                        : false)
                    }
                  >
                    <option value="">담당자 없음</option>
                    {user ? (
                      members.data?.map((member) => (
                        <option key={member.userId} value={member.userId}>
                          {member.displayName} ({member.email})
                        </option>
                      ))
                    ) : (
                      <option value="local">나</option>
                    )}
                  </select>
                </label>
                <Field
                  label="기한 (선택)"
                  type="date"
                  disabled={editingDisabled}
                  value={(todoDrafts[log.id] ?? EMPTY_TODO_DRAFT).dueDate}
                  onChange={(event) => updateTodoDraft(log.id, { dueDate: event.target.value })}
                />
                <Button
                  size="icon"
                  type="submit"
                  aria-label="할일 추가"
                  disabled={editingDisabled || submittingTasks.has(log.id)}
                >
                  <Plus size={18} aria-hidden />
                </Button>
                {(!user || log.authorId === user.id || canManagePractice) && !offlineReadOnly ? (
                  <Button
                    size="icon"
                    type="button"
                    variant="ghost"
                    aria-label={`일지 삭제 · ${log.authorDisplayName} · ${log.bodyMarkdown.slice(0, 40)}${log.measureNumber ? ' · ' + log.measureNumber + '마디' : ''}`}
                    disabled={editingDisabled}
                    onClick={() => setPendingDelete(log)}
                  >
                    <Trash2 size={18} aria-hidden />
                  </Button>
                ) : null}
              </form>
            </div>
          </Card>
        ))}
      </div>

      {editing && (
        <JournalItemEditor
          item={editing}
          repertoireId={repertoireItemId}
          members={members.loading || members.error ? undefined : (members.data ?? undefined)}
          disabled={editingDisabled}
          close={() => setEditing((current) => (current === editing ? undefined : current))}
          refresh={reloadLogs}
        />
      )}
      <Modal
        open={!!deleteTask}
        onOpenChange={(open) => {
          if (!open) setDeleteTask(undefined);
        }}
        title="할 일을 삭제할까요?"
        description={deleteTask?.todo.content ?? ''}
      >
        <div className="cluster modal-actions">
          <Button variant="ghost" onClick={() => setDeleteTask(undefined)}>
            취소
          </Button>
          <Button
            variant="danger"
            disabled={editingDisabled}
            onClick={() => {
              if (deleteTask) void removeTask(deleteTask);
            }}
          >
            삭제
          </Button>
        </div>
      </Modal>
      <Modal
        open={pendingDelete !== undefined}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(undefined);
        }}
        title="연습일지를 삭제할까요?"
        description={`${pendingDelete?.authorDisplayName ?? ''} · ${pendingDelete?.bodyMarkdown.slice(0, 80) ?? ''}${pendingDelete?.measureNumber ? ' · ' + pendingDelete.measureNumber + '마디' : ''} — 연결된 할 일 ${pendingDelete?.todos.length ?? 0}개도 함께 삭제되며 되돌릴 수 없습니다.`}
      >
        <div className="cluster modal-actions">
          <Button variant="ghost" onClick={() => setPendingDelete(undefined)}>
            취소
          </Button>
          <Button
            variant="danger"
            disabled={editingDisabled}
            onClick={() => {
              if (pendingDelete) void deleteLog(pendingDelete);
              setPendingDelete(undefined);
            }}
          >
            <Trash2 size={18} aria-hidden /> 삭제
          </Button>
        </div>
      </Modal>
    </div>
  );
}
