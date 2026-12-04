import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@feelmyrythm/ui';
import { ApiError, type ApiClient } from '../lib/api';
import { localDb, type LocalMeasureMap, type LocalScore } from '../lib/localDb';
import { getScore, listRepertoireAnnotations, type VersionedAnnotation } from '../lib/scoreApi';

interface Props {
  score: LocalScore;
  annotations: readonly VersionedAnnotation[];
  regions: LocalMeasureMap['regions'];
  offset: number;
  project?: { client: ApiClient; userId: string; repertoireId: string };
}

export function AnnotatedPdfExport({ score, regions, annotations, offset, project }: Props) {
  const [privateMarks, setPrivateMarks] = useState(false);
  const inputs = useMemo(
    () => ({ annotations, regions, offset, source: score.blob, includePrivate: privateMarks }),
    [annotations, regions, offset, score.blob, privateMarks],
  );
  const [result, setResult] = useState<{
    inputs: typeof inputs;
    busy?: boolean;
    notice?: string;
    download?: { url: string; name: string };
  }>();
  const current = result?.inputs === inputs ? result : undefined;
  const { busy, notice, download } = current ?? {};
  const operation = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(
    () => () => {
      operation.current?.abort();
      operation.current = undefined;
    },
    [inputs],
  );
  useEffect(
    () => () => {
      if (download) URL.revokeObjectURL(download.url);
    },
    [download],
  );

  async function save() {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setResult({ inputs, busy: true });
    try {
      const [annotations, { exportAnnotatedPdf }] = await Promise.all([
        project ? readProjectMarks(project, score.id) : localDb.listAnnotations(score.id),
        import('../lib/annotatedPdf'),
      ]);
      if (controller.signal.aborted) return;
      const pdf = await exportAnnotatedPdf({
        ...inputs,
        scoreId: score.id,
        annotations,
        projectUserId: project?.userId,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const file = {
        name: score.name.replace(/\.pdf$/i, '') + '-표시.pdf',
        url: URL.createObjectURL(pdf.blob),
      };
      const anchor = document.createElement('a');
      anchor.href = file.url;
      anchor.download = file.name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setResult({
        inputs,
        download: file,
        notice: `표시 ${pdf.count}개를 담은 PDF를 만들었습니다.`,
      });
    } catch (error) {
      if (!controller.signal.aborted) {
        setResult({
          inputs,
          notice:
            error instanceof ApiError && [401, 403, 404].includes(error.status)
              ? '이 프로젝트 악보를 읽을 권한을 확인할 수 없습니다.'
              : error instanceof Error && /encrypt/i.test(error.message)
                ? '암호로 보호된 PDF는 표시 사본을 만들 수 없습니다.'
                : project && error instanceof TypeError && /fetch|network|load/i.test(error.message)
                  ? '프로젝트 표시를 확인하려면 인터넷에 연결한 뒤 다시 시도하세요.'
                  : '표시한 PDF를 만들지 못했습니다. 파일을 확인한 뒤 다시 시도하세요.',
        });
      }
    } finally {
      if (!controller.signal.aborted) {
        operation.current = undefined;
      }
    }
  }

  return (
    <details className="score-accompaniment">
      <summary>표시한 PDF 내보내기</summary>
      <p>
        {project
          ? '프로젝트에 공개된 표시를 새 PDF에 담습니다.'
          : '이 악보에서 공유 범위로 저장한 표시를 새 PDF에 담습니다.'}
      </p>
      <label>
        <input
          type="checkbox"
          checked={privateMarks}
          disabled={busy}
          onChange={(e) => setPrivateMarks(e.target.checked)}
        />{' '}
        내 비공개 표시 포함
      </label>
      <Button disabled={busy} onClick={() => void save()}>
        {busy ? 'PDF 만드는 중…' : '표시한 PDF 다운로드'}
      </Button>
      {notice ? <p role="status">{notice}</p> : null}
      {download ? (
        <a href={download.url} download={download.name}>
          만든 PDF 다시 다운로드
        </a>
      ) : null}
    </details>
  );
}

async function readProjectMarks(project: NonNullable<Props['project']>, scoreId: string) {
  const [score, annotations] = await Promise.all([
    getScore(project.client, scoreId),
    listRepertoireAnnotations(project.client, project.repertoireId),
  ]);
  if (score.repertoireId !== project.repertoireId || score.uploadStatus !== 'ready')
    throw new Error('악보가 현재 프로젝트에 속하지 않습니다.');
  return annotations;
}
