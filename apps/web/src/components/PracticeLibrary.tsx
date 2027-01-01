import { PracticeTagTabs } from './PracticeTagTabs';
import { formatSharedTags, readPracticeTags } from '../lib/practiceTags';
import {
  practiceCopyLabels,
  PracticeLabelConflict,
  type LabelField,
  type PracticeLabels,
} from '../lib/practiceLabels';
import { Button, Field, Modal } from '@feelmyrythm/ui';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { localDb, type PracticeVersion, type PracticeVersionSummary } from '../lib/localDb';
import type { ScoreListItem } from '../lib/scoreApi';
import { parseMusicXmlAccompaniment } from '../lib/musicxml-accompaniment';
import { useAsync } from '../lib/useAsync';

export interface PracticeLibraryPosition {
  query: string;
  group: string;
  tag: string;
  page: number;
  itemId: string;
  onlySaved?: string;
}

interface Props {
  scores: ScoreListItem[];
  selectedId: string;
  activeVersionId?: string;
  pendingVersionId?: string;
  activeVersion?: Pick<PracticeVersionSummary, 'instrument' | 'kind'>;
  initialPosition?: PracticeLibraryPosition;
  onRemember: (position: PracticeLibraryPosition) => void;
  disabled: boolean;
  canSave: boolean;
  withCountIn: boolean;
  onCountInChange: (enabled: boolean) => void;
  snapshot: () => Omit<
    PracticeVersion,
    Exclude<keyof PracticeVersionSummary, 'partNames' | 'startMeasure' | 'practiceSpeedPercent'>
  >;
  onOpen: (scoreId: string, versionId?: string) => void;
  onActiveVersionRenamed: () => void;
}

interface EditDraft {
  id: string;
  original: PracticeLabels;
  name: string;
  group: string;
  tags: string;
  conflicts: LabelField[];
}

const PAGE_SIZE = 25;
const labels = { name: '이름', group: '그룹', tags: '태그' };
const tagHint = '쉼표로 구분합니다. 태그 안에 쉼표가 있으면 "1, 2악장"처럼 따옴표로 감싸세요.';
const sheetKind = (kind: ScoreListItem['kind']) => (kind === 'full' ? '총보' : '파트보');

function editDraft(
  id: string,
  original: PracticeLabels,
  changes = original,
  conflicts: LabelField[] = [],
): EditDraft {
  return {
    id,
    original,
    name: changes.name,
    group: changes.group,
    tags: formatSharedTags(changes.tags),
    conflicts,
  };
}

function describeVersion(item: PracticeVersionSummary, score: ScoreListItem, copy?: string) {
  return [
    score.name,
    item.instrument === undefined
      ? '현재 원본 악기 ' + (score.instrument || '미지정')
      : item.instrument || '악기 미지정',
    item.kind === undefined ? '현재 원본 ' + sheetKind(score.kind) : sheetKind(item.kind),
    item.startMeasure ? item.startMeasure + '마디부터' : undefined,
    item.practiceSpeedPercent ? '속도 ' + item.practiceSpeedPercent + '%' : undefined,
    new Date(item.createdAt).toLocaleString('ko-KR'),
    copy,
    item.group,
    ...(item.partNames ?? []),
    ...item.tags.map((tag) => '#' + tag),
  ]
    .filter(Boolean)
    .join(' · ');
}

function TagPreview({ tags }: { tags: string[] }) {
  return tags.length ? (
    <span className="subtle">저장할 태그 · {tags.map((tag) => '#' + tag).join(' · ')}</span>
  ) : null;
}

async function checkSelectedParts(version: PracticeVersion, score: ScoreListItem) {
  if (!version.selectedPartIds.length) return;
  const file = score.mimeType.includes('musicxml')
    ? (await localDb.getScore(score.id))?.blob
    : version.accompaniment?.xml;
  const ids = new Set(
    file ? parseMusicXmlAccompaniment(await file.text()).parts.map((part) => part.id) : [],
  );
  const missing = version.selectedPartIds.filter((id) => !ids.has(id));
  if (missing.length)
    throw new Error(
      '저장할 악보에서 반주 파트를 찾지 못했습니다. 파트를 다시 선택하세요. (' +
        missing.join(', ') +
        ')',
    );
}

