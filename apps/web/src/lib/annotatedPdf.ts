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
import { penStrokes, projectMeasureAnnotations } from './scoreAnnotations';
import { exportedMarks, reportMarks } from './annotatedPdfMarks';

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
  wrapped: boolean;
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
  const pad = outline ? 12 : 2;
  const lines: string[] = [];
  let line = '';
  for (const glyph of text) {
    const test = ctx.measureText(line + glyph);
    if (
      line &&
      Math.max(test.width, test.actualBoundingBoxLeft + test.actualBoundingBoxRight) + 2 * pad >
        maxWidth
    ) {
      lines.push(line);
      line = '';
    }
    line += glyph;
  }
  lines.push(line);
  const metrics = lines.map((value) => ctx.measureText(value));
  const left = Math.ceil(Math.max(0, ...metrics.map((m) => m.actualBoundingBoxLeft))) + pad;
  const ascent = Math.ceil(Math.max(0, ...metrics.map((m) => m.actualBoundingBoxAscent))) + pad;
  const descent = Math.ceil(Math.max(0, ...metrics.map((m) => m.actualBoundingBoxDescent))) + pad;
  const leading = Math.max(LABEL_FONT_SIZE * 1.2, ascent + descent);
  const naturalHeight = ascent + descent + leading * (lines.length - 1);
  const scale = Math.min(1, 3800 / naturalHeight);
  const naturalWidth =
    Math.ceil(Math.max(1, ...metrics.map((m) => m.actualBoundingBoxRight))) + left + pad;
  canvas.width = Math.max(1, Math.ceil(naturalWidth * scale));
  canvas.height = Math.max(1, Math.ceil(naturalHeight * scale));
  ctx.scale(scale, scale);
  ctx.font = FONT;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = stamp ? '#2c5db5' : '#b3261e';
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 12;
  ctx.lineJoin = 'round';
  for (const [i, value] of lines.entries()) {
    const baseline = ascent + leading * i;
    if (outline) ctx.strokeText(value, left, baseline);
    ctx.fillText(value, left, baseline);
  }
  const image = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('표시 글자를 PDF에 넣지 못했습니다.'))),
      'image/png',
    ),
  );
  return {
    image: await pdf.embedPng(await image.arrayBuffer()),
    left: left * scale,
    descent: (naturalHeight - ascent) * scale,
    wrapped: lines.length > 1,
  };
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
}: ExportOptions) {
  signal.throwIfAborted();
  const allowed = exportedMarks(annotations, scoreId, projectUserId, includePrivate);
  const drawn = new Set<string>();
  const adjusted = new Set<number>();
  const outside = new Set<number>();
  const pages = new Map<number, Mark[]>();
  const add = (mark: Mark) => {
    const list = pages.get(mark.page) ?? [];
    list.push(mark);
    pages.set(mark.page, list);
  };
  for (const a of allowed) {
    if (a.scoreId !== scoreId || a.payload.anchorType === 'measure') continue;
    for (const page of a.legacyPen?.pages ?? [a.page])
      add({
        annotation: a,
        page,
        x: Number(a.payload.x ?? 0),
        y: Number(a.payload.y ?? 0),
        transferred: false,
      });
  }
  for (const mark of projectMeasureAnnotations(allowed, regions, offset))
    add({ ...mark, transferred: true });
  const pdf = await PDFDocument.load(await source.arrayBuffer(), { updateMetadata: false });
  const labels = new Map<string, Label>();
  let placements = 0;
  for (const [number, marks] of pages) {
    signal.throwIfAborted();
    if (!Number.isInteger(number) || number < 1 || number > pdf.getPageCount()) {
      outside.add(number);
      continue;
    }
    const page = pdf.getPage(number - 1);
    const { width, height, transform, unit } = displayBox(page);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...transform));
    for (const { annotation, x, y, transferred } of marks) {
      if (annotation.kind === 'pen') {
        for (const points of penStrokes(annotation, number)) {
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
          placements++;
          drawn.add(annotation.id);
        }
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
      const maxWidth = Math.floor((0.95 * LABEL_FONT_SIZE) / size);
      const key = JSON.stringify([text, stamp, transferred, maxWidth]);
      let label = labels.get(key);
      if (!label) {
        label = await labelImage(pdf, text, stamp, transferred, maxWidth);
        labels.set(key, label);
      }
      const dx = (width * size) / LABEL_FONT_SIZE,
        dy = (height * size) / LABEL_FONT_SIZE;
      const fit = Math.min(
        1,
        (0.98 * width) / (label.image.width * dx),
        (0.98 * height) / (label.image.height * dy),
      );
      const imageWidth = label.image.width * dx * fit,
        imageHeight = label.image.height * dy * fit;
      const atX = x * width - label.left * dx * fit,
        atY = (1 - y) * height - label.descent * dy * fit;
      const left = Math.max(0, Math.min(width - imageWidth, atX));
      const bottom = Math.max(0, Math.min(height - imageHeight, atY));
      if (label.wrapped || atX !== left || atY !== bottom || fit < 1) adjusted.add(number);
      page.drawImage(label.image, { x: left, y: bottom, width: imageWidth, height: imageHeight });
      placements++;
      drawn.add(annotation.id);
    }
    page.pushOperators(popGraphicsState());
  }
  signal.throwIfAborted();
  const bytes = await pdf.save({ updateFieldAppearances: false, addDefaultPage: false });
  return {
    blob: new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }),
    placements,
    ...reportMarks(allowed, drawn),
    adjustedPages: [...adjusted].sort((a, b) => a - b),
    outsidePages: [...outside].sort((a, b) => a - b),
  };
}
