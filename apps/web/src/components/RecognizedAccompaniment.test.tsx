import { expandTimeline, seekPoint } from '@feelmyrythm/core';
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { strToU8, zipSync } from 'fflate';
import { useCallback, useState, type ComponentProps } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import duet from '../../../../e2e/fixtures/two-tempo-duet.musicxml?raw';
import { ApiClient } from '../lib/api';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';
import { buildAccompanimentTones } from '../lib/scoreAccompaniment';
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

function renderReview(
  canManage: boolean,
  reviewLocation?: ReviewProps['reviewLocation'],
  playback: Pick<ReviewProps, 'startMeasure' | 'tempoMapUnconfirmed' | 'measureMapRevision'> = {},
  onTempoDraft: ReviewProps['onTempoDraft'] = vi.fn(),
) {
  const client = new ApiClient(() => null, vi.fn());
  const onSelect = vi.fn<ReviewProps['onChange']>();
  const onRelease = vi.fn<ReviewProps['onRelease']>();
  function Review({ draftId }: { draftId?: string }) {
    const [selection, setSelection] = useState<ReviewProps['selection']>();
    const release = useCallback((blob: Blob) => {
      onRelease(blob);
      setSelection((current) => (current?.blob === blob ? undefined : current));
    }, []);
    return (
      <RecognizedAccompaniment
        client={client}
        scoreId="score-a"
        scoreName="봄 합주.op.12.PDF"
        canManage={canManage}
        playing={false}
        {...(draftId ? { draftId } : {})}
        {...playback}
        {...(reviewLocation ? { reviewLocation } : {})}
        {...(selection ? { selection } : {})}
        onRelease={release}
        onTempoDraft={onTempoDraft}
        onChange={(blob, parts, jobId, approved) => {
          onSelect(blob, parts, jobId, approved);
          setSelection({ blob, parts });
        }}
      />
    );
  }
  const { rerender } = render(<Review />);
  fireEvent.click(screen.getByText('그룹 반주'));
  return {
    onSelect,
    onRelease,
    showDraft: (draftId: string) => rerender(<Review draftId={draftId} />),
  };
}

function mountReview(...args: Parameters<typeof renderReview>) {
  return renderReview(...args).onSelect;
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
      await waitFor(() =>
        expect(onSelect).toHaveBeenLastCalledWith(
          expect.any(Blob),
          [expect.objectContaining({ id: 'P2' })],
          'published',
          true,
        ),
      );
    }
    expect(screen.queryByRole('button', { name: '이 파일을 그룹에 공유' })).not.toBeInTheDocument();
    expect(puts).toHaveLength(attempt + 1);
    const { url, init } = puts[attempt]!;
    expect(url.searchParams.get('filename')).toBe(fileName);
    expect(url.searchParams.get('expectedApprovedJobId')).toBe(expectedId);
    expect(url.searchParams.has('expectedDraftJobId')).toBe(false);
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
  expect(screen.queryByText('한 음의 기보음 교정')).toBeNull();
  expect(screen.queryByLabelText('공유할 반주 파일')).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: '원본 MusicXML 다운로드' })).not.toBeInTheDocument();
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

it('downloads original notation for the current draft, then previews a pitch correction privately before sharing', async () => {
  const misread = duet.replace('<step>C</step>', '<step>B</step>');
  const createUrl = vi.fn((_blob: Blob) => 'blob:original');
  const revokeUrl = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = createUrl;
      static override revokeObjectURL = revokeUrl;
    },
  );
  let approved = 'old';
  const writes: RequestInit[] = [];
  const http = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = requestUrl(input);
    if (init.method === 'PUT' && url.pathname.endsWith('/file')) {
      expect(url.searchParams.get('expectedApprovedJobId')).toBe('old');
      writes.push(init);
      approved = 'corrected';
      return Response.json({ approvedJobId: approved, draftJobId: 'draft' });
    }
    expect(init.method ?? 'GET').toBe('GET');
    if (url.pathname.endsWith('/status'))
      return Response.json({ approvedJobId: approved, draftJobId: 'draft' });
    if (url.searchParams.get('draftJobId') === 'draft') {
      const trimmed = url.searchParams.has('trimMeasureOverruns');
      return Response.json({
        jobId: 'draft',
        musicXml: misread,
        trimMeasureOverruns: trimmed,
        reviewMessages: [trimmed ? '길이 교정' : '원본 검토'],
      });
    }
    return Response.json({
      jobId: approved,
      sourceKind: 'file',
      fileName: approved + '.xml',
      musicXml: duet,
    });
  });
  vi.stubGlobal('fetch', http);
  const select = mountReview(true);
  await screen.findByText('공유 반주 파일 · old.xml');
  expect(screen.queryByRole('link', { name: '원본 MusicXML 다운로드' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '인식한 반주 검토' }));
  const link = await screen.findByRole('link', { name: '원본 MusicXML 다운로드' });
  expect(link).toHaveAttribute('download', '봄 합주.op.12.musicxml');
  expect(link).toHaveAttribute('href', 'blob:original');
  const downloaded = await createUrl.mock.calls[0]![0].text();
  expect(downloaded).toBe(misread);
  fireEvent.click(screen.getByRole('radio', { name: '마디를 넘는 음을 끝에서 잘라 듣기' }));
  await screen.findByText('길이 교정');
  expect(screen.queryByText('한 음의 기보음 교정')).toBeNull();
  expect(screen.queryByRole('link', { name: '원본 MusicXML 다운로드' })).toBeNull();
  expect(revokeUrl).toHaveBeenCalledWith('blob:original');
  fireEvent.click(screen.getByRole('radio', { name: '원본 음 길이' }));
  await screen.findByRole('link', { name: '원본 MusicXML 다운로드' });
  const corrected = downloaded.replace('<step>B</step>', '<step>C</step>');
  fireEvent.change(screen.getByLabelText('공유할 반주 파일'), {
    target: { files: [new File([corrected], '교정.musicxml')] },
  });
  await screen.findByText(/내 미리듣기 · 교정.musicxml/);
  expect(screen.queryByRole('link', { name: '원본 MusicXML 다운로드' })).toBeNull();
  openParts();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Flute' }));
  const [blob, parts, id, shared] = select.mock.lastCall!;
  expect(await blob.text()).toBe(duet);
  expect(parts[0]?.measures[0]?.notes[0]?.midi).toBe(60);
  expect([id, shared]).toEqual([undefined, false]);
  expect(writes).toHaveLength(0);
  expect(approved).toBe('old');
  fireEvent.click(screen.getByRole('button', { name: '이 파일을 그룹에 공유' }));
  await waitFor(() => expect(select.mock.lastCall?.slice(2)).toEqual(['corrected', true]));
  expect(writes).toHaveLength(1);
  expect(await (writes[0]!.body as Blob).text()).toBe(duet);
});

