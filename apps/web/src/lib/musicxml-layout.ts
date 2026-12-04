import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import type { LocalMeasureMap } from './localDb';

export type ScoreRegion = LocalMeasureMap['regions'][number];

/** OSMD positions are relative to their own SVG page, even when rendered as a single scrolling score. */
export function renderedMusicXmlRegions(
  renderer: OpenSheetMusicDisplay,
  surface: HTMLElement,
  pageSurface: HTMLElement,
): ScoreRegion[] {
  const bounds = pageSurface.getBoundingClientRect();
  if (!(bounds.width > 0 && bounds.height > 0)) return [];
  const svgPages = [...surface.querySelectorAll('svg')].filter((svg) => !svg.ownerSVGElement);
  const pages = new Map(
    renderer.GraphicSheet.MusicPages.map((page, index) => [
      page,
      svgPages[index]?.getBoundingClientRect(),
    ]),
  );
  const regions: ScoreRegion[] = [];
  const unit = renderer.Drawer.calculatePixelDistance(1) * renderer.Zoom;
  for (const staves of renderer.GraphicSheet.MeasureList) {
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    let measureNumber = 0;
    const columns = new Map<number, number>();
    for (const measure of staves) {
      if (!measure?.ParentMusicSystem || !measure.isVisible()) continue;
      const page = pages.get(measure.ParentMusicSystem.Parent);
      if (!page) continue;
      measureNumber = measure.parentSourceMeasure.measureListIndex + 1;
      const box = measure.PositionAndShape;
      const x = page.left - bounds.left + box.AbsolutePosition.x * unit;
      const y = page.top - bounds.top + box.AbsolutePosition.y * unit;
      for (const entry of measure.staffEntries) {
        const quarters = entry.relInMeasureTimestamp?.RealValue * 4;
        const noteX =
          (page.left - bounds.left + entry.PositionAndShape.AbsolutePosition.x * unit) /
          bounds.width;
        if (Number.isFinite(quarters) && Number.isFinite(noteX) && !columns.has(quarters)) {
          columns.set(quarters, noteX);
        }
      }
      left = Math.min(left, x);
      right = Math.max(right, x + box.Size.width * unit);
      top = Math.min(top, y - unit);
      bottom = Math.max(bottom, y + (measure.ParentStaffLine.StaffHeight + 1) * unit);
    }
    const x = Math.max(0, left / bounds.width);
    const y = Math.max(0, top / bounds.height);
    const w = Math.min(1, right / bounds.width) - x;
    const h = Math.min(1, bottom / bounds.height) - y;
    if (measureNumber && w > 0 && h > 0) {
      regions.push({
        id: `musicxml-measure-${measureNumber}`,
        page: 1,
        measureNumber,
        rect: { x, y, w, h },
        noteColumns: [...columns]
          .sort(([a], [b]) => a - b)
          .map(([quarters, position]) => ({
            quarters,
            x: Math.min(x + w, Math.max(x, position)),
          })),
      });
    }
  }
  return regions;
}
