import type { LocalAnnotation, LocalMeasureMap } from './localDb';
import { scoreMeasureNumber, type VersionedAnnotation } from './scoreApi';

type Region = LocalMeasureMap['regions'][number];

export function projectMeasureAnnotations<T extends LocalAnnotation>(
  annotations: readonly T[],
  regions: readonly Region[],
  offset: number,
): Array<{ annotation: T; page: number; x: number; y: number }> {
  const byMeasure = new Map<number, Map<number, Region>>();
  for (const region of regions) {
    const pages = byMeasure.get(region.measureNumber) ?? new Map<number, Region>();
    if (!pages.has(region.page)) pages.set(region.page, region);
    byMeasure.set(region.measureNumber, pages);
  }
  return annotations.flatMap((annotation) => {
    if (
      annotation.payload.anchorType !== 'measure' ||
      annotation.measureNumber === undefined ||
      annotation.kind === 'pen'
    )
      return [];
    const number = scoreMeasureNumber(annotation.measureNumber, offset);
    const pages = number === undefined ? undefined : byMeasure.get(number);
    return [...(pages?.values() ?? [])].map(({ page, rect }) => ({
      annotation,
      page,
      x: rect.x + rect.w / 2,
      y: rect.y + rect.h / 2,
    }));
  });
}

export interface AnnotationPoint {
  x: number;
  y: number;
}

export function penStrokes(annotation: VersionedAnnotation, page: number) {
  if (annotation.legacyPen)
    return annotation.legacyPen.lines
      .filter((line) => line.page === page)
      .map((line) => line.points);
  if (annotation.page !== page) return [];
  const points = penPoints(annotation.payload);
  return points.length >= 2 ? [points] : [];
}

export function penPoints(payload: Record<string, unknown>): AnnotationPoint[] {
  if (!Array.isArray(payload.points)) return [];
  return payload.points.flatMap((point): AnnotationPoint[] => {
    if (typeof point !== 'object' || point === null) return [];
    const x = Number((point as Record<string, unknown>).x);
    const y = Number((point as Record<string, unknown>).y);
    return Number.isFinite(x) && Number.isFinite(y) ? [{ x, y }] : [];
  });
}
