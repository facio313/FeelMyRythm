/** MusicXML exporters use both unqualified and namespaced elements. */
export function* children(element: Element, name?: string): Generator<Element> {
  for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
    if (name === undefined || child.localName === name) yield child;
  }
}

export function firstChild(element: Element, name: string): Element | undefined {
  for (const child of children(element, name)) return child;
}

export function childText(element: Element, name: string): string | undefined {
  return firstChild(element, name)?.textContent?.trim();
}

export function parseScoreDocument(xml: string): Element {
  // Common exporters reference a public DTD. No external resources or custom entities are needed.
  if (/<!ENTITY\b|<!DOCTYPE\s+[^>]*\[/i.test(xml)) {
    throw new Error('별도 XML 엔티티나 내부 DTD가 있는 MusicXML은 지원하지 않습니다.');
  }
  const source = xml.replace(/<!DOCTYPE\s+[^>]*>/i, '');
  const document = new DOMParser().parseFromString(source, 'application/xml');
  if (document.getElementsByTagNameNS('*', 'parsererror').length) {
    throw new Error('MusicXML 문법을 확인해 주세요.');
  }
  const root = document.documentElement;
  if (root.localName !== 'score-partwise' && root.localName !== 'score-timewise') {
    throw new Error('파트별 또는 마디별 MusicXML 악보가 필요합니다.');
  }
  if (root.localName === 'score-timewise') {
    let number = 0;
    for (const measure of children(root, 'measure')) {
      number++;
      if (!firstChild(measure, 'part'))
        throw new Error(
          `${number}마디에 파트 정보가 없습니다. 쉬는 마디에도 파트를 포함해 MusicXML을 다시 내보내 주세요.`,
        );
    }
  }
  return root;
}
