import { expandTimeline, seekPoint, type PracticeLoop, type TempoMap } from '@feelmyrythm/core';
import { Button } from '@feelmyrythm/ui';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { ApiError, type ApiClient } from '../lib/api';
import { MUSIC_XML_FILES, readMusicXml } from '../lib/musicxml';
import { parseMusicXmlAccompaniment, type MusicXmlPart } from '../lib/musicxml-accompaniment';
import { OmrPitchCorrection } from './OmrPitchCorrection';
import {
  getOmrDraft,
  getRecognizedNotes,
  getRecognizedNotesStatus,
  approveRecognizedNotes,
  publishAccompanimentFile,
} from '../lib/scoreApi';
import { useAsync } from '../lib/useAsync';
import type { OmrReviewLocation, ReviewRegion } from './OmrMeasureReview';
import { ScoreAccompanimentControls } from './ScoreAccompanimentControls';
import { buildAccompanimentTones } from '../lib/scoreAccompaniment';

const noRegions: readonly ReviewRegion[] = [];
const noParts: MusicXmlPart[] = [];

function playbackIssue(
  map: TempoMap | undefined,
  parts: MusicXmlPart[],
  offset: number,
  startMeasure = 1,
  loop?: PracticeLoop,
): string | undefined {
  if (!map || !parts.length) return;
  try {
    const timeline = loop ? expandTimeline(map, { practiceLoop: loop }) : expandTimeline(map);
    const from = loop || startMeasure === 1 ? 0 : seekPoint(timeline, startMeasure, 1);
    buildAccompanimentTones(map, timeline, { parts, measureNumberOffset: offset }, from);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

interface Props {
  reviewLocation?: OmrReviewLocation;
  startMeasure?: number;
  practiceLoop?: PracticeLoop;
  tempoMapUnconfirmed?: boolean;
  panelRef?: Ref<HTMLDetailsElement>;
  client: ApiClient;
  scoreId: string;
  scoreName: string;
  draftId?: string;
  canManage: boolean;
  playing: boolean;
  selection?: { blob: Blob; parts: MusicXmlPart[] };
  onChange: (
    blob: Blob,
    parts: MusicXmlPart[],
    jobId: string | undefined,
    approved: boolean,
  ) => void;
  onRelease: (blob: Blob) => void;
  onTempoDraft: (blob: Blob) => Promise<boolean>;
}

function scoreBaseName(scoreName: string) {
  return (
    scoreName
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.[^.]+$/, '') || '악보'
  );
}

function checkFileSize(blob: Blob) {
  if (blob.size > 8 * 1024 * 1024)
    throw new Error('압축을 푼 반주가 8 MiB를 넘습니다. 파트를 나눈 파일을 선택해 주세요.');
}

function OriginalMusicXmlDownload({ blob, scoreName }: { blob: Blob; scoreName: string }) {
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const anchor = link.current;
    if (!anchor) return;
    const url = URL.createObjectURL(blob);
    anchor.href = url;
    return () => {
      anchor.removeAttribute('href');
      URL.revokeObjectURL(url);
    };
  }, [blob]);
  return (
    <a ref={link} className="fmr-button" download={scoreBaseName(scoreName) + '.musicxml'}>
      원본 MusicXML 다운로드
    </a>
  );
}

export function RecognizedNoteReview({
  trimmed,
  messages,
}: {
  trimmed: boolean;
  messages: string[];
}) {
  if (!messages.length) return trimmed ? <p>마디 끝에서 줄인 음이 없습니다.</p> : null;
  return (
    <details open={messages.length <= 3}>
      <summary>
        {trimmed ? '마디 끝 교정 내역' : '원본 음 길이 검토'} · {messages.length}건
      </summary>
      <ul>
        {messages.map((message, index) => (
          <li key={index}>{message}</li>
        ))}
      </ul>
    </details>
  );
}

