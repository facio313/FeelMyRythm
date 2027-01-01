import { Button } from '@feelmyrythm/ui';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

const maxPreparedPixels = 4_000_000;
const maxVisiblePixels = 8_000_000;
const maxCanvasSide = 4096;

function pageFrame(
  page: PDFPageProxy,
  width: number,
  ratio: number,
  pixelBudget = maxVisiblePixels,
) {
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(2.5, width / base.width) });
  if (!(
    viewport.width > 0 &&
    viewport.height > 0 &&
    Number.isFinite(viewport.width * viewport.height)
  )) {
    throw new Error('이 PDF의 페이지 크기를 확인할 수 없습니다.');
  }
  const density = Math.min(
    ratio,
    maxCanvasSide / Math.max(viewport.width, viewport.height),
    Math.sqrt(pixelBudget / (viewport.width * viewport.height)),
  );
  // Cancelling the page scale can leave an exact pixel one ULP below its
  // integer boundary (e.g. 365 CSS pixels at 2x became 729). Preserve the edge.
  const pixels = (side: number) => {
    const value = side * density;
    return Math.max(1, Math.floor(value + value * Number.EPSILON));
  };
  return {
    viewport,
    density,
    pixelsWide: pixels(viewport.width),
    pixelsHigh: pixels(viewport.height),
    cssHeight: (width * base.height) / base.width,
  };
}

function paintPage(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement,
  frame: ReturnType<typeof pageFrame>,
) {
  canvas.width = frame.pixelsWide;
  canvas.height = frame.pixelsHigh;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('PDF canvas를 준비하지 못했습니다.');
  return page.render({
    canvas,
    canvasContext: context,
    viewport: frame.viewport,
    transform: [frame.density, 0, 0, frame.density, 0, 0],
  });
}

function copyBitmap(canvas: HTMLCanvasElement, bitmap: HTMLCanvasElement) {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('PDF canvas를 준비하지 못했습니다.');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  context.drawImage(bitmap, 0, 0);
}

function releaseBitmap(canvas: HTMLCanvasElement) {
  canvas.width = 0;
  canvas.height = 0;
}

