import type { TempoMap } from '@feelmyrythm/core';
import type { components } from '@feelmyrythm/protocol';
import { BeatVisualizer, Button, Modal } from '@feelmyrythm/ui';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { tempoMapFromServer, tempoMapRevisionRows } from '../lib/tempoMapRevision';
import { useAsync } from '../lib/useAsync';
import { useMetronome } from '../lib/useMetronome';
import './TempoMapHistory.css';

type Version = components['schemas']['TempoMapRevisionSummary'];

function VersionPicker({
  label,
  versions,
  value,
  onChange,
  disabled,
}: {
  label: string;
  versions: Version[];
  value: number;
  onChange: (version: number) => void;
  disabled: boolean;
}) {
  return (
    <label className="fmr-field">
      <span className="fmr-field__label">{label}</span>
      <select
        className="fmr-input"
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        disabled={disabled}
      >
        {versions.map(({ revision, createdAt }, index) => {
          // SQLite returns UTC timestamps without an offset. PostgreSQL includes it.
          const time = new Date(
            /[zZ]|[+-]\d{2}:?\d{2}$/.test(createdAt) ? createdAt : createdAt + 'Z',
          );
          return (
            <option key={revision} value={revision}>
              버전 {revision}
              {index === 0 ? ' (최신)' : ''} ·{' '}
              {time.toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })}
            </option>
          );
        })}
      </select>
    </label>
  );
}

