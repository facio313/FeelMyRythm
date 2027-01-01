import { isNetworkFailure, sendRequest, withReadDeadline } from './requestTransport';
import { API_BASE, IS_MOBILE_BUILD } from './paths';
import { portfolioSsoEnabled } from './runtimeMode';
import type { components } from '@feelmyrythm/protocol';

export interface ApiErrorPayload {
  code?: string;
  detail?: unknown;
  message?: string;
  currentRevision?: number;
  actualRevision?: number;
  expectedRevision?: number;
  errors?: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly payload: ApiErrorPayload;

  constructor(status: number, payload: ApiErrorPayload) {
    const nestedDetail =
      typeof payload.detail === 'object' && payload.detail !== null
        ? (payload.detail as Record<string, unknown>)
        : undefined;
    const detailMessage =
      typeof payload.detail === 'string'
        ? payload.detail
        : typeof nestedDetail?.message === 'string'
          ? nestedDetail.message
          : undefined;
    super(detailMessage ?? payload.message ?? `API request failed (${status})`);
    this.name = 'ApiError';
    this.status = status;
    this.payload = {
      ...payload,
      ...(typeof nestedDetail?.code === 'string' ? { code: nestedDetail.code } : {}),
      ...(typeof nestedDetail?.actualRevision === 'number'
        ? {
            actualRevision: nestedDetail.actualRevision,
            currentRevision: nestedDetail.actualRevision,
          }
        : {}),
      ...(typeof nestedDetail?.expectedRevision === 'number'
        ? { expectedRevision: nestedDetail.expectedRevision }
        : {}),
    };
  }
}

export type TokenPair = Omit<components['schemas']['TokenPairOut'], 'user'>;

type TokenReader = () => TokenPair | null;
type TokenWriter = (tokens: TokenPair | null) => void;

function sameTokenGeneration(left: TokenPair | null, right: TokenPair): boolean {
  return left?.accessToken === right.accessToken && left.refreshToken === right.refreshToken;
}

function isAuthoritativeRefreshRejection(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 401;
}

export class ApiClient {
  // Only a successful rotation by this client proves two token pairs belong
  // to the same login. A later login may even be for the same user.
  private readonly pending = new Set<{ tokens: TokenPair }>();

  private readonly disconnected = new Set<() => void>();

  onConnectionFailure(listener: () => void): () => void {
    this.disconnected.add(listener);
    return () => this.disconnected.delete(listener);
  }

  private async inSession<T>(
    authenticated: boolean,
    run: (session?: { tokens: TokenPair }) => Promise<T>,
  ): Promise<T> {
    const tokens = authenticated ? this.readTokens() : null;
    if (!tokens) return run();
    const session = { tokens };
    this.pending.add(session);
    try {
      const result = await run(session);
      this.assertSession(session);
      return result;
    } catch (error) {
      if (isNetworkFailure(error) && sameTokenGeneration(this.readTokens(), session.tokens)) {
        for (const notify of this.disconnected) notify();
      }
      throw error;
    } finally {
      this.pending.delete(session);
    }
  }

  private assertSession(session?: { tokens: TokenPair }): void {
    if (session && !sameTokenGeneration(this.readTokens(), session.tokens)) {
      throw new DOMException('Authentication session changed', 'AbortError');
    }
  }

  private refreshFlight: { source: TokenPair; promise: Promise<TokenPair> } | null = null;

  constructor(
    private readonly readTokens: TokenReader,
    private readonly writeTokens: TokenWriter,
  ) {}

