import { Button } from '@feelmyrythm/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { ApiError, type ApiClient } from '../lib/api';
import type { OmrDraft } from '../lib/scoreApi';

interface Props {
  client: ApiClient;
  userId: string | undefined;
  scoreId: string;
  draft: OmrDraft;
  canManage: boolean;
  onRefresh: () => void;
}

export function OmrMovementDownload({
  client,
  userId,
  scoreId,
  draft,
  canManage,
  onRefresh,
}: Props) {
  if (
    !canManage ||
    !userId ||
    draft.scoreId !== scoreId ||
    draft.status !== 'succeeded' ||
    !draft.hasAdditionalMovementFiles
  )
    return null;
  return (
    <DownloadAction
      key={JSON.stringify([userId, scoreId, draft.id])}
      client={client}
      onRefresh={onRefresh}
      path={`/scores/${encodeURIComponent(scoreId)}/omr-drafts/${encodeURIComponent(draft.id)}/movement-files`}
    />
  );
}

const errors = {
  access: '추가 악장 파일을 받으려면 현재 프로젝트의 리더 권한이 필요합니다.',
  missing: '이 인식 작업의 추가 악장 파일이 없습니다. 최근 작업을 확인하세요.',
  retry: '추가 악장 파일을 내려받지 못했습니다. 연결을 확인한 뒤 다시 시도하세요.',
};

function DownloadAction({
  client,
  path,
  onRefresh,
}: Pick<Props, 'client' | 'onRefresh'> & { path: string }) {
  const request = useRef<AbortController | null>(null);
  const release = useRef<(() => void) | undefined>(undefined);
  const [busy, setBusy] = useState(false);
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
    setError(undefined);
    release.current?.();
    try {
      const blob = await client.getBlob(path, 'application/zip', controller.signal);
      if (controller.signal.aborted) return;
      if (!blob.size || blob.type.split(';')[0] !== 'application/zip')
        throw new Error('Unexpected archive');
      const url = URL.createObjectURL(blob);
      // Let the browser start the save, then release its copy even if this score stays open.
      const dispose = () => {
        window.clearTimeout(timer);
        URL.revokeObjectURL(url);
        release.current = undefined;
      };
      const timer = window.setTimeout(dispose, 30_000);
      release.current = dispose;
      const link = document.createElement('a');
      link.href = url;
      link.download = 'additional-movements.zip';
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
      }
    } catch (reason) {
      if (controller.signal.aborted) return;
      release.current?.();
      setError(
        reason instanceof ApiError && [401, 403].includes(reason.status)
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
      <p>첫 악장 다음에 인식한 MusicXML을 순서대로 담은 교정용 파일입니다.</p>
      <Button disabled={busy} onClick={() => void download()}>
        {busy ? '추가 악장 받는 중…' : '추가 악장 MusicXML 다운로드 (ZIP)'}
      </Button>
      {error && <p role="alert">{errors[error]}</p>}
      {(error === 'access' || error === 'missing') && (
        <Button onClick={onRefresh}>권한과 최근 작업 다시 확인</Button>
      )}
    </div>
  );
}