it.each([
  { jobId: 'different-job' },
  { jobId: 'current-job', trimMeasureOverruns: true },
  { jobId: 'current-job', sourceKind: 'file' },
])('withholds the original download for a mismatched draft response %o', async (source) => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ draftJobId: 'current-job', approvedJobId: null }))
      .mockResolvedValueOnce(
        Response.json({ ...source, musicXml: duet, reviewMessages: ['결과 수신'] }),
      ),
  );
  mountReview(true);
  fireEvent.click(await screen.findByRole('button', { name: '인식한 반주 검토' }));
  await screen.findByText('결과 수신');
  expect(screen.queryByText('한 음의 기보음 교정')).toBeNull();
  expect(screen.queryByRole('link', { name: '원본 MusicXML 다운로드' })).toBeNull();
});

it('looks up the matching earlier successful ink region only when reviewing a candidate, keeps saved coordinates on failure and retries without approving', async () => {
  const region = { page: 2, measureNumber: 1, rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } };
  const saved = { ...region, page: 3, measureNumber: 2 };
  const draft = { id: 'older', scoreId: 'score-a', status: 'succeeded', regions: [region] };
  let reads = 0;
  const requests: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init = {}) => {
      const url = requestUrl(input);
      expect(init.method ?? 'GET').toBe('GET');
      requests.push(url.pathname);
      if (url.pathname.endsWith('/status'))
        return Response.json({ draftJobId: 'older', approvedJobId: null });
      if (url.pathname.endsWith('/omr-drafts/older')) {
        reads++;
        return Response.json(reads === 1 ? { ...draft, scoreId: 'other-score' } : draft);
      }
      expect(url.searchParams.get('draftJobId')).toBe('older');
      return Response.json({
        jobId: 'older',
        musicXml:
          '<score-partwise><part id="s"><measure number="i"/><measure number="ii"/></part></score-partwise>',
      });
    }),
  );
  const inspect = vi.fn();
  mountReview(true, { offset: 3, savedRegions: [saved], onInspect: inspect });
  const open = await screen.findByRole('button', { name: '인식한 반주 검토' });
  expect(requests).toHaveLength(1);
  fireEvent.click(open);
  await screen.findByText('원본과 대조할 마디 · 파트별 2건');
  expect(await screen.findByText('인식 초안 위치 확인 실패')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /원본 2쪽/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /원본 3쪽 보기 · 저장 영역/ }));
  expect(inspect).toHaveBeenLastCalledWith(saved, 5);
  fireEvent.click(screen.getByRole('button', { name: '인식 위치 다시 확인' }));
  fireEvent.click(await screen.findByRole('button', { name: /원본 2쪽 보기 · 인식 초안 영역/ }));
  expect(inspect).toHaveBeenLastCalledWith(region, 4);
  expect(reads).toBe(2);
});

function loadDuetWithLongPianoNote(distinctApproval = false) {
  let approvedId: string | null = 'published';
  const writes: unknown[] = [];
  function xml(length: number) {
    const measures = (pitch: string, duration: number) => `<measure number="1"><attributes>
      <divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>${pitch}</step><octave>4</octave></pitch><duration>${duration}</duration><voice>1</voice></note></measure>
      <measure number="2"><note><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration></note></measure>`;
    return `<score-partwise><part-list>
      <score-part id="v"><part-name>Voice</part-name></score-part>
      <score-part id="p"><part-name>Piano</part-name></score-part></part-list>
      <part id="v">${measures('C', 1)}</part><part id="p">${measures('F', length)}</part></score-partwise>`;
  }
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init = {}) => {
      const url = requestUrl(input);
      if (init.method === 'PUT') {
        if (typeof init.body !== 'string') throw new Error('Expected a JSON approval request');
        const body = JSON.parse(init.body) as { draftJobId: string | null };
        writes.push(body);
        approvedId = distinctApproval && body.draftJobId ? 'approved-2' : body.draftJobId;
        return new Response(null, { status: 204 });
      }
      if (url.pathname.endsWith('/status'))
        return Response.json({ draftJobId: 'candidate', approvedJobId: approvedId });
      if (url.pathname.endsWith('/omr-drafts/candidate'))
        return Response.json({
          id: 'candidate',
          scoreId: 'score-a',
          status: 'succeeded',
          regions: [],
        });
      const trimmed =
        url.searchParams.get('trimMeasureOverruns') === 'true' ||
        (approvedId === 'approved-2' && !url.searchParams.has('draftJobId'));
      return Response.json({
        jobId: url.searchParams.get('draftJobId') ?? approvedId,
        musicXml: xml(trimmed ? 4 : 5),
        trimMeasureOverruns: trimmed,
      });
    }),
  );
  return writes;
}
function practiceLocation() {
  return { map: createDefaultTempoMap(), offset: 0, savedRegions: [], onInspect: vi.fn() };
}

