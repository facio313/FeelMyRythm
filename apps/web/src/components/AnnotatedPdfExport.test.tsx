import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiClient } from '../lib/api';
import type { exportAnnotatedPdf } from '../lib/annotatedPdf';
import type { VersionedAnnotation } from '../lib/scoreApi';
import { AnnotatedPdfExport } from './AnnotatedPdfExport';

const api = vi.hoisted(() => ({
  read: vi.fn(),
  notes: vi.fn(),
  make: vi.fn<typeof exportAnnotatedPdf>(),
  download: vi.fn(),
}));
vi.mock('../lib/scoreApi', () => ({
  getScoreSettings: api.read,
  listRepertoireAnnotations: api.notes,
}));
vi.mock('../lib/annotatedPdf', () => ({ exportAnnotatedPdf: api.make }));
vi.mock('../lib/download', () => ({
  downloadBlob: api.download,
  fileSaveError: '저장 실패',
  usesDevicePicker: true,
}));

const sample = {
  score: {
    id: 'sheet',
    kind: 'full' as const,
    mimeType: 'application/pdf',
    blob: new Blob(['pdf']),
    name: '악보.pdf',
    repertoireItemId: 'song',
    updatedAt: '2026-04-10',
  },
  regions: [],
  offset: 0,
  revision: 1,
  refresh: vi.fn(),
  project: { userId: 'author', repertoireId: 'song', client: new ApiClient(() => null, vi.fn()) },
};
const mark: VersionedAnnotation = {
  id: 'mark',
  scope: 'project',
  scoreId: 'sheet',
  authorId: 'author',
  kind: 'text',
  page: 1,
  updatedAt: '2026-04-10',
  revision: 1,
  payload: { x: 0.5, y: 0.5, text: '함께' },
};
const settings = (revision: number) => ({
  score: { repertoireId: 'song', uploadStatus: 'ready' },
  measureMap: { revision },
});
const pdf = {
  blob: new Blob(['result']),
  count: 1,
  placements: 1,
  missingCount: 0,
  missingMeasures: [],
  adjustedPages: [],
  outsidePages: [],
};
const start = async () => {
  fireEvent.click(screen.getByText('표시한 PDF 내보내기'));
  fireEvent.click(screen.getByRole('button', { name: '표시한 PDF 다운로드' }));
  await waitFor(() => expect(api.make).toHaveBeenCalled());
};

beforeEach(() => {
  vi.resetAllMocks();
  api.read.mockResolvedValue(settings(1));
  api.notes.mockResolvedValue([mark]);
  api.make.mockResolvedValue(pdf);
  api.download.mockResolvedValue('saved');
});
afterEach(cleanup);

it('rechecks the map after rendering the current score and withholds stale output', async () => {
  api.read.mockResolvedValueOnce(settings(1)).mockResolvedValueOnce(settings(2));
  render(<AnnotatedPdfExport {...sample} annotations={[mark]} />);
  await start();
  fireEvent.click(await screen.findByRole('button', { name: '최신 마디 위치 확인' }));
  expect(sample.refresh).toHaveBeenCalledOnce();
  expect(api.read).toHaveBeenCalledTimes(2);
  expect(api.download).not.toHaveBeenCalled();
});

it('uses the pinned positions of a practice version after rechecking access', async () => {
  api.read.mockResolvedValue(settings(9));
  render(<AnnotatedPdfExport {...sample} annotations={[mark]} version="연습 1" />);
  await start();
  await waitFor(() => expect(api.download).toHaveBeenCalledOnce());
  expect(api.read).toHaveBeenCalledOnce();
  expect(api.make).toHaveBeenCalledWith(
    expect.objectContaining({ regions: sample.regions, annotations: [mark] }),
  );
});

it('keeps an unrelated update, cancels a changed mark and can retry after it is restored', async () => {
  let finish: (value: typeof pdf) => void = () => {
    throw new Error('Export not started');
  };
  api.make.mockImplementationOnce(
    () =>
      new Promise<typeof pdf>((resolve) => {
        finish = resolve;
      }),
  );
  const view = render(<AnnotatedPdfExport {...sample} annotations={[mark]} />);
  await start();
  const signal: AbortSignal = api.make.mock.calls[0]![0].signal;
  view.rerender(
    <AnnotatedPdfExport
      {...sample}
      annotations={[{ ...mark }, { ...mark, id: 'another', scoreId: 'other' }]}
    />,
  );
  expect(signal.aborted).toBe(false);
  view.rerender(<AnnotatedPdfExport {...sample} annotations={[{ ...mark, revision: 2 }]} />);
  expect(signal.aborted).toBe(true);
  expect(screen.getByRole('status')).toHaveTextContent('중단했습니다');
  finish(pdf);
  view.rerender(<AnnotatedPdfExport {...sample} annotations={[mark]} />);
  fireEvent.click(screen.getByRole('button', { name: '최신 표시로 다시 만들기' }));
  await waitFor(() => expect(api.download).toHaveBeenCalledOnce());
  expect(api.make).toHaveBeenCalledTimes(2);
});
