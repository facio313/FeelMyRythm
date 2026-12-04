import { Button, Field, Modal } from '@feelmyrythm/ui';
import { useId, useState, type FormEvent, type KeyboardEvent } from 'react';
import { localDb, type PracticeVersion, type PracticeVersionSummary } from '../lib/localDb';
import type { ScoreListItem } from '../lib/scoreApi';
import { useAsync } from '../lib/useAsync';

interface Props {
  scores: ScoreListItem[];
  selectedId: string;
  activeVersionId?: string;
  disabled: boolean;
  canSave: boolean;
  withCountIn: boolean;
  onCountInChange: (enabled: boolean) => void;
  snapshot: () => Omit<PracticeVersion, Exclude<keyof PracticeVersionSummary, 'partNames'>>;
  onOpen: (scoreId: string, versionId?: string) => void;
  onActiveVersionRenamed: () => void;
}

function parseTags(input: string): string[] {
  return [
    ...new Set(
      input
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];
}

export function PracticeLibrary({
  scores,
  selectedId,
  activeVersionId,
  disabled,
  canSave,
  withCountIn,
  onCountInChange,
  snapshot,
  onOpen,
  onActiveVersionRenamed,
}: Props) {
  const [opened, setOpened] = useState(false);
  const [name, setName] = useState('');
  const [group, setGroup] = useState('');
  const [tags, setTags] = useState('');
  const [groupFilter, setGroupFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const tabsId = useId();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<{
    id: string;
    name: string;
    group: string;
    tags: string;
  }>();
  const versions = useAsync(async () => (opened ? localDb.listPracticeVersions() : []), [opened]);
  const byScore = new Map(scores.map((score) => [score.id, score]));
  const groups = [...new Set(versions.data?.map((item) => item.group).filter(Boolean))].sort();
  const tagTabs = [
    '',
    ...new Set(
      versions.data?.flatMap((item) => item.tags).sort((a, b) => a.localeCompare(b, 'ko')),
    ),
  ];
  const activeTag = tagTabs.includes(tagFilter) ? tagFilter : '';
  const activeTabIndex = tagTabs.indexOf(activeTag);
  const needle = query.trim().toLocaleLowerCase();
  const filtered = (versions.data ?? []).filter((item) => {
    const score = byScore.get(item.scoreId);
    return (
      score &&
      (!groupFilter || groupFilter === item.group) &&
      (!activeTag || item.tags.includes(activeTag)) &&
      [
        item.name,
        item.group,
        ...item.tags,
        ...(item.partNames ?? []),
        score.name,
        item.instrument ?? score.instrument,
        (item.kind ?? score.kind) === 'full' ? '총보' : '파트보',
      ].some((field) => field?.toLocaleLowerCase().includes(needle))
    );
  });

  function navigateTag(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = tagTabs.length - 1;
    let next: number;
    switch (event.key) {
      case 'ArrowLeft':
        next = index === 0 ? last : index - 1;
        break;
      case 'ArrowRight':
        next = index === last ? 0 : index + 1;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = last;
        break;
      default:
        return;
    }
    event.preventDefault();
    setTagFilter(tagTabs[next]!);
    document.getElementById(`${tabsId}-tag-${next}`)?.focus();
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || disabled || !canSave || !name.trim()) return;
    setBusy(true);
    setNotice('');
    try {
      const score = byScore.get(selectedId);
      if (!score) throw new Error('저장할 악보를 찾지 못했습니다.');
      await localDb.createPracticeVersion({
        id: crypto.randomUUID(),
        scoreId: selectedId,
        name: name.trim(),
        group: group.trim(),
        tags: parseTags(tags),
        kind: score.kind,
        instrument: score.instrument ?? '',
        createdAt: new Date().toISOString(),
        ...snapshot(),
      });
      versions.reload();
      setNotice(`‘${name.trim()}’ 버전을 이 기기에 저장했습니다.`);
      setName('');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '연습 버전을 저장하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  async function organize(event: FormEvent) {
    event.preventDefault();
    if (!editing?.name.trim() || busy || disabled) return;
    setBusy(true);
    try {
      await localDb.organizePracticeVersion(editing.id, {
        name: editing.name.trim(),
        group: editing.group.trim(),
        tags: parseTags(editing.tags),
      });
      setEditing(undefined);
      setGroupFilter('');
      setTagFilter('');
      setNotice('연습 버전의 이름과 분류를 저장했습니다.');
      if (editing.id === activeVersionId) onActiveVersionRenamed();
      versions.reload();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '연습 버전을 정리하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(item: PracticeVersionSummary) {
    if (busy || disabled || !window.confirm(`‘${item.name}’ 연습 버전을 삭제할까요?`)) return;
    setBusy(true);
    try {
      await localDb.deletePracticeVersion(item.id);
      if (activeVersionId === item.id) onOpen(selectedId);
      if (!versions.data?.some((v) => v.id !== item.id && v.group === groupFilter))
        setGroupFilter('');
      versions.reload();
      setNotice(`‘${item.name}’ 버전을 삭제했습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '버전을 삭제하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <details
      className="score-accompaniment practice-library"
      onToggle={(e) => {
        if (e.currentTarget.open) setOpened(true);
      }}
    >
      <summary>내 연습 라이브러리</summary>
      <form className="practice-library__form" onSubmit={(e) => void save(e)}>
        <Field
          label="연습 버전 이름"
          value={name}
          maxLength={100}
          required
          onChange={(e) => setName(e.target.value)}
        />
        <Field
          label="그룹"
          value={group}
          maxLength={80}
          list="practice-library-groups"
          onChange={(e) => setGroup(e.target.value)}
        />
        <datalist id="practice-library-groups">
          {groups.map((value) => (
            <option key={value} value={value} />
          ))}
        </datalist>
        <Field
          label="태그"
          hint="여러 태그는 쉼표로 구분하세요."
          value={tags}
          maxLength={200}
          onChange={(e) => setTags(e.target.value)}
        />
        <label className="practice-library__check">
          <input
            type="checkbox"
            checked={withCountIn}
            disabled={disabled}
            onChange={(e) => onCountInChange(e.target.checked)}
          />{' '}
          시작 전 예비박
        </label>
        <p className="subtle">
          이 기기에 현재 마디, 템포맵, 마디 영역과 선택한 반주 파트를 함께 저장합니다.
        </p>
        <Button type="submit" disabled={disabled || busy || !canSave || !name.trim()}>
          현재 설정을 버전으로 저장
        </Button>
      </form>
      {versions.error ? (
        <p role="alert">
          버전 목록을 불러오지 못했습니다. <Button onClick={versions.reload}>다시 시도</Button>
        </p>
      ) : null}
      {versions.data?.length ? (
        <>
          <div className="practice-library__filters">
            <Field
              label="연습 버전 검색"
              type="search"
              value={query}
              placeholder="버전, 악보, 악기, 파트 또는 태그"
              onChange={(e) => setQuery(e.target.value)}
            />
            {groups.length > 0 ? (
              <label className="fmr-field">
                그룹 선택
                <select
                  className="fmr-input"
                  value={groupFilter}
                  onChange={(e) => setGroupFilter(e.target.value)}
                >
                  <option value="">모든 그룹</option>
                  {groups.map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
          {tagTabs.length > 1 ? (
            <div className="score-parts" role="tablist" aria-label="연습 태그">
              {tagTabs.map((tag, index) => (
                <button
                  type="button"
                  role="tab"
                  key={tag}
                  id={`${tabsId}-tag-${index}`}
                  aria-selected={index === activeTabIndex}
                  aria-controls={`${tabsId}-versions`}
                  tabIndex={index === activeTabIndex ? 0 : -1}
                  className={index === activeTabIndex ? 'score-part--active' : ''}
                  onClick={() => setTagFilter(tag)}
                  onKeyDown={(event) => navigateTag(event, index)}
                >
                  {tag ? '#' + tag : '전체'}
                </button>
              ))}
            </div>
          ) : null}
          <div
            id={`${tabsId}-versions`}
            role={tagTabs.length > 1 ? 'tabpanel' : undefined}
            aria-labelledby={tagTabs.length > 1 ? `${tabsId}-tag-${activeTabIndex}` : undefined}
          >
            <ul className="practice-library__versions">
              {filtered.map((item) => {
                const score = byScore.get(item.scoreId)!;
                return (
                  <li key={item.id}>
                    <div>
                      <strong>{item.name}</strong>
                      <span className="subtle">
                        {[
                          score.name,
                          item.instrument ?? score.instrument,
                          (item.kind ?? score.kind) === 'full' ? '총보' : '파트보',
                          item.group,
                          ...(item.partNames ?? []),
                          ...item.tags.map((tag) => '#' + tag),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </div>
                    <Button
                      disabled={busy || disabled || activeVersionId === item.id}
                      aria-label={`${item.name} 버전 열기`}
                      onClick={() => onOpen(item.scoreId, item.id)}
                    >
                      {activeVersionId === item.id ? '사용 중' : '열기'}
                    </Button>
                    <Button
                      disabled={busy || disabled}
                      aria-label={`${item.name} 버전 정리`}
                      onClick={() =>
                        setEditing({
                          id: item.id,
                          name: item.name,
                          group: item.group,
                          tags: item.tags.join(', '),
                        })
                      }
                    >
                      정리
                    </Button>
                    <Button
                      disabled={busy || disabled}
                      aria-label={`${item.name} 버전 삭제`}
                      onClick={() => void remove(item)}
                    >
                      삭제
                    </Button>
                  </li>
                );
              })}
            </ul>
            {!filtered.length ? <p>조건에 맞는 연습 버전이 없습니다.</p> : null}
          </div>
          {editing ? (
            <Modal
              open
              title="연습 버전 정리"
              description="이 버전이 표시될 이름, 그룹과 태그 탭을 정하세요."
              onOpenChange={(open) => {
                if (!open && !busy) setEditing(undefined);
              }}
            >
              <form onSubmit={(event) => void organize(event)} className="practice-library__form">
                <Field
                  label="바꿀 버전 이름"
                  required
                  maxLength={100}
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                />
                <Field
                  label="바꿀 그룹"
                  maxLength={80}
                  value={editing.group}
                  onChange={(e) => setEditing({ ...editing, group: e.target.value })}
                />
                <Field
                  label="바꿀 태그"
                  maxLength={200}
                  value={editing.tags}
                  hint="쉼표로 구분하세요."
                  onChange={(e) => setEditing({ ...editing, tags: e.target.value })}
                />
                <Button type="submit" disabled={busy || disabled || !editing.name.trim()}>
                  분류 저장
                </Button>
              </form>
            </Modal>
          ) : null}
        </>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
    </details>
  );
}
