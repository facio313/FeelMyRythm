"""Match missing bars across partwise MusicXML without modifying the source notes."""

from dataclasses import dataclass
from xml.etree.ElementTree import Element


@dataclass(frozen=True)
class WrittenMeasureAxis:
    measures: list[Element]
    missing: list[tuple[str, int]]
    ambiguous: bool = False


def written_measure_axis(root: Element) -> WrittenMeasureAxis:
    parts = [node for node in root if node.tag.rsplit("}", 1)[-1] == "part"]
    rows = [[node for node in part if node.tag.rsplit("}", 1)[-1] == "measure"] for part in parts]
    if not rows:
        return WrittenMeasureAxis([], [])
    count = max(len(row) for row in rows)
    if all(len(row) == count for row in rows):
        return WrittenMeasureAxis(rows[0], [])
    first = next(row for row in rows if row)
    fallback = WrittenMeasureAxis(first, [], ambiguous=True)
    if len(rows) > 64 or count * len(rows) > 32_000:
        return fallback
    longest = next(row for row in rows if len(row) == count)
    labels = [node.get("number", "").strip() for node in longest]
    indices = {label: i for i, label in enumerate(labels)}
    if "" in indices or len(indices) != count:
        return fallback
    missing: list[tuple[str, int]] = []
    for part, row in zip(parts, rows, strict=True):
        last = -1
        for measure in row:
            index = indices.get(measure.get("number", "").strip(), -1)
            if index <= last:
                return fallback
            last = index
        if len(row) < count:
            missing.append((part.get("id", "?"), count - len(row)))

    # Prefer the first part's musical directions wherever they are present.
    primary = {measure.get("number", "").strip(): measure for measure in first}
    return WrittenMeasureAxis(
        [primary.get(label, reference) for label, reference in zip(labels, longest, strict=True)],
        missing,
    )