it('checks the chosen parts against the entire map before replacing an approval, retaining the original download and cancellation', async () => {
  const writes = loadDuetWithLongPianoNote();
  mountReview(true, practiceLocation(), { startMeasure: 2 });
  const examine = () => screen.findByRole('button', { name: '인식한 반주 검토' });
  fireEvent.click(await examine());
  await screen.findByText(/^반주 파트 ·/);
  openParts();
  const piano = await screen.findByRole('checkbox', { name: 'Piano' });
  const voice = screen.getByRole('checkbox', { name: 'Voice' });
  fireEvent.click(piano);
  const share = screen.getByRole('button', { name: '검토한 반주 공유' });
  expect(share).toBeDisabled();
  expect(
    await screen.findByText(/선택한 반주를 이 템포맵으로 재생할 수 없습니다.*Piano의 1마디/),
  ).toBeVisible();
  expect(screen.getByRole('link', { name: '원본 MusicXML 다운로드' })).toHaveAttribute(
    'download',
    '봄 합주.op.12.musicxml',
  );
  fireEvent.click(share);
  expect(writes).toEqual([]);
  fireEvent.click(piano);
  fireEvent.click(voice);
  expect(share).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: '공유 중인 반주로 돌아가기' }));
  await examine();
  expect(writes).toEqual([]);
  fireEvent.click(await examine());
  fireEvent.click(await screen.findByRole('radio', { name: '마디를 넘는 음을 끝에서 잘라 듣기' }));
  await waitFor(() =>
    expect(screen.queryByRole('link', { name: '원본 MusicXML 다운로드' })).toBeNull(),
  );
  await screen.findByText(/^반주 파트 ·/);
  openParts();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Piano' }));
  fireEvent.click(screen.getByRole('button', { name: '검토한 반주 공유' }));
  await waitFor(() =>
    expect(writes).toEqual([
      { draftJobId: 'candidate', expectedApprovedJobId: 'published', trimMeasureOverruns: true },
    ]),
  );
});

it('distinguishes the original and trimmed notation in a tempo draft without sharing either', async () => {
  const writes = loadDuetWithLongPianoNote();
  const analyze = vi.fn<ReviewProps['onTempoDraft']>().mockResolvedValue(true);
  mountReview(true, practiceLocation(), { measureMapRevision: 3 }, analyze);
  fireEvent.click(await screen.findByRole('button', { name: '인식한 반주 검토' }));
  await screen.findByRole('link', { name: '원본 MusicXML 다운로드' });
  const action = '인식한 악보를 서버로 보내 박자와 마디 검토';
  fireEvent.click(await screen.findByRole('button', { name: action }));
  await screen.findByText(/화면 위 템포맵 초안에서/);
  fireEvent.click(screen.getByRole('radio', { name: '마디를 넘는 음을 끝에서 잘라 듣기' }));
  await waitFor(() =>
    expect(screen.queryByRole('link', { name: '원본 MusicXML 다운로드' })).toBeNull(),
  );
  fireEvent.click(await screen.findByRole('button', { name: action }));
  await waitFor(() => expect(analyze).toHaveBeenCalledTimes(2));
  expect(analyze.mock.calls.map((call) => call[2])).toEqual([
    '봄 합주.op.12.PDF · 인식 원본 · candidate',
    '봄 합주.op.12.PDF · 마디 끝 교정 · candidate',
  ]);
  expect(writes).toEqual([]);
});

it('keeps the reviewed part when an alternative length receives its own approval ID', async () => {
  const writes = loadDuetWithLongPianoNote(true);
  const onSelect = mountReview(true, practiceLocation(), { measureMapRevision: 3 });
  fireEvent.click(await screen.findByRole('button', { name: '인식한 반주 검토' }));
  fireEvent.click(await screen.findByRole('radio', { name: '마디를 넘는 음을 끝에서 잘라 듣기' }));
  await waitFor(() =>
    expect(screen.queryByRole('link', { name: '원본 MusicXML 다운로드' })).toBeNull(),
  );
  await screen.findByText(/^반주 파트 ·/);
  openParts();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Piano' }));
  fireEvent.click(screen.getByRole('button', { name: '검토한 반주 공유' }));
  await waitFor(() =>
    expect(writes).toEqual([
      expect.objectContaining({
        draftJobId: 'candidate',
        expectedApprovedJobId: 'published',
        trimMeasureOverruns: true,
        preserveVersions: true,
        review: expect.objectContaining({ measureMapRevision: 3, checkedParts: [2] }),
      }),
    ]),
  );
  await waitFor(() =>
    expect(onSelect).toHaveBeenLastCalledWith(
      expect.anything(),
      [expect.objectContaining({ id: 'p' })],
      'approved-2',
      true,
    ),
  );
});

it('preserves a member’s click-only or valid part selection when an added part cannot play', async () => {
  const writes = loadDuetWithLongPianoNote();
  mountReview(false, practiceLocation());
  await screen.findByText(/^반주 파트 ·/);
  openParts();
  const piano = await screen.findByRole('checkbox', { name: 'Piano' });
  const voice = screen.getByRole('checkbox', { name: 'Voice' });
  fireEvent.click(piano);
  expect(piano).not.toBeChecked();
  expect(screen.getByText('반주 파트 · 클릭만')).toBeInTheDocument();
  fireEvent.click(voice);
  fireEvent.click(piano);
  expect(voice).toBeChecked();
  expect(piano).not.toBeChecked();
  expect(screen.getByText(/이 파트를 추가할 수 없습니다.*Piano의 1마디/)).toBeVisible();
  expect(writes).toEqual([]);
});

it('allows an approved part for a member who starts after its out-of-range note', async () => {
  loadDuetWithLongPianoNote();
  mountReview(false, practiceLocation(), { startMeasure: 2 });
  await screen.findByText(/^반주 파트 ·/);
  openParts();
  const piano = await screen.findByRole('checkbox', { name: 'Piano' });
  fireEvent.click(piano);
  expect(piano).toBeChecked();
});

it.each([
  { unconfirmed: false, allowed: true },
  { unconfirmed: true, allowed: false },
])(
  'distinguishes an empty map from an unconfirmed map for publication ($allowed)',
  async ({ unconfirmed, allowed }) => {
    loadDuetWithLongPianoNote();
    mountReview(true, undefined, { tempoMapUnconfirmed: unconfirmed });
    fireEvent.click(await screen.findByRole('button', { name: '인식한 반주 검토' }));
    await screen.findByText(/^반주 파트 ·/);
    openParts();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Piano' }));
    const share = screen.getByRole('button', { name: '검토한 반주 공유' });
    if (allowed) expect(share).toBeEnabled();
    else expect(share).toBeDisabled();
  },
);

