import { Button } from '@feelmyrythm/ui';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

const maxPreparedPixels = 4_000_000;

function pageFrame(page: PDFPageProxy, width: number, ratio: number) {
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(2.5, width / base.width) });
  return {
    viewport,
    pixelsWide: Math.round(viewport.width * ratio),
    pixelsHigh: Math.round(viewport.height * ratio),
    cssHeight: (width * base.height) / base.width,
  };
}

function paintPage(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement,
  frame: ReturnType<typeof pageFrame>,
  ratio: number,
) {
  canvas.width = frame.pixelsWide;
  canvas.height = frame.pixelsHigh;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('PDF canvas를 준비하지 못했습니다.');
  return page.render({
    canvas,
    canvasContext: context,
    viewport: frame.viewport,
    transform: [ratio, 0, 0, ratio, 0, 0],
  });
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
}: {
  blob: Blob;
  pageNumber: number;
  prepareAdjacent?: boolean;
  preparePage?: number | undefined;
  onPageCount: (count: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const prepared = useRef<{
    pdf: PDFDocumentProxy;
    pageNumber: number;
    width: number;
    ratio: number;
    cssHeight: number;
    bitmap: HTMLCanvasElement;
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
        if (cached) {
          try {
            if (
              cached.pdf === pdf &&
              cached.pageNumber === current &&
              cached.width === width &&
              cached.ratio === ratio
            ) {
              const context = canvas.getContext('2d');
              if (context) {
                canvas.width = cached.bitmap.width;
                canvas.height = cached.bitmap.height;
                canvas.style.width = `${width}px`;
                canvas.style.height = `${cached.cssHeight}px`;
                context.drawImage(cached.bitmap, 0, 0);
                copied = true;
              }
            }
          } finally {
            releaseBitmap(cached.bitmap);
          }
        }
        if (!copied) {
          const page = await pdf.getPage(current);
          try {
            if (cancelled) return;
            const frame = pageFrame(page, width, ratio);
            canvas.style.width = `${width}px`;
            canvas.style.height = `${frame.cssHeight}px`;
            task = paintPage(page, canvas, frame, ratio);
            await task.promise;
          } finally {
            page.cleanup();
          }
        }
        if (cancelled) return;
        setRenderError(undefined);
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
    let cancelIdle: () => void;

    async function prepare(document: PDFDocumentProxy) {
      let bitmap: HTMLCanvasElement | undefined;
      try {
        const page = await document.getPage(neighbor);
        try {
          if (cancelled) return;
          const frame = pageFrame(page, width, ratio);
          if (frame.pixelsWide * frame.pixelsHigh > maxPreparedPixels) return;
          bitmap = window.document.createElement('canvas');
          task = paintPage(page, bitmap, frame, ratio);
          await task.promise;
          if (!cancelled) {
            prepared.current = {
              pdf: document,
              pageNumber: neighbor,
              width,
              ratio,
              cssHeight: frame.cssHeight,
              bitmap,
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
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(start, { timeout: 250 });
      cancelIdle = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(start, 0);
      cancelIdle = () => window.clearTimeout(id);
    }
    return () => {
      cancelled = true;
      cancelIdle();
      task?.cancel();
    };
  }, [pdf, painted, pageNumber, prepareAdjacent, preparePage, sizeRevision]);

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
        aria-label={`PDF ${pageNumber}페이지`}
        hidden={Boolean(renderError)}
      />
    </>
  );
}
