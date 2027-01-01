import { localDb, type CachedPracticeLog, type CachedTask } from './localDb';

export type Todo = CachedTask;
export interface TodoDraft {
  content: string;
  assigneeId: string;
  dueDate: string;
}
export interface PracticeLog {
  id: string;
  authorId?: string;
  updatedAt?: string;
  bodyMarkdown: string;
  measureNumber?: number;
  anchors?: CachedPracticeLog['anchors'];
  createdAt: string;
  authorDisplayName: string;
  todos: Todo[];
}

interface JournalDraft {
  body: string;
  measure: string;
  todos: Record<string, TodoDraft>;
}
// Only retain unsaved input in this tab, scoped to the exact account and piece.
const drafts = new Map<string, JournalDraft>();
export function getJournalDraft(key: string): JournalDraft {
  return drafts.get(key) ?? { body: '', measure: '', todos: {} };
}
export function saveJournalDraft(key: string, draft: JournalDraft) {
  if (
    !draft.body &&
    !draft.measure &&
    !Object.values(draft.todos).some((t) => t.content || t.assigneeId || t.dueDate)
  ) {
    drafts.delete(key);
  } else drafts.set(key, draft);
}
// A null identity retires account drafts even during re-authentication. Keep guest notes.
export function discardOtherJournalDrafts(userId: string | null) {
  for (const key of drafts.keys()) {
    const scope: unknown = JSON.parse(key);
    if (Array.isArray(scope) && scope[0] !== null && scope[0] !== userId) drafts.delete(key);
  }
}
export function clearJournalDrafts(userId: string) {
  for (const key of drafts.keys()) {
    const scope: unknown = JSON.parse(key);
    if (Array.isArray(scope) && scope[0] === userId) drafts.delete(key);
  }
}
function validTask(value: unknown): value is Todo {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<Todo>;
  return (
    typeof row.id === 'string' &&
    row.id !== '' &&
    typeof row.content === 'string' &&
    typeof row.completed === 'boolean' &&
    [
      row.assigneeId,
      row.assigneeDisplayName,
      row.dueDate,
      row.createdById,
      row.updatedAt,
      row.legacyAssignee,
    ].every((entry) => entry === undefined || typeof entry === 'string')
  );
}
function validLog(value: unknown): value is PracticeLog {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<PracticeLog>;
  return (
    typeof row.id === 'string' &&
    row.id !== '' &&
    typeof row.bodyMarkdown === 'string' &&
    typeof row.authorDisplayName === 'string' &&
    typeof row.createdAt === 'string' &&
    Number.isFinite(Date.parse(row.createdAt)) &&
    (row.measureNumber === undefined ||
      (Number.isSafeInteger(row.measureNumber) && row.measureNumber > 0)) &&
    row.anchors === undefined &&
    Array.isArray(row.todos) &&
    row.todos.every(validTask) &&
    new Set(row.todos.map((item) => item.id)).size === row.todos.length
  );
}
function parseJournal(data: string | null): PracticeLog[] {
  if (data === null) return [];
  try {
    const rows: unknown = JSON.parse(data);
    if (
      Array.isArray(rows) &&
      rows.every(validLog) &&
      new Set(rows.map((row) => row.id)).size === rows.length
    )
      return rows;
  } catch {
    // Preserve the original string for recovery, including malformed JSON.
  }
  throw new Error('기존 일지를 읽을 수 없어 저장을 중지했습니다. 원본은 이 기기에 남아 있습니다.');
}
function journalKey(id: string) {
  return `fmr.practice.${id}`;
}

function journalSource(id: string, current: string | undefined) {
  // Preserve a damaged legacy copy in place. Do not overwrite it even when
  // a committed copy exists on the device.
  const previous = parseJournal(localStorage.getItem(journalKey(id)));
  return current === undefined ? previous : parseJournal(current);
}
export async function readJournal(id: string): Promise<PracticeLog[]> {
  return journalSource(id, await localDb.readPersonalJournal(id));
}
export async function readPersonalJournalForEditing(id: string) {
  const snapshot = await localDb.readPersonalJournalSnapshot(id);
  return {
    items: journalSource(id, snapshot?.personalJournal),
    revision: snapshot?.updatedAt ?? null,
  };
}

interface InterruptedNote {
  body: string;
  measure: string;
  revision: string | null;
}
const interruptedKey = 'fmr.practice.interrupted.v1';