function servePitchCorrection(replaceDuringUpload = false) {
  const original = duet
    .replace('<step>C</step>', '<step>D</step>')
    .replace('<octave>4</octave>', '<octave>5</octave>')
    .replaceAll('<measure number="1">', '<measure number="0" implicit="yes">');
  let candidate = 'current';
  let approved = 'previous';
  let published: Blob | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init = {}) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith('/status'))
        return Response.json({ draftJobId: candidate, approvedJobId: approved });
      if (url.pathname.endsWith('/file') && init.method === 'PUT') {
        expect(url.searchParams.get('expectedApprovedJobId')).toBe('previous');
        expect(url.searchParams.get('expectedDraftJobId')).toBe('current');
        if (replaceDuringUpload) candidate = 'replacement';
        if (url.searchParams.get('expectedDraftJobId') !== candidate)
          return Response.json({ detail: 'recognition changed since review' }, { status: 409 });
        expect(url.searchParams.get('filename')).toBe('봄 합주.op.12-음높이-교정.musicxml');
        published = init.body as Blob;
        approved = 'corrected-file';
        return Response.json({ approvedJobId: approved, draftJobId: candidate });
      }
      expect(init.method ?? 'GET').toBe('GET');
      if (url.searchParams.has('draftJobId')) {
        return Response.json({ jobId: candidate, musicXml: original });
      }
      return Response.json({
        jobId: approved,
        sourceKind: 'file',
        fileName: approved + '.xml',
        musicXml: published ? await published.text() : duet,
      });
    }),
  );
  return {
    original,
    publication: () => published,
    replace: () => {
      candidate = 'replacement';
    },
  };
}

