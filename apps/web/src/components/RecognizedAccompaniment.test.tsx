import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { strToU8, zipSync } from 'fflate';
import { useCallback, useState, type ComponentProps } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import duet from '../../../../e2e/fixtures/two-tempo-duet.musicxml?raw';
import { ApiClient } from '../lib/api';
import { RecognizedAccompaniment } from './RecognizedAccompaniment';

type ReviewProps = ComponentProps<typeof RecognizedAccompaniment>;
const fileName = '봄 합주 (두 파트).musicmxl';
const sourcePath = '/scores/score-a/accompaniment';

beforeEach(() => {
  // jsdom lacks Blob.text() and Blob.arrayBuffer(); use the standard Node implementations.
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('File', NodeFile);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function requestUrl(input: RequestInfo | URL) {
  return new URL(input instanceof Request ? input.url : input, window.location.href);
}

function mountReview(canManage: boolean) {
  const client = new ApiClient(() => null, vi.fn());
  const onSelect = vi.fn<ReviewProps['onChange']>();
  function Review() {
    const [selection, setSelection] = useState<ReviewProps['selection']>();
    const release = useCallback((blob: Blob) => {
      setSelection((current) => (current?.blob === blob ? undefined : current));
    }, []);
    return (
      <RecognizedAccompaniment
        client={client}
        scoreId="score-a"
        canManage={canManage}
        playing={false}
        {...(selection ? { selection } : {})}
        onRelease={release}
        onTempoDraft={vi.fn()}
        onChange={(blob, parts, jobId, approved) => {
          onSelect(blob, parts, jobId, approved);
          setSelection({ blob, parts });
        }}
      />
    );
  }
  render(<Review />);
  fireEvent.click(screen.getByText('그룹 반주'));
  return onSelect;
}

function selectLocalDuet() {
  const archive = zipSync({
    'META-INF/container.xml': strToU8(
      '<container><rootfiles><rootfile full-path="parts/duet.musicxml"/></rootfiles></container>',
    ),
    'parts/duet.musicxml': strToU8(duet),
  });
  const file = new File([new Uint8Array(archive)], fileName);
  fireEvent.change(screen.getByLabelText('공유할 반주 파일'), { target: { files: [file] } });
}

function openParts() {
  const summary = screen.getByText(/^반주 파트 ·/);
  if (!summary.closest('details')?.open) fireEvent.click(summary);
}

it('previews a compressed musicmxl privately and sends the full named file only after confirmation, including after a conflict', async () => {
  let approvedId = 'first-approval';
  let approvedName = '기존 반주.mxl';
  const puts: { url: URL; init: RequestInit }[] = [];
  const http = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = requestUrl(input);
    const method = init.method ?? 'GET';
    if (url.pathname.endsWith(sourcePath + '/status') && method === 'GET') {
      return Response.json({ approvedJobId: approvedId, draftJobId: null });
    }
    if (url.pathname.endsWith(sourcePath) && !url.search && method === 'GET') {
      return Response.json({
        jobId: approvedId,
        sourceKind: 'file',
        fileName: approvedName,
        musicXml: duet,
      });
    }
    if (url.pathname.endsWith(sourcePath + '/file') && init.method === 'PUT') {
      puts.push({ url, init });
      if (url.searchParams.get('expectedApprovedJobId') !== approvedId) {
        return Response.json({ detail: 'Approval changed' }, { status: 409 });
      }
      approvedId = 'published';
      approvedName = fileName;
      return Response.json({ approvedJobId: approvedId, draftJobId: null });
    }
    throw new Error('Unexpected request ' + url.href);
  });
  vi.stubGlobal('fetch', http);
  const onSelect = mountReview(true);
  await screen.findByText('공유 반주 파일 · 기존 반주.mxl');
  for (const [attempt, expectedId] of ['first-approval', 'newer-approval'].entries()) {
    selectLocalDuet();
    const notice = await screen.findByText(/내 미리듣기 ·/);
    expect(notice).toHaveTextContent(fileName);
    expect(notice).toHaveTextContent('파일의 모든 파트를 그룹에 공유');
    const share = screen.getByRole('button', { name: '이 파일을 그룹에 공유' });
    expect(share).toBeDisabled();
    openParts();
    const piano = await screen.findByRole('checkbox', { name: 'Piano' });
    expect(screen.getByRole('checkbox', { name: 'Flute' })).not.toBeChecked();
    fireEvent.click(piano);
    expect(piano).toBeChecked();
    expect(onSelect).toHaveBeenLastCalledWith(
      expect.any(Blob),
      [expect.objectContaining({ id: 'P2' })],
      undefined,
      false,
    );
    expect(share).toBeEnabled();
    expect(http.mock.calls.filter(([, init]) => (init?.method ?? 'GET') !== 'GET')).toHaveLength(
      attempt,
    );
    if (attempt === 0) {
      approvedId = 'newer-approval';
      approvedName = '다른 리더의 반주.mxl';
    }
    fireEvent.click(share);
    if (attempt === 0) {
      await screen.findByText(/최신 반주를 확인한 뒤 파일을 다시 선택/);
      await screen.findByText('공유 반주 파일 · 다른 리더의 반주.mxl');
    } else {
      await screen.findByText('공유 반주 파일 · ' + fileName);
      expect(onSelect).toHaveBeenLastCalledWith(
        expect.any(Blob),
        [expect.objectContaining({ id: 'P2' })],
        'published',
        true,
      );
    }
    expect(screen.queryByRole('button', { name: '이 파일을 그룹에 공유' })).not.toBeInTheDocument();
    expect(puts).toHaveLength(attempt + 1);
    const { url, init } = puts[attempt]!;
    expect(url.searchParams.get('filename')).toBe(fileName);
    expect(url.searchParams.get('expectedApprovedJobId')).toBe(expectedId);
    expect(new Headers(init.headers).get('Content-Type')).toBe(
      'application/vnd.recordare.musicxml+xml',
    );
    expect(init.body).toBeInstanceOf(Blob);
    expect(await (init.body as Blob).text()).toBe(duet);
  }
});

it('lets a member read and select approved parts without exposing local uploads, private drafts or approval actions', async () => {
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ approvedJobId: 'approved', draftJobId: 'private-draft' }),
    )
    .mockResolvedValueOnce(
      Response.json({ jobId: 'approved', sourceKind: 'file', fileName, musicXml: duet }),
    );
  vi.stubGlobal('fetch', http);
  const onSelect = mountReview(false);
  await screen.findByText('공유 반주 파일 · ' + fileName);
  openParts();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Flute' }));
  expect(onSelect).toHaveBeenLastCalledWith(
    expect.any(Blob),
    [expect.objectContaining({ id: 'P1' })],
    'approved',
    true,
  );
  expect(screen.getByRole('checkbox', { name: 'Flute' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'Piano' })).not.toBeChecked();
  expect(screen.queryByLabelText('공유할 반주 파일')).not.toBeInTheDocument();
  expect(
    screen.queryAllByRole('button', {
      name: /반주 파일 선택|그룹에 공유|반주 검토|반주 공유|공유 반주 해제|박자와 마디 검토/,
    }),
  ).toHaveLength(0);
  expect(
    http.mock.calls.map(([input, init]) => {
      const url = requestUrl(input);
      return [
        init?.method ?? 'GET',
        url.pathname.slice(url.pathname.indexOf('/scores/')) + url.search,
      ];
    }),
  ).toEqual([
    ['GET', sourcePath + '/status'],
    ['GET', sourcePath],
  ]);
});
