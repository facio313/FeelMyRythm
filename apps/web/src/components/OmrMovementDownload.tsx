import { Button } from '@feelmyrythm/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { ApiError, type ApiClient } from '../lib/api';
import { downloadBlob, fileSaveError } from '../lib/download';
import type { OmrDraft } from '../lib/scoreApi';

interface Props {
  client: ApiClient;
  userId: string | undefined;
  scoreId: string;
  scoreName?: string;
  draft: OmrDraft;
  canManage: boolean;
  onRefresh: () => void;
}

export function OmrMovementDownload({
  client,
  userId,
  scoreId,
  scoreName,
  draft,
  canManage,
  onRefresh,
}: Props) {
  const activeJob =
    draft.status === 'succeeded' && draft.hasAdditionalMovementFiles
      ? draft.id
      : draft.retainedMovementJobId;
  if (!canManage || !userId || draft.scoreId !== scoreId || !activeJob) return null;
  const stem =
    scoreName
      ?.replace(/\.[^.]+$/u, '')
      .replace(/[^\p{L}\p{N} _-]+/gu, '-')
      .trim()
      .slice(0, 64) || '악보';
  return (
    <div>
      {activeJob !== draft.id && (
        <p>최근 시도와 별개로 이전에 인식한 반주 후보의 추가 악장을 보관 중입니다.</p>
      )}
      <DownloadAction
        key={JSON.stringify([userId, scoreId, activeJob, draft.id])}
        client={client}
        fileName={`${stem}-${activeJob.replace(/[^a-zA-Z0-9_-]/gu, '-').slice(0, 36)}-추가악장.zip`}
        onRefresh={onRefresh}
        path={`/scores/${encodeURIComponent(scoreId)}/omr-drafts/${encodeURIComponent(activeJob)}/movement-files`}
      />
    </div>
  );
}

const errors = {
  save: fileSaveError,
  access: '추가 악장 파일을 받으려면 현재 프로젝트의 리더 권한이 필요합니다.',
  missing: '이 인식 작업의 추가 악장 파일이 없습니다. 최근 작업을 확인하세요.',
  retry: '추가 악장 파일을 내려받지 못했습니다. 연결을 확인한 뒤 다시 시도하세요.',
};

function DownloadAction({
  client,
  path,
  fileName,
  onRefresh,
}: Pick<Props, 'client' | 'onRefresh'> & { path: string; fileName: string }) {
  const request = useRef<AbortController | null>(null);
  const release = useRef<(() => void) | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<keyof typeof errors>();
  useLayoutEffect(
    () => () => {
      request.current?.abort();
      release.current?.();
    },
    [],
  );

  async function download() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice('');
    setError(undefined);
    release.current?.();
    let exporting = false;
    try {
      const blob = await client.getBlob(path, 'application/zip', controller.signal);
      if (controller.signal.aborted) return;
      if (!blob.size || blob.type.split(';')[0] !== 'application/zip')
        throw new Error('Unexpected archive');
      exporting = true;
      const result = await downloadBlob(blob, fileName, {
        signal: controller.signal,
        onRelease: (dispose) => {
          release.current = dispose;
        },
      });
      if (controller.signal.aborted) return;
      if (result === 'cancelled') setNotice('ZIP 저장을 취소했습니다.');
      if (result === 'saved') setNotice('추가 악장 ZIP을 저장했습니다.');
    } catch (reason) {
      if (controller.signal.aborted) return;
      release.current?.();
      setError(
        exporting
          ? 'save'
          : reason instanceof ApiError && [401, 403].includes(reason.status)
            ? 'access'
            : reason instanceof ApiError && reason.status === 404
              ? 'missing'
              : 'retry',
      );
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <div>
      <p>미리보기에서 제외한 악장을 원래 번호 순으로 담은 교정용 MusicXML입니다.</p>
      <Button disabled={busy} onClick={() => void download()}>
        {busy ? '추가 악장 받는 중…' : '추가 악장 MusicXML 다운로드 (ZIP)'}
      </Button>
      {error && <p role="alert">{errors[error]}</p>}
      {notice && <p role="status">{notice}</p>}
      {(error === 'access' || error === 'missing') && (
        <Button onClick={onRefresh}>권한과 최근 작업 다시 확인</Button>
      )}
    </div>
  );
}