async function stageWrittenC5() {
  fireEvent.click(await screen.findByText('한 음의 기보음 교정'));
  expect(await screen.findByText('악보 순서 1마디 · 원본 번호 0')).toBeVisible();
  const target = screen.getByRole('option', { name: /^D5 · 성부 1 · 보표 1 · 시작 0/ });
  fireEvent.change(screen.getByLabelText('교정할 음표'), {
    target: { value: (target as HTMLOptionElement).value },
  });
  expect(screen.getByRole('button', { name: '교정본 미리듣기 준비' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('새 음이름'), { target: { value: 'C' } });
  fireEvent.click(screen.getByRole('button', { name: '교정본 미리듣기 준비' }));
  return screen.findByRole('button', { name: '이 파일을 그룹에 공유' });
}

it('adds the corrected piano to an existing flute preview and blocks sharing if the edited part is deselected', async () => {
  const state = servePitchCorrection();
  const location = practiceLocation();
  const onSelect = mountReview(true, location);
  const timeline = expandTimeline(location.map);
  const previewTones = () =>
    buildAccompanimentTones(location.map, timeline, {
      parts: onSelect.mock.lastCall![1],
      measureNumberOffset: location.offset,
    });
  fireEvent.click(await screen.findByRole('button', { name: '인식한 반주 검토' }));
  await screen.findByRole('link', { name: '원본 MusicXML 다운로드' });
  openParts();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Flute' }));
  const before = previewTones();
  expect(before.filter((tone) => tone.timeSec === 0).map((tone) => tone.midi)).toEqual([74]);
  fireEvent.click(await screen.findByText('한 음의 기보음 교정'));
  fireEvent.change(await screen.findByLabelText('교정할 파트'), { target: { value: 'P2' } });
  const note = screen.getByRole('option', { name: /^A4 · 성부 1 · 보표 1 · 시작 0/ });
  fireEvent.change(screen.getByLabelText('교정할 음표'), {
    target: { value: (note as HTMLOptionElement).value },
  });
  fireEvent.change(screen.getByLabelText('새 음이름'), { target: { value: 'B' } });
  fireEvent.click(screen.getByRole('button', { name: '교정본 미리듣기 준비' }));
  const share = await screen.findByRole('button', { name: '이 파일을 그룹에 공유' });
  expect(share).toBeEnabled();
  const after = previewTones();
  expect(after.filter((tone) => tone.timeSec === 0).map((tone) => tone.midi)).toEqual([74, 71]);
  expect(after.filter((tone) => tone.timeSec === 0.6).map((tone) => tone.midi)).toEqual([60, 69]);
  expect(onSelect.mock.lastCall?.[1].map((part) => part.id)).toEqual(['P1', 'P2']);
  expect(onSelect.mock.lastCall?.[1][1]?.measures[0]?.notes[0]?.midi).toBe(71);
  openParts();
  const piano = await screen.findByRole('checkbox', { name: 'Piano' });
  expect(piano).toBeChecked();
  fireEvent.click(piano);
  expect(share).toBeDisabled();
  expect(screen.getByText(/교정한 파트 P2를 선택/)).toBeVisible();
  expect(state.publication()).toBeUndefined();
});

it('reparses a single D5 as C5 for the selected part, keeps the original on cancellation and publishes only an explicit file copy', async () => {
  const { original, publication } = servePitchCorrection();
  const analyze = vi.fn<ReviewProps['onTempoDraft']>().mockResolvedValue(true);
  const onSelect = mountReview(true, undefined, {}, analyze);
  const examine = await screen.findByRole('button', { name: '인식한 반주 검토' });
  fireEvent.click(examine);
  await screen.findByRole('link', { name: '원본 MusicXML 다운로드' });
  openParts();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Flute' }));
  const [source, before] = onSelect.mock.lastCall!;
  expect(before[0]?.measures[0]?.notes[0]?.midi).toBe(74);
  fireEvent.click(screen.getByText('한 음의 기보음 교정'));
  await screen.findByLabelText('교정할 음표');
  fireEvent.click(screen.getByRole('button', { name: '교정 취소' }));
  await waitFor(() => expect(screen.queryByLabelText('교정할 음표')).toBeNull());
  expect(onSelect.mock.lastCall?.[0]).toBe(source);
  expect(publication()).toBeUndefined();

  const share = await stageWrittenC5();
  expect(share).toBeEnabled();
  expect(screen.getByText(/Flute · 악보 1마디 · 성부 1 · 보표 1 · D5 → C5/)).toBeVisible();
  const [copy, after, job, shared] = onSelect.mock.lastCall!;
  expect(copy).not.toBe(source);
  expect(await source.text()).toBe(original);
  fireEvent.click(screen.getByRole('button', { name: '파일을 서버로 보내 박자와 마디 검토' }));
  await screen.findByText(/화면 위 템포맵 초안에서/);
  expect(analyze).toHaveBeenCalledWith(
    copy,
    '봄 합주.op.12-음높이-교정.musicxml',
    expect.stringContaining('봄 합주.op.12.PDF · 음높이 교정 · current'),
  );
  expect(after.map((p) => p.id)).toEqual(['P1']);
  expect(after[0]?.measures[0]?.notes[0]?.midi).toBe(72);
  expect(after[0]?.measures[0]?.notes.slice(1)).toEqual(before[0]?.measures[0]?.notes.slice(1));
  expect([job, shared]).toEqual([undefined, false]);
  expect(publication()).toBeUndefined();
  fireEvent.click(screen.getByRole('button', { name: '미리듣기 닫기' }));
  await screen.findByRole('link', { name: '원본 MusicXML 다운로드' });
  openParts();
  expect(await screen.findByRole('checkbox', { name: 'Flute' })).toBeChecked();
  expect(onSelect.mock.lastCall?.[1][0]?.measures[0]?.notes[0]?.midi).toBe(74);
  fireEvent.click(await stageWrittenC5());
  await waitFor(() => expect(onSelect.mock.lastCall?.slice(2)).toEqual(['corrected-file', true]));
  expect(await publication()!.text()).toBe(await copy.text());
  expect(await source.text()).toBe(original);
});

it.each([
  [false, /인식 원본이 바뀌었습니다/],
  [true, /인식 원본 또는 공유 반주가 바뀌었습니다/],
] as const)(
  'discards a corrected candidate when its source is replaced (during PUT: %s)',
  async (duringPut, message) => {
    const state = servePitchCorrection(duringPut);
    mountReview(true);
    fireEvent.click(await screen.findByRole('button', { name: '인식한 반주 검토' }));
    await screen.findByRole('link', { name: '원본 MusicXML 다운로드' });
    openParts();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Flute' }));
    const share = await stageWrittenC5();
    if (!duringPut) state.replace();
    fireEvent.click(share);
    expect(await screen.findByText(message)).toBeVisible();
    await screen.findByText('공유 반주 파일 · previous.xml');
    expect(await screen.findByRole('link', { name: '교정본 MusicXML 저장' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '교정본 버리기' }));
    expect(screen.queryByRole('link', { name: '교정본 MusicXML 저장' })).toBeNull();
    expect(screen.queryByRole('button', { name: '이 파일을 그룹에 공유' })).toBeNull();
    expect(state.publication()).toBeUndefined();
  },
);

it('does not publish an abandoned copy when its status request resolves after leaving the score', async () => {
  const state = servePitchCorrection();
  mountReview(true);
  fireEvent.click(await screen.findByRole('button', { name: '인식한 반주 검토' }));
  await screen.findByRole('link', { name: '원본 MusicXML 다운로드' });
  openParts();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Flute' }));
  const share = await stageWrittenC5();
  const transport = globalThis.fetch;
  let finish: ((r: Response) => void) | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>((input, init) =>
      requestUrl(input).pathname.endsWith('/status')
        ? new Promise<Response>((resolve) => {
            finish = resolve;
          })
        : transport(input, init),
    ),
  );
  fireEvent.click(share);
  await waitFor(() => expect(finish).toBeDefined());
  cleanup();
  await act(async () => {
    finish!(Response.json({ draftJobId: 'current', approvedJobId: 'previous' }));
  });
  expect(state.publication()).toBeUndefined();
});

it.each(['Piano', 'Voice'])(
  'blocks a corrected piano overrun after previewing %s alone',
  async (initialPart) => {
    const writes = loadDuetWithLongPianoNote();
    const onSelect = mountReview(true, practiceLocation());
    fireEvent.click(await screen.findByRole('button', { name: '인식한 반주 검토' }));
    await screen.findByRole('link', { name: '원본 MusicXML 다운로드' });
    openParts();
    fireEvent.click(await screen.findByRole('checkbox', { name: initialPart }));
    expect(onSelect.mock.lastCall?.[1].map((part) => part.name)).toEqual([initialPart]);
    if (initialPart === 'Voice')
      expect(screen.getByRole('button', { name: '검토한 반주 공유' })).toBeEnabled();
    fireEvent.click(screen.getByText('한 음의 기보음 교정'));
    if (initialPart === 'Voice')
      fireEvent.change(await screen.findByLabelText('교정할 파트'), { target: { value: 'p' } });
    expect(await screen.findByLabelText('교정할 파트')).toHaveValue('p');
    const target = await screen.findByRole('option', { name: /^F4 · 성부/ });
    fireEvent.change(screen.getByLabelText('교정할 음표'), {
      target: { value: (target as HTMLOptionElement).value },
    });
    fireEvent.change(screen.getByLabelText('새 음이름'), { target: { value: 'G' } });
    fireEvent.click(screen.getByRole('button', { name: '교정본 미리듣기 준비' }));
    const share = await screen.findByRole('button', { name: '이 파일을 그룹에 공유' });
    const corrected = onSelect.mock.lastCall![1];
    expect(corrected.map((part) => part.id)).toEqual(initialPart === 'Voice' ? ['v', 'p'] : ['p']);
    expect(corrected.find((part) => part.id === 'p')?.measures[0]?.notes[0]?.midi).toBe(67);
    expect(share).toBeDisabled();
    expect(
      screen.getByText(/선택한 반주를 이 템포맵으로 재생할 수 없습니다.*Piano의 1마디/),
    ).toBeVisible();
    fireEvent.click(share);
    expect(writes).toEqual([]);
  },
);

it('keeps private rehearsal on device until an explicitly labelled analysis action sends the XML, separately from group sharing', async () => {
  const http = vi.fn<typeof fetch>(async () =>
    Response.json({ approvedJobId: null, draftJobId: null }),
  );
  vi.stubGlobal('fetch', http);
  const analysis = vi.fn<ReviewProps['onTempoDraft']>().mockResolvedValue(true);
  mountReview(true, undefined, {}, analysis);
  await screen.findByRole('button', { name: '반주 파일 선택' });
  selectLocalDuet();
  await screen.findByText(/내 미리듣기 ·/);
  expect(screen.getByText(/MusicXML 파일 전체를 서버로 전송합니다/)).toBeVisible();
  openParts();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Piano' }));
  fireEvent.click(screen.getByRole('button', { name: '미리듣기 닫기' }));
  expect(analysis).not.toHaveBeenCalled();
  selectLocalDuet();
  fireEvent.click(
    await screen.findByRole('button', { name: '파일을 서버로 보내 박자와 마디 검토' }),
  );
  await screen.findByText(/화면 위 템포맵 초안에서/);
  expect(analysis).toHaveBeenCalledOnce();
  const [source, filename] = analysis.mock.calls[0]!;
  expect(filename).toBe(fileName);
  expect(await source.text()).toBe(duet);
  expect(http.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true);
  expect(screen.getByRole('button', { name: '이 파일을 그룹에 공유' })).toBeVisible();
});

it.each(['replacement', null])(
  'reconciles a changed approval between status and body (%s) before selecting any parts',
  async (next) => {
    const body = next ? { jobId: next, sourceKind: 'file', fileName, musicXml: duet } : null;
    const http = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ approvedJobId: 'original', draftJobId: null }))
      .mockResolvedValueOnce(Response.json(body))
      .mockResolvedValueOnce(Response.json({ approvedJobId: next, draftJobId: null }));
    if (body) http.mockResolvedValueOnce(Response.json(body));
    vi.stubGlobal('fetch', http);
    const onSelect = mountReview(false);
    if (next) {
      await screen.findByText('공유 반주 파일 · ' + fileName);
      openParts();
      fireEvent.click(await screen.findByRole('checkbox', { name: 'Flute' }));
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenCalledWith(
        expect.any(Blob),
        [expect.objectContaining({ id: 'P1' })],
        next,
        true,
      );
    } else {
      await screen.findByText('이 악보에 공유된 반주가 없습니다.');
      expect(screen.queryByText(/^반주 파트 ·/)).toBeNull();
      expect(onSelect).not.toHaveBeenCalled();
    }
    expect(
      http.mock.calls.map(([input]) => requestUrl(input).pathname.endsWith('/status')),
    ).toEqual(next ? [true, false, true, false] : [true, false, true]);
  },
);

