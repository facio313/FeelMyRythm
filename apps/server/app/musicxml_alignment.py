"""Match missing bars across partwise MusicXML without modifying the source notes."""

from dataclasses import dataclass
from itertools import islice
from xml.etree.ElementTree import Element


@dataclass(frozen=True)
class WrittenMeasureAxis:
    measures: list[Element]
    missing: list[tuple[str, int]]
    ambiguous: bool = False
    label_warnings: tuple[str, ...] = ()


def missing_measure_warning(part_id: str, present: set[int], width: int) -> str:
    """Report a bounded sample of one-based positions, even for irregular written labels."""
    count = width - len(present)
    examples = islice((str(i) for i in range(1, width + 1) if i not in present), 5)
    suffix = " 외" if count > 5 else ""
    return (
        f"{part_id[:64]} 파트의 누락 마디 {count}개(순서 {', '.join(examples)}마디{suffix})는 "
        "해당 파트만 쉽니다."
    )


def written_measure_axis(root: Element) -> WrittenMeasureAxis:
    parts = [node for node in root if node.tag.rsplit("}", 1)[-1] == "part"]
    rows = [[node for node in part if node.tag.rsplit("}", 1)[-1] == "measure"] for part in parts]
    if not rows:
        return WrittenMeasureAxis([], [])
    count = max(len(row) for row in rows)
    if all(len(row) == count for row in rows):
        labels = [bar.get("number", "").strip() for bar in rows[0]]
        warnings: list[str] = []
        for part, row in zip(parts[1:], rows[1:], strict=True):
            mismatches = [
                index + 1 for index, bar in enumerate(row) if bar.get("number", "").strip() != labels[index]
            ]
            if mismatches:
                sample = ", ".join(str(num) for num in mismatches[:5])
                warnings.append(
                    f"{part.get('id', '?')} 파트의 악보 번호가 첫 파트와 {len(mismatches)}곳에서 다릅니다(순서 {sample}마디). 위치는 옮기지 않았습니다. 누락된 마디와 진입을 확인하세요."
                )
        return WrittenMeasureAxis(rows[0], [], label_warnings=tuple(warnings))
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
    gap_warnings = []
    for part, row in zip(parts, rows, strict=True):
        last = -1
        for measure in row:
            index = indices.get(measure.get("number", "").strip(), -1)
            if index <= last:
                return fallback
            last = index
        if len(row) < count:
            part_id = part.get("id", "?")
            missing.append((part_id, count - len(row)))
            if row:
                present = {indices[node.get("number", "").strip()] + 1 for node in row}
                gap_warnings.append(missing_measure_warning(part_id, present, count))
            else:
                gap_warnings.append(f"{part_id[:64]} 파트에는 마디가 없어 반주에서 제외했습니다.")

    # Prefer the first part's musical directions wherever they are present.
    primary = {measure.get("number", "").strip(): measure for measure in first}
    return WrittenMeasureAxis(
        [primary.get(label, reference) for label, reference in zip(labels, longest, strict=True)],
        missing,
        label_warnings=tuple(gap_warnings),
    )
