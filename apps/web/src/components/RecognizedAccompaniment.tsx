import { type PracticeLoop } from '@feelmyrythm/core';
import { Button } from '@feelmyrythm/ui';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { ApiError, type ApiClient } from '../lib/api';
import { downloadBlob, fileSaveError, usesDevicePicker } from '../lib/download';
import { MUSIC_XML_FILES, readMusicXml } from '../lib/musicxml';
import { parseMusicXmlAccompaniment, type MusicXmlPart } from '../lib/musicxml-accompaniment';
import { OmrPitchCorrection, type CorrectionTarget } from './OmrPitchCorrection';
import {
  getOmrDraft,
  getRecognizedNotes,
  getRecognizedNotesStatus,
  approveRecognizedNotes,
  publishAccompanimentFile,
} from '../lib/scoreApi';
import { isNetworkFailure } from '../lib/requestTransport';
import { useAsync } from '../lib/useAsync';
import type { OmrReviewLocation, ReviewRegion } from './OmrMeasureReview';
import { ScoreAccompanimentControls } from './ScoreAccompanimentControls';
import { playbackIssue } from '../lib/scoreAccompaniment';

const noRegions: readonly ReviewRegion[] = [];
const noParts: MusicXmlPart[] = [];

interface Props {
  reviewLocation?: OmrReviewLocation;
  measureMapRevision?: number;
  onHearCorrection?: (measure: number) => Promise<void>;
  onRefreshReview?: () => Promise<void>;
  startMeasure?: number;
  practiceLoop?: PracticeLoop;
  tempoMapUnconfirmed?: boolean;
  tempoDraftBusy?: boolean;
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
  onTempoSource?: (label: string | undefined) => void;
  onTempoDraft: (blob: Blob, fileName?: string, sourceLabel?: string) => Promise<boolean>;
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
    throw new Error(
      `압축을 푼 반주가 8 MiB를 넘습니다. UTF-8로 ${blob.size.toLocaleString()}바이트입니다. 파트를 나눈 파일을 선택해 주세요.`,
    );
}