it('retains the approved selection across candidate refreshes and releases it on withdrawal', async () => {
  let resolveRefresh!: (response: Response) => void;
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ approvedJobId: 'approved', draftJobId: 'candidate' }))
    .mockResolvedValueOnce(
      Response.json({ jobId: 'approved', sourceKind: 'file', fileName, musicXml: duet }),
    )
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveRefresh = resolve;
        }),
    )
    .mockResolvedValueOnce(Response.json({ approvedJobId: null, draftJobId: 'candidate-2' }));
  vi.stubGlobal('fetch', http);
  const { onSelect, showDraft, onRelease } = renderReview(true);
  await screen.findByText('공유 반주 파일 · ' + fileName);
  openParts();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Piano' }));
  const approved = onSelect.mock.lastCall?.[0];
  showDraft('candidate-2');
  await screen.findByText('반주를 불러오는 중입니다.');
  expect(screen.getByRole('checkbox', { name: 'Piano' })).toBeChecked();
  await act(async () =>
    resolveRefresh(Response.json({ approvedJobId: 'approved', draftJobId: 'candidate-2' })),
  );
  await waitFor(() => expect(screen.queryByText('반주를 불러오는 중입니다.')).toBeNull());
  expect(screen.getByRole('checkbox', { name: 'Piano' })).toBeChecked();
  expect(onRelease).not.toHaveBeenCalled();
  showDraft('candidate-3');
  await screen.findByText('이 악보에 공유된 반주가 없습니다.');
  // The withdrawal message commits before the old blob's effect cleanup runs.
  await waitFor(() => expect(onRelease).toHaveBeenCalledWith(approved));
  expect(onRelease).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/^반주 파트 ·/)).toBeNull();
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(http).toHaveBeenCalledTimes(4);
});

it.each(['network', 403, 404, 503] as const)(
  'retains an open approval only for a candidate refresh connection failure (%s)',
  async (failure) => {
    const status = { approvedJobId: 'approved', draftJobId: 'candidate' };
    const http = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(status))
      .mockResolvedValueOnce(
        Response.json({ jobId: 'approved', sourceKind: 'file', fileName, musicXml: duet }),
      );
    if (failure === 'network') http.mockRejectedValueOnce(new TypeError('connection lost'));
    else http.mockResolvedValueOnce(Response.json({ detail: 'unavailable' }, { status: failure }));
    http.mockResolvedValueOnce(Response.json({ ...status, draftJobId: 'candidate-2' }));
    vi.stubGlobal('fetch', http);
    const { onSelect, showDraft, onRelease } = renderReview(true);
    await screen.findByText('공유 반주 파일 · ' + fileName);
    openParts();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Piano' }));
    const approved = onSelect.mock.lastCall?.[0];
    showDraft('candidate-2');
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    expect(screen.queryByRole('button', { name: '공유 반주 해제' })).toBeNull();
    expect(screen.queryByRole('button', { name: '인식한 반주 검토' })).toBeNull();
    if (failure !== 'network') {
      await waitFor(() => expect(onRelease).toHaveBeenCalledWith(approved));
      expect(screen.queryByText(/^반주 파트 ·/)).toBeNull();
      return;
    }
    expect(onRelease).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: 'Piano' })).toBeChecked();
    expect(screen.getByText(/열어 둔 승인본/)).toBeVisible();
    fireEvent.click(retry);
    await screen.findByRole('button', { name: '공유 반주 해제' });
    expect(screen.getByRole('checkbox', { name: 'Piano' })).toBeChecked();
    expect(onRelease).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(http).toHaveBeenCalledTimes(4);
  },
);

