// Only the browser transport boundary can classify a failed connection. A
// decoding error, an HTTP response, or a cancelled request cannot open a cache.
const failedTransports = new WeakSet<object>();

export function connectionFailure<T extends TypeError | DOMException>(error: T): T {
  failedTransports.add(error);
  return error;
}

export function isNetworkFailure(error: unknown): error is TypeError | DOMException {
  return typeof error === 'object' && error !== null && failedTransports.has(error);
}

export async function sendRequest(url: string, init: RequestInit): Promise<Response> {
  init.signal?.throwIfAborted();
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    init.signal?.throwIfAborted();
    if (
      error instanceof TypeError ||
      (error instanceof DOMException && error.name === 'NetworkError')
    )
      throw connectionFailure(error);
    throw error;
  }
  init.signal?.throwIfAborted();
  return response;
}

export class ReadTimeoutError extends Error {
  constructor() {
    super('서버 응답이 지연되고 있습니다. 연결을 확인하고 다시 시도해 주세요.');
    this.name = 'ReadTimeoutError';
  }
}

export async function withReadDeadline<T>(
  parent: AbortSignal | null | undefined,
  run: (signal: AbortSignal) => Promise<T>,
  limitMs = 15_000,
): Promise<T> {
  parent?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(parent?.reason);
  parent?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(new ReadTimeoutError()), limitMs);
  const { signal } = controller;
  const cancelled = new Promise<never>((_, reject) => {
    signal.addEventListener(
      'abort',
      () => {
        const reason: unknown = signal.reason;
        reject(
          reason instanceof Error || reason instanceof DOMException
            ? reason
            : new DOMException('Request cancelled', 'AbortError'),
        );
      },
      { once: true },
    );
  });
  try {
    return await Promise.race([run(signal), cancelled]);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', abort);
  }
}
