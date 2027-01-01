import { practiceCopyLabels } from '../lib/practiceLabels';
import { formatSharedTags, readSharedTags } from '../lib/practiceTags';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Field, Modal } from '@feelmyrythm/ui';
import { ApiError, type ApiClient } from '../lib/api';
import {
  sharedPracticePath,
  sharedPracticeDescription,
  type SharedPracticeCreate,
  type SharedPracticeSummary,
} from '../lib/sharedPractice';
import { useAsync } from '../lib/useAsync';

interface Props {
  client: ApiClient;
  scoreId: string;
  scoreName: string;
  offline: boolean;
  onRetry: () => void;
  onAccessDenied: () => void;
  onRefresh: (source: 'tempo' | 'settings' | 'audio') => void;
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

const conflicts = {
  practice_tempo_changed: ['tempo', '저장하려는 템포맵 버전을 찾을 수 없습니다.'],
  practice_mapping_changed: ['settings', '악보 정보나 마디 위치가 바뀌었습니다.'],
  practice_audio_changed: ['audio', '선택한 그룹 반주가 교체 또는 해제됐습니다.'],
  practice_source_changed: ['audio', '반주 원본이 변경됐습니다.'],
  practice_missing_part: ['audio', '선택한 파트가 그룹 반주에 없습니다.'],
} as const;

const tagList = (tags: readonly string[]) => tags.map((tag) => '#' + tag).join(' · ') || '없음';
const sameTags = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((tag, i) => tag === b[i]);

export function SharedPracticeLibrary({
  client,
  scoreId,
  scoreName,
  offline,
  onRetry,
  onRefresh,
  onAccessDenied,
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
  const [editing, setEditing] = useState<{
    version: SharedPracticeSummary;
    text: string;
    conflict?: boolean;
  }>();
  const { tags, error: tagError } = readSharedTags(tagText);
  const { tags: editedTags, error: editError } = readSharedTags(editing?.text ?? '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState<'tempo' | 'settings' | 'audio'>();
  const [separateCopy, setSeparateCopy] = useState(false);
  const [denied, setDenied] = useState(false);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(10);
  const [savedId, setSavedId] = useState<string>();
  const [showSaved, setShowSaved] = useState(false);
  const latest = useRef<{ activeId: string | null; onOpen: Props['onOpen'] } | undefined>(
    undefined,
  );
  const saveAttempt = useRef<{ signature: string; requestId: string } | undefined>(undefined);
  const tagRequest = useRef<AbortController | undefined>(undefined);
  const summary = useRef<HTMLElement>(null);
  const pendingTagFocus = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    latest.current = { activeId, onOpen };
    return () => {
      latest.current = undefined;
    };
  }, [activeId, onOpen]);
  useLayoutEffect(
    () => () => {
      tagRequest.current?.abort();
      tagRequest.current = undefined;
    },
    [],
  );
  const path = sharedPracticePath(scoreId);
  const versions = useAsync(
    async (signal) => (opened && !offline ? client.get<SharedPracticeSummary[]>(path, signal) : []),
    [opened, offline, client, path],
  );
  const listDenied =
    versions.error instanceof ApiError && [403, 404].includes(versions.error.status);
  const writable = canManage && !offline && !denied && !listDenied;
  useLayoutEffect(() => {
    if (listDenied) onAccessDenied();
  }, [listDenied, onAccessDenied]);
  useLayoutEffect(() => {
    // Reloading replaces the edit button before the dialog can restore focus.
    const id = pendingTagFocus.current;
    const heading = summary.current;
    if (!id || !heading || editing) return;
    if (document.activeElement !== document.body && document.activeElement !== heading) {
      pendingTagFocus.current = undefined;
      return;
    }
    if (opened && versions.loading) {
      heading.focus({ preventScroll: true });
      return;
    }
    pendingTagFocus.current = undefined;
    const button = opened ? document.getElementById('group-practice-edit-' + id) : null;
    if (button && !button.matches(':disabled')) button.focus();
    else heading.focus();
  }, [editing, opened, versions.loading]);
  const rows = versions.data ?? [];
  const copyLabels = practiceCopyLabels(rows);

  function describeCopy(version: SharedPracticeSummary, includeTags = false) {
    const copy = copyLabels.get(version.id);
    return [
      sharedPracticeDescription(version),
      copy,
      copy && includeTags && version.tags?.length ? tagList(version.tags) : undefined,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  const term = query.trim().toLowerCase();
  const matches = rows.filter((v) =>
    [v.name, v.instrument, ...(v.tags ?? []), ...(v.tags ?? []).map((tag) => '#' + tag)].some(
      (label) => label?.toLowerCase().includes(term),
    ),
  );
  const highlighted = rows.find((row) => row.id === (showSaved ? savedId : activeId));
  const visible = highlighted
    ? [highlighted, ...matches.filter((row) => row !== highlighted).slice(0, limit)]
    : matches.slice(0, limit);
  const savedHidden =
    savedId && rows.some((v) => v.id === savedId) && !visible.some((v) => v.id === savedId);
  const newest = editing && rows.find((v) => v.id === editing.version.id);
  const unchanged = editing && sameTags(editedTags, editing.version.tags ?? []);

  function permissionError(error: unknown) {
    if (!(error instanceof ApiError) || error.status !== 403) return false;
    setDenied(true);
    onAccessDenied();
    versions.reload();
    setNotice('관리 권한을 다시 확인합니다. 입력한 내용은 복사할 수 있습니다.');
    return true;
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (
      tagError ||
      unapprovedParts ||
      !canSave ||
      !writable ||
      busy ||
      playing ||
      activeId ||
      !name.trim()
    )
      return;
    setBusy(true);
    setNotice('');
    setRefresh(undefined);
    try {
      const body = { ...snapshot(), name: name.trim(), ...(tags.length ? { tags } : {}) };
      const signature = JSON.stringify(body);
      if (saveAttempt.current?.signature !== signature) {
        saveAttempt.current = { signature, requestId: crypto.randomUUID() };
      }
      const result = await client.post<SharedPracticeSummary>(path, {
        ...body,
        requestId: saveAttempt.current.requestId,
      });
      if (!latest.current) return;
      saveAttempt.current = undefined;
      setSeparateCopy(false);
      setSavedId(result.id);
      setShowSaved(false);
      setTagText('');
      setName('');
      setNotice('그룹 구성원이 이 악보에서 연습 버전을 열 수 있습니다.');
      versions.reload();
    } catch (error) {
      if (!latest.current || permissionError(error)) return;
      const code = error instanceof ApiError ? error.payload.code : undefined;
      if (code === 'practice_request_changed') {
        // The server confirmed this ID belongs to different content. Only an explicit
        // separate save may use a new ID. Network failures keep the original one.
        saveAttempt.current = undefined;
        setSeparateCopy(true);
        versions.reload();
        setNotice(
          '같은 저장 요청에 다른 내용이 이미 저장됐습니다. 목록을 확인한 뒤 별도 사본이 필요할 때만 다시 저장하세요.',
        );
      } else if (code === 'practice_version_conflict') {
        versions.reload();
        setNotice('다른 변경과 저장이 겹쳤습니다. 버전 목록을 확인하고 다시 저장하세요.');
      } else if (code && Object.hasOwn(conflicts, code)) {
        const [source, message] = conflicts[code as keyof typeof conflicts];
        setRefresh(source);
        setNotice(message + ' 최신 내용을 확인하고 다시 저장하세요.');
      } else if (code === 'practice_original_unavailable') {
        setNotice('서버에서 원본 악보를 확인하지 못했습니다. 잠시 후 다시 저장하세요.');
      } else if (
        code === 'practice_original_invalid' ||
        code === 'practice_original_missing_part'
      ) {
        setNotice(
          '원본 악보에서 선택한 파트를 확인할 수 없습니다. 반주 파트를 다시 선택하거나 클릭만 저장하세요.',
        );
      } else if (error instanceof ApiError && error.status < 500) {
        setNotice('버전을 저장하지 못했습니다. 이름과 연습 설정을 확인하세요.');
      } else {
        versions.reload();
        setNotice(
          '저장 여부를 확인하지 못해 목록을 다시 조회합니다. 같은 내용으로 다시 저장하면 중복 없이 결과를 확인합니다.',
        );
      }
    } finally {
      setBusy(false);
    }
  }

  function closeEditor() {
    pendingTagFocus.current = editing?.version.id;
    if (tagRequest.current) {
      tagRequest.current.abort();
      tagRequest.current = undefined;
      setBusy(false);
      setNotice('태그 저장 여부를 확인하기 위해 목록을 다시 조회합니다.');
      versions.reload();
    } else setNotice('');
    setEditing(undefined);
  }

  async function saveEditedTags(event: FormEvent) {
    event.preventDefault();
    if (!editing || editing.conflict || unchanged || editError || !writable || playing || busy)
      return;
    const controller = new AbortController();
    tagRequest.current = controller;
    const timeout = window.setTimeout(() => {
      if (tagRequest.current !== controller) return;
      tagRequest.current = undefined;
      controller.abort();
      setBusy(false);
      setEditing({ ...editing, conflict: true });
      setNotice('태그 저장 시간이 초과됐습니다. 서버의 최신 태그를 확인하세요.');
      versions.reload();
    }, 12000);
    setBusy(true);
    setNotice('');
    try {
      await client.request<SharedPracticeSummary>(
        sharedPracticePath(scoreId, editing.version.id) + '/tags',
        {
          method: 'PUT',
          signal: controller.signal,
          body: JSON.stringify({
            tags: editedTags,
            expectedTagRevision: editing.version.tagRevision,
          }),
        },
      );
      if (tagRequest.current !== controller || !latest.current) return;
      pendingTagFocus.current = editing.version.id;
      setEditing(undefined);
      versions.reload();
      setNotice('그룹 연습 버전의 태그를 저장했습니다.');
    } catch (error) {
      if (tagRequest.current !== controller || !latest.current || permissionError(error)) return;
      if (error instanceof ApiError && error.status === 409) {
        setNotice('다른 리더가 태그를 바꿨습니다. 최신 태그와 내 입력을 비교하세요.');
      } else if (error instanceof ApiError && error.status === 404) {
        setNotice('이 연습 버전을 찾지 못했습니다. 내 입력은 복사할 수 있습니다.');
      } else {
        setNotice('태그 저장 결과를 확인하지 못했습니다. 최신 정보와 비교하세요.');
      }
      setEditing({ ...editing, conflict: true });
      versions.reload();
    } finally {
      window.clearTimeout(timeout);
      if (tagRequest.current === controller) {
        tagRequest.current = undefined;
        setBusy(false);
      }
    }
  }

  function removed(version: SharedPracticeSummary) {
    if (!latest.current) return;
    if (latest.current.activeId === version.id) latest.current.onOpen();
    setNotice('그룹 연습 버전이 삭제되었습니다.');
    versions.reload();
  }

  async function remove(version: SharedPracticeSummary) {
    if (
      !writable ||
      busy ||
      playing ||
      !window.confirm(
        `‘${version.name}’을 삭제할까요?\n${scoreName} · ${describeCopy(version, true)}\n모든 단원의 보관함에서 사라집니다. 원본 악보와 필기는 유지됩니다.`,
      )
    )
      return;
    setBusy(true);
    try {
      await client.delete(sharedPracticePath(scoreId, version.id));
      removed(version);
    } catch (error) {
      if (!latest.current || permissionError(error)) return;
      setNotice('삭제 결과를 확인하지 못해 목록을 다시 조회합니다.');
      try {
        const list = await client.get<SharedPracticeSummary[]>(path);
        if (!list.some((item) => item.id === version.id)) {
          removed(version);
          return;
        }
        setNotice('아직 목록에 남아 있습니다. 확인 후 다시 삭제하세요.');
      } catch (checkError) {
        if (!latest.current || permissionError(checkError)) return;
        setNotice('삭제 여부를 확인할 수 없습니다. 연결을 확인하고 목록을 새로고침하세요.');
      }
      versions.reload();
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
              (offline
                ? '연결 후 그룹 연습 버전을 다시 엽니다.'
                : activeName
                  ? '그룹 연습 버전 · ' + activeName
                  : '그룹 연습 버전을 여는 중…')}
          </strong>
          {activeName ? <span>필기는 원본 악보와 다른 연습 버전에서도 함께 바뀝니다.</span> : null}
          {activeError && !offline ? (
            <Button disabled={playing} onClick={onRetry}>
              버전 다시 열기
            </Button>
          ) : null}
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
          setOpened(e.currentTarget.open);
        }}
      >
        <summary ref={summary}>그룹 연습 버전</summary>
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
        {offline ? (
          <p role="status">
            기기에 저장한 원본만 볼 수 있습니다. 그룹 연습 버전은 연결 후 열 수 있습니다.
          </p>
        ) : null}
        {!activeId && (writable || name || tagText) ? (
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
              disabled={busy}
              readOnly={!writable}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
            />
            <Field
              label="그룹 연습 태그"
              hint="쉼표로 구분합니다. 쉼표가 포함된 태그는 큰따옴표로 감싸세요."
              value={tagText}
              disabled={busy}
              readOnly={!writable}
              {...(tagError ? { error: tagError } : {})}
              onChange={(event) => setTagText(event.target.value)}
            />
            <Button
              type="submit"
              disabled={
                Boolean(tagError) ||
                !name.trim() ||
                unapprovedParts ||
                !canSave ||
                !writable ||
                busy ||
                playing
              }
            >
              {busy && !editing
                ? '처리 중…'
                : separateCopy
                  ? '별도 사본으로 저장'
                  : '그룹에 버전 저장'}
            </Button>
            {tags.length && !tagError ? <span>저장될 태그 · {tagList(tags)}</span> : null}
            {refresh && writable ? (
              <Button
                disabled={busy || playing}
                type="button"
                onClick={() => {
                  onRefresh(refresh);
                  setRefresh(undefined);
                }}
              >
                {refresh === 'tempo'
                  ? '템포맵 다시 읽기'
                  : refresh === 'settings'
                    ? '악보 설정 다시 읽기'
                    : '그룹 반주 다시 읽기'}
              </Button>
            ) : null}
          </form>
        ) : null}
        {notice && !editing ? <p role="status">{notice}</p> : null}
        {denied && canManage && !offline ? (
          <Button
            onClick={() => {
              setDenied(false);
              onAccessDenied();
            }}
          >
            관리 권한 다시 확인
          </Button>
        ) : null}
        {!offline ? (
          <>
            <div className="practice-library__filters">
              <Field
                type="search"
                label="이 악보에서 버전 찾기"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setLimit(10);
                  setShowSaved(false);
                }}
              />
              <Button disabled={versions.loading || busy} onClick={versions.reload}>
                그룹 버전 새로고침
              </Button>
              {savedHidden || showSaved ? (
                <Button onClick={() => setShowSaved(!showSaved)}>
                  {showSaved ? '이전 검색으로' : '저장한 버전 보기'}
                </Button>
              ) : null}
            </div>
            {versions.loading ? <p role="status">그룹 연습 버전을 불러오는 중…</p> : null}
            {versions.error ? (
              <p role="alert">
                {listDenied
                  ? '악보가 삭제되었거나 그룹 연습 버전 목록에 접근할 수 없습니다.'
                  : '목록을 불러오지 못했습니다.'}{' '}
                <Button onClick={versions.reload}>다시 시도</Button>
              </p>
            ) : null}
            {!versions.loading && !versions.error && !versions.data?.length ? (
              <p role="status">이 악보에 저장된 그룹 연습 버전이 없습니다.</p>
            ) : null}
            {rows.length && !matches.length ? (
              <p role="status">검색 조건에 맞는 연습 버전이 없습니다.</p>
            ) : null}
            <ul className="practice-library__versions">
              {visible.map((version) => (
                <li key={version.id}>
                  <Button
                    aria-describedby={'group-practice-' + version.id}
                    disabled={playing || busy || (version.id === activeId && !activeError)}
                    onClick={() => (version.id === activeId ? onRetry() : onOpen(version.id))}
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
                  <span id={'group-practice-' + version.id}>
                    {highlighted === version
                      ? showSaved
                        ? '저장한 버전 · '
                        : activeName
                          ? '사용 중 · '
                          : '요청한 버전 · '
                      : ''}
                    템포 버전 {version.tempoMapRevision} · {describeCopy(version)} · 예비박{' '}
                    {version.withCountIn ? '켬' : '끔'}
                  </span>
                  {version.tags?.length ? <span>{tagList(version.tags)}</span> : null}
                  {writable && version.tagRevision !== undefined ? (
                    <Button
                      id={'group-practice-edit-' + version.id}
                      disabled={playing || busy}
                      aria-label={version.name + ' 태그 편집'}
                      aria-describedby={'group-practice-' + version.id}
                      onClick={() => {
                        setNotice('');
                        setEditing({ version, text: formatSharedTags(version.tags ?? []) });
                      }}
                    >
                      태그 편집
                    </Button>
                  ) : null}
                  {writable ? (
                    <Button
                      disabled={playing || busy}
                      onClick={() => void remove(version)}
                      aria-label={`${version.name} 삭제 · ${scoreName} · ${describeCopy(version, true)}`}
                    >
                      삭제
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
            {matches.filter((row) => row !== highlighted).length > limit ? (
              <Button onClick={() => setLimit((current) => current + 10)}>그룹 버전 더 보기</Button>
            ) : null}
          </>
        ) : null}
        {editing ? (
          <Modal
            open
            title="그룹 연습 태그 편집"
            description={editing.version.name}
            onOpenChange={(open) => {
              if (!open) closeEditor();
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
                readOnly={!writable || busy}
                {...(editError ? { error: editError } : {})}
                onChange={(event) => setEditing({ ...editing, text: event.target.value })}
              />
              {editing.conflict && newest ? (
                <>
                  <p>최신 태그 · {tagList(newest.tags)}</p>
                  <p>
                    내 입력대로 저장하면 추가 ·{' '}
                    {tagList(editedTags.filter((t) => !newest.tags.includes(t)))} 삭제 ·{' '}
                    {tagList(newest.tags.filter((t) => !editedTags.includes(t)))}
                  </p>
                  <Button
                    type="button"
                    disabled={!writable}
                    onClick={() => {
                      setEditing({ version: newest, text: editing.text });
                      setNotice('최신 정보를 기준으로 내 입력을 검토하고 저장하세요.');
                    }}
                  >
                    내 입력 유지
                  </Button>
                  <Button
                    type="button"
                    onClick={() => {
                      setEditing({ version: newest, text: formatSharedTags(newest.tags) });
                      setNotice('최신 태그를 불러왔습니다.');
                    }}
                  >
                    최신 태그 사용
                  </Button>
                </>
              ) : null}
              {editing.conflict && !newest && !offline ? (
                <Button type="button" onClick={versions.reload} disabled={versions.loading}>
                  최신 태그 다시 확인
                </Button>
              ) : null}
              <Button
                type="submit"
                disabled={
                  busy ||
                  playing ||
                  !writable ||
                  Boolean(editError || unchanged || editing.conflict)
                }
              >
                {busy ? '태그 저장 중…' : '태그 저장'}
              </Button>
              <Button type="button" onClick={closeEditor}>
                편집 닫기
              </Button>
              {notice && <p role="alert">{notice}</p>}
            </form>
          </Modal>
        ) : null}
      </details>
    </>
  );
}
