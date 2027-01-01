import { Button, Card, EmptyState, Field } from '@feelmyrythm/ui';
import { ListMusic } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { OfflineLibrary } from '../components/OfflineLibrary';
import { PageHeader } from '../components/PageHeader';
import { useAuth } from '../lib/auth';
import { isNetworkFailure } from '../lib/requestTransport';
import { useWorkspace } from '../lib/useWorkspace';
import { recentJournalIds } from '../lib/recentJournals';

interface JournalChoice {
  id: string;
  title: string;
  location: string;
  openTasks: number;
}

function JournalLinks({ songs }: { songs: JournalChoice[] }) {
  return (
    <ul className="practice-choices">
      {songs.map((song) => (
        <li key={song.id}>
          <Link to={'/practice/' + encodeURIComponent(song.id)}>
            <strong>{song.title}</strong>
            <span className="subtle">
              {song.location} · 남은 할 일 {song.openTasks}개
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function PracticeHomePage() {
  const { user, client } = useAuth();
  const workspace = useWorkspace(client, user?.id);
  const offlineAccount = isNetworkFailure(workspace.error) ? user?.id : undefined;
  const reload = workspace.reload;
  useEffect(() => {
    if (!offlineAccount) return;
    window.addEventListener('online', reload);
    return () => window.removeEventListener('online', reload);
  }, [offlineAccount, reload]);
  const [query, setQuery] = useState('');
  const [recentIds] = useState(() => recentJournalIds(user?.id));
  const songs =
    workspace.data?.groups.flatMap((group) =>
      group.projects.flatMap((project) =>
        project.repertoire.map((song) => ({
          id: song.id,
          title: song.title,
          location: group.name + ' / ' + project.name,
          openTasks: song.openTodoCount,
        })),
      ),
    ) ?? [];
  const recent = recentIds.flatMap((id) => songs.find((song) => song.id === id) ?? []);
  const search = query.trim().normalize().toLowerCase();
  const matches = songs.filter((song) =>
    (song.title + ' ' + song.location).normalize().toLowerCase().includes(search),
  );
  const missing = Boolean(workspace.data?.failures.length);
  return (
    <div className="page page--narrow">
      <PageHeader
        title="연습 일지"
        description="곡을 선택해 팀 일지와 할 일을 확인하세요. 개인 일지는 이 기기에 남으며, 곡을 열어 메모 한 건씩 복사할 수 있습니다."
        actions={
          <Link
            className="fmr-button fmr-button--secondary fmr-button--default"
            to="/practice/local"
          >
            이 기기의 개인 일지
          </Link>
        }
      />
      <div role="status" className={workspace.loading ? 'loading-panel' : 'sr-only'}>
        {workspace.loading ? '참여 중인 프로젝트에서 곡을 찾는 중…' : null}
      </div>
      {workspace.error || missing ? (
        <Card role="alert">
          <p>
            {workspace.error
              ? '참여 중인 그룹을 불러오지 못했습니다.'
              : '일부 프로젝트 정보를 불러오지 못했습니다.'}
          </p>
          <Button onClick={reload}>다시 시도</Button>
        </Card>
      ) : null}
      {offlineAccount ? (
        <Card>
          <OfflineLibrary key={offlineAccount} userId={offlineAccount} />
        </Card>
      ) : null}
      <div className="stack" aria-busy={workspace.loading}>
        {!search && recent.length > 0 ? (
          <Card aria-label="최근 연습 일지">
            <h2>최근 연습 일지</h2>
            <JournalLinks songs={recent} />
          </Card>
        ) : null}
        {songs.length > 0 ? (
          <Card className="stack">
            <h2>곡 선택</h2>
            <Field
              label="곡명·그룹·프로젝트 검색"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {matches.length > 0 ? (
              <JournalLinks songs={matches} />
            ) : !workspace.loading ? (
              <p role="status">불러온 곡 중 검색 결과가 없습니다.</p>
            ) : null}
          </Card>
        ) : workspace.data && !missing && !workspace.loading ? (
          <EmptyState
            icon={<ListMusic aria-hidden />}
            title="아직 연습할 곡이 없습니다"
            description="프로젝트에 첫 곡을 추가하거나 소유자·리더에게 곡 추가를 요청하세요."
          />
        ) : null}
      </div>
      <Link to="/dashboard" className="text-link">
        프로젝트 관리
      </Link>
    </div>
  );
}