  async request<T>(
    path: string,
    init: RequestInit = {},
    options: {
      authenticated?: boolean;
      retryAuth?: boolean;
      onHeaders?: (headers: Headers) => void;
    } = {},
  ): Promise<T> {
    const execute = (request: RequestInit) =>
      this.inSession(options.authenticated !== false, async (session) => {
        const response = await this.fetchResponse(path, request, options, session);
        request.signal?.throwIfAborted();
        options.onHeaders?.(response.headers);
        return (response.status === 204 ? undefined : await response.json()) as T;
      });
    // A rotating refresh must have its own deadline, independent of each caller.
    if (['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase()) || path === '/auth/refresh')
      return withReadDeadline(init.signal, (signal) => execute({ ...init, signal }));
    return execute(init);
  }

  async getBlob(path: string, accept: string, signal: AbortSignal): Promise<Blob> {
    return withReadDeadline(
      signal,
      (downloadSignal) =>
        this.inSession(true, async (session) => {
          const response = await this.fetchResponse(
            path,
            { headers: { Accept: accept }, signal: downloadSignal },
            {},
            session,
          );
          return response.blob();
        }),
      60_000,
    );
  }

  private async fetchResponse(
    path: string,
    init: RequestInit,
    options: { authenticated?: boolean; retryAuth?: boolean } = {},
    session?: { tokens: TokenPair },
  ): Promise<Response> {
    const authenticated = options.authenticated ?? true;
    const tokens = session?.tokens;
    const headers = new Headers(init.headers);
    if (!(init.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (!headers.has('Accept')) headers.set('Accept', 'application/json');
    if (authenticated && tokens) headers.set('Authorization', `Bearer ${tokens.accessToken}`);

    const response = await sendRequest(`${API_BASE}${path.startsWith('/') ? path : `/${path}`}`, {
      ...init,
      headers,
      ...(IS_MOBILE_BUILD && portfolioSsoEnabled()
        ? { credentials: 'include', redirect: 'manual', cache: 'no-store' }
        : {}),
    });
    if (response.type === 'opaqueredirect') throw new ApiError(401, {});

    if (authenticated) this.assertSession(session);
    if (response.status === 401 && authenticated && tokens && options.retryAuth !== false) {
      const currentTokens = this.readTokens();
      if (currentTokens) {
        if (sameTokenGeneration(currentTokens, tokens)) await this.refresh(currentTokens);
        this.assertSession(session);
        return this.fetchResponse(path, init, { authenticated, retryAuth: false }, session);
      }
    }

    if (!response.ok) {
      const payload = await response
        .json()
        .then((value: unknown) => value as ApiErrorPayload)
        .catch((): ApiErrorPayload => ({ detail: response.statusText }));
      if (authenticated) this.assertSession(session);
      throw new ApiError(response.status, payload);
    }

    return response;
  }

  private refresh(source: TokenPair): Promise<TokenPair> {
    const activeFlight = this.refreshFlight;
    if (activeFlight) {
      if (sameTokenGeneration(activeFlight.source, source)) return activeFlight.promise;
      return activeFlight.promise
        .catch(() => undefined)
        .then(() => {
          this.assertSession({ tokens: source });
          const currentTokens = this.readTokens();
          if (!currentTokens) {
            throw new ApiError(401, { detail: 'Authentication is required.' });
          }
          return sameTokenGeneration(currentTokens, source) ? this.refresh(source) : currentTokens;
        });
    }

    const promise = this.request<TokenPair>(
      '/auth/refresh',
      { method: 'POST', body: JSON.stringify({ refreshToken: source.refreshToken }) },
      { authenticated: false, retryAuth: false },
    )
      .then((refreshedTokens) => {
        const currentTokens = this.readTokens();
        if (sameTokenGeneration(currentTokens, source)) {
          for (const session of this.pending) {
            if (sameTokenGeneration(session.tokens, source)) session.tokens = refreshedTokens;
          }
          this.writeTokens(refreshedTokens);
          return refreshedTokens;
        }
        this.assertSession({ tokens: source });
        throw new DOMException('Authentication session changed', 'AbortError');
      })
      .catch((error: unknown) => {
        const currentTokens = this.readTokens();
        if (!sameTokenGeneration(currentTokens, source)) {
          this.assertSession({ tokens: source });
          throw error;
        }
        if (isAuthoritativeRefreshRejection(error)) this.writeTokens(null);
        throw error;
      })
      .finally(() => {
        if (this.refreshFlight?.promise === promise) this.refreshFlight = null;
      });
    this.refreshFlight = { source, promise };
    return promise;
  }

  refreshAccessToken(rejectedAccessToken?: string): Promise<TokenPair> {
    const currentTokens = this.readTokens();
    if (!currentTokens) {
      return Promise.reject(new ApiError(401, { detail: 'Authentication is required.' }));
    }
    if (rejectedAccessToken && rejectedAccessToken !== currentTokens.accessToken) {
      return Promise.resolve(currentTokens);
    }
    return this.refresh(currentTokens);
  }

  get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return signal ? this.request<T>(path, { signal }) : this.request<T>(path);
  }

  post<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return this.request<T>(path, {
      method: 'POST',
      ...(signal ? { signal } : {}),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  put<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, { method: 'PUT', body: JSON.stringify(body) });
  }

  patch<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
  }

  delete<T = void>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, {
      method: 'DELETE',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
}