it('releases the selected source after withdrawal without waiting for the status refresh', async () => {
  let finish!: (response: Response) => void;
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ approvedJobId: 'approved', draftJobId: null, linkedVersions: ['take 1'] }),
    )
    .mockResolvedValueOnce(
      Response.json({ jobId: 'approved', sourceKind: 'file', fileName, musicXml: duet }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
  vi.stubGlobal('fetch', http);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  try {
    const { onSelect, onRelease } = renderReview(true);
    await screen.findByText('공유 반주 파일 · ' + fileName);
    openParts();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Piano' }));
    const previous = onSelect.mock.lastCall?.[0];
    fireEvent.click(screen.getByRole('button', { name: '공유 반주 해제' }));
    await screen.findByText('공유한 반주를 해제했습니다.');
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('take 1'));
    await waitFor(() => expect(onRelease).toHaveBeenCalledWith(previous));
    expect(screen.queryByText(/^반주 파트 ·/)).toBeNull();
    await act(async () => finish(Response.json({ approvedJobId: null, draftJobId: null })));
    await screen.findByText('이 악보에 공유된 반주가 없습니다.');
    expect(onRelease).toHaveBeenCalledTimes(1);
  } finally {
    confirm.mockRestore();
  }
});

it('bounds consecutive replacements and rechecks both responses after a manual retry', async () => {
  const status = (approvedJobId: string) => Response.json({ approvedJobId, draftJobId: null });
  const body = (jobId: string) =>
    Response.json({ jobId, sourceKind: 'file', fileName, musicXml: duet });
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(status('first'))
    .mockResolvedValueOnce(body('second'))
    .mockResolvedValueOnce(status('second'))
    .mockResolvedValueOnce(body('third'))
    .mockResolvedValueOnce(status('second'))
    .mockResolvedValueOnce(body('second'));
  vi.stubGlobal('fetch', http);
  const { onSelect } = renderReview(true);
  await waitFor(() => expect(http).toHaveBeenCalledTimes(4));
  const retry = await screen.findByText(/승인 상태와 반주 파일이 아직 일치하지 않습니다/);
  expect(http).toHaveBeenCalledTimes(4);
  expect(screen.queryByText(/^반주 파트 ·/)).toBeNull();
  expect(screen.queryByRole('button', { name: '공유 반주 해제' })).toBeNull();
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '승인 상태 다시 확인' }));
  await screen.findByText('공유 반주 파일 · ' + fileName);
  expect(retry).not.toBeInTheDocument();
  openParts();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Piano' }));
  expect(onSelect).toHaveBeenLastCalledWith(
    expect.any(Blob),
    [expect.objectContaining({ id: 'P2' })],
    'second',
    true,
  );
  expect(http.mock.calls.map(([input]) => requestUrl(input).pathname.endsWith('/status'))).toEqual([
    true,
    false,
    true,
    false,
    true,
    false,
  ]);
});

it('restores both approved parts after cancelling a local file and reviewing different candidate lengths', async () => {
  const writes = loadDuetWithLongPianoNote();
  const onSelect = mountReview(true, practiceLocation(), { startMeasure: 2 });
  await screen.findByText(/^반주 파트 ·/);
  openParts();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Voice' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Piano' }));
  const expectApproved = async () => {
    await screen.findByText('반주 파트 · 2개 선택');
    expect(onSelect.mock.lastCall?.[1].map((p) => p.id)).toEqual(['v', 'p']);
    expect(onSelect.mock.lastCall?.slice(2)).toEqual(['published', true]);
  };
  await expectApproved();
  selectLocalDuet();
  fireEvent.click(await screen.findByRole('button', { name: '미리듣기 닫기' }));
  await expectApproved();
  fireEvent.click(await screen.findByRole('button', { name: '인식한 반주 검토' }));
  await screen.findByRole('link', { name: '원본 MusicXML 다운로드' });
  openParts();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Voice' }));
  const candidate = onSelect.mock.lastCall?.[0];
  fireEvent.click(screen.getByRole('radio', { name: '마디를 넘는 음을 끝에서 잘라 듣기' }));
  await waitFor(() => expect(onSelect.mock.lastCall?.[0]).not.toBe(candidate));
  expect(onSelect.mock.lastCall?.[1].map((p) => p.id)).toEqual(['v']);
  expect(onSelect.mock.lastCall?.slice(2)).toEqual(['candidate', false]);
  fireEvent.click(screen.getByRole('button', { name: '공유 중인 반주로 돌아가기' }));
  await expectApproved();
  expect(writes).toEqual([]);
});

function serveSparsePart() {
  const note =
    '<note><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note>';
  const first =
    '<measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
  const xml =
    '<score-partwise><part-list><score-part id="A"><part-name>Flute</part-name></score-part><score-part id="B"><part-name>Flute</part-name></score-part></part-list>' +
    '<part id="A">' +
    first +
    note +
    '</measure><measure number="2">' +
    note +
    '</measure><measure number="3">' +
    note +
    '</measure></part>' +
    '<part id="B">' +
    first +
    '<note><rest/><duration>4</duration></note></measure><measure number="3">' +
    note +
    note +
    '</measure></part></score-partwise>';
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith('/status'))
        return Response.json({ draftJobId: 'candidate', approvedJobId: null });
      if (url.pathname.endsWith('/omr-drafts/candidate'))
        return Response.json({
          id: 'candidate',
          scoreId: 'score-a',
          status: 'succeeded',
          regions: [],
        });
      return Response.json({ jobId: 'candidate', musicXml: xml });
    }),
  );
}