export function PracticeLibrary({
  scores,
  selectedId,
  activeVersionId,
  pendingVersionId,
  activeVersion,
  initialPosition,
  onRemember,
  disabled,
  canSave,
  withCountIn,
  onCountInChange,
  snapshot,
  onOpen,
  onActiveVersionRenamed,
}: Props) {
  const [opened, setOpened] = useState(Boolean(initialPosition));
  const [name, setName] = useState('');
  const [group, setGroup] = useState('');
  const [tags, setTags] = useState('');
  const [fillMissing, setFillMissing] = useState(false);
  const [groupFilter, setGroupFilter] = useState(initialPosition?.group ?? '');
  const [tagFilter, setTagFilter] = useState(initialPosition?.tag ?? '');
  const [query, setQuery] = useState(initialPosition?.query ?? '');
  const [pageIndex, setPageIndex] = useState(initialPosition?.page ?? 0);
  const [onlySaved, setOnlySaved] = useState(initialPosition?.onlySaved);
  const [savedId, setSavedId] = useState<string>();
  const [pending, setPending] = useState<'save' | 'edit' | 'delete'>();
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<EditDraft>();
  const [editError, setEditError] = useState('');
  const editingRequest = useRef<AbortController | undefined>(undefined);
  const rowToFocus = useRef<HTMLLIElement>(null);
  const [focusId, setFocusId] = useState(initialPosition?.itemId);
  const versions = useAsync(async () => (opened ? localDb.listPracticeVersions() : []), [opened]);
  const selection = useRef({ selectedId, activeVersionId, mounted: true });
  useLayoutEffect(() => {
    selection.current = { selectedId, activeVersionId, mounted: true };
    return () => {
      selection.current.mounted = false;
    };
  }, [selectedId, activeVersionId]);
  useLayoutEffect(() => () => editingRequest.current?.abort(), []);
  const busy = pending !== undefined;
  const byScore = new Map(scores.map((score) => [score.id, score]));
  const score = byScore.get(selectedId);
  const needsMetadata =
    !!activeVersionId &&
    (activeVersion?.kind === undefined || activeVersion.instrument === undefined);
  const kind = activeVersion?.kind ?? score?.kind;
  const instrument = activeVersion?.instrument ?? score?.instrument ?? '';
  const { tags: saveTags, error: tagError } = readPracticeTags(tags);
  const editTags = readPracticeTags(editing?.tags ?? '');
  const available = (versions.data ?? []).filter((item) => byScore.has(item.scoreId));
  const copyLabels = practiceCopyLabels(available);
  const groups = [...new Set(available.map((item) => item.group).filter(Boolean))].sort();
  const tagTabs = [
    ...new Set(available.flatMap((item) => item.tags).sort((a, b) => a.localeCompare(b, 'ko'))),
  ];
  const activeTag = tagTabs.includes(tagFilter) ? tagFilter : '';
  const activeGroup = groups.includes(groupFilter) ? groupFilter : '';
  const needle = query.trim().toLocaleLowerCase();
  const filtered = available.filter((item) => {
    if (onlySaved) return item.id === onlySaved;
    const original = byScore.get(item.scoreId)!;
    return (
      (!activeGroup || activeGroup === item.group) &&
      (!activeTag || item.tags.includes(activeTag)) &&
      [
        item.name,
        item.group,
        ...item.tags,
        ...item.tags.map((tag) => '#' + tag),
        ...(item.partNames ?? []),
        original.name,
        item.instrument ?? original.instrument,
        sheetKind(item.kind ?? original.kind),
      ].some((field) => field?.toLocaleLowerCase().includes(needle))
    );
  });
  const pageCount = Math.ceil(filtered.length / PAGE_SIZE);
  const currentPage = Math.min(pageIndex, Math.max(0, pageCount - 1));
  const firstIndex = currentPage * PAGE_SIZE;
  const visibleVersions = filtered.slice(firstIndex, firstIndex + PAGE_SIZE);
  const hiddenResult =
    savedId &&
    !visibleVersions.some((v) => v.id === savedId) &&
    available.some((v) => v.id === savedId);
  useEffect(() => {
    if (focusId && rowToFocus.current) rowToFocus.current.focus();
  }, [focusId, versions.data]);

  function remember(itemId: string) {
    onRemember({
      itemId,
      query,
      group: activeGroup,
      tag: activeTag,
      page: pageIndex,
      ...(onlySaved ? { onlySaved } : {}),
    });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || disabled || !canSave || !name.trim() || tagError || (needsMetadata && !fillMissing))
      return;
    setPending('save');
    setNotice('');
    try {
      if (!score || !kind) throw new Error('저장할 악보를 찾지 못했습니다.');
      const version: PracticeVersion = {
        ...snapshot(),
        id: crypto.randomUUID(),
        scoreId: selectedId,
        name: name.trim(),
        group: group.trim(),
        tags: saveTags,
        kind,
        instrument,
        createdAt: new Date().toISOString(),
      };
      await checkSelectedParts(version, score);
      await localDb.createPracticeVersion(version);
      setSavedId(version.id);
      versions.reload();
      setNotice('‘' + version.name + '’ 버전을 이 기기에 저장했습니다.');
      setName('');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '연습 버전을 저장하지 못했습니다.');
    } finally {
      setPending(undefined);
    }
  }

  function closeEditor() {
    if (editingRequest.current) {
      editingRequest.current.abort();
      setNotice('분류 저장 확인을 중단했습니다. 목록을 새로고침해 실제 저장 결과를 확인하세요.');
    }
    setEditing(undefined);
    setEditError('');
    versions.reload();
  }

  async function organize(event: FormEvent) {
    event.preventDefault();
    if (!editing?.name.trim() || busy || disabled || editTags.error || editing.conflicts.length)
      return;
    setPending('edit');
    setEditError('');
    const controller = new AbortController();
    editingRequest.current = controller;
    const interrupted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        'abort',
        () => reject(new DOMException('정리 중단', 'AbortError')),
        { once: true },
      );
    });
    const deadline = window.setTimeout(() => controller.abort(), 10000);
    try {
      const request = localDb.organizePracticeVersion(
        editing.id,
        {
          name: editing.name.trim(),
          group: editing.group.trim(),
          tags: editTags.tags,
        },
        editing.original,
        controller.signal,
      );
      await Promise.race([request, interrupted]);
      setEditing(undefined);
      setSavedId(editing.id);
      setNotice('연습 버전의 이름과 분류를 저장했습니다.');
      if (editing.id === activeVersionId && selection.current.mounted) onActiveVersionRenamed();
      versions.reload();
    } catch (error) {
      if (controller.signal.aborted) {
        setEditError('저장 완료를 확인하지 못했습니다. 입력을 복사한 뒤 목록을 다시 확인하세요.');
        versions.reload();
      } else {
        if (error instanceof PracticeLabelConflict)
          setEditing(editDraft(editing.id, error.latest, error.merged, error.conflicts));
        setEditError(error instanceof Error ? error.message : '연습 버전을 정리하지 못했습니다.');
      }
    } finally {
      window.clearTimeout(deadline);
      editingRequest.current = undefined;
      setPending(undefined);
    }
  }

  async function remove(item: PracticeVersionSummary, source: ScoreListItem) {
    if (busy || disabled) return;
    setPending('delete');
    try {
      const version =
        item.startMeasure && item.practiceSpeedPercent
          ? item
          : await localDb.getPracticeVersion(item.id);
      if (!selection.current.mounted) return;
      if (!version) {
        setNotice('이미 삭제된 버전입니다. 목록을 갱신했습니다.');
      } else {
        const details = describeVersion(
          { ...version, practiceSpeedPercent: version.practiceSpeedPercent ?? 100 },
          source,
          copyLabels.get(item.id),
        );
        if (
          !window.confirm(
            '‘' +
              version.name +
              '’ 연습 버전을 삭제할까요?\n' +
              details +
              '\n원본 악보와 필기는 유지됩니다.',
          )
        )
          return;
        await localDb.deletePracticeVersion(item.id);
        setNotice('‘' + version.name + '’ 버전을 삭제했습니다.');
      }
      const current = selection.current;
      if (
        current.mounted &&
        current.selectedId === item.scoreId &&
        current.activeVersionId === item.id
      )
        onOpen(item.scoreId);
      if (onlySaved === item.id) setOnlySaved(undefined);
      versions.reload();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '버전을 삭제하지 못했습니다.');
    } finally {
      setPending(undefined);
    }
  }

  return (
    <details
      className="score-accompaniment practice-library"
      open={opened}
      onToggle={(event) => setOpened(event.currentTarget.open)}
    >
      <summary>내 연습 라이브러리</summary>
      {activeVersionId ? (
        <p>이 버전의 필기는 원본 악보와 같은 악보의 모든 연습 버전에 함께 적용됩니다.</p>
      ) : null}
      <form
        className="practice-library__form"
        onSubmit={(e) => void save(e)}
        aria-busy={pending === 'save'}
      >
        <Field
          label="연습 버전 이름"
          value={name}
          maxLength={100}
          required
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
        />
        <Field
          label="그룹"
          value={group}
          maxLength={80}
          list="practice-library-groups"
          disabled={busy}
          onChange={(e) => setGroup(e.target.value)}
        />
        <datalist id="practice-library-groups">
          {groups.map((value) => (
            <option key={value} value={value} />
          ))}
        </datalist>
        <div>
          <Field
            label="태그"
            hint={tagHint}
            value={tags}
            maxLength={200}
            disabled={busy}
            {...(tagError ? { error: tagError } : {})}
            onChange={(e) => setTags(e.target.value)}
          />
          {!tagError ? <TagPreview tags={saveTags} /> : null}
        </div>
        <label className="practice-library__check">
          <input
            type="checkbox"
            checked={withCountIn}
            disabled={busy || disabled}
            onChange={(e) => onCountInChange(e.target.checked)}
          />{' '}
          시작 전 예비박
        </label>
        <p className="subtle">
          현재 마디, 템포맵, 마디 영역과 선택한 반주 파트를 이 기기에 함께 저장합니다.
          {kind
            ? ' 저장 대상 · ' +
              score?.name +
              ' · ' +
              sheetKind(kind) +
              ' · ' +
              (instrument || '악기 미지정')
            : null}
        </p>
        {needsMetadata ? (
          <label className="practice-library__check">
            <input
              type="checkbox"
              checked={fillMissing}
              disabled={busy}
              onChange={(event) => setFillMissing(event.target.checked)}
            />
            현재 원본에서 가져오기 · 이전 버전에 기록되지 않은{' '}
            {[
              activeVersion?.kind === undefined ? '악보 종류' : '',
              activeVersion?.instrument === undefined ? '악기' : '',
            ]
              .filter(Boolean)
              .join('와 ')}
          </label>
        ) : null}
        <Button
          type="submit"
          disabled={
            disabled ||
            busy ||
            !canSave ||
            !name.trim() ||
            Boolean(tagError) ||
            (needsMetadata && !fillMissing)
          }
        >
          {pending === 'save' ? '연습 버전 저장 중…' : '현재 설정을 버전으로 저장'}
        </Button>
      </form>
      {notice ? <p role="status">{notice}</p> : null}
      {opened && versions.loading ? <p role="status">연습 버전 목록을 불러오는 중…</p> : null}
      {versions.error ? (
        <p role="alert">
          버전 목록을 불러오지 못했습니다. {versions.error.message}{' '}
          <Button onClick={versions.reload}>다시 시도</Button>
        </p>
      ) : opened && !versions.loading ? (
        <Button disabled={busy} onClick={versions.reload}>
          버전 목록 새로고침
        </Button>
      ) : null}
      {opened && versions.data && !available.length ? (
        <p role="status">아직 이 기기에 저장한 연습 버전이 없습니다.</p>
      ) : null}
      {available.length ? (
        <>
          {onlySaved ? (
            <Button
              onClick={() => {
                setOnlySaved(undefined);
                setFocusId(undefined);
              }}
            >
              이전 검색 결과로 돌아가기
            </Button>
          ) : (
            <>
              {hiddenResult ? (
                <p>
                  저장한 버전이 현재 결과에 없습니다.{' '}
                  <Button
                    onClick={() => {
                      setOnlySaved(savedId);
                      setFocusId(savedId);
                    }}
                  >
                    저장한 버전 보기
                  </Button>
                </p>
              ) : null}
              <div className="practice-library__filters">
                <Field
                  label="연습 버전 검색"
                  type="search"
                  value={query}
                  placeholder="버전, 악보, 악기, 파트 또는 태그"
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setPageIndex(0);
                  }}
                />
                {groups.length > 0 ? (
                  <label className="fmr-field">
                    그룹 선택
                    <select
                      className="fmr-input"
                      value={activeGroup}
                      onChange={(e) => {
                        setGroupFilter(e.target.value);
                        setPageIndex(0);
                      }}
                    >
                      <option value="">모든 그룹</option>
                      {groups.map((value) => (
                        <option key={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>
            </>
          )}
          <PracticeTagTabs
            tags={onlySaved ? [] : tagTabs}
            selected={activeTag}
            onSelect={(tag) => {
              setTagFilter(tag);
              setPageIndex(0);
            }}
            label="연습 태그"
          >
            {pageCount > 1 ? (
              <nav className="cluster" aria-label="개인 연습 버전 결과 페이지">
                <Button disabled={currentPage === 0} onClick={() => setPageIndex(currentPage - 1)}>
                  이전 결과
                </Button>
                <span role="status">
                  총 {filtered.length}개 중 {firstIndex + 1}–{firstIndex + visibleVersions.length}
                  번째
                </span>
                <Button
                  disabled={currentPage + 1 >= pageCount}
                  onClick={() => setPageIndex(currentPage + 1)}
                >
                  다음 결과
                </Button>
              </nav>
            ) : null}
            <ul className="practice-library__versions">
              {visibleVersions.map((item) => {
                const source = byScore.get(item.scoreId)!;
                const details = describeVersion(item, source, copyLabels.get(item.id));
                return (
                  <li
                    key={item.id}
                    tabIndex={-1}
                    ref={item.id === focusId ? rowToFocus : undefined}
                  >
                    <div>
                      <strong>{item.name}</strong>
                      <span className="subtle" id={'practice-details-' + item.id}>
                        {details}
                      </span>
                    </div>
                    <Button
                      disabled={
                        busy ||
                        disabled ||
                        activeVersionId === item.id ||
                        pendingVersionId === item.id
                      }
                      aria-label={item.name + ' 버전 열기'}
                      aria-describedby={'practice-details-' + item.id}
                      onClick={() => {
                        remember(item.id);
                        onOpen(item.scoreId, item.id);
                      }}
                    >
                      {pendingVersionId === item.id
                        ? '여는 중…'
                        : activeVersionId === item.id
                          ? '사용 중'
                          : '열기'}
                    </Button>
                    <Button
                      disabled={busy || disabled}
                      aria-label={item.name + ' 버전 정리'}
                      aria-describedby={'practice-details-' + item.id}
                      onClick={() => {
                        setEditError('');
                        setEditing(editDraft(item.id, item));
                      }}
                    >
                      정리
                    </Button>
                    <Button
                      disabled={busy || disabled}
                      aria-label={item.name + ' 버전 삭제 · ' + details}
                      onClick={() => void remove(item, source)}
                    >
                      삭제
                    </Button>
                  </li>
                );
              })}
            </ul>
            {!filtered.length ? <p role="status">조건에 맞는 연습 버전이 없습니다.</p> : null}
          </PracticeTagTabs>
        </>
      ) : null}
      {editing ? (
        <Modal
          open
          title="연습 버전 정리"
          description="이 버전이 표시될 이름, 그룹과 태그 탭을 정하세요."
          onOpenChange={(open) => {
            if (!open) closeEditor();
          }}
        >
          {editError ? <p role="alert">{editError}</p> : null}
          {editing.conflicts.map((field) => {
            const latest =
              field === 'tags' ? formatSharedTags(editing.original.tags) : editing.original[field];
            const choose = (value: string) => {
              const conflicts = editing.conflicts.filter((key) => key !== field);
              if (!conflicts.length) setEditError('');
              setEditing({ ...editing, [field]: value, conflicts });
            };
            return (
              <fieldset key={field}>
                <legend>{labels[field]} 선택</legend>
                <Button onClick={() => choose(editing[field])}>
                  내 입력 사용 · {editing[field] || '비움'}
                </Button>
                <Button onClick={() => choose(latest)}>다른 창 값 사용 · {latest || '비움'}</Button>
              </fieldset>
            );
          })}
          <form
            onSubmit={(event) => void organize(event)}
            className="practice-library__form"
            aria-busy={pending === 'edit'}
          >
            <Field
              label="바꿀 버전 이름"
              required
              maxLength={100}
              value={editing.name}
              disabled={busy}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
            />
            <Field
              label="바꿀 그룹"
              maxLength={80}
              value={editing.group}
              disabled={busy}
              onChange={(e) => setEditing({ ...editing, group: e.target.value })}
            />
            <div>
              <Field
                label="바꿀 태그"
                maxLength={Math.max(200, formatSharedTags(editing.original.tags).length)}
                value={editing.tags}
                hint={tagHint}
                disabled={busy}
                {...(editTags.error ? { error: editTags.error } : {})}
                onChange={(e) => setEditing({ ...editing, tags: e.target.value })}
              />
              {!editTags.error ? <TagPreview tags={editTags.tags} /> : null}
            </div>
            <Button
              type="submit"
              disabled={
                busy ||
                disabled ||
                !editing.name.trim() ||
                !!editTags.error ||
                editing.conflicts.length > 0
              }
            >
              {pending === 'edit' ? '분류 저장 중…' : '분류 저장'}
            </Button>
          </form>
          <Button onClick={closeEditor}>
            {pending === 'edit' ? '저장 확인 중단하고 닫기' : '최신 목록으로 돌아가기'}
          </Button>
        </Modal>
      ) : null}
    </details>
  );
}