export function takeInterruptedGuestNote(revision: string | null) {
  try {
    const raw = sessionStorage.getItem(interruptedKey);
    if (!raw) return;
    sessionStorage.removeItem(interruptedKey);
    const note = JSON.parse(raw) as Partial<InterruptedNote> | null;
    if (
      note?.revision === revision &&
      typeof note.body === 'string' &&
      note.body.trim() &&
      typeof note.measure === 'string'
    )
      return { body: note.body, measure: note.measure };
  } catch {
    // A blocked or damaged tab store must not prevent reading the real journal.
  }
}
export function subscribeJournal(id: string, reload: () => void) {
  const key = journalKey(id);
  const changed = (event: StorageEvent) => {
    if (event.key === null || event.key === key) reload();
  };
  window.addEventListener('storage', changed);
  let channel: BroadcastChannel | undefined;
  try {
    channel = new BroadcastChannel(key);
    channel.onmessage = reload;
  } catch {
    // The legacy mirror also emits storage events.
  }
  return () => {
    window.removeEventListener('storage', changed);
    channel?.close();
  };
}
export async function updateJournal(
  id: string,
  update: (rows: PracticeLog[]) => PracticeLog[],
  guestNote?: InterruptedNote,
) {
  // Register immediately, even when another tab is ahead of this transaction.
  // Each write owns its listeners so one completion cannot release a second write.
  function warn(event: BeforeUnloadEvent) {
    event.preventDefault();
    event.returnValue = true;
  }
  function remember(event: PageTransitionEvent) {
    if (event.persisted || !guestNote || id !== 'local') return;
    try {
      sessionStorage.setItem(interruptedKey, JSON.stringify(guestNote));
    } catch {
      // The IndexedDB transaction remains the only authoritative write.
    }
  }
  window.addEventListener('beforeunload', warn);
  if (guestNote) window.addEventListener('pagehide', remember);
  try {
    await localDb.updatePersonalJournal(id, (current) =>
      JSON.stringify(update(journalSource(id, current))),
    );
  } finally {
    window.removeEventListener('beforeunload', warn);
    window.removeEventListener('pagehide', remember);
  }
  // Previous versions and older score readers still consume this mirror.
  // A failed mirror must not report a committed insert as failed and invite a duplicate.
  try {
    const latest = await localDb.readPersonalJournal(id);
    if (latest !== undefined) {
      parseJournal(localStorage.getItem(journalKey(id)));
      localStorage.setItem(journalKey(id), latest);
    }
  } catch {
    // The committed IndexedDB copy remains readable when localStorage is full.
  }
  try {
    const channel = new BroadcastChannel(journalKey(id));
    channel.postMessage('updated');
    channel.close();
  } catch {
    // No personal data is sent, and older browsers observe the storage event.
  }
}
export function changeLog(
  id: string,
  logId: string,
  change: (row: PracticeLog) => PracticeLog | null,
) {
  return updateJournal(id, (rows) => {
    const row = rows.find((item) => item.id === logId);
    if (!row) throw new Error('다른 탭에서 이 일지를 삭제했습니다. 목록을 다시 확인해 주세요.');
    const result = change(row);
    return result
      ? rows.map((item) => (item.id === logId ? result : item))
      : rows.filter((item) => item.id !== logId);
  });
}

export type JournalAnchor = CachedPracticeLog['anchors'][number];

export function journalAnchors(log: PracticeLog): JournalAnchor[] {
  if (log.anchors?.length) return log.anchors;
  return log.measureNumber ? [{ measureNumber: log.measureNumber }] : [];
}

export function anchorPath(repertoireId: string, anchor: JournalAnchor) {
  const root =
    repertoireId === 'local' ? '/scores' : `/repertoire/${encodeURIComponent(repertoireId)}/scores`;
  const path = anchor.scoreId ? `${root}/${encodeURIComponent(anchor.scoreId)}` : root;
  const params = new URLSearchParams();
  if (anchor.measureNumber) params.set('measure', String(anchor.measureNumber));
  if (anchor.scoreId && anchor.page && anchor.x !== undefined && anchor.y !== undefined) {
    params.set('page', String(anchor.page));
    params.set('x', String(anchor.x));
    params.set('y', String(anchor.y));
  }
  return `${path}?${params.toString()}`;
}

export function updateLocalTask(
  repertoire: string,
  logId: string,
  source: Todo,
  change: (row: Todo) => Todo | null,
) {
  return changeLog(repertoire, logId, (log) => {
    const original = log.todos.find((t) => t.id === source.id);
    if (!original || JSON.stringify(original) !== JSON.stringify(source)) {
      throw new Error('다른 탭에서 이 할 일을 바꾸거나 삭제했습니다. 목록을 확인해 주세요.');
    }
    const updated = change(original);
    return {
      ...log,
      todos: log.todos.flatMap((t) => (t.id !== source.id ? [t] : updated ? [updated] : [])),
    };
  });
}

export function readJournalPosition(params: URLSearchParams) {
  const page = Number(params.get('page'));
  const horizontal = params.get('x')?.trim();
  const vertical = params.get('y')?.trim();
  if (!horizontal || !vertical || !Number.isSafeInteger(page) || page < 1) return;
  const x = Number(horizontal);
  const y = Number(vertical);
  if ([x, y].every((c) => Number.isFinite(c) && c >= 0 && c <= 1)) return { page, x, y };
}
