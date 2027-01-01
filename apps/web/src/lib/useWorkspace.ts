import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ApiClient } from './api';
import type { AsyncState } from './useAsync';
import { loadWorkspace, type WorkspaceLoadResult } from './workspace';

type WorkspaceState = Omit<AsyncState<WorkspaceLoadResult>, 'reload'> & { key: object };

/** Partial groups are scoped to one authenticated request, including each retry. */
export function useWorkspace(
  client: ApiClient,
  userId: string | undefined,
): AsyncState<WorkspaceLoadResult> {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<WorkspaceState>();
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  const key = useMemo(() => ({ client, userId, revision }), [client, userId, revision]);
  useEffect(() => {
    if (!key.userId) return;
    const controller = new AbortController();
    const { signal } = controller;
    const show = (data: WorkspaceLoadResult, loading: boolean) => {
      if (!signal.aborted) setState({ key, data, loading, error: null });
    };
    void loadWorkspace(key.client, { signal, onProgress: (partial) => show(partial, true) })
      .then((workspace) => show(workspace, false))
      .catch((reason: unknown) => {
        if (!signal.aborted)
          setState({
            key,
            data: null,
            loading: false,
            error: reason instanceof Error ? reason : new Error(String(reason)),
          });
      });
    return () => controller.abort();
  }, [key]);
  if (state?.key === key) return { ...state, reload };
  return { data: null, error: null, loading: Boolean(userId), reload };
}