it('carries the second of two equally named parts from source inspection to the exact repeated note and validates accidentals at MIDI 127', async () => {
  serveSparsePart();
  const location = practiceLocation();
  const region = { page: 2, measureNumber: 3, rect: { x: 0.1, y: 0.1, w: 0.4, h: 0.2 } };
  const onSelect = mountReview(true, { ...location, savedRegions: [region] });
  fireEvent.click(await screen.findByRole('button', { name: '인식한 반주 검토' }));
  const review = await screen.findByLabelText('검토할 파트');
  openParts();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Flute (A)' }));
  fireEvent.change(review, { target: { value: 'B' } });
  expect(screen.getByText(/검토하는 파트 Flute \(B\).*Flute \(A\)/)).toBeVisible();
  expect(screen.getByText(/파일의 첫 반주 음표 · 악보 3마디/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '첫 음표 위치 보기 · 원본 2쪽' }));
  expect(location.onInspect).toHaveBeenCalledWith(region, 3);
  fireEvent.click(screen.getByRole('button', { name: '이 파트의 첫 음표 마디 교정' }));
  expect(await screen.findByLabelText('교정할 파트')).toHaveValue('B');
  expect(screen.getByLabelText('교정할 악보 마디')).toHaveValue(3);
  expect(
    screen.getByRole('option', { name: /D4 · 성부 1 · 보표 1 · 시작 0 · 음표 1/ }),
  ).toBeEnabled();
  const second = screen.getByRole('option', { name: /D4 · 성부 1 · 보표 1 · 시작 1 · 음표 2/ });
  fireEvent.change(screen.getByLabelText('교정할 음표'), {
    target: { value: (second as HTMLOptionElement).value },
  });
  const preview = screen.getByRole('button', { name: '교정본 미리듣기 준비' });
  fireEvent.change(screen.getByLabelText('새 음이름'), { target: { value: 'G' } });
  fireEvent.change(screen.getByLabelText('새 옥타브'), { target: { value: '9' } });
  expect(preview).toBeEnabled();
  fireEvent.change(screen.getByLabelText('새 임시표'), { target: { value: '1' } });
  expect(preview).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent('MIDI 0~127');
  fireEvent.change(screen.getByLabelText('새 임시표'), { target: { value: '-1' } });
  expect(preview).toBeEnabled();
  fireEvent.click(preview);
  await screen.findByText(/파트 B · 원본 번호 3 · 시작 1 · 음표 2/);
  const parts = onSelect.mock.lastCall?.[1];
  expect(parts?.map((p) => p.id)).toEqual(['A', 'B']);
  expect(parts?.[0]?.measures[2]?.notes.map((n) => n.midi)).toEqual([62]);
  expect(parts?.[1]?.measures[2]?.notes.map((n) => n.midi)).toEqual([62, 126]);
});

it.each([3, -5, -1])(
  'opens correction on an existing bar for a sparse part with offset %i',
  async (offset) => {
    serveSparsePart();
    mountReview(true, { ...practiceLocation(), offset }, { startMeasure: 1 });
    fireEvent.click(await screen.findByRole('button', { name: '인식한 반주 검토' }));
    await screen.findByLabelText('검토할 파트');
    openParts();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Flute (B)' }));
    fireEvent.click(screen.getByText('한 음의 기보음 교정'));
    expect(await screen.findByLabelText('교정할 파트')).toHaveValue('B');
    expect(screen.getByLabelText('교정할 악보 마디')).toHaveValue(1);
    expect(screen.getByText(/대응하는 원본이 없어 이 파트의 첫 마디/)).toBeVisible();
    expect(screen.getByText('악보 순서 1마디 · 원본 번호 1')).toBeVisible();
  },
);

it.each([false, true])(
  'matches silent ties and a simultaneous chord to full-score and second-bar playback (chord %s)',
  async (chord) => {
    const tone = '<pitch><step>D</step><octave>4</octave></pitch>';
    const fragment =
      '<part id="p"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note dynamics="0">' +
      tone +
      '<duration>4</duration><tie type="start"/></note></measure>' +
      '<measure number="2"><note>' +
      tone +
      '<duration>1</duration><tie type="stop"/></note>' +
      (chord
        ? '<note><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration></note>'
        : '') +
      '</measure></part>';
    const musicXml =
      '<score-partwise><part-list><score-part id="p"><part-name>Flute</part-name></score-part><score-part id="q"><part-name>Piano</part-name></score-part></part-list>' +
      fragment +
      '<part id="q"><measure number="1"><attributes><divisions>1</divisions></attributes><note dynamics="0">' +
      tone +
      '<duration>4</duration></note></measure><measure number="2"><note dynamics="0">' +
      tone +
      '<duration>1</duration></note></measure></part></score-partwise>';
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = requestUrl(input);
        if (url.pathname.endsWith('/status'))
          return Response.json({ draftJobId: 'candidate', approvedJobId: null });
        if (url.pathname.endsWith('/omr-drafts/candidate'))
          return Response.json({
            id: 'candidate',
            scoreId: 'score-a',
            status: 'succeeded',
            regions: [],
          });
        return Response.json({ jobId: 'candidate', musicXml });
      }),
    );
    const location = practiceLocation();
    const onSelect = mountReview(true, location, { startMeasure: 2 });
    fireEvent.click(await screen.findByRole('button', { name: '인식한 반주 검토' }));
    fireEvent.change(await screen.findByLabelText('검토할 파트'), { target: { value: 'p' } });
    openParts();
    expect(screen.getByRole('checkbox', { name: /Piano.*모든 음의 강약이 0/ })).toBeDisabled();
    const flute = screen.getByRole('checkbox', { name: /Flute/ });
    fireEvent.click(flute);
    const parts = onSelect.mock.lastCall![1];
    const timeline = expandTimeline(location.map);
    const tones = (from: number) =>
      buildAccompanimentTones(location.map, timeline, { parts, measureNumberOffset: 0 }, from).map(
        (t) => t.midi,
      );
    expect(tones(0)).toEqual(chord ? [67] : []);
    expect(tones(seekPoint(timeline, 2, 1))).toEqual(chord ? [62, 67] : [62]);
    if (chord) {
      expect(screen.getByText(/파일의 첫 반주 음표/)).toHaveTextContent(
        /악보 2마디 처음 · 실음 G4$/,
      );
    } else {
      expect(screen.queryByText(/파일의 첫 반주 음표/)).toBeNull();
      expect(flute).toHaveAccessibleName(/붙임줄/);
      expect(screen.queryByRole('button', { name: '이 파트의 첫 음표 마디 교정' })).toBeNull();
    }
  },
);
