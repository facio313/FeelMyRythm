import {
  PDFDocument,
  PDFName,
  PDFNumber,
  type PDFPage,
  type PDFImage,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
  setStrokingRgbColor,
  setLineWidth,
  setLineJoin,
  setLineCap,
  LineCapStyle,
  LineJoinStyle,
  moveTo,
  lineTo,
  stroke,
} from 'pdf-lib';
import type { LocalMeasureMap } from './localDb';
import type { VersionedAnnotation } from './scoreApi';
import { penPoints, projectMeasureAnnotations } from './scoreAnnotations';

type Region = LocalMeasureMap['regions'][number];
type Mark = {
  annotation: VersionedAnnotation;
  page: number;
  x: number;
  y: number;
  transferred: boolean;
};
type Matrix = [number, number, number, number, number, number];

function edges(box: { x: number; y: number; width: number; height: number }) {
  return {
    left: Math.min(box.x, box.x + box.width),
    right: Math.max(box.x, box.x + box.width),
    bottom: Math.min(box.y, box.y + box.height),
    top: Math.max(box.y, box.y + box.height),
  };
}

function displayBox(page: PDFPage) {
  const media = edges(page.getMediaBox());
  const crop = edges(page.getCropBox());
  let x = Math.max(media.left, crop.left);
  let y = Math.max(media.bottom, crop.bottom);
  let right = Math.min(media.right, crop.right);
  let top = Math.min(media.top, crop.top);
  if (right <= x || top <= y) {
    x = media.left;
    y = media.bottom;
    right = media.right;
    top = media.top;
  }
  const rotation = ((page.getRotation().angle % 360) + 360) % 360;
  // The app's normalized points use the top-left of the visible, rotated crop box.
  // Draw in its bottom-left coordinate system, then rotate back into the PDF page.
  const transforms: Record<number, Matrix> = {
    0: [1, 0, 0, 1, x, y],
    90: [0, 1, -1, 0, right, y],
    180: [-1, 0, 0, -1, right, top],
    270: [0, -1, 1, 0, x, top],
  };
  const transform = transforms[rotation];
  if (!transform) throw new Error('이 PDF의 페이지 회전을 읽을 수 없습니다.');
  const side = rotation === 90 || rotation === 270;
  const unit = page.node.lookupMaybe(PDFName.of('UserUnit'), PDFNumber)?.asNumber() ?? 1;
  return {
    width: side ? top - y : right - x,
    height: side ? right - x : top - y,
    transform,
    unit: unit > 0 ? unit : 1,
  };
}

const LABEL_FONT_SIZE = 96;
const FONT = `600 ${LABEL_FONT_SIZE}px system-ui, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif`;
interface Label {
  image: PDFImage;
  left: number;
  descent: number;
}

async function labelImage(
  pdf: PDFDocument,
  text: string,
  stamp: boolean,
  outline: boolean,
  maxWidth: number,
): Promise<Label> {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('표시 글자를 그릴 수 없습니다.');
  ctx.font = FONT;
  const metric = ctx.measureText(text);
  const pad = outline ? 12 : 2;
  const left = Math.ceil(Math.max(0, metric.actualBoundingBoxLeft)) + pad;
  const ascent = Math.ceil(metric.actualBoundingBoxAscent) + pad;
  const descent = Math.ceil(metric.actualBoundingBoxDescent) + pad;
  // Bound the label to the part visible on the page even for a long pasted note.
  canvas.width = Math.max(
    1,
    Math.ceil(Math.min(metric.actualBoundingBoxRight, maxWidth)) + left + pad,
  );
  canvas.height = Math.max(1, ascent + descent);
  ctx.font = FONT;
  ctx.textBaseline = 'alphabetic';
  if (outline) {
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 12;
    ctx.lineJoin = 'round';
    ctx.strokeText(text, left, ascent);
  }
  ctx.fillStyle = stamp ? '#2c5db5' : '#b3261e';
  ctx.fillText(text, left, ascent);
  const image = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('표시 글자를 PDF에 넣지 못했습니다.'))),
      'image/png',
    ),
  );
  return { image: await pdf.embedPng(await image.arrayBuffer()), left, descent };
}

