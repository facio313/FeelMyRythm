import { Button } from '@feelmyrythm/ui';
import { useEffect, useId, useMemo, useState } from 'react';
import { ApiError, type ApiClient } from '../lib/api';
import type { MusicXmlPart } from '../lib/musicxml-accompaniment';
import {
  getRecognizedNotes,
  getRecognizedNotesStatus,
  approveRecognizedNotes,
} from '../lib/scoreApi';
import { useAsync } from '../lib/useAsync';
import { ScoreAccompanimentControls } from './ScoreAccompanimentControls';

interface Props {
  client: ApiClient;
  scoreId: string;
  draftId?: string;
  canManage: boolean;
  playing: boolean;
  selection?: { blob: Blob; parts: MusicXmlPart[] };
  onChange: (blob: Blob, parts: MusicXmlPart[], jobId: string, approved: boolean) => void;
  onRelease: (blob: Blob) => void;
  onTempoDraft: (blob: Blob) => Promise<boolean>;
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
  client,
  scoreId,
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
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const status = useAsync(
    async () => (opened ? getRecognizedNotesStatus(client, scoreId) : null),
    [client, scoreId, opened, draftId],
  );
  const candidateId = canManage ? status.data?.draftJobId : undefined;
  const reviewing = candidateId && review?.id === candidateId ? candidateId : undefined;
  const trim = Boolean(reviewing && review?.trim);
  const approvedId = status.data?.approvedJobId;
  const load = useAsync(async () => {
    if (!reviewing && !approvedId) return null;
    const notes = await getRecognizedNotes(client, scoreId, reviewing, trim);
    if (trim && !notes?.trimMeasureOverruns)
      throw new Error('교정한 미리듣기를 불러오지 못했습니다.');
    return notes;
  }, [client, scoreId, reviewing, approvedId, trim]);
  const source = load.data;
  const blob = useMemo(
    () =>
      source
        ? new Blob([source.musicXml], { type: 'application/vnd.recordare.musicxml+xml' })
        : undefined,
    [source],
  );
  useEffect(
    () => () => {
      if (blob) onRelease(blob);
    },
    [blob, onRelease],
  );
  const selectedParts = blob && selection?.blob === blob ? selection.parts : [];
  async function save(id: string | null) {
    setSaving(true);
    setNotice('');
    try {
      await approveRecognizedNotes(client, scoreId, id, approvedId ?? null, Boolean(id && trim));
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
      className="score-accompaniment"
      onToggle={(e) => {
        if (e.currentTarget.open) setOpened(true);
      }}
    >
      <summary>악보 인식 반주</summary>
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
      {opened && status.data && !approvedId && !reviewing ? (
        <p>이 악보에 공유된 반주가 없습니다.</p>
      ) : null}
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
      {source ? (
        <RecognizedNoteReview
          trimmed={Boolean(source.trimMeasureOverruns)}
          messages={source.reviewMessages ?? []}
        />
      ) : null}
      {blob ? (
        <ScoreAccompanimentControls
          blob={blob}
          selectedParts={selectedParts}
          useOmrReleases={Boolean(source?.trimMeasureOverruns)}
          playing={playing || saving}
          onChange={(parts) => {
            if (source)
              onChange(blob, parts, source.jobId, !reviewing && approvedId === source.jobId);
          }}
        />
      ) : null}
      {canManage && blob ? (
        <Button disabled={playing || saving} onClick={() => void reviewTempo(blob)}>
          인식한 박자와 마디 검토
        </Button>
      ) : null}
      {candidateId && !reviewing ? (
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
          <p>듣고 싶은 파트를 골라 재생한 뒤 음표와 마디가 원본과 맞는지 확인하세요.</p>
          {reviewing === approvedId ? (
            <p>
              이미 승인된 결과입니다. 미리듣기 방식을 바꿔 공유하려면 공유 중인 반주로 돌아가 기존
              승인을 해제하세요.
            </p>
          ) : null}
          <Button
            disabled={
              !selectedParts.length ||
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
      {canManage && approvedId && !reviewing ? (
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
