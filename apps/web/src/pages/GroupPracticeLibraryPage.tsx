import { useRef, useState } from 'react';
import { PracticeTagTabs } from '../components/PracticeTagTabs';
import type { components } from '@feelmyrythm/protocol';
import { Button, Card, Field } from '@feelmyrythm/ui';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useAsync } from '../lib/useAsync';
import { sharedPracticeDescription } from '../lib/sharedPractice';
import { practiceCopyLabels } from '../lib/practiceLabels';

export function GroupPracticeLibraryPage() {
  const { groupId } = useParams<{ groupId: string }>();
  const { user, client } = useAuth();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const query = params.toString();
  const searchForm = useRef<HTMLFormElement>(null);
  const library = useAsync(
    async (signal) => {
      if (!user || !groupId) return null;
      // A route can be replaced in the same commit. Only start the search that survives it.
      await Promise.resolve();
      if (signal.aborted) return null;
      return client.get<components['schemas']['GroupPracticeLibraryPage']>(
        '/groups/' +
          encodeURIComponent(groupId) +
          '/practice-versions' +
          (query ? '?' + query : ''),
        signal,
      );
    },
    [client, user?.id, groupId, query],
  );
  const cursor = params.get('cursor');
  const nextCursor = library.data?.nextCursor;
  const historyState: unknown = location.state;
  const hasPrevious =
    typeof historyState === 'object' &&
    historyState !== null &&
    'groupPracticePage' in historyState &&
    historyState.groupPracticePage === true;
  const versions = library.data?.versions;
  const copyLabels = practiceCopyLabels(versions ?? []);
  const denied = library.error instanceof ApiError && [403, 404].includes(library.error.status);
  // Keep the focused tab in place while the next page loads, scoped to the same signed-in group.
  const [menu, setMenu] = useState<{ userId: string; groupId: string; tags: string[] }>();
  const receivedTags = library.data?.availableTags;
  if (user && groupId && receivedTags && menu?.tags !== receivedTags) {
    setMenu({ userId: user.id, groupId, tags: receivedTags });
  } else if (menu && (menu.userId !== user?.id || menu.groupId !== groupId || library.error)) {
    setMenu(undefined);
  }
  const tag = params.get('tag') ?? '';
  const availableTags =
    receivedTags ??
    (menu?.userId === user?.id && menu?.groupId === groupId && !library.error
      ? menu?.tags
      : undefined) ??
    [];
  const tags = tag && !availableTags.includes(tag) ? [...availableTags, tag] : availableTags;
  function submitFilters(value: string, fromForm = false) {
    if (!searchForm.current) return;
    const data = new FormData(searchForm.current);
    const next = new URLSearchParams();
    const search = data.get('q');
    const term = typeof search === 'string' ? search.trim() : '';
    const kind = data.get('kind');
    if (value && fromForm) next.set('tag', value);
    if (term) next.set('q', term);
    if (kind === 'full' || kind === 'part') next.set('kind', kind);
    if (value && !fromForm) next.set('tag', value);
    if (!cursor && ['q', 'kind', 'tag'].every((key) => next.get(key) === params.get(key))) {
      library.reload();
      return;
    }
    setParams(next);
  }
  const buttonClass = 'fmr-button fmr-button--secondary fmr-button--default';
  return (
    <div className="page">
      <PageHeader
        title="그룹 연습 버전"
        eyebrow={library.data?.groupName ?? '프로젝트'}
        actions={
          <Link className={buttonClass} to="/dashboard">
            프로젝트로
          </Link>
        }
      />
      {!user ? (
        <Card>
          <p>그룹의 연습 버전을 보려면 로그인하세요.</p>
          <Link
            className={buttonClass}
            to="/login"
            state={{ returnTo: location.pathname + location.search }}
          >
            로그인
          </Link>
        </Card>
      ) : (
        <Card>
          <form
            ref={searchForm}
            key={(groupId ?? '') + ':' + (params.get('q') ?? '') + ':' + (params.get('kind') ?? '')}
            className="practice-library__form"
            role="search"
            aria-label="그룹 연습 버전 검색"
            onSubmit={(event) => {
              event.preventDefault();
              submitFilters(tag, true);
            }}
          >
            <Field
              label="검색어"
              type="search"
              name="q"
              maxLength={120}
              aria-describedby="group-practice-search-fields"
              defaultValue={params.get('q') ?? ''}
            />
            <label className="fmr-field">
              <span className="fmr-field__label">악보 구분</span>
              <select className="fmr-input" name="kind" defaultValue={params.get('kind') ?? ''}>
                <option value="">모든 악보</option>
                <option value="full">총보</option>
                <option value="part">파트보</option>
              </select>
            </label>
            <Button type="submit">검색</Button>
          </form>
          <p className="subtle" id="group-practice-search-fields">
            버전명, 프로젝트명, 곡명, 악보 파일명, 저장 당시 악기명, 선택한 반주 파트의 이름·ID와
            태그로 검색합니다. 악기와 악보 종류가 기록되지 않은 예전 버전은 현재 원본 정보로
            찾습니다.
          </p>
          <PracticeTagTabs
            label="그룹 연습 태그"
            tags={denied ? [] : tags}
            selected={tag}
            onSelect={submitFilters}
            manual
          >
            {library.loading ? <p role="status">연습 버전을 찾고 있습니다.</p> : null}
            {library.error ? (
              <div role="alert">
                <p>
                  {denied
                    ? '이 그룹의 연습 버전을 열 수 없습니다.'
                    : '연습 버전을 불러오지 못했습니다.'}
                </p>
                {!denied ? <Button onClick={library.reload}>다시 시도</Button> : null}
              </div>
            ) : null}
            {versions?.length === 0 ? (
              <p role="status">
                {params.get('q') || params.get('kind') || tag
                  ? '검색 조건에 맞는 연습 버전이 없습니다.'
                  : '이 그룹에 저장한 연습 버전이 없습니다.'}
              </p>
            ) : null}
            {versions?.length ? (
              <ul className="practice-library__versions group-practice-results">
                {versions.map((version) => (
                  <li key={version.id}>
                    <div id={'practice-info-' + version.id}>
                      <strong>{version.name}</strong>
                      <span>
                        {version.projectName} · {version.repertoireTitle}
                      </span>
                      <span>
                        {sharedPracticeDescription(version)}
                        {copyLabels.has(version.id)
                          ? ' · 이 페이지의 ' + copyLabels.get(version.id)
                          : null}
                      </span>
                      <span id={'practice-score-' + version.id}>
                        {version.scoreFilename} ·{' '}
                        {version.hasSavedScoreMetadata ? '저장 당시' : '현재 원본 (저장 기록 없음)'}{' '}
                        · {version.kind === 'full' ? '총보' : '파트보'}
                        {version.instrument ? ' · ' + version.instrument : ''}
                      </span>
                      {version.selectedPartIds.length ? (
                        <span id={'practice-parts-' + version.id}>
                          반주 파트 ·{' '}
                          {version.selectedPartIds
                            .map((id) => {
                              const names = version.selectedPartNames;
                              const name = names && Object.hasOwn(names, id) && names[id];
                              return name && name !== id ? `${name} (${id})` : id;
                            })
                            .join(', ')}
                        </span>
                      ) : null}
                      {version.tags?.length ? (
                        <div className="group-version-tags" id={'practice-tags-' + version.id}>
                          {version.tags.map((item) => (
                            <Button
                              key={item}
                              variant="ghost"
                              aria-label={item + ' 태그로 찾기'}
                              onClick={() => submitFilters(item)}
                            >
                              #{item}
                            </Button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    <Link
                      className={buttonClass}
                      aria-label={
                        copyLabels.has(version.id)
                          ? `${version.name} 연습 버전 열기 · ${version.projectName} · ${version.repertoireTitle} · ${sharedPracticeDescription(version)} · 이 페이지의 ${copyLabels.get(version.id)}`
                          : version.name + ' 연습 버전 열기'
                      }
                      aria-describedby={
                        copyLabels.has(version.id)
                          ? [
                              'practice-score-' + version.id,
                              ...(version.selectedPartIds.length
                                ? ['practice-parts-' + version.id]
                                : []),
                              ...(version.tags?.length ? ['practice-tags-' + version.id] : []),
                            ].join(' ')
                          : 'practice-info-' + version.id
                      }
                      state={{ groupPracticeFrom: { groupId, query } }}
                      to={
                        '/repertoire/' +
                        encodeURIComponent(version.repertoireId) +
                        '/scores/' +
                        encodeURIComponent(version.scoreId) +
                        '?sharedPractice=' +
                        encodeURIComponent(version.id)
                      }
                    >
                      열기
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
            {cursor || nextCursor ? (
              <nav className="cluster" aria-label="연습 버전 결과 페이지">
                {cursor ? (
                  <Button
                    onClick={() => {
                      if (hasPrevious) {
                        void navigate(-1);
                        return;
                      }
                      const first = new URLSearchParams(params);
                      first.delete('cursor');
                      setParams(first);
                    }}
                  >
                    {hasPrevious ? '이전 결과' : '첫 결과로'}
                  </Button>
                ) : null}
                {nextCursor ? (
                  <Button
                    onClick={() => {
                      const next = new URLSearchParams(params);
                      next.set('cursor', nextCursor);
                      setParams(next, { state: { groupPracticePage: true } });
                    }}
                  >
                    다음 결과
                  </Button>
                ) : null}
              </nav>
            ) : null}
          </PracticeTagTabs>
        </Card>
      )}
    </div>
  );
}
