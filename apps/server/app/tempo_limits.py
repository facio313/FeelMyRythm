from __future__ import annotations

from bisect import bisect_left

from .schemas import (
    NOTE_VALUE_QUARTER_LENGTHS,
    TempoMapDaCapo,
    TempoMapDalSegno,
    TempoMapData,
    TempoMapRepeat,
)

MAX_MEASURES = 100_000
MAX_CLICKS = 250_000


def _repeat_route(data: TempoMapData) -> list[int]:
    repeats = sorted(
        (jump for jump in data.jumps if jump.type == "repeat"),
        key=lambda jump: (jump.start_measure, -jump.end_measure),
    )
    children: dict[int, list[TempoMapRepeat]] = {}
    stack: list[TempoMapRepeat] = []
    for repeat in repeats:
        while stack and repeat.end_measure > stack[-1].end_measure:
            stack.pop()
        children.setdefault(id(stack[-1]) if stack else 0, []).append(repeat)
        stack.append(repeat)
        if len(stack) > 32:
            raise ValueError("tempo map repeat nesting exceeds 32")

    result: list[int] = []
    visits = 0

    def visit(start: int, end: int, parent: int, omitted: list[tuple[int, int]]) -> None:
        nonlocal visits
        nested = iter(children.get(parent, ()))
        child = next(nested, None)
        number = start
        while number <= end:
            visits += 1
            if visits > 1_000_000:
                raise ValueError("tempo map exceeds repeat traversal budget")
            if child is not None and child.start_measure == number:
                for turn in range(1, child.times + 1):
                    skip = [
                        (e.measures[0], e.measures[1]) for e in child.endings or [] if turn not in e.for_pass
                    ]
                    visit(number, child.end_measure, id(child), omitted + skip)
                number = child.end_measure + 1
                child = next(nested, None)
                continue
            if not any(left <= number <= right for left, right in omitted):
                result.append(number)
                if len(result) > MAX_MEASURES:
                    raise ValueError("tempo map exceeds 100000 visits")
            number += 1

    visit(1, data.total_measures, 0, [])
    return result


def _navigation(data: TempoMapData, route: list[int]) -> list[int]:
    first: dict[int, int] = {}
    last: dict[int, int] = {}
    for index, number in enumerate(route):
        first.setdefault(number, index)
        last[number] = index
    jumps: dict[int, TempoMapDaCapo | TempoMapDalSegno] = {}
    coda = None
    for jump in data.jumps:
        if jump.type == "repeat":
            continue
        if jump.type == "coda":
            coda = jump
            continue
        if (
            (jump.al_coda and jump.al_fine is not None)
            or jump.at_measure not in last
            or last[jump.at_measure] in jumps
        ):
            raise ValueError("ambiguous or unreachable tempo map navigation")
        jumps[last[jump.at_measure]] = jump
    result: list[int] = []
    cursor = 0
    fine = None
    armed = False
    while cursor < len(route):
        number = route[cursor]
        result.append(number)
        if len(result) > MAX_MEASURES:
            raise ValueError("tempo map exceeds 100000 visits")
        if fine == number:
            fine = None
            break
        if armed and coda and number == coda.to_coda_measure:
            if coda.coda_measure not in first:
                raise ValueError("unreachable Coda")
            cursor = next(
                (i for i in range(cursor + 1, len(route)) if route[i] == coda.coda_measure),
                first[coda.coda_measure],
            )
            coda = None
            armed = False
            continue
        navigation = jumps.pop(cursor, None)
        if navigation is None:
            cursor += 1
            continue
        if fine is not None or armed:
            raise ValueError("a navigation target was skipped")
        fine = navigation.al_fine
        armed = navigation.al_coda is True
        if navigation.type == "dc":
            cursor = 0
        elif navigation.segno_measure in first:
            cursor = first[navigation.segno_measure]
        else:
            raise ValueError("unreachable Segno")
    if not result or jumps or coda or armed or fine is not None:
        raise ValueError("unreachable tempo map navigation target")
    return result


def validate_tempo_performance(data: TempoMapData, *, writing: bool = False) -> None:
    # The server and packages/core preflight the same visit order and relative
    # cue counts. Historical values outside the editor's range remain readable.
    for section in data.sections:
        if writing and (
            section.time_signature.num > 32
            or not 20 <= section.bpm <= 400
            or (section.tempo_change and not 20 <= section.tempo_change.target_bpm <= 400)
        ):
            raise ValueError("tempo map requires a numerator at most 32 and 20–400 BPM")
    for expression in data.measure_expressions or []:
        if writing and expression.tempo_change and not 20 <= expression.tempo_change.target_bpm <= 400:
            raise ValueError("tempo map requires 20–400 BPM")
    if any(jump.type == "repeat" and jump.times > (8 if writing else 1000) for jump in data.jumps):
        raise ValueError("tempo map repeat count exceeds the supported limit")

    route = _navigation(data, _repeat_route(data))
    ends = [section.end_measure for section in data.sections]
    beats = [
        round(
            section.time_signature.num
            * (4 / section.time_signature.denom)
            / NOTE_VALUE_QUARTER_LENGTHS[section.beat_unit]
        )
        for section in data.sections
    ]
    expressions = {expression.measure: expression for expression in data.measure_expressions or []}
    clicks = data.count_in.measures * beats[bisect_left(ends, route[0])]
    for i, measure in enumerate(route):
        index = bisect_left(ends, measure)
        section = data.sections[index]
        policy = expressions.get(measure) or (section if measure == section.end_measure else None)
        primary = data.anacrusis.beats if measure == 1 and data.anacrusis else beats[index]
        sub = section.subdivision or 1
        clicks += primary * sub - (sub - 1 if policy and policy.fermata else 0)
        if i + 1 < len(route) and policy and policy.breath and policy.breath.count_in:
            clicks += data.count_in.measures * beats[bisect_left(ends, route[i + 1])]
        if clicks > MAX_CLICKS:
            raise ValueError("tempo map exceeds 250000 clicks")
