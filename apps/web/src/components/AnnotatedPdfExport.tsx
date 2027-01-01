import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@feelmyrythm/ui';
import { ApiError, type ApiClient } from '../lib/api';
import { downloadBlob, fileSaveError, usesDevicePicker } from '../lib/download';
import { localDb, type LocalMeasureMap, type LocalScore } from '../lib/localDb';
import { markFingerprint } from '../lib/annotatedPdfMarks';
import {
  getScoreSettings,
  listRepertoireAnnotations,
  type VersionedAnnotation,
} from '../lib/scoreApi';

interface Props {
  score: LocalScore;
  annotations: readonly VersionedAnnotation[];
  regions: LocalMeasureMap['regions'];
  offset: number;
  revision: number;
  version?: string;
  refresh: () => void;
  project?: { client: ApiClient; userId: string; repertoireId: string };
}

class ChangedMap extends Error {}

export function AnnotatedPdfExport({
  score,
  regions,
  annotations,
  offset,
  project,
  revision,
  version,
  refresh,
}: Props) {
  const [privateMarks, setPrivateMarks] = useState(false);
  const [result, setResult] = useState<{
    source: Blob;
    key: string;
    includePrivate: boolean;
    busy?: boolean;
    staleMap?: boolean;
    invalidated?: boolean;
    notice?: string;
    download?: { url: string; name: string };
  }>();
  const userId = project?.userId;
  // Including private notes applies to one export. A completed file keeps its original scope.
  const includePrivate = result?.includePrivate ?? privateMarks;
  const fingerprint = useMemo(
    () => markFingerprint(annotations, score.id, userId, includePrivate),
    [annotations, score.id, userId, includePrivate],
  );
  const inputs = useMemo(
    () => JSON.stringify([score.id, userId, version, offset, revision, regions]),
    [score.id, userId, version, offset, revision, regions],
  );
  const key = inputs + fingerprint;
  const stale = Boolean(
    result && (result.invalidated || result.source !== score.blob || result.key !== key),
  );
  // Once cancelled or revoked, the original task/URL cannot be reused even when
  // an undo operation later restores exactly the same set of marks.
  if (stale && result && !result.invalidated) setResult({ ...result, invalidated: true });
  const { busy, download } = stale ? {} : (result ?? {});
  const notice = stale
    ? result?.busy
      ? '사본에 포함할 표시나 위치가 바뀌어 만들기를 중단했습니다. 최신 내용으로 다시 만들어 주세요.'
      : '표시나 위치가 바뀌었습니다. 최신 내용으로 다시 만들어 주세요.'
    : result?.notice;
  const operation = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => {
    if (stale) {
      operation.current?.abort();
      operation.current = undefined;
    }
  }, [stale]);
  useLayoutEffect(
    () => () => {
      operation.current?.abort();
      operation.current = undefined;
    },
    [],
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
    const snapshot = {
      source: score.blob,
      key: inputs + markFingerprint(annotations, score.id, userId, privateMarks),
      includePrivate: privateMarks,
    };
    setResult({ ...snapshot, busy: true });
    let exporting = false;
    try {
      const [latest, { exportAnnotatedPdf }] = await Promise.all([
        project
          ? readProjectMarks(project, score.id, version ? undefined : revision, controller.signal)
          : localDb.listAnnotations(score.id),
        import('../lib/annotatedPdf'),
      ]);
      if (controller.signal.aborted) return;
      const pdf = await exportAnnotatedPdf({
        source: score.blob,
        regions,
        offset,
        includePrivate: privateMarks,
        scoreId: score.id,
        annotations: latest,
        projectUserId: project?.userId,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const scope = privateMarks ? '비공개 표시 포함' : '공유 표시만';
      const detail =
        `${scope} · 표시 ${pdf.count}개를 ${pdf.placements}곳에 반영했습니다.` +
        (pdf.missingCount
          ? ` 위치 누락 ${pdf.missingCount}개${pdf.missingMeasures.length ? ' · 곡 ' + pdf.missingMeasures.join(', ') + '마디' : ''}. 마디 매핑에서 위치를 확인하세요.`
          : '') +
        (pdf.outsidePages.length ? ' PDF에 없는 쪽 ' + pdf.outsidePages.join(', ') + '.' : '') +
        (pdf.adjustedPages.length
          ? ' 글자 위치·줄바꿈을 조정한 쪽 ' + pdf.adjustedPages.join(', ') + '.'
          : '');
      if (
        (pdf.adjustedPages.length || pdf.missingCount || pdf.outsidePages.length) &&
        !window.confirm(
          detail + '\n이대로 저장할까요? 취소 후 악보에서 표시를 옮기거나 내용을 줄일 수 있습니다.',
        )
      ) {
        setResult({ ...snapshot, notice: '저장을 취소했습니다. ' + detail });
        return;
      }
      if (project && !version)
        await checkProjectMap(project, score.id, revision, controller.signal);
      if (controller.signal.aborted) return;
      exporting = true;
      const name =
        score.name.replace(/\.pdf$/i, '') +
        (privateMarks ? '-비공개포함-표시.pdf' : '-공유-표시.pdf');
      const file = usesDevicePicker ? null : { name, url: URL.createObjectURL(pdf.blob) };
      const outcome = await downloadBlob(pdf.blob, name, {
        signal: controller.signal,
        ...(file ? { url: file.url } : {}),
      }).catch((error: unknown) => {
        if (file) URL.revokeObjectURL(file.url);
        throw error;
      });
      if (controller.signal.aborted) {
        if (file) URL.revokeObjectURL(file.url);
        return;
      }
      setResult({
        ...snapshot,
        ...(file ? { download: file } : {}),
        notice:
          outcome === 'cancelled'
            ? 'PDF 저장을 취소했습니다.'
            : detail + (outcome === 'saved' ? ' PDF를 저장했습니다.' : ' PDF를 만들었습니다.'),
      });
      setPrivateMarks(false);
    } catch (error) {
      if (!controller.signal.aborted) {
        setResult({
          ...snapshot,
          staleMap: error instanceof ChangedMap,
          notice:
            error instanceof ChangedMap
              ? error.message
              : exporting
                ? fileSaveError
                : error instanceof ApiError && [401, 403, 404].includes(error.status)
                  ? '이 프로젝트 악보를 읽을 권한을 확인할 수 없습니다.'
                  : error instanceof Error && /encrypt/i.test(error.message)
                    ? '암호로 보호된 PDF는 표시 사본을 만들 수 없습니다.'
                    : project &&
                        error instanceof TypeError &&
                        /fetch|network|load/i.test(error.message)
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
      {version ? (
        <p>연습 버전 ‘{version}’의 고정 마디 위치에 최신 표시를 적용합니다.</p>
      ) : project ? (
        <p>현재 마디 맵 r{revision}의 위치를 확인한 뒤 최신 표시를 적용합니다.</p>
      ) : null}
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
        {busy ? 'PDF 만드는 중…' : stale ? '최신 표시로 다시 만들기' : '표시한 PDF 다운로드'}
      </Button>
      {notice ? <p role="status">{notice}</p> : null}
      {result?.staleMap && !stale ? <Button onClick={refresh}>최신 마디 위치 확인</Button> : null}
      {download ? (
        <a href={download.url} download={download.name}>
          만든 PDF 다시 다운로드 · {result?.includePrivate ? '비공개 표시 포함' : '공유 표시만'}
        </a>
      ) : null}
    </details>
  );
}

async function checkProjectMap(
  project: NonNullable<Props['project']>,
  scoreId: string,
  revision: number | undefined,
  signal: AbortSignal,
) {
  const { score, measureMap } = await getScoreSettings(project.client, scoreId, signal);
  if (score.repertoireId !== project.repertoireId || score.uploadStatus !== 'ready')
    throw new Error('악보가 현재 프로젝트에 속하지 않습니다.');
  if (revision !== undefined && (measureMap?.revision ?? 0) !== revision)
    throw new ChangedMap(
      '서버의 마디 위치나 번호 보정이 변경되었습니다. 최신 위치를 확인한 뒤 다시 만들어 주세요.',
    );
}
async function readProjectMarks(
  project: NonNullable<Props['project']>,
  scoreId: string,
  revision: number | undefined,
  signal: AbortSignal,
) {
  const [, annotations] = await Promise.all([
    checkProjectMap(project, scoreId, revision, signal),
    listRepertoireAnnotations(project.client, project.repertoireId),
  ]);
  return annotations;
}
