import type { LocalMeasureMap } from './localDb';
import { measureMapFromOmrDraft, type OmrDraft } from './scoreApi';

type Regions = LocalMeasureMap['regions'];
function numbers(regions: Regions) {
  return [...new Set(regions.map((r) => r.measureNumber))].sort((a, b) => a - b);
}

function byPage(regions: Regions) {
  const pages = new Map<number, string[]>();
  for (const { page, measureNumber, rect, noteColumns } of regions) {
    const list = pages.get(page) ?? [];
    list.push(
      JSON.stringify([
        measureNumber,
        rect.x,
        rect.y,
        rect.w,
        rect.h,
        noteColumns?.map((n) => [n.quarters, n.x]) ?? [],
      ]),
    );
    pages.set(page, list);
  }
  return pages;
}

// No client IDs survive a REST round trip. Compare persisted layout and numbering, including split bars.
export function omrReplacement(draft: OmrDraft, current: Regions, selectedPages?: number[]) {
  const incoming = measureMapFromOmrDraft(draft).regions;
  const candidate = byPage(incoming);
  const pages = [...candidate.keys()].sort((a, b) => a - b);
  const all = selectedPages === undefined;
  const selected = new Set(selectedPages ?? pages);
  const additions = incoming.filter((r) => selected.has(r.page));
  const keep = all ? [] : current.filter((r) => !selected.has(r.page));
  const replaced = all ? current : current.filter((r) => selected.has(r.page));
  const regions = [...keep, ...additions].sort((a, b) => a.page - b.page);
  const retained = new Set(numbers(keep));
  const resulting = new Set(numbers(regions));
  const old = byPage(current);
  const same = pages.filter(
    (page) => JSON.stringify(candidate.get(page)?.sort()) === JSON.stringify(old.get(page)?.sort()),
  );
  return {
    pages,
    same,
    regions,
    changedPages: [...new Set([...additions, ...replaced].map((r) => r.page))]
      .filter((p) => !same.includes(p))
      .sort((a, b) => a - b),
    added: additions.length,
    replaced: replaced.length,
    missing: numbers(replaced).filter((n) => !resulting.has(n)),
    overlapping: numbers(additions).filter((n) => retained.has(n)),
  };
}

export function omrFailureKind(error: string | null) {
  if (error?.includes('not installed') || error?.includes('disabled')) return 'server';
  if (
    error &&
    /JPEG|이미지|사본|용량|크기|한 곡씩|safety limit|did not recognize|did not export/iu.test(error)
  )
    return 'source';
  return 'retry';
}