export function PdfPage({
  blob,
  pageNumber,
  prepareAdjacent = false,
  preparePage,
  onPageCount,
  onRender,
}: {
  blob: Blob;
  pageNumber: number;
  prepareAdjacent?: boolean;
  preparePage?: number | undefined;
  onPageCount: (count: number) => void;
  onRender?: (blob: Blob, success: boolean) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const displayed = useRef<{ pdf: PDFDocumentProxy; page: number } | null>(null);
  const prepared = useRef<{
    pdf: PDFDocumentProxy;
    pageNumber: number;
    width: number;
    ratio: number;
    cssHeight: number;
    bitmap: HTMLCanvasElement;
    preview: boolean;
  } | null>(null);
  const [document, setDocument] = useState<{
    blob: Blob;
    attempt: number;
    pdf: PDFDocumentProxy;
  }>();
  const [renderError, setRenderError] = useState<string>();
  const [renderAttempt, setRenderAttempt] = useState(0);
  const [sizeRevision, setSizeRevision] = useState(0);
  const [painted, setPainted] = useState<{
    pdf: PDFDocumentProxy;
    page: number;
    width: number;
    ratio: number;
    sizeRevision: number;
    preview?: boolean;
  }>();
  const pdf = document?.blob === blob && document.attempt === renderAttempt ? document.pdf : null;

  // The document owns its worker. Page changes and layout changes only render a
  // page; they must not reread/transfer the entire Blob or create another worker.
  useEffect(() => {
    let cancelled = false;
    let destroy: (() => Promise<void>) | undefined;
    void (async () => {
      try {
        const [data, { GlobalWorkerOptions, getDocument }, pdfWorker] = await Promise.all([
          blob.arrayBuffer(),
          import('pdfjs-dist'),
          import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
        ]);
        if (cancelled) return;
        GlobalWorkerOptions.workerSrc = pdfWorker.default;
        const task = getDocument({ data });
        destroy = () => task.destroy();
        const loaded = await task.promise;
        if (!cancelled) {
          setRenderError(undefined);
          setDocument({ blob, attempt: renderAttempt, pdf: loaded });
        }
      } catch (error) {
        if (!cancelled) {
          setRenderError(error instanceof Error ? error.message : 'PDF를 불러오지 못했습니다.');
        }
      }
    })();
    return () => {
      cancelled = true;
      void destroy?.().catch((error: unknown) => console.error('PDF cleanup failed', error));
    };
  }, [blob, renderAttempt]);

  useEffect(() => {
    if (renderError) onRender?.(blob, false);
    else if (pdf && painted?.pdf === pdf) onRender?.(blob, true);
  }, [blob, pdf, painted, renderError, onRender]);

  useLayoutEffect(() => {
    if (pdf) onPageCount(pdf.numPages);
  }, [pdf, onPageCount]);

  useEffect(() => {
    const parent = canvasRef.current?.parentElement;
    if (!parent) return;
    let width = parent.clientWidth;
    let ratio = window.devicePixelRatio || 1;
    const resize = () => {
      const nextWidth = parent.clientWidth;
      const nextRatio = window.devicePixelRatio || 1;
      if (nextWidth === width && nextRatio === ratio) return;
      width = nextWidth;
      ratio = nextRatio;
      setSizeRevision((revision) => revision + 1);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(parent);
    window.addEventListener('resize', resize);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', resize);
    };
  }, []);

  useLayoutEffect(() => {
    return () => {
      if (prepared.current) releaseBitmap(prepared.current.bitmap);
      prepared.current = null;
    };
  }, [pdf, sizeRevision, prepareAdjacent]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const width = canvas?.parentElement?.clientWidth ?? 0;
    if (!canvas || !pdf || width <= 0) return;
    const ratio = window.devicePixelRatio || 1;
    const current = Math.max(1, Math.min(pageNumber, pdf.numPages));
    let cancelled = false;
    let task: RenderTask | undefined;

    void (async () => {
      try {
        const cached = prepared.current;
        prepared.current = null;
        let copied = false;
        let preview = false;
        if (cached) {
          try {
            if (
              cached.pdf === pdf &&
              cached.pageNumber === current &&
              cached.width === width &&
              cached.ratio === ratio
            ) {
              canvas.style.width = `${width}px`;
              canvas.style.height = `${cached.cssHeight}px`;
              copyBitmap(canvas, cached.bitmap);
              displayed.current = { pdf, page: current };
              copied = true;
              preview = cached.preview;
              if (preview)
                setPainted({ pdf, page: current, width, ratio, sizeRevision, preview: true });
            }
          } finally {
            releaseBitmap(cached.bitmap);
          }
        }
        if (!copied || preview) {
          const page = await pdf.getPage(current);
          try {
            if (cancelled) return;
            const frame = pageFrame(page, width, ratio);
            // Keep the last complete sheet while resizing or recovering a missed
            // prediction. A pending turn must not place new marks on that sheet.
            const retained = displayed.current?.pdf === pdf;
            const sizeCanvas = () => {
              canvas.style.width = `${width}px`;
              canvas.style.height = `${frame.cssHeight}px`;
            };
            if (!retained || displayed.current?.page === current) sizeCanvas();
            const target = retained ? window.document.createElement('canvas') : canvas;
            if (!retained) displayed.current = null;
            try {
              task = paintPage(page, target, frame);
              await task.promise;
              if (!cancelled && target !== canvas) {
                sizeCanvas();
                copyBitmap(canvas, target);
              }
            } finally {
              if (target !== canvas) releaseBitmap(target);
            }
          } finally {
            page.cleanup();
          }
        }
        if (cancelled) return;
        setRenderError(undefined);
        displayed.current = { pdf, page: current };
        setPainted({ pdf, page: current, width, ratio, sizeRevision });
      } catch (error) {
        if (!cancelled) {
          setRenderError(error instanceof Error ? error.message : 'PDF를 렌더링하지 못했습니다.');
        }
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, pageNumber, sizeRevision]);

  useLayoutEffect(() => {
    if (
      !pdf ||
      !prepareAdjacent ||
      !painted ||
      painted.pdf !== pdf ||
      painted.preview ||
      painted.sizeRevision !== sizeRevision ||
      painted.page !== pageNumber
    )
      return;
    const { width, ratio, page: current } = painted;
    const neighbor =
      preparePage !== undefined &&
      Number.isInteger(preparePage) &&
      preparePage > 0 &&
      preparePage <= pdf.numPages &&
      preparePage !== current
        ? preparePage
        : current < pdf.numPages
          ? current + 1
          : current - 1;
    if (neighbor < 1) return;
    if (prepared.current) {
      if (
        prepared.current.pageNumber === neighbor &&
        prepared.current.pdf === pdf &&
        prepared.current.width === width &&
        prepared.current.ratio === ratio
      )
        return;
      releaseBitmap(prepared.current.bitmap);
      prepared.current = null;
    }
    let cancelled = false;
    let task: RenderTask | undefined;
    let cancelIdle: (() => void) | undefined;

    async function prepare(document: PDFDocumentProxy) {
      let bitmap: HTMLCanvasElement | undefined;
      try {
        const page = await document.getPage(neighbor);
        try {
          if (cancelled) return;
          const full = pageFrame(page, width, ratio);
          const preview = full.pixelsWide * full.pixelsHigh > maxPreparedPixels;
          // Large pages only get an extra bitmap for an explicitly predicted playback turn.
          if (preview && preparePage !== neighbor) return;
          const frame = preview ? pageFrame(page, width, ratio, maxPreparedPixels) : full;
          bitmap = window.document.createElement('canvas');
          task = paintPage(page, bitmap, frame);
          await task.promise;
          if (!cancelled) {
            prepared.current = {
              pdf: document,
              pageNumber: neighbor,
              width,
              ratio,
              cssHeight: frame.cssHeight,
              bitmap,
              preview,
            };
            bitmap = undefined;
          }
        } finally {
          page.cleanup();
        }
      } catch {
        // A speculative page can fail independently. Opening it uses the normal error and retry UI.
      } finally {
        if (bitmap) releaseBitmap(bitmap);
      }
    }

    const start = () => {
      if (!cancelled) void prepare(pdf);
    };
    if (preparePage === neighbor) {
      start();
    } else if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(start, { timeout: 250 });
      cancelIdle = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(start, 0);
      cancelIdle = () => window.clearTimeout(id);
    }
    return () => {
      cancelled = true;
      cancelIdle?.();
      task?.cancel();
    };
  }, [pdf, painted, pageNumber, prepareAdjacent, preparePage, sizeRevision]);

  const visiblePage = painted?.pdf === pdf ? painted.page : pageNumber;
  return (
    <>
      {renderError ? (
        <div className="score-render-error" role="alert">
          <strong>PDF 페이지를 표시하지 못했습니다.</strong>
          <span>{renderError}</span>
          <Button
            onClick={() => {
              setRenderError(undefined);
              setRenderAttempt((current) => current + 1);
            }}
          >
            다시 시도
          </Button>
        </div>
      ) : null}
      <canvas
        ref={canvasRef}
        className="score-canvas"
        data-render-pending={
          !pdf ||
          painted?.pdf !== pdf ||
          painted.page !== pageNumber ||
          painted.preview ||
          painted.sizeRevision !== sizeRevision ||
          undefined
        }
        data-retaining-page={visiblePage !== pageNumber || undefined}
        aria-label={`PDF ${visiblePage}페이지`}
        aria-busy={visiblePage !== pageNumber || undefined}
        hidden={Boolean(renderError)}
      />
    </>
  );
}