function VersionComparison({ selected, compared }: { selected: TempoMap; compared: TempoMap }) {
  const [showAll, setShowAll] = useState(false);
  const chosen = tempoMapRevisionRows(selected);
  const baseline = tempoMapRevisionRows(compared);
  const names = [...new Set([...chosen.keys(), ...baseline.keys()])];
  const sameVersion = selected.revision === compared.revision;
  const changed = names.filter((name) => chosen.get(name) !== baseline.get(name));
  const visible = sameVersion || showAll ? names : changed;
  return (
    <div className="stack">
      {!sameVersion && (
        <>
          <span role="status">
            {changed.length ? `달라진 항목 ${changed.length}개` : '두 버전의 연주 설정이 같습니다.'}
          </span>
          <label className="revision-history__checkbox">
            <input
              type="checkbox"
              checked={showAll}
              onChange={(event) => setShowAll(event.target.checked)}
            />{' '}
            같은 항목도 표시
          </label>
        </>
      )}
      {visible.length > 0 && (
        <table className="revision-history__comparison" aria-label="버전별 연주 설정">
          <thead>
            <tr>
              <th scope="col">항목</th>
              <th scope="col">선택 · 버전 {selected.revision}</th>
              {!sameVersion && <th scope="col">비교 · 버전 {compared.revision}</th>}
            </tr>
          </thead>
          <tbody>
            {visible.map((name) => (
              <tr key={name}>
                <th scope="row">{name}</th>
                <td>{chosen.get(name) ?? '없음'}</td>
                {!sameVersion && <td>{baseline.get(name) ?? '없음'}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function RevisionPractice({ map }: { map: TempoMap }) {
  const {
    playing,
    start,
    stop,
    position: audioPosition,
    visualPosition,
    frameSource,
    foregroundAudioOnly,
    playbackError,
    interruption,
  } = useMetronome(map, 'score');
  const position = visualPosition ?? audioPosition;
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const play = async (resume?: { measure: number; pass: number }) => {
    if (pending.current) return;
    pending.current = true;
    setStarting(true);
    setError('');
    try {
      await start(resume?.measure ?? 1, resume?.pass ?? 1, true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      pending.current = false;
      setStarting(false);
    }
  };
  return (
    <div className="stack">
      <Button disabled={starting} onClick={() => (playing ? stop() : void play())}>
        {playing ? '연습 정지' : starting ? '오디오 준비 중…' : `버전 ${map.revision} 혼자 연습`}
      </Button>
      {interruption && !playing && (
        <Button disabled={starting} onClick={() => void play(interruption)}>
          {interruption.measure}마디 {interruption.pass}회차부터 다시 시작
        </Button>
      )}
      {foregroundAudioOnly && (
        <p role="status">
          이 기기에서 전경 소리만 사용할 수 있습니다. 화면을 잠그면 재생이 멈출 수 있습니다. 앱을
          업데이트한 뒤 다시 시도해 주세요.
        </p>
      )}
      {(error || playbackError) && <p role="alert">{error || playbackError}</p>}
      {playing && (
        <>
          <BeatVisualizer
            className="revision-history__beats"
            running={playing}
            frameSource={frameSource}
            countInDisplay="overlay"
          />
          <p>
            버전 {map.revision} · {position.measureNumber}마디 ·{' '}
            {position.isWaiting
              ? '시작 대기'
              : position.isCountIn
                ? '예비박'
                : position.isResting
                  ? '숨 고르기'
                  : position.isFermata
                    ? '페르마타'
                    : `${position.beatIndex + 1} / ${position.beatCount}박`}
          </p>
        </>
      )}
    </div>
  );
}

function RevisionSelection({
  current,
  versions,
  canManage,
  draftDirty,
  onRestore,
}: {
  current: TempoMap;
  versions: Version[];
  canManage: boolean;
  draftDirty: boolean;
  onRestore: (map: TempoMap, latest: TempoMap) => void;
}) {
  const { client } = useAuth();
  const navigate = useNavigate();
  const [chosenVersion, setChosenVersion] = useState(versions[0]!.revision);
  const [comparisonVersion, setComparisonVersion] = useState(
    versions[1]?.revision ?? versions[0]!.revision,
  );
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState('');
  const roomRequest = useRef<string | null>(null);
  const latestRevision = versions[0]!.revision;
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function load(revision: number): Promise<TempoMap> {
    if (current.revision === revision) return current;
    const row = await client.get<components['schemas']['TempoMapOut']>(
      `/repertoire/${encodeURIComponent(current.repertoireItemId)}/tempomap/revisions/${revision}`,
    );
    if (row.revision !== revision || row.repertoireId !== current.repertoireItemId)
      throw new Error('요청한 버전과 받은 버전이 다릅니다.');
    return tempoMapFromServer(row, current.repertoireItemId);
  }
  const selection = useAsync(() => load(chosenVersion), [client, current, chosenVersion]);
  const sameVersion = chosenVersion === comparisonVersion;
  const comparison = useAsync(
    async () => (sameVersion ? null : load(comparisonVersion)),
    [client, current, comparisonVersion, sameVersion],
  );
  const selected = selection.data;
  const compared = sameVersion ? selected : comparison.data;
  async function restore() {
    if (!selected || inFlight.current || draftDirty || !canManage) return;
    inFlight.current = true;
    setRestoring(true);
    setRestoreError('');
    try {
      const latest =
        selected.revision === latestRevision
          ? selected
          : compared?.revision === latestRevision
            ? compared
            : await load(latestRevision);
      if (active.current) onRestore(selected, latest);
    } catch (reason) {
      if (active.current)
        setRestoreError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      inFlight.current = false;
      if (active.current) setRestoring(false);
    }
  }
  async function openRoom() {
    if (!selected || inFlight.current || !canManage || draftDirty) return;
    inFlight.current = true;
    setCreating(true);
    setError('');
    try {
      roomRequest.current ??= crypto.randomUUID();
      const room = await client.post<components['schemas']['RoomOut']>('/rooms', {
        repertoireId: selected.repertoireItemId,
        tempoMapRevision: selected.revision,
        requestId: roomRequest.current,
      });
      if (
        !room.roomId ||
        room.repertoireId !== selected.repertoireItemId ||
        room.tempoMapRevision !== selected.revision
      )
        throw new Error('선택한 곡과 생성된 합주방의 버전이 다릅니다. 기록을 다시 확인하세요.');
      if (active.current) void navigate(`/session/${encodeURIComponent(room.roomId)}`);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) roomRequest.current = null;
      if (active.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      inFlight.current = false;
      if (active.current) setCreating(false);
    }
  }
  return (
    <div className="stack">
      <div className="revision-history__pickers">
        <VersionPicker
          label="연습할 버전"
          versions={versions}
          value={chosenVersion}
          onChange={(revision) => {
            roomRequest.current = null;
            setError('');
            setRestoreError('');
            setChosenVersion(revision);
          }}
          disabled={creating || restoring}
        />
        {versions.length > 1 && (
          <VersionPicker
            label="비교할 버전"
            versions={versions}
            value={comparisonVersion}
            onChange={setComparisonVersion}
            disabled={creating || restoring}
          />
        )}
      </div>
      {selection.loading && <p role="status">선택한 연주 설정을 불러오는 중…</p>}
      {selection.error && (
        <div role="alert">
          {selection.error.message} <Button onClick={selection.reload}>다시 시도</Button>
        </div>
      )}
      {latestRevision > current.revision && (
        <p>
          다른 편집자가 버전 {latestRevision}을 저장했습니다. 편집기에 열린 버전은{' '}
          {current.revision}입니다.
        </p>
      )}
      {selected && (
        <>
          <RevisionPractice key={selected.revision} map={selected} />
          {canManage && (
            <div className="stack">
              <div className="cluster">
                <Button
                  disabled={creating || restoring || draftDirty}
                  onClick={() => void openRoom()}
                >
                  {creating ? '방을 여는 중…' : `버전 ${selected.revision} 합주방 열기`}
                </Button>
                {(selected.revision < latestRevision || current.revision !== latestRevision) && (
                  <Button
                    disabled={creating || restoring || draftDirty}
                    onClick={() => void restore()}
                  >
                    {restoring
                      ? '최신 버전 확인 중…'
                      : selected.revision === latestRevision
                        ? '최신본 열기'
                        : '복원 초안 열기'}
                  </Button>
                )}
              </div>
              {restoreError && <p role="alert">최신본을 열지 못했습니다. {restoreError}</p>}
              <p>
                합주방은 선택한 템포맵 버전만 공유합니다. 반주와 개인 연습 설정은 포함되지 않습니다.
              </p>
              {draftDirty && (
                <p>편집 중인 변경을 먼저 저장하면 합주방을 열거나 버전을 복원할 수 있습니다.</p>
              )}
            </div>
          )}
          {error && <p role="alert">합주방을 열지 못했습니다. {error}</p>}
          {!sameVersion && comparison.loading && <p role="status">비교할 버전을 불러오는 중…</p>}
          {!sameVersion && comparison.error && (
            <div role="alert">
              비교할 버전을 열지 못했습니다. {comparison.error.message}{' '}
              <Button onClick={comparison.reload}>비교 다시 시도</Button>
            </div>
          )}
          {compared && <VersionComparison selected={selected} compared={compared} />}
        </>
      )}
    </div>
  );
}

export function TempoMapHistory({
  current,
  canManage,
  draftDirty,
  onRestore,
  onClose,
}: {
  current: TempoMap;
  canManage: boolean;
  draftDirty: boolean;
  onRestore: (map: TempoMap, latest: TempoMap) => void;
  onClose: () => void;
}) {
  const { client } = useAuth();
  const versions = useAsync(
    () =>
      client.get<Version[]>(
        `/repertoire/${encodeURIComponent(current.repertoireItemId)}/tempomap/history`,
      ),
    [client, current.repertoireItemId],
  );
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="템포맵 버전 기록"
      description="저장한 버전의 마디·박자·템포를 비교하고 그 버전으로 연습할 수 있습니다."
    >
      {versions.loading && <p role="status">버전 목록을 불러오는 중…</p>}
      {versions.error && (
        <div role="alert">
          {versions.error.message} <Button onClick={versions.reload}>다시 시도</Button>
        </div>
      )}
      {versions.data &&
        (versions.data.length > 0 ? (
          <RevisionSelection
            current={current}
            versions={versions.data}
            canManage={canManage}
            draftDirty={draftDirty}
            onRestore={onRestore}
          />
        ) : (
          <p>저장된 버전이 없습니다.</p>
        ))}
    </Modal>
  );
}
