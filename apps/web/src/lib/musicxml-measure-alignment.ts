import { children, firstChild } from './musicxml-elements';

export const maxMusicXmlParts = 64;
export const maxMusicXmlMeasureSlots = 32_000;

/** Timewise scores already have a fixed measure axis. Never move a later entrance. */
export function reportTimewiseGaps(root: Element, warn: (message: string) => void) {
  const positions = new Map<string, Set<number>>();
  const list = firstChild(root, 'part-list');
  if (list) {
    for (const entry of children(list, 'score-part')) {
      if (positions.size >= maxMusicXmlParts) break;
      const id = entry.getAttribute('id')?.trim();
      if (id) positions.set(id, new Set());
    }
  }
  let width = 0;
  for (const measure of children(root, 'measure')) {
    width++;
    for (const part of children(measure, 'part')) {
      const id = part.getAttribute('id')?.trim();
      if (!id) continue;
      if (!positions.has(id) && positions.size < maxMusicXmlParts) positions.set(id, new Set());
      positions.get(id)?.add(width);
    }
  }
  for (const [id, present] of positions) {
    const missing = width - present.size;
    if (!missing) continue;
    const sample: number[] = [];
    for (let number = 1; number <= width && sample.length < 5; number++) {
      if (!present.has(number)) sample.push(number);
    }
    warn(
      `${id.slice(0, 64)} 파트의 누락 마디 ${missing}개(순서 ${sample.join(', ')}마디${missing > sample.length ? ' 외' : ''})는 해당 파트만 쉽니다.`,
    );
  }
}

/** Reconcile a sparse part only when its written labels identify every retained position uniquely. */
export function alignPartwiseMeasures(
  root: Element,
  warn: (message: string) => void,
): Map<Element, Element> {
  const referenceForGap = new Map<Element, Element>();
  if (root.localName !== 'score-partwise') return referenceForGap;
  const parts = Array.from(children(root, 'part'));
  if (parts.length < 2) return referenceForGap;
  if (parts.length > maxMusicXmlParts) {
    warn('파트 수 제한을 초과해 누락 마디의 자동 정렬을 생략했습니다.');
    return referenceForGap;
  }
  const ids = new Set(parts.map((part) => part.getAttribute('id')?.trim()));
  if (ids.size !== parts.length || ids.has(undefined) || ids.has('')) return referenceForGap;

  const rows = parts.map((part) => ({ part, bars: Array.from(children(part, 'measure')) }));
  const nonempty = rows.filter(({ bars }) => bars.length);
  const width = Math.max(0, ...nonempty.map(({ bars }) => bars.length));
  if (!width) return referenceForGap;
  const list = firstChild(root, 'part-list');
  const definitions = list
    ? new Map(
        Array.from(children(list, 'score-part'), (entry) => [entry.getAttribute('id'), entry]),
      )
    : undefined;
  for (const { part, bars } of rows) {
    if (bars.length) continue;
    const id = part.getAttribute('id');
    definitions?.get(id)?.remove();
    part.remove();
    warn('마디가 없는 파트는 악보 표시와 반주에서 제외했습니다.');
  }
  if (nonempty.every(({ bars }) => bars.length === width)) {
    const reference = nonempty[0]!.bars.map((bar) => bar.getAttribute('number')?.trim() ?? '');
    for (const { part, bars } of nonempty.slice(1)) {
      const disagreements: number[] = [];
      for (const [index, bar] of bars.entries()) {
        if ((bar.getAttribute('number')?.trim() ?? '') !== reference[index])
          disagreements.push(index + 1);
      }
      if (disagreements.length) {
        const id = part.getAttribute('id') ?? '?';
        warn(
          `${id} 파트의 악보 번호가 첫 파트와 ${disagreements.length}곳에서 다릅니다(순서 ${disagreements.slice(0, 5).join(', ')}마디). 위치는 옮기지 않았습니다. 누락된 마디와 진입을 확인하세요.`,
        );
      }
    }
    return referenceForGap;
  }
  if (nonempty.length * width > maxMusicXmlMeasureSlots) {
    warn('누락 마디를 채우면 전체 마디 수 제한을 초과해 파트 위치를 보완하지 않았습니다.');
    return referenceForGap;
  }

  const reference = nonempty.find(({ bars }) => bars.length === width)!.bars;
  const label = (bar: Element) => bar.getAttribute('number')?.trim() ?? '';
  const labels = reference.map(label);
  const positions = new Map(labels.map((value, index) => [value, index]));
  const unambiguous =
    positions.size === width &&
    !positions.has('') &&
    nonempty.every(({ bars }) => {
      let last = -1;
      for (const bar of bars) {
        const position = positions.get(label(bar));
        if (position === undefined || position <= last) return false;
        last = position;
      }
      return true;
    });
  if (!unambiguous) {
    warn('파트의 마디 번호가 없거나 중복되거나 순서가 달라 누락 위치를 확인할 수 없습니다.');
    return referenceForGap;
  }
  // Labels are free-form. Bound duplicated attribute text as well as the number of new nodes.
  const labelUnits = labels.reduce((sum, value) => sum + value.length, 0);
  const extraUnits = nonempty.reduce(
    (sum, { bars }) => sum + labelUnits - bars.reduce((n, bar) => n + label(bar).length, 0),
    0,
  );
  if (extraUnits > 4 * 1024 * 1024) {
    warn('누락 마디 번호를 복사하면 텍스트 크기 제한을 초과해 자동 정렬을 생략했습니다.');
    return referenceForGap;
  }
  for (const { part, bars } of nonempty) {
    if (bars.length === width) continue;
    let next = 0;
    const examples: string[] = [];
    for (const [index, source] of reference.entries()) {
      const written = bars[next];
      if (written && label(written) === labels[index]) {
        next++;
        continue;
      }
      const gap = root.ownerDocument.createElementNS(
        part.namespaceURI,
        part.prefix ? `${part.prefix}:measure` : 'measure',
      );
      gap.setAttribute('number', labels[index]!);
      if (source.getAttribute('implicit') === 'yes') gap.setAttribute('implicit', 'yes');
      part.insertBefore(gap, written ?? null);
      referenceForGap.set(gap, source);
      if (examples.length < 5) examples.push(labels[index]!.slice(0, 32));
    }
    const id = part.getAttribute('id')!;
    const title = definitions?.get(id);
    const name = (title && firstChild(title, 'part-name')?.textContent?.trim()) || id;
    const missing = width - bars.length;
    warn(
      `${name.slice(0, 80)} 파트의 누락 마디 ${missing}개(${examples.join(', ')}${missing > examples.length ? ' 외' : ''})는 무음으로 표시·재생합니다.`,
    );
  }
  return referenceForGap;
}
