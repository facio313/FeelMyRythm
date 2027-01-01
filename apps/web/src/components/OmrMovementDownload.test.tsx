import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { strToU8, zipSync } from 'fflate';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiClient } from '../lib/api';
import { OmrMovementDownload } from './OmrMovementDownload';

type Props = ComponentProps<typeof OmrMovementDownload>;
const draft: Props['draft'] = {
  id: 'job-a',
  scoreId: 'score-a',
  requestedById: 'owner',
  expectedMeasureMapRevision: 0,
  status: 'succeeded',
  warnings: [],
  regions: [],
  error: null,
  createdAt: '',
  updatedAt: '',
  hasAdditionalMovementFiles: true,
};
const client = new ApiClient(
  () => ({
    accessToken: 'test-access',
    refreshToken: 'test-refresh',
    tokenType: 'bearer',
    expiresIn: 3600,
  }),
  vi.fn(),
);
const props: Props = {
  client,
  userId: 'leader-a',
  scoreId: 'score-a',
  scoreName: '제1곡.pdf',
  canManage: true,
  draft,
  onRefresh: vi.fn(),
};
const buttonName = '추가 악장 MusicXML 다운로드 (ZIP)';
const archive = new Uint8Array(
  zipSync({
    'movement-02.musicxml': strToU8('<second/>'),
    'movement-03.musicxml': strToU8('<third/>'),
  }),
);
const zipResponse = () => new Response(archive, { headers: { 'Content-Type': 'application/zip' } });
const create = vi.fn((_blob: Blob) => 'blob:download');
const revoke = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = create;
      static override revokeObjectURL = revoke;
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('downloads the unchanged ZIP with authenticated GET, avoids concurrent requests and rechecks access for every download', async () => {
  let finish: ((response: Response) => void) | undefined;
  const http = vi.fn<typeof fetch>(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal('fetch', http);
  const downloads: { name: string; url: string }[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push({ name: this.download, url: this.href });
  });
  const v = render(<OmrMovementDownload {...props} />);
  expect(http).not.toHaveBeenCalled();
  const button = screen.getByRole('button', { name: buttonName });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(button).toBeDisabled();
  expect(http).toHaveBeenCalledTimes(1);
  const [url, init] = http.mock.calls[0]!;
  expect(url).toEqual(
    expect.stringMatching(/\/scores\/score-a\/omr-drafts\/job-a\/movement-files$/),
  );
  expect(init?.method ?? 'GET').toBe('GET');
  expect(new Headers(init?.headers).get('accept')).toBe('application/zip');
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-access');
  await act(async () => finish?.(zipResponse()));
  expect(downloads).toEqual([{ name: '제1곡-job-a-추가악장.zip', url: 'blob:download' }]);
  const blob = create.mock.calls[0]![0];
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(archive);
  fireEvent.click(screen.getByRole('button', { name: buttonName }));
  expect(revoke).toHaveBeenCalledWith('blob:download');
  await act(async () => finish?.(Response.json({ detail: 'replaced' }, { status: 404 })));
  expect(await screen.findByRole('alert')).toHaveTextContent('최근 작업');
  fireEvent.click(screen.getByRole('button', { name: '권한과 최근 작업 다시 확인' }));
  expect(props.onRefresh).toHaveBeenCalledTimes(1);
  expect(downloads).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: buttonName }));
  await act(async () => finish?.(Response.json({ detail: 'member' }, { status: 403 })));
  expect(screen.getByRole('alert')).toHaveTextContent('리더 권한');
  expect(downloads).toHaveLength(1);
  v.unmount();
});

