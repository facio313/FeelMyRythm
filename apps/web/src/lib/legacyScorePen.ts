type Point = { x: number; y: number };
type Stroke = { page: number; points: Point[] };

export interface LegacyPen {
  source: Record<string, unknown>;
  lines: Stroke[];
  pages: number[];
  unreadable: number;
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const axis = (value: unknown): value is number =>
  typeof value === 'number' && value >= 0 && value <= 1;
const validPage = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

function point(value: unknown): Point | undefined {
  const { x, y } =
    Array.isArray(value) && value.length === 2
      ? { x: value[0] as unknown, y: value[1] as unknown }
      : object(value)
        ? value
        : { x: undefined, y: undefined };
  return axis(x) && axis(y) ? { x, y } : undefined;
}

// Legacy imports are read-only. Never guess a missing page, rescale pixel coordinates,
// or join two strokes across an unknown point.
export function legacyPen(data: Record<string, unknown>): LegacyPen | undefined {
  if (data.kind !== undefined || !('strokes' in data)) return undefined;
  const lines: Stroke[] = [];
  const strokes: unknown[] = Array.isArray(data.strokes) ? data.strokes : [];
  for (const stroke of strokes) {
    const page = object(stroke) && 'page' in stroke ? stroke.page : data.page;
    const source = object(stroke) ? stroke.points : stroke;
    if (!validPage(page) || !Array.isArray(source) || source.length < 2) continue;
    const points = source.map(point);
    if (points.every((p): p is Point => p !== undefined)) lines.push({ page, points });
  }
  return {
    source: data,
    lines,
    pages: [...new Set(lines.map(({ page }) => page))],
    unreadable: strokes.length - lines.length,
  };
}