interface ExportOptions {
  source: Blob;
  scoreId: string;
  annotations: readonly VersionedAnnotation[];
  regions: readonly Region[];
  offset: number;
  includePrivate: boolean;
  projectUserId: string | undefined;
  signal: AbortSignal;
}

export async function exportAnnotatedPdf({
  source,
  scoreId,
  annotations,
  regions,
  offset,
  includePrivate,
  projectUserId,
  signal,
}: ExportOptions): Promise<{ blob: Blob; count: number }> {
  signal.throwIfAborted();
  const allowed = annotations.filter(
    (a) =>
      (projectUserId !== undefined || a.scoreId === scoreId) &&
      (a.scope === 'project' ||
        (a.scope === 'private' &&
          includePrivate &&
          (projectUserId === undefined || a.authorId === projectUserId))),
  );
  const pages = new Map<number, Mark[]>();
  const add = (mark: Mark) => {
    const list = pages.get(mark.page) ?? [];
    list.push(mark);
    pages.set(mark.page, list);
  };
  for (const a of allowed) {
    if (a.scoreId !== scoreId || a.payload.anchorType === 'measure') continue;
    add({
      annotation: a,
      page: a.page,
      x: Number(a.payload.x ?? 0),
      y: Number(a.payload.y ?? 0),
      transferred: false,
    });
  }
  for (const mark of projectMeasureAnnotations(allowed, regions, offset))
    add({ ...mark, transferred: true });
  const pdf = await PDFDocument.load(await source.arrayBuffer(), { updateMetadata: false });
  const labels = new Map<string, Label>();
  let count = 0;
  for (const [number, marks] of pages) {
    signal.throwIfAborted();
    if (!Number.isInteger(number) || number < 1 || number > pdf.getPageCount()) continue;
    const page = pdf.getPage(number - 1);
    const { width, height, transform, unit } = displayBox(page);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...transform));
    for (const { annotation, x, y, transferred } of marks) {
      if (annotation.kind === 'pen') {
        const points = penPoints(annotation.payload);
        const first = points[0];
        if (!first || points.length < 2) continue;
        const color =
          annotation.scope === 'project' ? ([44, 93, 181] as const) : ([179, 38, 30] as const);
        page.pushOperators(
          setStrokingRgbColor(color[0] / 255, color[1] / 255, color[2] / 255),
          setLineWidth(2.25 / unit),
          setLineCap(LineCapStyle.Round),
          setLineJoin(LineJoinStyle.Round),
          moveTo(first.x * width, (1 - first.y) * height),
        );
        for (let i = 1; i < points.length; i += 512)
          page.pushOperators(
            ...points.slice(i, i + 512).map((p) => lineTo(p.x * width, (1 - p.y) * height)),
          );
        page.pushOperators(stroke());
        count++;
        continue;
      }
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) continue;
      const value = annotation.payload.text;
      const text =
        typeof value === 'string' || typeof value === 'number'
          ? String(value).replace(/\s+/g, ' ').trim()
          : '';
      if (!text) continue;
      const stamp = annotation.kind === 'stamp';
      const size = stamp ? 0.035 : 0.025;
      const maxWidth = Math.ceil(((1 - x) * LABEL_FONT_SIZE) / size);
      const key = JSON.stringify([text, stamp, transferred, maxWidth]);
      let label = labels.get(key);
      if (!label) {
        label = await labelImage(pdf, text, stamp, transferred, maxWidth);
        labels.set(key, label);
      }
      const dx = (width * size) / LABEL_FONT_SIZE,
        dy = (height * size) / LABEL_FONT_SIZE;
      page.drawImage(label.image, {
        x: x * width - label.left * dx,
        y: (1 - y) * height - label.descent * dy,
        width: label.image.width * dx,
        height: label.image.height * dy,
      });
      count++;
    }
    page.pushOperators(popGraphicsState());
  }
  signal.throwIfAborted();
  const bytes = await pdf.save({ updateFieldAppearances: false, addDefaultPage: false });
  return { blob: new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), count };
}