export function RecognizedAccompaniment({
  panelRef,
  client,
  scoreId,
  scoreName,
  reviewLocation,
  startMeasure = 1,
  practiceLoop,
  tempoMapUnconfirmed = false,
  draftId,
  canManage,
  playing,
  selection,
  onChange,
  onRelease,
  onTempoDraft,
}: Props) {
  const [opened, setOpened] = useState(false);
  const [review, setReview] = useState<{ id: string; trim: boolean }>();
  const modeName = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [filePreview, setFilePreview] = useState<{
    fileName: string;
    blob: Blob;
    expectedApprovedId: string | null;
    correction?: { jobId: string; description: string };
  }>();
  const justShared = useRef<{ id: string; parts: MusicXmlPart[] } | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const status = useAsync(
    async () => (opened ? getRecognizedNotesStatus(client, scoreId) : null),
    [client, scoreId, opened, draftId],
  );
  const candidateId = canManage ? status.data?.draftJobId : undefined;
  const localFile =
    canManage && (!filePreview?.correction || filePreview.correction.jobId === candidateId)
      ? filePreview
      : undefined;
  const reviewing =
    !localFile && candidateId && review?.id === candidateId ? candidateId : undefined;
  const trim = Boolean(reviewing && review?.trim);
  const approvedId = status.data?.approvedJobId;
  const load = useAsync(async () => {
    if (localFile || (!reviewing && !approvedId)) return null;
    const notes = await getRecognizedNotes(client, scoreId, reviewing, trim);
    if (trim && !notes?.trimMeasureOverruns)
      throw new Error('교정한 미리듣기를 불러오지 못했습니다.');
    return notes;
  }, [client, scoreId, reviewing, approvedId, trim, localFile]);
  const source = load.data;
  const approvedOrDraftBlob = useMemo(
    () =>
      source
        ? new Blob([source.musicXml], { type: 'application/vnd.recordare.musicxml+xml' })
        : undefined,
    [source],
  );
  const originalDraft =
    reviewing &&
    !trim &&
    source?.jobId === reviewing &&
    source.sourceKind !== 'file' &&
    !source.trimMeasureOverruns
      ? approvedOrDraftBlob
      : undefined;
  const activeReview =
    reviewing &&
    source?.jobId === reviewing &&
    Boolean(source.trimMeasureOverruns) === trim &&
    source.sourceKind !== 'file' &&
    reviewLocation
      ? reviewing
      : undefined;
  const suppliedDraft = reviewLocation?.draft;
  const knownDraft =
    suppliedDraft?.scoreId === scoreId &&
    suppliedDraft.id === activeReview &&
    suppliedDraft.status === 'succeeded'
      ? suppliedDraft
      : undefined;
  const fetchDraft = activeReview && !knownDraft ? activeReview : undefined;
  const lookup = useAsync(
    async () => (fetchDraft ? getOmrDraft(client, fetchDraft) : null),
    [client, fetchDraft],
  );
  const candidateDraft =
    knownDraft ??
    (lookup.data?.id === activeReview &&
    lookup.data?.scoreId === scoreId &&
    lookup.data.status === 'succeeded'
      ? lookup.data
      : undefined);
  const blob = localFile?.blob ?? approvedOrDraftBlob;
  useEffect(
    () => () => {
      if (blob) onRelease(blob);
    },
    [blob, onRelease],
  );
  useEffect(() => {
    const pending = justShared.current;
    if (!pending || reviewing || localFile || !source || !approvedOrDraftBlob) return;
    if (approvedId !== pending.id || source.jobId !== pending.id) return;
    justShared.current = null;
    onChange(approvedOrDraftBlob, pending.parts, pending.id, true);
  }, [approvedId, approvedOrDraftBlob, source, reviewing, localFile, onChange]);

  const selectedParts = blob && selection?.blob === blob ? selection.parts : noParts;
  const map = reviewLocation?.map;
  const offset = reviewLocation?.offset ?? 0;
  const previewing = Boolean(reviewing || localFile);
  // Members choose their own starting point. Publishing checks the entire score.
  const shareIssue = useMemo(
    () => (previewing ? playbackIssue(map, selectedParts, offset) : undefined),
    [previewing, map, selectedParts, offset],
  );
  const cannotShare = tempoMapUnconfirmed || Boolean(shareIssue);
  const activeCorrection = useRef<{ original?: Blob; file?: Blob }>({});
  useLayoutEffect(() => {
    activeCorrection.current = {
      ...(originalDraft && !playing ? { original: originalDraft } : {}),
      ...(localFile && !cannotShare && !playing ? { file: localFile.blob } : {}),
    };
    return () => {
      activeCorrection.current = {};
    };
  }, [originalDraft, localFile, cannotShare, playing]);
  async function previewCorrection(corrected: Blob, description: string) {
    if (!originalDraft || !reviewing || !status.data || playing || saving) return;
    checkFileSize(corrected);
    setSaving(true);
    try {
      const xml = await corrected.text();
      if (activeCorrection.current.original !== originalDraft) return;
      const selectedIds = new Set(selectedParts.map((part) => part.id));
      const parts = parseMusicXmlAccompaniment(xml).parts.filter((part) =>
        selectedIds.has(part.id),
      );
      const suffix = '-음높이-교정.musicxml';
      const base = [...scoreBaseName(scoreName)].slice(0, 255 - suffix.length).join('');
      setReview(undefined);
      setFilePreview({
        fileName: base + suffix,
        blob: corrected,
        correction: { jobId: reviewing, description },
        expectedApprovedId: status.data.approvedJobId,
      });
      onChange(corrected, parts, undefined, false);
      setNotice('');
    } finally {
      setSaving(false);
    }
  }
  async function save(id: string | null) {
    if (id && cannotShare) return;
    setSaving(true);
    setNotice('');
    try {
      await approveRecognizedNotes(client, scoreId, id, approvedId ?? null, Boolean(id && trim));
      justShared.current = id ? { id, parts: selectedParts } : null;
      setNotice(
        id
          ? '구성원이 이 악보를 다시 열면 승인한 반주를 선택할 수 있습니다.'
          : '공유한 반주를 해제했습니다.',
      );
      setReview(undefined);
      status.reload();
    } catch (error) {
      setNotice(
        error instanceof ApiError && error.status === 409
          ? '다른 리더가 반주를 바꿨습니다. 최신 상태를 확인한 뒤 다시 선택하세요.'
          : '반주 공유 설정을 저장하지 못했습니다. 다시 시도하세요.',
      );
      status.reload();
    } finally {
      setSaving(false);
    }
  }
  async function prepareFile(file: File) {
    if (!status.data || playing || saving || !canManage) return;
    setSaving(true);
    setNotice('');
    try {
      const xml = await readMusicXml(file);
      const blob = new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml' });
      checkFileSize(blob);
      setReview(undefined);
      setFilePreview({ fileName: file.name, blob, expectedApprovedId: status.data.approvedJobId });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '반주 파일을 열지 못했습니다.');
    } finally {
      setSaving(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  }
  async function shareFile() {
    if (!localFile || !selectedParts.length || cannotShare || playing || saving) return;
    setSaving(true);
    setNotice('');
    try {
      if (localFile.correction) {
        const latest = await getRecognizedNotesStatus(client, scoreId);
        if (activeCorrection.current.file !== localFile.blob) return;
        if (latest.draftJobId !== localFile.correction.jobId) {
          setFilePreview(undefined);
          setNotice('인식 원본이 바뀌었습니다. 최신 결과를 열어 음높이를 다시 확인하세요.');
          status.reload();
          return;
        }
      }
      const result = await publishAccompanimentFile(
        client,
        scoreId,
        localFile,
        localFile.correction?.jobId,
      );
      if (result.approvedJobId)
        justShared.current = { id: result.approvedJobId, parts: selectedParts };
      setNotice(`${localFile.fileName}의 반주 파트를 그룹에서 선택할 수 있습니다.`);
      setFilePreview(undefined);
      status.reload();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setFilePreview(undefined);
        status.reload();
        setNotice(
          localFile.correction
            ? '인식 원본 또는 공유 반주가 바뀌었습니다. 최신 결과를 열어 다시 교정하세요.'
            : '다른 리더가 공유 반주를 바꿨습니다. 최신 반주를 확인한 뒤 파일을 다시 선택해 주세요.',
        );
      } else {
        setNotice(error instanceof Error ? error.message : '반주 파일을 공유하지 못했습니다.');
      }
    } finally {
      setSaving(false);
    }
  }
  async function reviewTempo(sourceBlob: Blob) {
    setSaving(true);
    try {
      if (await onTempoDraft(sourceBlob)) {
        setNotice('인식한 박자와 마디 수를 화면 위 템포맵 초안에서 확인한 뒤 저장하세요.');
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '박자와 마디를 가져오지 못했습니다.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <details
      ref={panelRef}
      className="score-accompaniment"
      onToggle={(e) => {
        if (e.currentTarget.open) setOpened(true);
      }}
    >
      <summary>그룹 반주</summary>
      {load.loading || status.loading ? <p role="status">반주를 불러오는 중입니다.</p> : null}
      {load.error || status.error ? (
        <div role="alert">
          <p>
            {load.error instanceof ApiError && load.error.status === 404 && reviewing
              ? '이 초안에 보관된 음표가 없습니다. 새 인식 결과를 확인하세요.'
              : trim && load.error instanceof ApiError && load.error.status === 422
                ? load.error.message
                : '반주를 불러오지 못했습니다.'}
          </p>
          <Button
            disabled={playing}
            onClick={() => {
              status.reload();
              load.reload();
            }}
          >
            다시 시도
          </Button>
        </div>
      ) : null}
      {opened && status.data && !approvedId && !reviewing && !localFile ? (
        <p>이 악보에 공유된 반주가 없습니다.</p>
      ) : null}
      {!localFile && !reviewing && source?.sourceKind === 'file' && (
        <p>공유 반주 파일 · {source.fileName}</p>
      )}
      {reviewing ? (
        <fieldset disabled={playing || saving}>
          <legend>인식 반주 미리듣기 방식</legend>
          <label>
            <input
              type="radio"
              name={modeName}
              checked={!trim}
              onChange={() => setReview({ id: reviewing, trim: false })}
            />{' '}
            원본 음 길이
          </label>
          <label>
            <input
              type="radio"
              name={modeName}
              checked={trim}
              onChange={() => setReview({ id: reviewing, trim: true })}
            />{' '}
            마디를 넘는 음을 끝에서 잘라 듣기
          </label>
        </fieldset>
      ) : null}
      {originalDraft && (
        <div>
          <OmrPitchCorrection
            blob={originalDraft}
            {...(selectedParts[0] ? { initialPart: selectedParts[0].id } : {})}
            initialMeasure={startMeasure - offset}
            disabled={playing || saving}
            onPreview={previewCorrection}
          />
          <OriginalMusicXmlDownload blob={originalDraft} scoreName={scoreName} />
          <p>외부 악보 편집기에서 음높이를 고친 뒤 교정한 파일을 선택해 미리 들으세요.</p>
        </div>
      )}
      {canManage && status.data && (!reviewing || originalDraft) && (
        <div>
          <input
            ref={fileInput}
            type="file"
            hidden
            accept={MUSIC_XML_FILES}
            aria-label="공유할 반주 파일"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) void prepareFile(file);
            }}
          />
          <Button disabled={playing || saving} onClick={() => fileInput.current?.click()}>
            {originalDraft ? '교정한 반주 파일 선택' : '반주 파일 선택'}
          </Button>
          {localFile?.correction && <p>{localFile.correction.description}</p>}
          {localFile && (
            <p>
              내 미리듣기 · {localFile.fileName}. 파트를 선택해 확인한 뒤 파일의 모든 파트를 그룹에
              공유할 수 있습니다.
              {localFile.expectedApprovedId &&
                ' 교체해도 저장한 연습 버전은 기존 반주를 사용합니다.'}
            </p>
          )}
        </div>
      )}
      {source ? (
        <RecognizedNoteReview
          trimmed={Boolean(source.trimMeasureOverruns)}
          messages={source.reviewMessages ?? []}
        />
      ) : null}
      {fetchDraft && !lookup.loading && !candidateDraft && (
        <p role="status">
          이 인식 작업의 원본 위치를 확인하지 못했습니다. 저장된 마디 영역은 계속 사용할 수
          있습니다.
          <Button onClick={lookup.reload}>인식 위치 다시 확인</Button>
        </p>
      )}
      {blob ? (
        <ScoreAccompanimentControls
          blob={blob}
          selectedParts={selectedParts}
          {...(activeReview && reviewLocation
            ? {
                review: {
                  ...reviewLocation,
                  draftRegions: candidateDraft?.regions ?? noRegions,
                  regionStatus:
                    fetchDraft && lookup.loading
                      ? 'loading'
                      : fetchDraft && !candidateDraft
                        ? 'error'
                        : 'ready',
                },
              }
            : {})}
          useOmrReleases={Boolean(source?.trimMeasureOverruns)}
          playing={playing || saving}
          onChange={(parts) => {
            if (!previewing && parts.length > selectedParts.length) {
              const issue = playbackIssue(map, parts, offset, startMeasure, practiceLoop);
              if (issue) {
                setNotice(
                  `이 파트를 추가할 수 없습니다. ${issue} 기존 선택으로 계속 연습할 수 있습니다.`,
                );
                return;
              }
            }
            setNotice('');
            if (localFile) onChange(blob, parts, undefined, false);
            else if (source)
              onChange(blob, parts, source.jobId, !reviewing && approvedId === source.jobId);
          }}
        />
      ) : null}
      {previewing && selectedParts.length > 0 && tempoMapUnconfirmed && (
        <p role="status">
          공유하기 전에 이 곡의 템포맵 상태를 확인해야 합니다. 악보 화면에서 템포맵을 다시
          불러오세요.
        </p>
      )}
      {shareIssue && (
        <p role="status">
          선택한 반주를 이 템포맵으로 재생할 수 없습니다. {shareIssue}{' '}
          {originalDraft
            ? '마디 끝 교정을 검토하거나 해당 파트를 해제하세요.'
            : '파일이나 템포맵을 확인하거나 해당 파트를 해제하세요.'}
        </p>
      )}
      {canManage && blob ? (
        <Button disabled={playing || saving} onClick={() => void reviewTempo(blob)}>
          {localFile || source?.sourceKind === 'file'
            ? '파일의 박자와 마디 검토'
            : '인식한 박자와 마디 검토'}
        </Button>
      ) : null}
      {localFile && (
        <div className="inline-actions">
          <Button
            disabled={playing || saving || !selectedParts.length || cannotShare}
            onClick={() => void shareFile()}
          >
            이 파일을 그룹에 공유
          </Button>
          <Button
            disabled={playing || saving}
            onClick={() => {
              setFilePreview(undefined);
              if (localFile.correction?.jobId === candidateId && candidateId)
                setReview({ id: candidateId, trim: false });
              setNotice('');
            }}
          >
            미리듣기 닫기
          </Button>
        </div>
      )}
      {candidateId && !reviewing && !localFile ? (
        <Button
          disabled={playing || saving}
          onClick={() => {
            setReview({ id: candidateId, trim: false });
            setNotice('');
          }}
        >
          인식한 반주 검토
        </Button>
      ) : null}
      {reviewing ? (
        <>
          <p>
            들을 파트를 골라 원본과 대조하세요. 공유하면 단원은 승인된 악보의 모든 파트 중에서 직접
            선택합니다.
          </p>
          {reviewing === approvedId ? (
            <p>
              이미 승인된 결과입니다. 미리듣기 방식을 바꿔 공유하려면 공유 중인 반주로 돌아가 기존
              승인을 해제하세요.
            </p>
          ) : null}
          <Button
            disabled={
              !selectedParts.length ||
              cannotShare ||
              playing ||
              saving ||
              source?.jobId !== reviewing ||
              reviewing === approvedId
            }
            onClick={() => void save(reviewing)}
          >
            검토한 반주 공유
          </Button>
          <Button disabled={playing || saving} onClick={() => setReview(undefined)}>
            공유 중인 반주로 돌아가기
          </Button>
        </>
      ) : null}
      {canManage && approvedId && !reviewing && !localFile ? (
        <Button
          disabled={playing || saving}
          onClick={() => {
            if (window.confirm('이 악보와 저장된 연습 버전에서 공유 반주를 모두 해제할까요?'))
              void save(null);
          }}
        >
          공유 반주 해제
        </Button>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
    </details>
  );
}
