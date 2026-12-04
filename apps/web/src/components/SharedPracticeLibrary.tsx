import { formatSharedTags, readSharedTags } from '../lib/practiceTags';
import { useState, type FormEvent } from 'react';
import { Button, Field, Modal } from '@feelmyrythm/ui';
import { ApiError, type ApiClient } from '../lib/api';
import {
  sharedPracticePath,
  type SharedPracticeCreate,
  type SharedPracticeSummary,
} from '../lib/sharedPractice';
import { useAsync } from '../lib/useAsync';

interface Props {
  client: ApiClient;
  scoreId: string;
  canManage: boolean;
  playing: boolean;
  canSave: boolean;
  activeId: string | null;
  activeName?: string;
  activeError?: string;
  withdrawn: boolean;
  unapprovedParts: boolean;
  withCountIn: boolean;
  onCountInChange: (enabled: boolean) => void;
  onOpen: (id?: string) => void;
  snapshot: () => Omit<SharedPracticeCreate, 'name' | 'tags'>;
}

export function SharedPracticeLibrary({
  client,
  scoreId,
  canManage,
  playing,
  canSave,
  activeId,
  activeName,
  activeError,
  withdrawn,
  unapprovedParts,
  withCountIn,
  onCountInChange,
  onOpen,
  snapshot,
}: Props) {
  const [opened, setOpened] = useState(false);
  const [name, setName] = useState('');
  const [tagText, setTagText] = useState('');
  const [editing, setEditing] = useState<{ version: SharedPracticeSummary; text: string }>();
  const { tags, error: tagError } = readSharedTags(tagText);
  const { tags: editedTags, error: editError } = readSharedTags(editing?.text ?? '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const path = sharedPracticePath(scoreId);
  const versions = useAsync(
    async () => (opened ? client.get<SharedPracticeSummary[]>(path) : []),
    [opened, client, path],
  );

  async function save(event: FormEvent) {
    event.preventDefault();
    if (
      tagError ||
      unapprovedParts ||
      !canSave ||
      !canManage ||
      busy ||
      playing ||
      activeId ||
      !name.trim()
    )
      return;
    setBusy(true);
    setNotice('');
    try {
      await client.post<SharedPracticeSummary>(path, {
        ...snapshot(),
        name: name.trim(),
        ...(tags.length ? { tags } : {}),
      });
      setTagText('');
      setName('');
      setNotice('그룹 구성원이 이 악보에서 연습 버전을 열 수 있습니다.');
      versions.reload();
    } catch (err) {
      setNotice(
        err instanceof ApiError && err.status === 409
          ? '마디 매핑이나 승인 반주가 바뀌었습니다. 원래 악보를 다시 열어 확인하세요.'
          : err instanceof Error
            ? err.message
            : '저장하지 못했습니다.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function saveEditedTags(event: FormEvent) {
    event.preventDefault();
    if (!editing || editError || !canManage || playing || busy) return;
    setBusy(true);
    setNotice('');
    try {
      await client.put<SharedPracticeSummary>(
        sharedPracticePath(scoreId, editing.version.id) + '/tags',
        {
          tags: editedTags,
          expectedTagRevision: editing.version.tagRevision,
        },
      );
      setEditing(undefined);
      versions.reload();
      setNotice('그룹 연습 버전의 태그를 저장했습니다.');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setEditing(undefined);
        versions.reload();
        setNotice('다른 리더가 태그를 바꿨습니다. 최신 태그를 확인한 뒤 다시 편집하세요.');
      } else {
        setNotice(err instanceof Error ? err.message : '태그를 저장하지 못했습니다.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function remove(version: SharedPracticeSummary) {
    if (
      !canManage ||
      busy ||
      playing ||
      !window.confirm('그룹의 연습 버전 ‘' + version.name + '’을 삭제할까요?')
    )
      return;
    setBusy(true);
    try {
      await client.delete(sharedPracticePath(scoreId, version.id));
      if (activeId === version.id) onOpen();
      setNotice('그룹 연습 버전을 삭제했습니다.');
      versions.reload();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '삭제하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {activeId ? (
        <div className="practice-library__active">
          <strong role={activeError ? 'alert' : 'status'}>
            {activeError ??
              (activeName ? '그룹 연습 버전 · ' + activeName : '그룹 연습 버전을 여는 중…')}
          </strong>
          {withdrawn ? (
            <p>리더가 이 악보의 공유 반주를 해제했습니다. 이 버전은 클릭만 재생합니다.</p>
          ) : null}
          <Button disabled={playing} onClick={() => onOpen()}>
            현재 프로젝트 악보 설정으로
          </Button>
        </div>
      ) : null}
      <details
        className="practice-library"
        onToggle={(e) => {
          if (e.currentTarget.open) setOpened(true);
        }}
      >
        <summary>그룹 연습 버전</summary>
        <label className="practice-library__check">
          <span>
            <input
              type="checkbox"
              checked={withCountIn}
              disabled={playing}
              onChange={(e) => onCountInChange(e.target.checked)}
            />{' '}
            시작 전 예비박
          </span>
        </label>
        {canManage && !activeId ? (
          <form className="practice-library__form" onSubmit={(e) => void save(e)}>
            {unapprovedParts ? (
              <p role="status">
                선택한 반주를 그룹 버전에 넣으려면 먼저 ‘그룹 반주’에서 파일이나 인식 결과를
                공유하세요. 파트 선택을 해제하면 클릭만 저장합니다.
              </p>
            ) : null}
            <Field
              label="그룹 연습 버전 이름"
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
            />
            <Field
              label="그룹 연습 태그"
              hint="여러 태그는 쉼표로 구분하세요."
              value={tagText}
              {...(tagError ? { error: tagError } : {})}
              onChange={(event) => setTagText(event.target.value)}
            />
            <Button
              type="submit"
              disabled={
                Boolean(tagError) || !name.trim() || unapprovedParts || !canSave || busy || playing
              }
            >
              그룹에 버전 저장
            </Button>
          </form>
        ) : null}
        {versions.loading ? <p role="status">그룹 연습 버전을 불러오는 중…</p> : null}
        {versions.error ? (
          <p role="alert">
            목록을 불러오지 못했습니다. <Button onClick={versions.reload}>다시 시도</Button>
          </p>
        ) : null}
        {!versions.loading && !versions.error && !versions.data?.length ? (
          <p>이 악보에 저장된 그룹 연습 버전이 없습니다.</p>
        ) : null}
        <ul className="practice-library__versions">
          {versions.data?.map((version) => (
            <li key={version.id}>
              <Button
                disabled={playing || busy || version.id === activeId}
                onClick={() => onOpen(version.id)}
              >
                {version.name}
              </Button>
              <span>
                {version.kind
                  ? [
                      version.kind === 'full' ? '총보' : '파트보',
                      version.instrument || '악기 미지정',
                    ].join(' · ')
                  : '악보 종류·악기 저장 기록 없음'}
              </span>
              <span>
                템포 버전 {version.tempoMapRevision} · {version.startMeasure}마디부터 ·{' '}
                {version.practiceLoop &&
                  `${version.practiceLoop.endMeasure}마디까지 · ${version.practiceLoop.times}회 · `}
                {version.practiceSpeedPercent}% · 예비박 {version.withCountIn ? '켬' : '끔'}
              </span>
              {version.tags?.length ? (
                <span>{version.tags.map((tag) => '#' + tag).join(' · ')}</span>
              ) : null}
              {canManage && version.tagRevision !== undefined ? (
                <Button
                  disabled={playing || busy}
                  aria-label={version.name + ' 태그 편집'}
                  onClick={() => {
                    setNotice('');
                    setEditing({ version, text: formatSharedTags(version.tags ?? []) });
                  }}
                >
                  태그 편집
                </Button>
              ) : null}
              {canManage ? (
                <Button
                  disabled={playing || busy}
                  onClick={() => void remove(version)}
                  aria-label={version.name + ' 삭제'}
                >
                  삭제
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {editing && canManage ? (
          <Modal
            open
            title="그룹 연습 태그 편집"
            description={editing.version.name}
            onOpenChange={(open) => {
              if (!open && !busy) setEditing(undefined);
            }}
          >
            <form
              className="practice-library__form"
              onSubmit={(event) => void saveEditedTags(event)}
            >
              <Field
                label="바꿀 그룹 태그"
                hint="모두 지우면 이 버전에서 태그를 뺍니다."
                value={editing.text}
                {...(editError ? { error: editError } : {})}
                onChange={(event) => setEditing({ ...editing, text: event.target.value })}
              />
              <Button type="submit" disabled={busy || playing || Boolean(editError)}>
                태그 저장
              </Button>
              {notice && <p role="alert">{notice}</p>}
            </form>
          </Modal>
        ) : null}
        {notice && !editing ? <p role="status">{notice}</p> : null}
      </details>
    </>
  );
}
