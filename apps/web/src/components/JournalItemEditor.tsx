import { useRef, useState, type FormEvent } from 'react';
import { Button, Field, Modal } from '@feelmyrythm/ui';
import { storageErrorMessage } from './StoragePressureNotice';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  changeLog,
  journalAnchors,
  updateLocalTask,
  type JournalAnchor,
  type PracticeLog,
  type Todo,
} from '../lib/practiceJournal';

export type JournalEdit = { log: PracticeLog } | { todo: Todo; logId: string };

function editedAnchors(previous: JournalAnchor[], measures: string[]) {
  return measures.flatMap((input, index): JournalAnchor[] => {
    const next = { ...previous[index] };
    if (!input) {
      delete next.measureNumber;
      if (next.page) return [next];
      if (next.note || next.scoreId)
        throw new Error('설명이나 파트가 연결된 마디는 번호를 입력해 주세요.');
      return [];
    }
    const value = Number(input);
    if (!Number.isSafeInteger(value) || value < 1)
      throw new Error('마디는 1 이상의 정수로 입력해 주세요.');
    return [{ ...next, measureNumber: value }];
  });
}

export function JournalItemEditor({
  item,
  repertoireId,
  members,
  disabled,
  close,
  refresh,
}: {
  item: JournalEdit;
  repertoireId: string;
  members: { userId: string; displayName: string; email: string }[] | undefined;
  disabled: boolean;
  close: () => void;
  refresh: () => void;
}) {
  const { user: account, client } = useAuth();
  const user = repertoireId === 'local' ? null : account;
  const log = 'log' in item ? item.log : undefined;
  const todo = 'todo' in item ? item.todo : undefined;
  const anchors = log ? journalAnchors(log) : [];
  const [text, setText] = useState(log?.bodyMarkdown ?? todo?.content ?? '');
  const [measures, setMeasures] = useState(() =>
    anchors.length ? anchors.map((a) => a.measureNumber?.toString() ?? '') : [''],
  );
  const [due, setDue] = useState(todo?.dueDate ?? '');
  const originalAssignee =
    todo?.assigneeId ??
    (todo?.legacyAssignee ? 'legacy' : todo?.assigneeDisplayName && !user ? 'local' : '');
  const [assignee, setAssignee] = useState(originalAssignee);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const saving = useRef(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (saving.current || disabled) return;
    const content = text.trim();
    if (!content) {
      setError(log ? '연습 메모를 입력해 주세요.' : '할 일을 입력해 주세요.');
      return;
    }
    saving.current = true;
    setPending(true);
    setError('');
    try {
      if ('log' in item) {
        const source = item.log;
        const next = editedAnchors(anchors, measures);
        const changed = JSON.stringify(next) !== JSON.stringify(anchors);
        if (user) {
          await client.patch(`/logs/${encodeURIComponent(source.id)}`, {
            content,
            ...(changed ? { anchors: next } : {}),
            expectedUpdatedAt: source.updatedAt,
          });
        } else {
          await changeLog(repertoireId, source.id, (row) => {
            if (
              row.bodyMarkdown !== source.bodyMarkdown ||
              row.measureNumber !== source.measureNumber ||
              JSON.stringify(journalAnchors(row)) !== JSON.stringify(anchors)
            )
              throw new Error('다른 탭에서 일지를 수정했습니다. 목록을 확인해 주세요.');
            const result = { ...row, bodyMarkdown: content };
            if (row.anchors) result.anchors = next;
            if (next[0]?.measureNumber) result.measureNumber = next[0].measureNumber;
            else delete result.measureNumber;
            return result;
          });
        }
      } else {
        const source = item.todo;
        if (user) {
          await client.patch(`/todos/${encodeURIComponent(source.id)}`, {
            content,
            expectedUpdatedAt: source.updatedAt,
            ...(assignee === originalAssignee ? {} : { assigneeId: assignee || null }),
            ...(due === (source.dueDate ?? '') ? {} : { dueDate: due || null }),
          });
        } else {
          await updateLocalTask(repertoireId, item.logId, source, (row) => {
            const result = { ...row, content };
            if (due) result.dueDate = due;
            else delete result.dueDate;
            if (assignee === 'local') result.assigneeDisplayName = '나';
            else delete result.assigneeDisplayName;
            return result;
          });
        }
      }
      close();
      refresh();
    } catch (cause) {
      if (cause instanceof ApiError && [403, 404, 409].includes(cause.status)) {
        setError(
          cause.status === 409
            ? '다른 사람이 먼저 수정했습니다. 입력한 내용을 복사하고 새로 불러온 목록과 비교해 주세요.'
            : '대상이 삭제됐거나 권한이 변경되었습니다. 입력한 내용은 이 창에 남아 있습니다.',
        );
        refresh();
      } else
        setError(
          !user
            ? storageErrorMessage(cause)
            : '저장하지 못했습니다. 연결과 입력을 확인하고 다시 시도해 주세요.',
        );
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  const missing = !!assignee && !members?.some((m) => m.userId === assignee);
  return (
    <Modal
      open
      title={log ? '일지 수정' : '할 일 수정'}
      description="작성 시각과 다른 할 일은 그대로 유지됩니다."
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <form className="journal-editor" onSubmit={(e) => void save(e)}>
        <label>
          {log ? '연습 메모 수정' : '할 일 내용 수정'}
          <textarea
            className="fmr-input"
            disabled={pending}
            value={text}
            onChange={(e) => setText(e.target.value)}
            required
            rows={log ? 5 : 2}
          />
        </label>
        {log ? (
          <>
            {measures.map((value, index) => (
              <div key={index}>
                <Field
                  label={`연결 마디 ${index + 1}`}
                  type="number"
                  min={1}
                  step={1}
                  value={value}
                  disabled={pending}
                  onChange={(e) => {
                    const next = [...measures];
                    next[index] = e.target.value;
                    setMeasures(next);
                  }}
                />
                {anchors[index]?.page ? (
                  <small>{anchors[index]?.page}쪽의 표시 위치는 유지됩니다.</small>
                ) : null}
                {anchors[index]?.note ? <p>{anchors[index]?.note}</p> : null}
              </div>
            ))}
            {user && (
              <Button
                type="button"
                variant="ghost"
                disabled={pending || !measures.at(-1)}
                onClick={() => setMeasures([...measures, ''])}
              >
                마디 추가
              </Button>
            )}
            <small>마디 번호만 연결한 경우 번호를 지우면 연결이 해제됩니다.</small>
          </>
        ) : (
          <>
            <label>
              담당자 변경
              <select
                className="fmr-input"
                disabled={pending || (!!user && !members)}
                value={assignee}
                onChange={(e) => setAssignee(e.target.value)}
              >
                <option value="">미지정</option>
                {user && missing && (
                  <option value={assignee} disabled>
                    {todo?.legacyAssignee
                      ? `이전 담당 ${todo.legacyAssignee} · 재지정 필요`
                      : '기존 담당자 유지'}
                  </option>
                )}
                {user ? (
                  members?.map((m) => (
                    <option value={m.userId} key={m.userId}>
                      {m.displayName} ({m.email})
                    </option>
                  ))
                ) : (
                  <option value="local">나</option>
                )}
              </select>
            </label>
            <Field
              label="기한 변경"
              type="date"
              disabled={pending}
              value={due}
              onChange={(e) => setDue(e.target.value)}
            />
          </>
        )}
        {error && <p role="alert">{error}</p>}
        {pending && <p role="status">저장 중입니다. 지금 창을 닫아도 요청은 계속됩니다.</p>}
        <div className="cluster modal-actions">
          <Button variant="ghost" type="button" onClick={close}>
            {pending ? '닫기' : '취소'}
          </Button>
          <Button type="submit" disabled={pending || disabled}>
            수정 저장
          </Button>
        </div>
      </form>
    </Modal>
  );
}
