import type { components } from '@feelmyrythm/protocol';
import { Button, Modal } from '@feelmyrythm/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { ApiError, type ApiClient } from '../lib/api';
import { useAuth } from '../lib/auth';
import { readJournal } from '../lib/practiceJournal';
import { useAsync } from '../lib/useAsync';

type Schema = components['schemas'];
interface Destination {
  repertoireId: string;
  groupId: string;
  accountId: string;
}

async function confirmDestination(
  client: ApiClient,
  { repertoireId, groupId, accountId }: Destination,
  signal: AbortSignal,
) {
  if (navigator.onLine === false) throw new Error('offline');
  const path = '/repertoire/' + encodeURIComponent(repertoireId);
  const [song, group, access] = await Promise.all([
    client.get<Schema['RepertoireOut']>(path, signal),
    client.get<Schema['GroupOut']>('/groups/' + encodeURIComponent(groupId), signal),
    client.get<Schema['RepertoireAccessOut']>(path + '/access', signal),
  ]);
  if (
    access.groupId !== groupId ||
    !['member', 'leader', 'owner'].includes(access.role) ||
    group.id !== groupId ||
    song.id !== repertoireId
  )
    throw new ApiError(403, {});
  const [project, user] = await Promise.all([
    client.get<Schema['ProjectOut']>('/projects/' + encodeURIComponent(song.projectId), signal),
    client.get<Schema['UserOut']>('/users/me', signal),
  ]);
  if (project.groupId !== groupId || project.id !== song.projectId || user.id !== accountId)
    throw new ApiError(403, {});
  return {
    projectId: project.id,
    group: group.name,
    project: project.name,
    song: song.title,
    author: user.displayName,
  };
}

export function CopyPersonalNote({
  repertoireId,
  groupId,
  disabled,
  onResult,
}: {
  repertoireId: string;
  groupId: string | undefined;
  disabled: boolean;
  onResult: (message: string) => void;
}) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        disabled={disabled || !groupId || !user}
        onClick={() => setOpen(true)}
      >
        개인 메모 가져오기
      </Button>
      {open && !disabled && groupId && user && (
        <CopyDialog
          key={JSON.stringify([user.id, repertoireId, groupId])}
          accountId={user.id}
          repertoireId={repertoireId}
          groupId={groupId}
          close={(message) => {
            setOpen(false);
            if (message) onResult(message);
          }}
        />
      )}
    </>
  );
}

function CopyDialog({
  close,
  ...destination
}: Destination & { close: (message?: string) => void }) {
  const { client } = useAuth();
  const { accountId, groupId, repertoireId } = destination;
  const preview = useAsync(
    async (signal) => {
      const target = await confirmDestination(client, destination, signal);
      signal.throwIfAborted();
      return { target, notes: await readJournal('local') };
    },
    [client, accountId, groupId, repertoireId],
  );
  const [selection, setSelection] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => inFlight.current?.abort(), [client]);
  const selected = preview.data?.notes.find((note) => note.id === selection);
  const target = preview.data?.target;

  async function copy() {
    if (!target || !selected || inFlight.current) return;
    const job = new AbortController();
    const { signal } = job;
    inFlight.current = job;
    setBusy(true);
    setError('');
    let sent = false;
    let timedOut = false;
    try {
      const fresh = await confirmDestination(client, destination, signal);
      const current = (await readJournal('local')).find((note) => note.id === selected.id);
      signal.throwIfAborted();
      if (
        fresh.projectId !== target.projectId ||
        fresh.group !== target.group ||
        fresh.project !== target.project ||
        fresh.song !== target.song ||
        fresh.author !== target.author ||
        current?.bodyMarkdown !== selected.bodyMarkdown ||
        current.measureNumber !== selected.measureNumber
      ) {
        setSelection('');
        setError('복사할 메모나 대상이 달라졌습니다. 다시 선택해 주세요.');
        preview.reload();
        return;
      }
      if (navigator.onLine === false) throw new Error('offline');
      const body: Schema['PracticeLogCreate'] = {
        content: selected.bodyMarkdown,
        anchors: selected.measureNumber ? [{ measureNumber: selected.measureNumber }] : [],
      };
      sent = true;
      const timeout = setTimeout(() => {
        timedOut = true;
        job.abort();
      }, 20_000);
      try {
        await client.request('/repertoire/' + encodeURIComponent(repertoireId) + '/logs', {
          method: 'POST',
          body: JSON.stringify(body),
          signal,
        });
        signal.throwIfAborted();
      } finally {
        clearTimeout(timeout);
      }
      close('개인 메모 한 건을 팀 일지에 복사했습니다. 원본과 할 일은 이 기기에 남아 있습니다.');
    } catch (cause) {
      if (signal.aborted && !timedOut) return;
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
        close('계정이나 곡의 접근 권한을 확인하지 못해 복사를 중단했습니다.');
      } else if (sent) {
        close('복사 결과를 확인하지 못했습니다. 다시 복사하기 전에 팀 일지를 확인해 주세요.');
      } else {
        setError(
          '개인 메모나 복사 대상을 확인하지 못했습니다. 연결과 기기 저장소를 확인해 주세요.',
        );
      }
    } finally {
      inFlight.current = null;
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title="개인 메모 한 건 복사"
      description="메모 원문과 마디만 그룹 단원에게 공유합니다. 원본과 할 일은 이 기기에 남습니다."
      initialFocus="title"
      dismissible={!busy}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <div className="journal-editor">
        {preview.loading && <p role="status">복사할 곡과 기기의 메모를 확인하는 중…</p>}
        {preview.error && (
          <div role="alert">
            <p>개인 메모 또는 공유할 곡을 열 수 없습니다. 연결과 권한을 확인해 주세요.</p>
            <Button onClick={preview.reload}>다시 확인</Button>
          </div>
        )}
        {preview.data && target && (
          <>
            <p>
              공유 대상 · {target.group} / {target.project} / {target.song}
              <br />
              작성자 · {target.author}
            </p>
            {preview.data.notes.length ? (
              <label>
                복사할 개인 메모
                <select
                  aria-label="복사할 개인 메모"
                  className="fmr-input"
                  value={selection}
                  disabled={busy}
                  onChange={(e) => {
                    setSelection(e.target.value);
                    setError('');
                  }}
                >
                  <option value="">메모를 선택하세요</option>
                  {preview.data.notes.map((note, index) => (
                    <option key={note.id} value={note.id}>
                      {index + 1}. {new Date(note.createdAt).toLocaleDateString('ko-KR')} ·{' '}
                      {note.bodyMarkdown.slice(0, 46)}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p>이 기기에 저장한 개인 메모가 없습니다.</p>
            )}
            {selected && (
              <label>
                메모 원문 · {selected.measureNumber ? selected.measureNumber + '마디' : '마디 없음'}
                <textarea
                  className="fmr-input"
                  aria-label="메모 원문"
                  rows={4}
                  readOnly
                  value={selected.bodyMarkdown}
                />
              </label>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="cluster">
          <Button type="button" disabled={busy} onClick={() => close()}>
            취소
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={busy || !selected?.bodyMarkdown.trim()}
            onClick={() => void copy()}
          >
            {busy ? '복사 중…' : '이 곡에 복사'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
