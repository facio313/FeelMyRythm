import { OfflineLibrary } from '../components/OfflineLibrary';
import { isNetworkFailure } from '../lib/requestTransport';
import { Button, Card, EmptyState, Field, Modal, StatusBadge, useToast } from '@feelmyrythm/ui';
import {
  BookOpen,
  FolderPlus,
  LogIn,
  Music2,
  Pencil,
  Plus,
  Settings2,
  SlidersHorizontal,
  Trash2,
  UserPlus,
  UserRoundCog,
  UsersRound,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { localDb } from '../lib/localDb';
import { useAsync } from '../lib/useAsync';
import { useWorkspace } from '../lib/useWorkspace';
import {
  type GroupMemberSummary,
  type GroupSummary,
  type ProjectSummary,
  type RepertoireSummary,
} from '../lib/workspace';

type ManageTarget =
  | { kind: 'group-edit'; group: GroupSummary }
  | { kind: 'project-create'; groupId: string }
  | { kind: 'project-edit'; project: ProjectSummary }
  | { kind: 'repertoire-create'; projectId: string }
  | { kind: 'repertoire-edit'; repertoire: RepertoireSummary }
  | { kind: 'member-add'; groupId: string; groupName: string };

function editorPath(target: ManageTarget) {
  switch (target.kind) {
    case 'group-edit':
      return '/groups/' + target.group.id;
    case 'project-create':
      return '/groups/' + target.groupId + '/projects';
    case 'project-edit':
      return '/projects/' + target.project.id;
    case 'repertoire-create':
      return '/projects/' + target.projectId + '/repertoire';
    case 'repertoire-edit':
      return '/repertoire/' + target.repertoire.id;
    case 'member-add':
      return '/groups/' + target.groupId + '/members';
  }
}

function projectLabels(projects: ProjectSummary[]) {
  const totals = new Map<string, number>();
  const seen = new Map<string, number>();
  for (const { name } of projects) totals.set(name, (totals.get(name) ?? 0) + 1);
  return projects.map((project) => {
    const { name } = project;
    const index = (seen.get(name) ?? 0) + 1;
    seen.set(name, index);
    const total = totals.get(name) ?? 1;
    return { project, label: total > 1 ? name + ' (' + index + '/' + total + ')' : name };
  });
}

function workspaceSaveFailure(error: unknown, creating: boolean) {
  if (error instanceof ApiError) {
    if (error.status === 401) return '로그인 상태를 확인한 뒤 다시 시도하세요.';
    if (error.status === 403) return '저장 권한이 없습니다. 그룹 소유자에게 권한을 확인하세요.';
    if (error.status === 404) return '대상을 찾을 수 없습니다. 목록을 다시 열어 확인하세요.';
    if (error.status === 409) return '목록이 변경됐습니다. 최신 내용을 확인한 뒤 다시 시도하세요.';
    if (error.status === 422) return '입력한 항목과 글자 수를 확인한 뒤 다시 시도하세요.';
    if (error.status === 429) return '요청이 많습니다. 잠시 후 다시 시도하세요.';
  }
  const retry = creating
    ? '목록에 이미 추가됐는지 확인한 뒤 없을 때만 다시 시도하세요.'
    : '입력한 내용을 확인한 뒤 다시 저장하세요.';
  if (isNetworkFailure(error)) return '연결이 끊겨 저장 결과를 확인할 수 없습니다. ' + retry;
  if (error instanceof ApiError) return '서버에서 저장을 확인하지 못했습니다. ' + retry;
  return '연결을 확인하세요. ' + retry;
}

function memberFailure(error: unknown) {
  if (!(error instanceof ApiError)) return '연결을 확인하고 다시 시도하세요.';
  if (error.status === 401 || error.status === 403)
    return '로그인과 그룹 소유자 권한을 다시 확인하세요.';
  if (error.status === 404 && error.payload.detail === 'registered user not found')
    return '가입한 계정을 찾지 못했습니다. 이메일 주소를 확인하세요.';
  if (error.status === 409) {
    if (error.payload.detail === 'user must verify their email before joining a group')
      return '상대방이 이메일 인증을 마친 뒤 다시 추가하세요.';
    if (error.payload.detail === 'user is already a member')
      return '이미 참여 중인 멤버입니다. 멤버 관리에서 역할을 확인하세요.';
  }
  if (error.status === 422) return '이메일 주소와 역할을 확인하세요.';
  return '그룹과 계정 상태를 확인한 뒤 다시 시도하세요.';
}

function editsRemovedItem(target: ManageTarget, path: string) {
  switch (target.kind) {
    case 'group-edit':
      return path === '/groups/' + target.group.id;
    case 'project-create':
    case 'member-add':
      return path === '/groups/' + target.groupId;
    case 'project-edit':
      return (
        path === '/projects/' + target.project.id || path === '/groups/' + target.project.groupId
      );
    case 'repertoire-create':
      return path === '/projects/' + target.projectId;
    case 'repertoire-edit':
      return (
        path === '/repertoire/' + target.repertoire.id ||
        path === '/projects/' + target.repertoire.projectId
      );
  }
}

function lengthIssue(name: string, text: string, limit: number) {
  return Array.from(text.trim()).length > limit
    ? `${name}은 ${limit}자 이내로 입력해 주세요.`
    : undefined;
}

export function DashboardPage() {
  const { user } = useAuth();
  return <Dashboard key={user?.id} />;
}

function Dashboard() {
  const { user, client } = useAuth();
  const navigate = useNavigate();
  const { notify } = useToast();
  const [createOpen, setCreateOpen] = useState(false);
  const createGroupInFlight = useRef(false);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [createError, setCreateError] = useState<string>();
  const [manageTarget, setManageTarget] = useState<ManageTarget>();
  const currentEditor = useRef<ManageTarget | undefined>(undefined);
  const [manageError, setManageError] = useState<string>();
  useEffect(() => {
    currentEditor.current = manageTarget;
  }, [manageTarget]);
  const editorsInFlight = useRef(new Set<string>());
  const [pendingEditors, setPendingEditors] = useState<ReadonlySet<string>>(() => new Set());
  const activePath = manageTarget && editorPath(manageTarget);
  const submittingManage = Boolean(activePath && pendingEditors.has(activePath));
  const [manageName, setManageName] = useState('');
  const [manageDescription, setManageDescription] = useState('');
  const [manageComposer, setManageComposer] = useState('');
  const [memberRole, setMemberRole] = useState<'leader' | 'member'>('member');
  const [memberGroupId, setMemberGroupId] = useState<string>();
  const memberMutationsInFlight = useRef(new Set<string>());
  const [pendingMemberMutations, setPendingMemberMutations] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const groups = useWorkspace(client, user?.id);
  const retryWorkspace = groups.reload;
  useEffect(() => {
    if (!user || !isNetworkFailure(groups.error)) return;
    window.addEventListener('online', retryWorkspace);
    return () => window.removeEventListener('online', retryWorkspace);
  }, [user, groups.error, retryWorkspace]);
  const localMaps = useAsync(async () => (user ? [] : localDb.listTempoMaps()), [user?.id]);
  const [connected, setConnected] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const online = () => setConnected(true);
    const offline = () => setConnected(false);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
    };
  }, []);
  const groupIssue = lengthIssue('그룹 이름', groupName, 160);
  const manageLimit =
    manageTarget?.kind === 'group-edit'
      ? 160
      : manageTarget?.kind === 'member-add'
        ? 254
        : manageTarget?.kind.startsWith('project-')
          ? 180
          : 255;
  const manageIssue = lengthIssue(
    manageTarget?.kind === 'member-add' ? '이메일' : '이름',
    manageName,
    manageLimit,
  );
  const composerIssue = lengthIssue('작곡가 이름', manageComposer, 180);
  const activeGroup = groups.data?.groups.find((group) => group.id === memberGroupId);
  const deletingTarget = Boolean(activePath && pendingMemberMutations.has(activePath));

  async function createGroup(event: FormEvent) {
    event.preventDefault();
    if (createGroupInFlight.current || groupIssue || !groupName.trim()) return;
    createGroupInFlight.current = true;
    setCreateError(undefined);
    setCreatingGroup(true);
    try {
      await client.post<GroupSummary>('/groups', { name: groupName });
      notify({ title: '그룹을 만들었습니다.', tone: 'success' });
      setCreateOpen(false);
      setGroupName('');
      groups.reload();
    } catch (error) {
      setCreateError(workspaceSaveFailure(error, true));
      if (isNetworkFailure(error) || (error instanceof ApiError && error.status >= 500)) {
        groups.reload();
      }
    } finally {
      createGroupInFlight.current = false;
      setCreatingGroup(false);
    }
  }

  function openManage(target: ManageTarget) {
    setManageError(undefined);
    setManageTarget(target);
    setManageName(
      target.kind === 'group-edit'
        ? target.group.name
        : target.kind === 'project-edit'
          ? target.project.name
          : target.kind === 'repertoire-edit'
            ? target.repertoire.title
            : '',
    );
    setManageDescription(
      target.kind === 'group-edit'
        ? target.group.description
        : target.kind === 'project-edit'
          ? target.project.description
          : target.kind === 'repertoire-edit'
            ? target.repertoire.notes
            : '',
    );
    setManageComposer(target.kind === 'repertoire-edit' ? target.repertoire.composer : '');
    setMemberRole('member');
  }

  async function submitManage(event: FormEvent) {
    event.preventDefault();
    if (
      !manageTarget ||
      !activePath ||
      editorsInFlight.current.has(activePath) ||
      !manageName.trim() ||
      manageIssue ||
      composerIssue ||
      deletingTarget
    )
      return;
    if (manageTarget.kind === 'member-add') {
      const role = memberRole === 'leader' ? '리더' : '멤버';
      const extra =
        memberRole === 'leader'
          ? ' 리더는 프로젝트와 악보를 편집·삭제하고 합주 재생을 제어할 수 있습니다.'
          : '';
      if (
        !window.confirm(
          `${manageName.trim()} 계정을 ‘${manageTarget.groupName}’ 그룹에 ${role}로 즉시 추가할까요?\n별도 수락 없이 그룹의 모든 프로젝트와 공유 악보·일지·연습 버전에 접근할 수 있습니다.${extra}`,
        )
      )
        return;
    }
    editorsInFlight.current.add(activePath);
    setPendingEditors(new Set(editorsInFlight.current));
    setManageError(undefined);
    try {
      switch (manageTarget.kind) {
        case 'group-edit':
          await client.patch(activePath, {
            name: manageName,
            description: manageDescription,
          });
          break;
        case 'project-create':
          await client.post(activePath, {
            name: manageName,
            description: manageDescription,
          });
          break;
        case 'project-edit':
          await client.patch(activePath, {
            name: manageName,
            description: manageDescription,
          });
          break;
        case 'repertoire-create':
          await client.post(activePath, {
            title: manageName,
            composer: manageComposer,
            notes: manageDescription,
          });
          break;
        case 'repertoire-edit':
          await client.patch(activePath, {
            title: manageName,
            composer: manageComposer,
            notes: manageDescription,
          });
          break;
        case 'member-add':
          await client.post(activePath, {
            email: manageName.trim(),
            role: memberRole,
          });
          break;
      }
      notify({
        title:
          manageTarget.kind === 'member-add'
            ? '멤버를 즉시 추가했습니다.'
            : '작업 공간을 업데이트했습니다.',
        tone: 'success',
      });
      setManageTarget((current) => (current === manageTarget ? undefined : current));
      groups.reload();
    } catch (error) {
      const lostAccess =
        error instanceof ApiError && (error.status === 401 || error.status === 403);
      if (lostAccess) {
        setManageTarget((current) => (current === manageTarget ? undefined : current));
        groups.reload();
      }
      const description =
        manageTarget.kind === 'member-add'
          ? memberFailure(error)
          : workspaceSaveFailure(error, manageTarget.kind.endsWith('-create'));
      if (!lostAccess && currentEditor.current === manageTarget) {
        setManageError(description);
      } else {
        notify({ title: '변경 내용을 저장하지 못했습니다.', description, tone: 'danger' });
      }
    } finally {
      editorsInFlight.current.delete(activePath);
      setPendingEditors(new Set(editorsInFlight.current));
    }
  }

  async function remove(path: string, label: string) {
    if (memberMutationsInFlight.current.has(path) || editorsInFlight.current.has(path)) return;
    const scope = path.startsWith('/groups/')
      ? '그룹과 모든 프로젝트·곡'
      : path.startsWith('/projects/')
        ? '프로젝트와 모든 곡'
        : '해당 곡';
    if (
      !window.confirm(
        `‘${label}’을 삭제할까요?\n${scope}에 속한 악보, 템포맵, 연습 일지와 할 일, 필기, 공유 반주 및 그룹 연습 버전이 모든 단원에게서 사라집니다. 되돌릴 수 없습니다.`,
      )
    )
      return;
    if (!beginMemberMutation(path)) return;
    try {
      let missing = false;
      try {
        await client.delete(path);
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error;
        missing = true;
      }
      // A user can close the original dialog and select something else before the
      // request finishes. Only clear the removed item or an editor inside it.
      setManageTarget((current) =>
        current && editsRemovedItem(current, path) ? undefined : current,
      );
      setMemberGroupId((current) =>
        current && path === '/groups/' + current ? undefined : current,
      );
      notify(
        missing
          ? { title: `‘${label}’ 항목을 찾을 수 없습니다. 목록을 다시 확인합니다.`, tone: 'info' }
          : { title: `${label}을(를) 삭제했습니다.` },
      );
      groups.reload();
    } catch (error) {
      notify({
        title: `${label}을(를) 삭제하지 못했습니다.`,
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
      groups.reload();
    } finally {
      finishMemberMutation(path);
    }
  }

  function memberMutationKey(groupId: string, userId: string) {
    return `${groupId}:${userId}`;
  }

  function beginMemberMutation(key: string) {
    if (memberMutationsInFlight.current.has(key)) return false;
    memberMutationsInFlight.current.add(key);
    setPendingMemberMutations((current) => new Set(current).add(key));
    return true;
  }

  function finishMemberMutation(key: string) {
    memberMutationsInFlight.current.delete(key);
    setPendingMemberMutations((current) => {
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  }

  function handleMemberPermissionFailure(error: unknown) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      setMemberGroupId(undefined);
    }
  }

  async function changeMemberRole(groupId: string, userId: string, role: 'leader' | 'member') {
    const key = memberMutationKey(groupId, userId);
    if (!beginMemberMutation(key)) return;
    try {
      await client.patch(`/groups/${groupId}/members/${userId}`, { role });
      notify({ title: '멤버 역할을 변경했습니다.', tone: 'success' });
    } catch (error) {
      handleMemberPermissionFailure(error);
      notify({
        title: '멤버 역할을 변경하지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    } finally {
      groups.reload();
      finishMemberMutation(key);
    }
  }

  async function removeMember(groupId: string, userId: string, displayName: string) {
    const key = memberMutationKey(groupId, userId);
    if (memberMutationsInFlight.current.has(key)) return;
    if (
      !window.confirm(
        `${displayName}님을 그룹에서 내보낼까요? 이 그룹에서 아직 끝내지 않은 할 일은 담당자가 해제됩니다.`,
      )
    )
      return;
    if (!beginMemberMutation(key)) return;
    try {
      await client.delete(`/groups/${groupId}/members/${userId}`);
      notify({ title: `${displayName}님을 그룹에서 내보냈습니다.` });
    } catch (error) {
      handleMemberPermissionFailure(error);
      notify({
        title: '멤버를 내보내지 못했습니다.',
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    } finally {
      groups.reload();
      finishMemberMutation(key);
    }
  }

  async function changeMembership(group: GroupSummary, successor?: GroupMemberSummary) {
    const key = 'membership:' + group.id;
    if (memberMutationsInFlight.current.has(key)) return;
    const prompt = successor
      ? `‘${group.name}’ 그룹의 소유권을 ${successor.displayName}님(${successor.email})에게 넘길까요?\n상대방은 그룹 삭제 및 멤버 관리 권한을 받습니다. 나는 리더로 남고 직접 소유권을 되돌릴 수 없습니다.`
      : `‘${group.name}’ 그룹을 나갈까요?\n모든 프로젝트에 대한 접근과 미완료 할 일 배정이 해제됩니다. 공유 자료는 그룹에 남습니다. 다시 참여하려면 소유자가 추가해야 합니다.`;
    if (!window.confirm(prompt) || !beginMemberMutation(key)) return;
    try {
      if (successor)
        await client.post('/groups/' + group.id + '/ownership', { newOwnerId: successor.userId });
      else await client.delete('/groups/' + group.id + '/membership');
      notify({
        title: successor ? '소유권을 이전했습니다. 나는 리더로 남습니다.' : '그룹을 나갔습니다.',
        tone: 'success',
      });
    } catch {
      notify({ title: '변경 결과를 확인할 수 없어 그룹 정보를 다시 불러옵니다.', tone: 'danger' });
    } finally {
      setMemberGroupId((current) => (current === group.id ? undefined : current));
      groups.reload();
      finishMemberMutation(key);
    }
  }

  const manageTitle =
    manageTarget?.kind === 'group-edit'
      ? '그룹 설정'
      : manageTarget?.kind === 'project-create'
        ? '새 프로젝트'
        : manageTarget?.kind === 'project-edit'
          ? '프로젝트 설정'
          : manageTarget?.kind === 'repertoire-create'
            ? '새 레퍼토리'
            : manageTarget?.kind === 'repertoire-edit'
              ? '레퍼토리 설정'
              : '멤버 즉시 추가';

  return (
    <div className="page">
      <PageHeader
        eyebrow="Ensemble workspace"
        title={user ? `${user.displayName}님의 프로젝트` : '프로젝트'}
        description="레퍼토리, 악보, 템포맵과 남은 연습 과제를 한곳에서 확인하세요."
        actions={
          user ? (
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              <FolderPlus size={18} aria-hidden /> 새 그룹
            </Button>
          ) : (
            <Button
              variant="primary"
              onClick={() => {
                void navigate('/login');
              }}
            >
              <LogIn size={18} aria-hidden /> 로그인
            </Button>
          )
        }
      />

      {!user ? (
        <Card className="dashboard-callout">
          <div>
            <StatusBadge tone="info">
              {connected ? '로그인하지 않음' : '로그인하지 않음 · 네트워크 연결 끊김'}
            </StatusBadge>
            <h2>
              {localMaps.loading && localMaps.data === null
                ? '이 기기의 연습 데이터를 확인하고 있습니다.'
                : localMaps.error
                  ? '이 기기의 연습 데이터를 불러오지 못했습니다.'
                  : '이 기기에서 확인한 개인 템포맵입니다.'}
            </h2>
            <p className="subtle">
              로그인하면 그룹 공유, 여러 기기 동기 재생, 프로젝트 일지를 사용할 수 있습니다. 개인
              템포맵은 편집기에서 ‘내보내기’를 눌러 JSON 파일로 백업하세요.
            </p>
            {localMaps.error ? (
              <div className="dashboard-local-error" role="alert">
                <span>{localMaps.error.message}</span>
                <Button size="compact" onClick={localMaps.reload}>
                  다시 시도
                </Button>
              </div>
            ) : null}
          </div>
          <div className="dashboard-local-stat" role="status" aria-live="polite">
            {localMaps.loading && localMaps.data === null ? (
              <>
                <strong className="fmr-tabular" aria-hidden="true">
                  —
                </strong>
                <span>저장된 템포맵 확인 중…</span>
              </>
            ) : localMaps.error ? (
              <>
                <strong className="fmr-tabular" aria-hidden="true">
                  —
                </strong>
                <span>개수를 확인할 수 없음</span>
              </>
            ) : (
              <>
                <strong className="fmr-tabular">{localMaps.data?.length}</strong>
                <span>저장된 템포맵</span>
              </>
            )}
          </div>
        </Card>
      ) : null}

      <div
        className={groups.loading ? 'loading-panel' : 'sr-only'}
        role="status"
        aria-live="polite"
      >
        {groups.loading ? '프로젝트를 불러오는 중…' : null}
      </div>
      {groups.error ? (
        <Card className="error-panel" role="alert">
          <h2>프로젝트를 불러오지 못했습니다.</h2>
          <p>{groups.error.message}</p>
          <Button onClick={groups.reload}>다시 시도</Button>
        </Card>
      ) : null}
      {user && isNetworkFailure(groups.error) ? (
        <Card>
          <OfflineLibrary key={user.id} userId={user.id} />
        </Card>
      ) : null}
      {groups.data && groups.data.failures.length > 0 ? (
        <Card className="error-panel" role="alert">
          <h2>일부 프로젝트 정보를 불러오지 못했습니다.</h2>
          <p>
            불러온 항목은 계속 사용할 수 있습니다. 누락된 {groups.data.failures.length}개 영역을
            다시 확인해 주세요.
          </p>
          <Button onClick={groups.reload}>누락된 정보 다시 시도</Button>
        </Card>
      ) : null}
      {user && !groups.loading && groups.data?.groups.length === 0 ? (
        <Card>
          <EmptyState
            icon={<UsersRound size={36} aria-hidden />}
            title="첫 그룹을 만드세요"
            description="앙상블 멤버와 곡, 악보, 템포맵을 공유할 공간입니다."
            action={
              <Button variant="primary" onClick={() => setCreateOpen(true)}>
                그룹 만들기
              </Button>
            }
          />
        </Card>
      ) : null}

      <div className="dashboard-groups" aria-busy={groups.loading}>
        {groups.data?.groups.map((group) => (
          <section key={group.id} className="group-section">
            <header className="group-section__header">
              <div>
                <div className="cluster">
                  <h2>{group.name}</h2>
                  <StatusBadge>{group.myRole}</StatusBadge>
                </div>
                <span className="subtle">
                  {group.membersLoadError ? '멤버 정보를 불러오지 못함' : `${group.memberCount}명`}
                </span>
              </div>
              <div className="cluster">
                <Link
                  className="fmr-button fmr-button--secondary fmr-button--default"
                  to={`/dashboard/groups/${encodeURIComponent(group.id)}/practice-versions`}
                  aria-label={group.name + ' 연습 버전 찾기'}
                >
                  <BookOpen size={17} aria-hidden /> 연습 버전 찾기
                </Link>
                {group.myRole === 'owner' ? (
                  <>
                    <Button
                      variant="ghost"
                      onClick={() =>
                        openManage({ kind: 'member-add', groupId: group.id, groupName: group.name })
                      }
                    >
                      <UserPlus size={17} /> 멤버 즉시 추가
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => setMemberGroupId(group.id)}
                      disabled={Boolean(group.membersLoadError)}
                    >
                      <UserRoundCog size={17} /> 멤버 관리
                    </Button>
                  </>
                ) : null}
                {group.myRole !== 'member' ? (
                  <Button
                    variant="ghost"
                    onClick={() => openManage({ kind: 'project-create', groupId: group.id })}
                    disabled={Boolean(group.projectsLoadError)}
                  >
                    <Plus size={17} /> 프로젝트
                  </Button>
                ) : null}
                {group.myRole === 'owner' ? (
                  <Button variant="ghost" onClick={() => openManage({ kind: 'group-edit', group })}>
                    <Settings2 size={17} /> 그룹 설정
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    disabled={pendingMemberMutations.has('membership:' + group.id)}
                    onClick={() => void changeMembership(group)}
                  >
                    그룹 나가기
                  </Button>
                )}
              </div>
            </header>
            <div className="project-grid">
              {!group.projectsLoadError && group.projects.length === 0 ? (
                <Card className="project-card">
                  {group.myRole === 'member' ? (
                    <p>아직 프로젝트가 없습니다. 리더가 프로젝트를 만들면 여기에 표시됩니다.</p>
                  ) : (
                    <Button
                      onClick={() => openManage({ kind: 'project-create', groupId: group.id })}
                    >
                      첫 프로젝트 만들기
                    </Button>
                  )}
                </Card>
              ) : null}
              {group.projectsLoadError ? (
                <Card className="project-card" role="status">
                  <strong>{group.name}의 프로젝트 목록을 불러오지 못했습니다.</strong>
                  <span className="subtle">위의 다시 시도로 누락된 목록을 확인하세요.</span>
                </Card>
              ) : null}
              {projectLabels(group.projects).map(({ project, label }) => (
                <Card key={project.id} className="project-card">
                  <div className="project-card__heading">
                    <div>
                      <span className="eyebrow">Project</span>
                      <h3>{label}</h3>
                    </div>
                    {group.myRole !== 'member' ? (
                      <div className="cluster">
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`${label} 레퍼토리 추가`}
                          disabled={Boolean(project.repertoireLoadError)}
                          onClick={() =>
                            openManage({ kind: 'repertoire-create', projectId: project.id })
                          }
                        >
                          <Plus size={17} />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`${label} 설정`}
                          onClick={() => openManage({ kind: 'project-edit', project })}
                        >
                          <Pencil size={17} />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`${label} 삭제`}
                          disabled={
                            pendingMemberMutations.has('/projects/' + project.id) ||
                            pendingEditors.has('/projects/' + project.id)
                          }
                          onClick={() =>
                            void remove(`/projects/${project.id}`, group.name + ' › ' + label)
                          }
                        >
                          <Trash2 size={17} />
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  <div className="repertoire-list">
                    {project.repertoireLoadError ? (
                      <div className="session-entry__error" role="status">
                        <span>{label}의 레퍼토리를 불러오지 못했습니다.</span>
                      </div>
                    ) : null}
                    {!project.repertoireLoadError && project.repertoire.length === 0 ? (
                      group.myRole === 'member' ? (
                        <p className="subtle">
                          아직 곡이 없습니다. 리더가 첫 곡을 추가하면 악보와 연습 일지를 열 수
                          있습니다.
                        </p>
                      ) : (
                        <button
                          className="repertoire-empty-action"
                          type="button"
                          onClick={() =>
                            openManage({ kind: 'repertoire-create', projectId: project.id })
                          }
                        >
                          <BookOpen size={20} /> 첫 레퍼토리 추가
                        </button>
                      )
                    ) : null}
                    {project.repertoire.map((item) => (
                      <div key={item.id} className="repertoire-row">
                        <Music2 size={18} aria-hidden />
                        <Link className="repertoire-row__main" to={`/practice/${item.id}`}>
                          <strong>{item.title}</strong>
                          <small>
                            {item.composer.trim() || '작곡가 미입력'} · 악보 {item.scoreCount} · 할
                            일 {item.openTodoCount}
                          </small>
                        </Link>
                        {item.currentTempoMapRevision ? (
                          <StatusBadge tone="success">
                            rev.{item.currentTempoMapRevision}
                          </StatusBadge>
                        ) : (
                          <StatusBadge tone="warning">템포맵 없음</StatusBadge>
                        )}
                        <div className="repertoire-row__actions">
                          <Link
                            className="dashboard-icon-link"
                            to={`/editor/${item.id}`}
                            aria-label={`${item.title} 템포맵`}
                          >
                            <SlidersHorizontal size={16} />
                          </Link>
                          <Link
                            className="dashboard-icon-link"
                            to={`/repertoire/${item.id}/scores`}
                            aria-label={`${item.title} 악보`}
                          >
                            <BookOpen size={16} />
                          </Link>
                          {group.myRole !== 'member' ? (
                            <>
                              <Button
                                size="icon"
                                variant="ghost"
                                aria-label={`${item.title} 설정`}
                                onClick={() =>
                                  openManage({ kind: 'repertoire-edit', repertoire: item })
                                }
                              >
                                <Pencil size={15} />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                aria-label={`${item.title} 삭제`}
                                disabled={
                                  pendingMemberMutations.has('/repertoire/' + item.id) ||
                                  pendingEditors.has('/repertoire/' + item.id)
                                }
                                onClick={() =>
                                  void remove(
                                    `/repertoire/${item.id}`,
                                    group.name + ' › ' + label + ' › ' + item.title,
                                  )
                                }
                              >
                                <Trash2 size={15} />
                              </Button>
                            </>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                </Card>
              ))}
            </div>
          </section>
        ))}
      </div>

      <Modal
        open={createOpen}
        dismissible={!creatingGroup}
        onOpenChange={(open) => {
          if (!createGroupInFlight.current) {
            setCreateOpen(open);
            if (!open) setCreateError(undefined);
          }
        }}
        title="새 그룹"
        description="공유할 앙상블이나 연습팀 이름을 입력하세요."
      >
        <form className="stack" onSubmit={(event) => void createGroup(event)}>
          <Field
            label="그룹 이름"
            hint="160자 이내"
            {...(groupIssue ? { error: groupIssue } : {})}
            {...(createError ? { 'aria-describedby': 'group-create-error' } : {})}
            disabled={creatingGroup}
            value={groupName}
            onChange={(event) => {
              setCreateError(undefined);
              setGroupName(event.target.value);
            }}
            required
          />
          {createError ? (
            <p id="group-create-error" role="alert" className="fmr-field__error">
              {createError}
            </p>
          ) : null}
          <Button
            variant="primary"
            type="submit"
            disabled={creatingGroup || Boolean(groupIssue) || !groupName.trim()}
          >
            {creatingGroup ? '만드는 중…' : '만들기'}
          </Button>
        </form>
      </Modal>

      <Modal
        open={manageTarget !== undefined}
        onOpenChange={(open) => {
          if (!open) setManageTarget(undefined);
        }}
        title={manageTitle}
        description={
          manageTarget?.kind === 'member-add'
            ? `‘${manageTarget.groupName}’의 모든 프로젝트를 별도 수락 없이 즉시 공유합니다. 다음 단계에서 이메일과 역할을 확인하세요.`
            : '변경 내용은 그룹 멤버와 즉시 공유됩니다.'
        }
      >
        <form
          className="stack"
          onChange={() => setManageError(undefined)}
          onSubmit={(event) => void submitManage(event)}
        >
          <Field
            label={manageTarget?.kind === 'member-add' ? '멤버 이메일' : '이름'}
            type={manageTarget?.kind === 'member-add' ? 'email' : 'text'}
            hint={manageLimit + '자 이내'}
            {...(manageIssue ? { error: manageIssue } : {})}
            {...(manageError ? { 'aria-describedby': 'group-manage-error' } : {})}
            disabled={submittingManage || deletingTarget}
            value={manageName}
            onChange={(event) => setManageName(event.target.value)}
            required
          />
          {manageTarget?.kind === 'repertoire-create' ||
          manageTarget?.kind === 'repertoire-edit' ? (
            <Field
              label="작곡가"
              hint="180자 이내"
              {...(composerIssue ? { error: composerIssue } : {})}
              disabled={submittingManage || deletingTarget}
              {...(manageError ? { 'aria-describedby': 'group-manage-error' } : {})}
              value={manageComposer}
              onChange={(event) => setManageComposer(event.target.value)}
            />
          ) : null}
          {manageTarget?.kind !== 'member-add' ? (
            <label>
              <span className="fmr-field__label">설명 / 메모</span>
              <textarea
                className="fmr-input"
                aria-describedby={manageError ? 'group-manage-error' : undefined}
                value={manageDescription}
                disabled={submittingManage || deletingTarget}
                onChange={(event) => setManageDescription(event.target.value)}
              />
            </label>
          ) : (
            <label>
              <span className="fmr-field__label">역할</span>
              <select
                className="fmr-input"
                aria-describedby={manageError ? 'group-manage-error' : undefined}
                value={memberRole}
                disabled={submittingManage || deletingTarget}
                onChange={(event) => setMemberRole(event.target.value as 'leader' | 'member')}
              >
                <option value="member">멤버</option>
                <option value="leader">리더</option>
              </select>
            </label>
          )}
          {manageError ? (
            <p id="group-manage-error" role="alert" className="fmr-field__error">
              {manageError}
            </p>
          ) : null}
          {submittingManage ? (
            <p role="status">저장 요청을 처리하고 있습니다. 창을 닫아도 요청은 계속됩니다.</p>
          ) : null}
          <Button
            variant="primary"
            type="submit"
            disabled={
              submittingManage ||
              deletingTarget ||
              !manageName.trim() ||
              Boolean(manageIssue || composerIssue)
            }
          >
            {submittingManage
              ? '저장 중…'
              : manageTarget?.kind === 'member-add'
                ? '이메일과 역할 확인'
                : '저장'}
          </Button>
          {manageTarget?.kind === 'group-edit' ? (
            <Button
              variant="danger"
              type="button"
              disabled={submittingManage || deletingTarget}
              onClick={() => {
                const group = manageTarget.group;
                void remove(`/groups/${group.id}`, group.name);
              }}
            >
              <Trash2 size={17} /> 그룹 삭제
            </Button>
          ) : null}
        </form>
      </Modal>

      <Modal
        open={memberGroupId !== undefined}
        onOpenChange={(open) => {
          if (!open) setMemberGroupId(undefined);
        }}
        title="멤버 관리"
        description="리더는 프로젝트와 레퍼토리를 편집하고 동기 재생을 제어할 수 있습니다."
      >
        <div className="member-manager">
          {activeGroup?.myRole === 'owner' &&
            activeGroup.members.map((member) => {
              const pending =
                pendingMemberMutations.has('membership:' + activeGroup.id) ||
                pendingMemberMutations.has(memberMutationKey(memberGroupId!, member.userId));
              return (
                <div
                  key={member.userId}
                  className="member-manager__row"
                  role="group"
                  aria-label={`${member.displayName} 멤버 관리`}
                  aria-busy={pending}
                >
                  <span>
                    <strong>{member.displayName}</strong>
                    <small role={pending ? 'status' : undefined} aria-live="polite">
                      {pending ? '업데이트 중…' : member.email}
                    </small>
                  </span>
                  {member.role === 'owner' ? (
                    <StatusBadge>owner</StatusBadge>
                  ) : (
                    <>
                      <label>
                        <span className="sr-only">{member.displayName} 역할</span>
                        <select
                          className="fmr-input"
                          value={member.role}
                          disabled={pending}
                          aria-busy={pending}
                          onChange={(event) =>
                            void changeMemberRole(
                              memberGroupId!,
                              member.userId,
                              event.target.value as 'leader' | 'member',
                            )
                          }
                        >
                          <option value="member">멤버</option>
                          <option value="leader">리더</option>
                        </select>
                      </label>
                      <Button
                        size="icon"
                        variant="danger"
                        disabled={pending}
                        aria-busy={pending}
                        aria-label={
                          pending
                            ? `${member.displayName} 멤버 정보 업데이트 중`
                            : `${member.displayName} 내보내기`
                        }
                        onClick={() =>
                          void removeMember(memberGroupId!, member.userId, member.displayName)
                        }
                      >
                        {pending ? <span aria-hidden>…</span> : <Trash2 size={16} />}
                      </Button>
                      <Button
                        className="member-manager__transfer"
                        variant="ghost"
                        aria-label={member.displayName + '에게 소유권 이전'}
                        disabled={pending || pendingMemberMutations.size > 0}
                        onClick={() => void changeMembership(activeGroup, member)}
                      >
                        소유권 이전
                      </Button>
                    </>
                  )}
                </div>
              );
            })}
        </div>
      </Modal>
    </div>
  );
}