it.each([
  ['member', { ...props, canManage: false }],
  ['earlier score', { ...props, scoreId: 'score-b' }],
  ['pending job', { ...props, draft: { ...draft, status: 'pending' as const } }],
  ['no additional movements', { ...props, draft: { ...draft, hasAdditionalMovementFiles: false } }],
  ['another account', { ...props, userId: 'leader-b' }],
  ['another job', { ...props, draft: { ...draft, id: 'next' } }],
] as const)('discards the delayed file when the scope changes to %s', async (_name, next) => {
  let finish: ((response: Response) => void) | undefined;
  let signal: AbortSignal | null | undefined;
  const http = vi.fn<typeof fetch>((_url, init) => {
    signal = init?.signal;
    return new Promise<Response>((r) => {
      finish = r;
    });
  });
  vi.stubGlobal('fetch', http);
  const v = render(<OmrMovementDownload {...props} />);
  fireEvent.click(screen.getByRole('button', { name: buttonName }));
  v.rerender(<OmrMovementDownload {...next} />);
  expect(signal?.aborted).toBe(true);
  await act(async () => finish?.(zipResponse()));
  expect(create).not.toHaveBeenCalled();
  if (
    !next.canManage ||
    next.scoreId !== next.draft.scoreId ||
    next.draft.status !== 'succeeded' ||
    !next.draft.hasAdditionalMovementFiles
  )
    expect(screen.queryByRole('button')).toBeNull();
});

it.each(['failed', 'succeeded'] as const)(
  'requests only the retained archive after a %s job with no new notes',
  async (status) => {
    const http = vi.fn<typeof fetch>().mockResolvedValue(zipResponse());
    vi.stubGlobal('fetch', http);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(
      <OmrMovementDownload
        {...props}
        draft={{
          ...draft,
          id: 'no-new-notes',
          status,
          hasAdditionalMovementFiles: false,
          retainedMovementJobId: 'previous',
        }}
      />,
    );
    expect(screen.getByText(/이전에 인식한 반주 후보/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: buttonName }));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(http.mock.calls[0]?.[0]).toMatch(/omr-drafts\/previous\/movement-files$/);
  },
);

it('distinguishes different scores and reanalysis jobs with a common ID prefix in one folder', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => zipResponse()),
  );
  const files: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    files.push(this.download);
  });
  const jobs = [
    'abcdef01-0000-4000-8000-000000000001',
    'abcdef01-0000-4000-8000-000000000002',
    'abcdef01-0000-4000-8000-000000000003',
  ];
  const names = ['제1곡', '제2곡', '제1곡'];
  for (const [i, id] of jobs.entries()) {
    const view = render(
      <OmrMovementDownload {...props} scoreName={names[i] + '.pdf'} draft={{ ...draft, id }} />,
    );
    fireEvent.click(screen.getByRole('button', { name: buttonName }));
    await waitFor(() => expect(files).toHaveLength(i + 1));
    view.unmount();
  }
  expect(new Set(files).size).toBe(3);
  expect(files).toEqual(jobs.map((id, i) => names[i] + '-' + id + '-추가악장.zip'));
});

it('ignores an already-resolved response when the account signs out before its continuation runs', async () => {
  let finish: ((response: Response) => void) | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((r) => {
          finish = r;
        }),
    ),
  );
  const v = render(<OmrMovementDownload {...props} />);
  fireEvent.click(screen.getByRole('button', { name: buttonName }));
  await act(async () => {
    finish?.(zipResponse());
    v.rerender(<OmrMovementDownload {...props} userId={undefined} />);
  });
  expect(screen.queryByRole('button')).toBeNull();
  expect(create).not.toHaveBeenCalled();
});

it('offers a retry on network or invalid archive responses and releases a finished URL on unmount', async () => {
  const http = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(zipResponse());
  vi.stubGlobal('fetch', http);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const v = render(<OmrMovementDownload {...props} />);
  for (let n = 1; n <= 2; n++) {
    fireEvent.click(screen.getByRole('button', { name: buttonName }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('다시 시도'));
    expect(create).not.toHaveBeenCalled();
  }
  fireEvent.click(screen.getByRole('button', { name: buttonName }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('alert')).toBeNull();
  v.unmount();
  expect(revoke).toHaveBeenCalledTimes(1);
});
