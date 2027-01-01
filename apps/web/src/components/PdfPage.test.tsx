import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PdfPage } from './PdfPage';

const getDocument = vi.hoisted(() => vi.fn());
vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument }));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: 'pdf.worker.mjs' }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function makePage() {
  return {
    getViewport: vi.fn(({ scale }: { scale: number }) => ({
      width: 600 * scale,
      height: 800 * scale,
    })),
    render: vi.fn((_options: { canvas: HTMLCanvasElement }) => ({
      promise: Promise.resolve(),
      cancel: vi.fn(),
    })),
    cleanup: vi.fn(),
  };
}

function makeBlob() {
  const blob = new Blob(['pdf']);
  const read = vi.fn(async () => new ArrayBuffer(3));
  Object.defineProperty(blob, 'arrayBuffer', { value: read });
  return { blob, read };
}

let width: number;
let resize: () => void;
const disconnect = vi.fn();

beforeEach(() => {
  getDocument.mockReset();
  disconnect.mockClear();
  width = 800;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.stubGlobal('devicePixelRatio', 2);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('PDF document lifetime', () => {
  it('reads and loads once across page, callback, width and pixel-density changes', async () => {
    const file = makeBlob();
    const page = makePage();
    const pdf = { numPages: 4, getPage: vi.fn(async () => page) };
    const destroy = vi.fn(async () => undefined);
    getDocument.mockReturnValue({ promise: Promise.resolve(pdf), destroy });
    const count = vi.fn();
    const view = render(<PdfPage blob={file.blob} pageNumber={1} onPageCount={count} />);
    await waitFor(() => expect(page.render).toHaveBeenCalledTimes(1));
    expect(count).toHaveBeenCalledWith(4);
    expect(page.render).toHaveBeenLastCalledWith(
      expect.objectContaining({ transform: [2, 0, 0, 2, 0, 0] }),
    );
    view.rerender(<PdfPage blob={file.blob} pageNumber={2} onPageCount={vi.fn()} />);
    await waitFor(() => expect(pdf.getPage).toHaveBeenLastCalledWith(2));
    await waitFor(() => expect(page.render).toHaveBeenCalledTimes(2));
    act(() => resize());
    expect(page.render).toHaveBeenCalledTimes(2);
    act(() => {
      width = 400;
      resize();
    });
    await waitFor(() => expect(page.render).toHaveBeenCalledTimes(3));
    expect(view.container.querySelector('canvas')?.width).toBe(800);
    act(() => {
      vi.stubGlobal('devicePixelRatio', 1);
      window.dispatchEvent(new Event('resize'));
    });
    await waitFor(() => expect(page.render).toHaveBeenCalledTimes(4));
    expect(view.container.querySelector('canvas')?.width).toBe(400);
    act(() => {
      width = 2400;
      resize();
    });
    await waitFor(() => expect(view.container.querySelector('canvas')?.style.width).toBe('2400px'));
    expect(view.container.querySelector('canvas')?.style.height).toBe('3200px');
    expect(view.container.querySelector('canvas')?.width).toBe(1500);
    expect(file.read).toHaveBeenCalledTimes(1);
    expect(getDocument).toHaveBeenCalledTimes(1);
    expect(destroy).not.toHaveBeenCalled();
    view.unmount();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it.each([800, 9000])(
    'caps visible pixels and dimensions while keeping the CSS aspect (%i)',
    async (height) => {
      width = 3000;
      vi.stubGlobal('devicePixelRatio', 4);
      const page = makePage();
      page.getViewport.mockImplementation(({ scale }) => ({
        width: 600 * scale,
        height: height * scale,
      }));
      getDocument.mockReturnValue({
        promise: Promise.resolve({ numPages: 1, getPage: async () => page }),
        destroy: vi.fn(async () => undefined),
      });
      const { container } = render(
        <PdfPage blob={makeBlob().blob} pageNumber={1} onPageCount={vi.fn()} />,
      );
      await waitFor(() => expect(page.render).toHaveBeenCalledOnce());
      const canvas = container.querySelector('canvas')!;
      expect(canvas.width * canvas.height).toBeLessThanOrEqual(8_000_000);
      expect(Math.max(canvas.width, canvas.height)).toBeLessThanOrEqual(4096);
      expect(canvas.style.width).toBe('3000px');
      expect(canvas.style.height).toBe(String(5 * height) + 'px');
    },
  );

  it('paints a prepared adjacent page before the next frame and releases its bitmap', async () => {
    const first = makePage();
    const second = makePage();
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    const getPage = vi.fn(async (number: number) => (number === 1 ? first : second));
    getDocument.mockReturnValue({
      promise: Promise.resolve({ numPages: 2, getPage }),
      destroy: vi.fn(async () => undefined),
    });
    const { blob } = makeBlob();
    const count = vi.fn();
    const view = render(<PdfPage blob={blob} pageNumber={1} onPageCount={count} prepareAdjacent />);
    await waitFor(() => expect(second.cleanup).toHaveBeenCalledOnce());
    view.rerender(<PdfPage blob={blob} pageNumber={2} onPageCount={count} prepareAdjacent />);
    expect(drawImage).toHaveBeenCalledOnce();
    const cached = drawImage.mock.calls[0]![0] as HTMLCanvasElement;
    expect(cached.isConnected).toBe(false);
    expect(cached.width).toBe(0);
    expect(view.container.querySelector('canvas')?.width).toBe(1600);
    expect(second.render).toHaveBeenCalledTimes(1);
    expect(getDocument).toHaveBeenCalledOnce();
  });

  it('preserves the last complete sheet and hides incoming marks when a turn was not prefetched', async () => {
    const first = makePage(),
      next = makePage(),
      pending = deferred<void>();
    next.render.mockReturnValueOnce({ promise: pending.promise, cancel: vi.fn() });
    getDocument.mockReturnValue({
      promise: Promise.resolve({
        numPages: 3,
        getPage: async (n: number) => (n === 1 ? first : next),
      }),
      destroy: vi.fn(async () => undefined),
    });
    const props = { blob: makeBlob().blob, onPageCount: vi.fn() };
    const view = render(<PdfPage {...props} pageNumber={1} />);
    const visible = view.container.querySelector('canvas')!;
    await waitFor(() => expect(visible).not.toHaveAttribute('data-render-pending'));
    view.rerender(<PdfPage {...props} pageNumber={3} />);
    await waitFor(() => expect(next.render).toHaveBeenCalledOnce());
    expect(visible).toHaveAttribute('aria-label', 'PDF 1페이지');
    expect(visible).toHaveAttribute('data-retaining-page', 'true');
    expect(next.render.mock.calls[0]![0].canvas).not.toBe(visible);
    await act(async () => pending.resolve());
    expect(visible).toHaveAttribute('aria-label', 'PDF 3페이지');
    expect(visible).not.toHaveAttribute('data-retaining-page');
  });

  it('retains the visible sheet through rotation and releases the cancelled resize buffer', async () => {
    const page = makePage();
    getDocument.mockReturnValue({
      promise: Promise.resolve({ numPages: 1, getPage: async () => page }),
      destroy: vi.fn(async () => undefined),
    });
    const view = render(<PdfPage blob={makeBlob().blob} pageNumber={1} onPageCount={vi.fn()} />);
    const visible = view.container.querySelector('canvas')!;
    await waitFor(() => expect(visible).not.toHaveAttribute('data-render-pending'));
    const originalWidth = visible.width;
    const pending = deferred<void>();
    const cancel = vi.fn(() => pending.reject(new Error('cancelled')));
    page.render.mockReturnValueOnce({ promise: pending.promise, cancel });
    act(() => {
      width = 365;
      resize();
    });
    await waitFor(() => expect(page.render).toHaveBeenCalledTimes(2));
    const rotating = page.render.mock.calls[1]![0].canvas;
    expect(rotating).not.toBe(visible);
    expect(rotating.width).toBe(730);
    expect(visible.width).toBe(originalWidth);
    act(() => {
      width = 706;
      resize();
    });
    await waitFor(() => expect(visible.width).toBe(1412));
    expect(cancel).toHaveBeenCalledOnce();
    expect(rotating.width).toBe(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps an explicitly predicted large turn readable until a full raster replaces its bounded preview', async () => {
    const first = makePage(),
      second = makePage();
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    getDocument.mockReturnValue({
      promise: Promise.resolve({
        numPages: 2,
        getPage: async (n: number) => (n === 1 ? first : second),
      }),
      destroy: vi.fn(async () => undefined),
    });
    width = 1500;
    const props = { blob: makeBlob().blob, onPageCount: vi.fn(), prepareAdjacent: true };
    const view = render(<PdfPage {...props} pageNumber={1} preparePage={2} />);
    await waitFor(() => expect(second.cleanup).toHaveBeenCalledOnce());
    const preview = second.render.mock.calls[0]![0].canvas;
    const pixels = preview.width * preview.height;
    expect(pixels).toBeGreaterThan(3500000);
    expect(pixels).toBeLessThanOrEqual(4000000);
    const finishing = deferred<void>();
    second.render.mockReturnValueOnce({ promise: finishing.promise, cancel: vi.fn() });
    view.rerender(<PdfPage {...props} pageNumber={2} />);
    const visible = view.container.querySelector('canvas')!;
    expect(drawImage).toHaveBeenCalledWith(preview, 0, 0);
    expect(visible.width * visible.height).toBe(pixels);
    expect(preview.width).toBe(0);
    await waitFor(() => expect(second.render).toHaveBeenCalledTimes(2));
    const full = second.render.mock.calls[1]![0].canvas;
    expect(full).not.toBe(visible);
    expect(full.width * full.height).toBeGreaterThan(4000000);
    expect(visible.width * visible.height).toBe(pixels);
    await act(async () => finishing.resolve());
    expect(drawImage).toHaveBeenCalledWith(full, 0, 0);
    expect(visible.width * visible.height).toBeGreaterThan(4000000);
    expect(full.width).toBe(0);
  });

  it('keeps oversized and failed speculative pages available through normal navigation', async () => {
    const first = makePage();
    const second = makePage();
    const getPage = vi.fn(async (number: number) => (number === 1 ? first : second));
    getDocument.mockReturnValue({
      promise: Promise.resolve({ numPages: 2, getPage }),
      destroy: vi.fn(async () => undefined),
    });
    const { blob } = makeBlob();
    const count = vi.fn();
    width = 1500;
    const view = render(<PdfPage blob={blob} pageNumber={1} onPageCount={count} prepareAdjacent />);
    await waitFor(() => expect(second.cleanup).toHaveBeenCalledOnce());
    expect(second.render).not.toHaveBeenCalled();
    view.rerender(<PdfPage blob={blob} pageNumber={2} onPageCount={count} prepareAdjacent />);
    await waitFor(() => expect(second.render).toHaveBeenCalledOnce());
    width = 400;
    first.render.mockImplementationOnce(() => ({
      promise: Promise.reject(new Error('speculative render failed')),
      cancel: vi.fn(),
    }));
    act(() => resize());
    await waitFor(() => expect(first.render).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).toBeNull();
    view.rerender(<PdfPage blob={blob} pageNumber={1} onPageCount={count} prepareAdjacent />);
    await waitFor(() => expect(first.render).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('redirects a prepared page at a repeat without repainting the page being played', async () => {
    const pages = Array.from({ length: 5 }, () => makePage());
    const pdf = { numPages: 5, getPage: vi.fn(async (n: number) => pages[n - 1]!) };
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    getDocument.mockReturnValue({
      promise: Promise.resolve(pdf),
      destroy: vi.fn(async () => undefined),
    });
    const props = { blob: makeBlob().blob, onPageCount: vi.fn(), prepareAdjacent: true };
    const view = render(<PdfPage {...props} pageNumber={2} />);
    await waitFor(() => expect(pages[2]!.cleanup).toHaveBeenCalledOnce());
    const unused = pages[2]!.render.mock.calls[0]![0].canvas;
    view.rerender(<PdfPage {...props} pageNumber={2} preparePage={5} />);
    await waitFor(() => expect(pages[4]!.cleanup).toHaveBeenCalledOnce());
    expect(unused.width).toBe(0);
    expect(pages[1]!.render).toHaveBeenCalledOnce();
    expect(drawImage).not.toHaveBeenCalled();
    view.rerender(<PdfPage {...props} pageNumber={5} preparePage={2} />);
    expect(drawImage).toHaveBeenCalledOnce();
    expect(pages[4]!.render).toHaveBeenCalledOnce();
    await waitFor(() => expect(pages[1]!.render).toHaveBeenCalledTimes(2));
    expect(pages[3]!.render).not.toHaveBeenCalled();
  });

  it('cancels and releases an in-progress adjacent bitmap when the document changes', async () => {
    const first = makePage();
    const pendingPage = makePage();
    const nextFile = makePage();
    const deferredRender = deferred<void>();
    const cancel = vi.fn(() => deferredRender.reject(new Error('cancelled')));
    pendingPage.render.mockReturnValue({ promise: deferredRender.promise, cancel });
    const destroy = vi.fn(async () => undefined);
    getDocument
      .mockReturnValueOnce({
        promise: Promise.resolve({
          numPages: 2,
          getPage: async (number: number) => (number === 1 ? first : pendingPage),
        }),
        destroy,
      })
      .mockReturnValueOnce({
        promise: Promise.resolve({ numPages: 1, getPage: async () => nextFile }),
        destroy: vi.fn(async () => undefined),
      });
    const count = vi.fn();
    const view = render(
      <PdfPage blob={makeBlob().blob} pageNumber={1} onPageCount={count} prepareAdjacent />,
    );
    await waitFor(() => expect(pendingPage.render).toHaveBeenCalledOnce());
    const bitmap = pendingPage.render.mock.calls[0]![0].canvas;
    expect(bitmap.width).toBe(1600);
    view.rerender(
      <PdfPage blob={makeBlob().blob} pageNumber={1} onPageCount={count} prepareAdjacent />,
    );
    await waitFor(() => expect(nextFile.cleanup).toHaveBeenCalledOnce());
    expect(cancel).toHaveBeenCalledOnce();
    expect(destroy).toHaveBeenCalledOnce();
    expect(pendingPage.cleanup).toHaveBeenCalledOnce();
    expect(bitmap.width).toBe(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('cancels a pending render before reusing the canvas, without displaying an error', async () => {
    const page = makePage();
    const pending = deferred<void>();
    const cancel = vi.fn(() => pending.reject(new Error('render cancelled')));
    page.render.mockReturnValueOnce({ promise: pending.promise, cancel });
    getDocument.mockReturnValue({
      promise: Promise.resolve({ numPages: 2, getPage: async () => page }),
      destroy: vi.fn(async () => undefined),
    });
    const { blob } = makeBlob();
    const count = vi.fn();
    const view = render(<PdfPage blob={blob} pageNumber={1} onPageCount={count} />);
    await waitFor(() => expect(page.render).toHaveBeenCalledTimes(1));
    view.rerender(<PdfPage blob={blob} pageNumber={2} onPageCount={count} />);
    await waitFor(() => expect(page.render).toHaveBeenCalledTimes(2));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(page.cleanup).toHaveBeenCalledTimes(2);
  });

  it('does not draw an obsolete page that finishes loading after navigation', async () => {
    const oldPage = makePage();
    const currentPage = makePage();
    const pending = deferred<ReturnType<typeof makePage>>();
    const getPage = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(currentPage);
    getDocument.mockReturnValue({
      promise: Promise.resolve({ numPages: 2, getPage }),
      destroy: vi.fn(async () => undefined),
    });
    const { blob } = makeBlob();
    const count = vi.fn();
    const view = render(<PdfPage blob={blob} pageNumber={1} onPageCount={count} />);
    await waitFor(() => expect(getPage).toHaveBeenCalledTimes(1));
    view.rerender(<PdfPage blob={blob} pageNumber={2} onPageCount={count} />);
    await waitFor(() => expect(currentPage.render).toHaveBeenCalledTimes(1));
    await act(async () => pending.resolve(oldPage));
    expect(oldPage.render).not.toHaveBeenCalled();
    expect(oldPage.cleanup).toHaveBeenCalledTimes(1);
  });

  it('destroys a replaced loading document and ignores its late completion', async () => {
    const page = makePage();
    const pdf = { numPages: 2, getPage: vi.fn(async () => page) };
    const pending = deferred<typeof pdf>();
    const destroyOld = vi.fn(async () => undefined);
    const destroyNew = vi.fn(async () => undefined);
    getDocument
      .mockReturnValueOnce({ promise: pending.promise, destroy: destroyOld })
      .mockReturnValueOnce({ promise: Promise.resolve(pdf), destroy: destroyNew });
    const count = vi.fn();
    const view = render(<PdfPage blob={makeBlob().blob} pageNumber={1} onPageCount={count} />);
    await waitFor(() => expect(getDocument).toHaveBeenCalledTimes(1));
    view.rerender(<PdfPage blob={makeBlob().blob} pageNumber={1} onPageCount={count} />);
    await waitFor(() => expect(page.render).toHaveBeenCalledTimes(1));
    await act(async () => pending.resolve(pdf));
    expect(destroyOld).toHaveBeenCalledTimes(1);
    expect(count).toHaveBeenCalledTimes(1);
    expect(page.render).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(destroyNew).toHaveBeenCalledTimes(1);
  });

  it('releases a failed document and reloads on an explicit retry', async () => {
    const destroy = vi.fn(async () => undefined);
    const page = makePage();
    getDocument
      .mockImplementationOnce(() => ({
        promise: Promise.reject(new Error('invalid PDF')),
        destroy,
      }))
      .mockImplementationOnce(() => ({
        promise: Promise.resolve({ numPages: 1, getPage: async () => page }),
        destroy: vi.fn(async () => undefined),
      }));
    const file = makeBlob();
    render(<PdfPage blob={file.blob} pageNumber={1} onPageCount={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid PDF');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(page.render).toHaveBeenCalledTimes(1));
    expect(file.read).toHaveBeenCalledTimes(2);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
