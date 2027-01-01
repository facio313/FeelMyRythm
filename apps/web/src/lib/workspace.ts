import type { components } from '@feelmyrythm/protocol';
import type { ApiClient } from './api';

type GroupResponse = components['schemas']['GroupOut'];
export type GroupMemberSummary = components['schemas']['GroupMemberOut'];
type ProjectResponse = components['schemas']['ProjectOut'];
export type RepertoireSummary = components['schemas']['RepertoireOut'];

export const WORKSPACE_REQUEST_CONCURRENCY = 6;

export type WorkspaceFailureSection = 'members' | 'projects' | 'repertoire';

export interface WorkspaceLoadFailure {
  section: WorkspaceFailureSection;
  groupId: string;
  groupName: string;
  projectId?: string;
  projectName?: string;
  message: string;
}

export type ProjectSummary = ProjectResponse & {
  repertoire: RepertoireSummary[];
  repertoireLoadError?: string;
};

export type GroupSummary = GroupResponse & {
  memberCount: number;
  members: GroupMemberSummary[];
  membersLoadError?: string;
  projects: ProjectSummary[];
  projectsLoadError?: string;
};

export interface WorkspaceLoadResult {
  groups: GroupSummary[];
  failures: WorkspaceLoadFailure[];
}

interface LimitedRequest {
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

function createRequestLimiter(maxConcurrent: number) {
  let active = 0;
  const queue: LimitedRequest[] = [];

  function startNext() {
    while (active < maxConcurrent) {
      const request = queue.shift();
      if (!request) return;
      active += 1;
      void Promise.resolve()
        .then(request.run)
        .then(request.resolve, request.reject)
        .finally(() => {
          active -= 1;
          startNext();
        });
    }
  }

  return function limit<T>(run: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      queue.push({
        run,
        resolve: (value) => resolve(value as T),
        reject,
      });
      startNext();
    });
  };
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

export const WORKSPACE_LEAF_TIMEOUT_MS = 12_000;

type WorkspaceLoadOptions = {
  signal?: AbortSignal;
  onProgress?: (partial: WorkspaceLoadResult) => void;
};

async function loadLeaf<T>(client: ApiClient, path: string, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, WORKSPACE_LEAF_TIMEOUT_MS);
  try {
    const deadline = new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        'abort',
        () =>
          reject(
            signal?.aborted
              ? new DOMException('Cancelled', 'AbortError')
              : new Error('응답이 늦어 조회를 중단했습니다. 다시 시도하세요.'),
          ),
        { once: true },
      );
    });
    return await Promise.race([client.get<T>(path, controller.signal), deadline]);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

export async function loadWorkspace(
  client: ApiClient,
  options: WorkspaceLoadOptions = {},
): Promise<WorkspaceLoadResult> {
  // The root request remains authoritative: without it there is no safe workspace shape to show.
  const { signal, onProgress } = options;
  const groups = signal
    ? await client.get<GroupResponse[]>('/groups', signal)
    : await client.get<GroupResponse[]>('/groups');
  const limit = createRequestLimiter(WORKSPACE_REQUEST_CONCURRENCY);
  const leaf = <T>(path: string) => limit(() => loadLeaf<T>(client, path, signal));
  const completed = new Map<string, GroupSummary>();
  const failures: WorkspaceLoadFailure[] = [];
  const snapshot = (): WorkspaceLoadResult => ({
    groups: groups.flatMap((group) => completed.get(group.id) ?? []),
    failures: failures.filter((failure) => completed.has(failure.groupId)),
  });
  await Promise.all(
    groups.map(async (group) => {
      const memberQuery = leaf<GroupMemberSummary[]>(`/groups/${group.id}/members`);
      const projectQuery = leaf<ProjectResponse[]>(`/groups/${group.id}/projects`).then(
        (projects) =>
          Promise.all(
            projects.map(async (project): Promise<ProjectSummary> => {
              try {
                const repertoire = await leaf<RepertoireSummary[]>(
                  `/projects/${project.id}/repertoire`,
                );
                return { ...project, repertoire };
              } catch (reason) {
                const message = errorMessage(reason);
                failures.push({
                  section: 'repertoire',
                  groupId: group.id,
                  groupName: group.name,
                  projectId: project.id,
                  projectName: project.name,
                  message,
                });
                return { ...project, repertoire: [], repertoireLoadError: message };
              }
            }),
          ),
      );
      const [membersResult, projectsResult] = await Promise.allSettled([memberQuery, projectQuery]);
      if (signal?.aborted) return;
      const members = membersResult.status === 'fulfilled' ? membersResult.value : [];
      const projects = projectsResult.status === 'fulfilled' ? projectsResult.value : [];
      const entry: GroupSummary = { ...group, memberCount: members.length, members, projects };
      if (membersResult.status === 'rejected') {
        entry.membersLoadError = errorMessage(membersResult.reason);
        failures.push({
          section: 'members',
          groupId: group.id,
          groupName: group.name,
          message: entry.membersLoadError,
        });
      }
      if (projectsResult.status === 'rejected') {
        entry.projectsLoadError = errorMessage(projectsResult.reason);
        failures.push({
          section: 'projects',
          groupId: group.id,
          groupName: group.name,
          message: entry.projectsLoadError,
        });
      }
      completed.set(group.id, entry);
      if (onProgress && completed.size < groups.length) onProgress(snapshot());
    }),
  );
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  return snapshot();
}

export function repertoireOptions(
  workspace: WorkspaceLoadResult | GroupSummary[],
): RepertoireSummary[] {
  const groups = Array.isArray(workspace) ? workspace : workspace.groups;
  return groups.flatMap((group) => group.projects.flatMap((project) => project.repertoire));
}