function OriginalMusicXmlDownload({
  blob,
  scoreName,
  corrected = false,
}: {
  blob: Blob;
  scoreName: string;
  corrected?: boolean;
}) {
  const label = corrected ? '교정본 MusicXML 저장' : '원본 MusicXML 다운로드';
  const link = useRef<HTMLAnchorElement>(null);
  const operation = useRef<AbortController | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  useLayoutEffect(
    () => () => {
      operation.current?.abort();
      operation.current = undefined;
    },
    [],
  );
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
  const name = scoreBaseName(scoreName) + '.musicxml';
  async function save() {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setNotice('');
    try {
      const outcome = await downloadBlob(blob, name, { signal: controller.signal });
      if (!controller.signal.aborted) {
        setNotice(
          outcome === 'saved' ? 'MusicXML을 저장했습니다.' : 'MusicXML 저장을 취소했습니다.',
        );
      }
    } catch {
      if (!controller.signal.aborted) setNotice(fileSaveError);
    } finally {
      if (!controller.signal.aborted) {
        operation.current = undefined;
        setBusy(false);
      }
    }
  }
  if (usesDevicePicker)
    return (
      <>
        <Button disabled={busy} onClick={() => void save()}>
          {busy ? 'MusicXML 저장 중…' : label}
        </Button>
        {notice ? <p role="status">{notice}</p> : null}
      </>
    );
  return (
    <a ref={link} className="fmr-button" download={name}>
      {label}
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
  measureMapRevision,
  onHearCorrection,
  onRefreshReview,
  startMeasure = 1,
  practiceLoop,
  tempoMapUnconfirmed = false,
  tempoDraftBusy = false,
  draftId,
  canManage,
  playing,
  selection,
  onChange,
  onRelease,
  onTempoSource,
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
    correction?: { jobId: string; description: string; target: CorrectionTarget };
  }>();
  const [correctionRequest, setCorrectionRequest] = useState<{
    source: Blob;
    target: CorrectionTarget;
    id: string;
  }>();
  const [catalog, setCatalog] = useState<{ blob: Blob; parts: MusicXmlPart[] }>();
  const [staleBasis, setStaleBasis] = useState(false);
  const [unpublished, setUnpublished] = useState<{ scoreId: string; blob: Blob }>();
  const [partCheck, setPartCheck] = useState<{ file: Blob; part: string }>();
  const selections = useRef(new Map<string, string[]>());
  const justShared = useRef<{
    id: string;
    parts: MusicXmlPart[];
    draft?: { xml: string; trimmed: boolean };
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const status = useAsync(
    async () => (opened ? getRecognizedNotesStatus(client, scoreId) : null),
    [client, scoreId, opened, draftId],
  );
  const [lastStatus, setLastStatus] = useState<{
    data: NonNullable<typeof status.data>;
    client: ApiClient;
    scoreId: string;
    candidate: string | undefined;
  }>();
  if (status.data && lastStatus?.data !== status.data)
    setLastStatus({ data: status.data, client, scoreId, candidate: draftId });
  const sameScore = lastStatus?.client === client && lastStatus.scoreId === scoreId;
  // A new recognition candidate should not interrupt an already loaded approval.
  // Only an actual transport break on that refresh may retain it, never an HTTP denial.
  const retainApproval = Boolean(
    sameScore &&
    lastStatus.candidate !== draftId &&
    lastStatus.data.approvedJobId &&
    isNetworkFailure(status.error) &&
    selection?.parts.length &&
    !filePreview &&
    !review,
  );
  if (lastStatus && (!sameScore || (status.error && !retainApproval))) setLastStatus(undefined);
  const previous = sameScore && (status.loading || retainApproval) ? lastStatus.data : undefined;
  const currentStatus = status.data ?? previous;
  const candidateId = canManage && !retainApproval ? currentStatus?.draftJobId : undefined;
  const localFile =
    canManage && (!filePreview?.correction || filePreview.correction.jobId === candidateId)
      ? filePreview
      : undefined;
  const reviewing =
    !localFile && candidateId && review?.id === candidateId ? candidateId : undefined;
  const trim = Boolean(reviewing && review?.trim);
  const approvedId = currentStatus?.approvedJobId;
  const load = useAsync(async () => {
    if (localFile || (!reviewing && !approvedId)) return null;
    const notes = await getRecognizedNotes(client, scoreId, reviewing, trim);
    if (trim && !notes?.trimMeasureOverruns)
      throw new Error('교정한 미리듣기를 불러오지 못했습니다.');
    return notes;
  }, [client, scoreId, reviewing, approvedId, trim, localFile]);
  const mismatched =
    !localFile &&
    !reviewing &&
    !!approvedId &&
    !load.loading &&
    !load.error &&
    load.data?.jobId !== approvedId;
  const attemptedRefresh = useRef(false);
  const reloadStatus = status.reload;
  useEffect(() => {
    if (status.loading || load.loading || status.error || load.error) return;
    if (!mismatched) {
      attemptedRefresh.current = false;
    } else if (!attemptedRefresh.current) {
      // Bound the automatic retry even when every response has a different ID.
      attemptedRefresh.current = true;
      reloadStatus();
    }
  }, [mismatched, status.loading, load.loading, status.error, load.error, reloadStatus]);
  const source = mismatched ? null : load.data;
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
  let tempoSource: string | undefined;
  if (localFile?.correction) {
    const { jobId, description } = localFile.correction;
    tempoSource = [scoreName, '음높이 교정', jobId, description].join(' · ');
  } else if (localFile) {
    tempoSource = [scoreName, '기기 파일', localFile.fileName].join(' · ');
  } else if (source) {
    const kind =
      source.sourceKind === 'file'
        ? '공유 파일'
        : source.trimMeasureOverruns
          ? '마디 끝 교정'
          : '인식 원본';
    tempoSource = [scoreName, kind, source.fileName, source.jobId].filter(Boolean).join(' · ');
  }
  useEffect(() => {
    onTempoSource?.(tempoSource);
    return () => onTempoSource?.(undefined);
  }, [onTempoSource, tempoSource]);
  useEffect(
    () => () => {
      if (blob) onRelease(blob);
    },
    [blob, onRelease],
  );
  const restoredBlob = useRef<Blob | undefined>(undefined);
  useEffect(() => {
    const pending = justShared.current;
    if (!pending || reviewing || localFile || !source || !approvedOrDraftBlob) return;
    if (!status.data || !approvedId || source.jobId !== approvedId) return;
    // A length change can receive a separate approval ID so older practice versions keep
    // their source. Restore only the exact reviewed audio, never an intervening replacement.
    const matches = pending.draft
      ? candidateId === pending.id &&
        source.sourceKind !== 'file' &&
        pending.draft.xml === source.musicXml &&
        pending.draft.trimmed === Boolean(source.trimMeasureOverruns)
      : approvedId === pending.id;
    justShared.current = null;
    if (!matches) return;
    selections.current.set(
      'approved:' + approvedId,
      pending.parts.map((part) => part.id),
    );
    restoredBlob.current = approvedOrDraftBlob;
    onChange(approvedOrDraftBlob, pending.parts, approvedId, true);
  }, [
    status.data,
    candidateId,
    approvedId,
    approvedOrDraftBlob,
    source,
    reviewing,
    localFile,
    onChange,
  ]);

  const selectedParts = blob && selection?.blob === blob ? selection.parts : noParts;
  const sourceKey = source ? (reviewing ? 'draft:' : 'approved:') + source.jobId : undefined;
  const fileParts = blob && catalog?.blob === blob ? catalog.parts : noParts;
  useEffect(() => {
    if (!blob || !sourceKey || !source || !fileParts.length || blob === restoredBlob.current)
      return;
    restoredBlob.current = blob;
    const ids = selections.current.get(sourceKey);
    if (!ids?.length || selection?.blob === blob) return;
    const restored = fileParts.filter((part) => ids.includes(part.id));
    if (restored.length)
      onChange(blob, restored, source.jobId, !reviewing && source.jobId === approvedId);
  }, [sourceKey, source, fileParts, blob, selection, onChange, reviewing, approvedId]);
  const target = localFile?.correction?.target;
  const selectedTarget = !target || selectedParts.some((part) => part.id === target.partId);
  const map = reviewLocation?.map;
  const offset = reviewLocation?.offset ?? 0;
  const previewing = Boolean(reviewing || localFile);
  const inspect =
    partCheck && partCheck.file === blob
      ? fileParts.find((p) => p.id === partCheck.part)
      : undefined;
  const inspection = useMemo(
    () =>
      inspect && map
        ? {
            all: playbackIssue(map, [inspect], offset, 1, undefined, false),
            range: playbackIssue(map, [inspect], offset, startMeasure, practiceLoop, false),
          }
        : undefined,
    [inspect, map, offset, startMeasure, practiceLoop],
  );
  // Members choose their own starting point. Publishing checks the entire score.
  const shareIssue = useMemo(
    () => (previewing ? playbackIssue(map, selectedParts, offset) : undefined),
    [previewing, map, selectedParts, offset],
  );
  const checkedParts = fileParts.flatMap((part, index) =>
    selectedParts.some((item) => item.id === part.id) ? [index + 1] : [],
  );
  const basis =
    measureMapRevision === undefined || !checkedParts.length
      ? undefined
      : { measureMapRevision, tempoMapRevision: map?.revision ?? 0, checkedParts };
  const cannotShare =
    staleBasis ||
    !selectedTarget ||
    !status.data ||
    tempoMapUnconfirmed ||
    Boolean(shareIssue) ||
    (measureMapRevision !== undefined && !basis);
  const requestCorrection = (partId: string, measure: number) => {
    if (originalDraft)
      setCorrectionRequest({
        source: originalDraft,
        target: { partId, measure },
        id: crypto.randomUUID(),
      });
  };
  const requested = correctionRequest?.source === originalDraft ? correctionRequest : undefined;
  function handleBasisError(error: unknown) {
    if (
      !(error instanceof ApiError) ||
      error.status !== 409 ||
      !error.message.includes('score or tempo map changed')
    )
      return false;
    setStaleBasis(true);
    setNotice(
      '검토 중 템포맵 또는 마디 번호 보정이 바뀌었습니다. 변경된 기준을 불러와 다시 검토하세요.',
    );
    return true;
  }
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
  async function previewCorrection(corrected: Blob, description: string, target: CorrectionTarget) {
    if (!originalDraft || !reviewing || !status.data || playing || saving) return;
    checkFileSize(corrected);
    setSaving(true);
    try {
      const xml = await corrected.text();
      if (activeCorrection.current.original !== originalDraft) return;
      const selectedIds = new Set(selectedParts.map((part) => part.id));
      selectedIds.add(target.partId);
      const parts = parseMusicXmlAccompaniment(xml).parts.filter((part) =>
        selectedIds.has(part.id),
      );
      if (!parts.some((part) => part.id === target.partId))
        throw new Error('교정할 파트를 반주에서 찾지 못했습니다.');
      const suffix = '-음높이-교정.musicxml';
      const base = [...scoreBaseName(scoreName)].slice(0, 255 - suffix.length).join('');
      setReview(undefined);
      setFilePreview({
        fileName: base + suffix,
        blob: corrected,
        correction: { jobId: reviewing, description, target },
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
      await approveRecognizedNotes(
        client,
        scoreId,
        id,
        approvedId ?? null,
        Boolean(id && trim),
        id ? basis : undefined,
      );
      justShared.current =
        id && source
          ? { id, parts: selectedParts, draft: { xml: source.musicXml, trimmed: trim } }
          : null;
      setNotice(
        id
          ? '구성원이 이 악보를 다시 열면 승인한 반주를 선택할 수 있습니다.'
          : '공유한 반주를 해제했습니다.',
      );
      // An acknowledged write supersedes the cached approval even while GET is pending.
      setLastStatus(undefined);
      if (!id) selections.current.clear();
      setReview(undefined);
      status.reload();
    } catch (error) {
      if (handleBasisError(error)) return;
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
          setUnpublished({ scoreId, blob: localFile.blob });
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
        basis,
      );
      if (result.approvedJobId) {
        justShared.current = { id: result.approvedJobId, parts: selectedParts };
        selections.current.set(
          'approved:' + result.approvedJobId,
          selectedParts.map((p) => p.id),
        );
      }
      setNotice(`${localFile.fileName}의 반주 파트를 그룹에서 선택할 수 있습니다.`);
      setLastStatus(undefined);
      setFilePreview(undefined);
      status.reload();
    } catch (error) {
      if (handleBasisError(error)) return;
      if (error instanceof ApiError && error.status === 409) {
        if (localFile.correction) setUnpublished({ scoreId, blob: localFile.blob });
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
      const fileName = localFile?.fileName ?? source?.fileName;
      if (await onTempoDraft(sourceBlob, fileName ?? undefined, tempoSource)) {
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
      {mismatched && !status.loading && !status.error ? (
        <p role="status">
          승인 상태와 반주 파일이 아직 일치하지 않습니다. 잠시 후 다시 확인하세요.{' '}
          <Button
            disabled={playing || saving}
            onClick={() => {
              status.reload();
              load.reload();
            }}
          >
            승인 상태 다시 확인
          </Button>
        </p>
      ) : null}
      {load.error || status.error ? (
        <div role="alert">
          <p>
            {load.error instanceof ApiError && load.error.status === 404 && reviewing
              ? '이 초안에 보관된 음표가 없습니다. 새 인식 결과를 확인하세요.'
              : trim && load.error instanceof ApiError && load.error.status === 422
                ? load.error.message
                : '반주를 불러오지 못했습니다.'}
          </p>
          {retainApproval ? (
            <p>
              새 후보를 확인하는 중 연결이 끊겨 열어 둔 승인본을 유지합니다. 다시 연결해 최신 승인
              상태를 확인하세요.
            </p>
          ) : null}
          <Button
            disabled={playing}
            onClick={() => {
              status.reload();
              if (load.error || mismatched) load.reload();
            }}
          >
            다시 시도
          </Button>
        </div>
      ) : null}
      {opened && status.data && !approvedId && !reviewing && !localFile ? (
        <p>이 악보에 공유된 반주가 없습니다.</p>
      ) : null}
      {unpublished?.scoreId === scoreId && canManage && !localFile && (
        <div>
          <p>공유하지 못한 교정본입니다. 이 화면을 떠나기 전에 기기에 저장할 수 있습니다.</p>
          <OriginalMusicXmlDownload blob={unpublished.blob} scoreName={scoreName} corrected />
          <Button onClick={() => setUnpublished(undefined)}>교정본 버리기</Button>
        </div>
      )}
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
            key={requested?.id ?? 'manual'}
            {...(requested ? { request: requested.target } : {})}
            blob={originalDraft}
            {...(selectedParts[0] ? { initialPart: selectedParts[0].id } : {})}
            initialMeasure={startMeasure - offset}
            disabled={playing || saving}
            onPreview={previewCorrection}
          />
          <OriginalMusicXmlDownload key={reviewing} blob={originalDraft} scoreName={scoreName} />
          <p>외부 악보 편집기에서 음높이를 고친 뒤 교정한 파일을 선택해 미리 들으세요.</p>
        </div>
      )}
      {canManage && status.data && !mismatched && (!reviewing || originalDraft) && (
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
          {localFile?.correction && (
            <>
              <p>{localFile.correction.description}</p>
              <OriginalMusicXmlDownload
                blob={localFile.blob}
                scoreName={localFile.fileName}
                corrected
              />
              <small>기기에 별도 교정본을 저장합니다. 그룹 공개 상태는 바뀌지 않습니다.</small>
              {!selectedTarget ? (
                <p role="status">
                  교정한 파트 {target?.partId}를 선택해 음을 확인한 뒤 공유하세요.
                </p>
              ) : null}
              {target && onHearCorrection ? (
                <Button
                  disabled={
                    !selectedTarget ||
                    !map ||
                    playing ||
                    saving ||
                    target.measure + offset < 1 ||
                    target.measure + offset > map.totalMeasures
                  }
                  onClick={() =>
                    void onHearCorrection(target.measure + offset).catch((error: unknown) =>
                      setNotice(
                        error instanceof Error ? error.message : '교정 마디를 들을 수 없습니다.',
                      ),
                    )
                  }
                >
                  교정한 마디부터 듣기
                </Button>
              ) : null}
            </>
          )}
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
          {...(map ? { map } : {})}
          offset={offset}
          onCatalog={setCatalog}
          {...(activeReview && reviewLocation
            ? {
                review: {
                  ...reviewLocation,
                  ...(originalDraft ? { onCorrect: requestCorrection } : {}),
                  listeningParts: selectedParts.map((part) => part.id),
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
            // The catalog effect can still be pending when a player selects the first part.
            // This exact blob already has an explicit choice and must not be restored twice.
            restoredBlob.current = blob;
            if (sourceKey)
              selections.current.set(
                sourceKey,
                parts.map((part) => part.id),
              );
            if (localFile) onChange(blob, parts, undefined, false);
            else if (source)
              onChange(blob, parts, source.jobId, !reviewing && approvedId === source.jobId);
          }}
        />
      ) : null}
      {staleBasis && onRefreshReview ? (
        <Button
          disabled={saving || playing}
          onClick={() =>
            void onRefreshReview()
              .then(() => {
                setStaleBasis(false);
                setNotice(
                  '새 템포맵과 마디 보정으로 선택한 파트를 다시 검사했습니다. 듣고 확인한 뒤 공유하세요.',
                );
              })
              .catch((error: unknown) => setNotice(String(error)))
          }
        >
          검토 기준 다시 불러오기
        </Button>
      ) : null}
      {(previewing || source?.review) && fileParts.length ? (
        <details open>
          <summary>공유 파일의 파트별 검토 범위</summary>
          {!previewing &&
            source?.review &&
            measureMapRevision !== undefined &&
            (source.review.measureMapRevision !== measureMapRevision ||
              source.review.tempoMapRevision !== (map?.revision ?? 0)) && (
              <p role="status">
                공유 후 템포맵 또는 마디 위치가 변경되었습니다. 사용할 파트의 재생 범위를 다시
                확인하세요.
              </p>
            )}
          <p>
            {(previewing ? map?.revision : source?.review?.tempoMapRevision)
              ? '템포맵 버전 ' + (previewing ? map?.revision : source?.review?.tempoMapRevision)
              : '템포맵 없이 검토'}{' '}
            · 마디 맵 버전{' '}
            {previewing ? (measureMapRevision ?? 0) : source?.review?.measureMapRevision}. 공유하면
            확인하지 않은 파트도 함께 전달됩니다.
          </p>
          <ul>
            {fileParts.map((part, index) => {
              const checked = previewing
                ? checkedParts.includes(index + 1)
                : source?.review?.checkedParts.includes(index + 1);
              return (
                <li key={part.id}>
                  {part.name} ({part.id}) ·{' '}
                  {checked ? (previewing ? '검토 선택' : '공유 당시 검토 선택') : '미확인'} ·{' '}
                  {part.measures.length}마디
                  {blob && map && (
                    <Button
                      aria-label={part.name + ' 현재 구간과 전곡 확인'}
                      onClick={() =>
                        setPartCheck(inspect === part ? undefined : { file: blob, part: part.id })
                      }
                    >
                      {inspect === part ? '검사 닫기' : '재생 범위 검사'}
                    </Button>
                  )}
                  {inspect === part && inspection && (
                    <p role="status">
                      현재 연습 범위 · {inspection.range ?? '연주 가능'}
                      <br />
                      전곡 · {inspection.all ?? '연주 가능'}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </details>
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
        <div className="stack">
          <p className="subtle">
            박자와 마디를 분석하려면 MusicXML 파일 전체를 서버로 전송합니다. 분석만으로 단원에게
            공유되지는 않습니다.
          </p>
          <Button
            disabled={playing || saving || tempoDraftBusy}
            onClick={() => void reviewTempo(blob)}
          >
            {localFile || source?.sourceKind === 'file'
              ? '파일을 서버로 보내 박자와 마디 검토'
              : '인식한 악보를 서버로 보내 박자와 마디 검토'}
          </Button>
        </div>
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
      {candidateId && status.data && !mismatched && !reviewing && !localFile ? (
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
              이미 승인된 결과입니다. 음 길이를 바꿔 공유하면 새 승인본이 만들어지며 저장한 연습
              버전의 소리는 유지됩니다.
            </p>
          ) : null}
          <Button
            disabled={
              !selectedParts.length ||
              cannotShare ||
              playing ||
              saving ||
              source?.jobId !== reviewing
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
      {canManage &&
      status.data &&
      approvedId &&
      source?.jobId === approvedId &&
      !reviewing &&
      !localFile ? (
        <Button
          disabled={playing || saving}
          onClick={() => {
            const names = status.data?.linkedVersions ?? [];
            if (
              window.confirm(
                '이 악보와 저장된 연습 버전에서 공유 반주를 모두 해제할까요?\\n' +
                  names.length +
                  '개 버전 ' +
                  names.join(', ') +
                  '\\n기존 버전의 반주는 복원되지 않습니다. 음 길이만 바꾸려면 검토 화면에서 새 승인본을 공유하세요.',
              )
            )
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
