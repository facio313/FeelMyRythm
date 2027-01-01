"""Compare two constant-tempo, fully audible browser-click-probe captures."""

from __future__ import annotations

import argparse
import json
import math
import statistics
from bisect import bisect_left
from itertools import pairwise
from pathlib import Path
from typing import Any


def summary(differences: list[float]) -> dict[str, int | float | None]:
    ordered = sorted(abs(value) for value in differences)
    return {
        "pairs": len(ordered),
        "over10ms": sum(value > 10 for value in ordered),
        "medianMs": round(statistics.median(differences), 3) if ordered else None,
        "p95AbsoluteMs": round(ordered[math.ceil(0.95 * len(ordered)) - 1], 3)
        if ordered
        else None,
        "maximumAbsoluteMs": round(ordered[-1], 3) if ordered else None,
    }


def scheduled_intervals(
    schedules: list[dict[str, Any]], interval_ms: float
) -> dict[str, int | float | None]:
    """Measure only consecutive reservations, independently of output frame jitter."""
    gaps = unavailable = 0
    errors = []
    for left, right in pairwise(schedules):
        start, end = left.get("audioTimeSec"), right.get("audioTimeSec")
        if (
            start is None
            or end is None
            or not all(math.isfinite(x) for x in (start, end))
        ):
            unavailable += 1
            continue
        duration = (end - start) * 1000
        if not 0.5 * interval_ms <= duration < 1.5 * interval_ms:
            gaps += 1
            continue
        errors.append(abs(duration - interval_ms))
    limit = interval_ms * 0.008
    return {
        "adjacent": len(errors),
        "nonAdjacent": gaps,
        "unavailable": unavailable,
        "limitMs": round(limit, 6),
        "overLimit": sum(value > limit + 1e-6 for value in errors),
        "maximumErrorMs": round(max(errors), 6) if errors else None,
    }


def index_capture(
    data: dict[str, Any], interval: float
) -> tuple[dict[str, Any], dict[int, Any]]:
    if data["truncated"] or data.get("errors") or len(data["clicks"]) < 2:
        raise ValueError("Incomplete probe output")
    if not math.isfinite(data["sampleRate"]) or data["sampleRate"] <= 0:
        raise ValueError("Invalid audio sample rate")
    clicks = data["clicks"]
    for click in clicks:
        if not math.isfinite(click["frame"]):
            raise ValueError("Invalid audio frame")
        for field in ("estimatedOutputEpochMs", "outputTimestampAgeMs"):
            if click.get(field) is not None and not math.isfinite(click[field]):
                raise ValueError(f"Non-finite {field}")
    intervals = [
        (b["frame"] - a["frame"]) * 1000 / data["sampleRate"]
        for a, b in pairwise(clicks)
    ]
    if any(value <= 0 for value in intervals):
        raise ValueError("Expected strictly increasing audio frame numbers")
    beat = 0
    aligned = {0: clicks[0]}
    missed = duplicates = 0
    for click, elapsed in zip(clicks[1:], intervals, strict=True):
        step = math.floor(elapsed / interval + 0.5)
        if not step:
            duplicates += 1
            continue
        missed += step - 1
        beat += step
        aligned[beat] = click
    return {
        "clicks": len(clicks),
        "schedules": len(data["schedules"]),
        "scheduledIntervals": scheduled_intervals(data["schedules"], interval),
        "missedByScheduler": len(data["missedClicks"]),
        "frameGaps": len(data["frameGaps"]),
        "missingByInterval": missed,
        "duplicates": duplicates,
        "sampleRate": data["sampleRate"],
        "durationSeconds": round(sum(intervals) / 1000, 3),
        "minimumIntervalMs": round(min(intervals), 3),
        "maximumIntervalMs": round(max(intervals), 3),
        "rmsIntervalErrorMs": round(
            math.sqrt(statistics.mean((v - interval) ** 2 for v in intervals)), 3
        ),
    }, aligned


def phase_changes(data: dict[str, Any]) -> dict[str, Any]:
    """Separate graph timing from reported output and independently observed phase.

    A slow animation frame or a delayed timestamp is a coincident observation.
    None of these values identifies physical output latency.
    """
    rate = data["sampleRate"]
    changes = []
    gaps = sorted((g["startMs"], g["endMs"]) for g in data.get("frameGaps", []))
    tasks = sorted(
        (g["startMs"], g["startMs"] + g["durationMs"])
        for g in data.get("longTasks", [])
    )
    unavailable = 0
    intervals = 0
    for index, (prev, cur) in enumerate(pairwise(data["clicks"]), start=1):
        intervals += 1
        if any(
            point.get(field) is None
            for point in (prev, cur)
            for field in (
                "outputContextTimeSec",
                "outputPerformanceTimeMs",
                "observedMs",
                "contextTimeSec",
            )
        ):
            unavailable += 1
            continue
        phase = (
            cur["outputPerformanceTimeMs"]
            - prev["outputPerformanceTimeMs"]
            - 1000 * (cur["outputContextTimeSec"] - prev["outputContextTimeSec"])
        )
        if abs(phase) <= 10:
            continue
        observed = (
            cur["observedMs"]
            - prev["observedMs"]
            - 1000 * (cur["contextTimeSec"] - prev["contextTimeSec"])
        )

        def overlaps(
            events: list[tuple[float, float]], begin: float, end: float
        ) -> bool:
            # A sorted list of non-overlapping events of a single type.
            at = bisect_left(events, (end,))
            return at > 0 and events[at - 1][1] > begin

        changes.append(
            {
                "clickIndex": index,
                "graphIntervalMs": round(
                    1000 * (cur["frame"] - prev["frame"]) / rate, 3
                ),
                "outputPhaseChangeMs": round(phase, 3),
                "observedPhaseChangeMs": round(observed, 3),
                "frameGap": overlaps(gaps, prev["observedMs"], cur["observedMs"]),
                "longTask": overlaps(tasks, prev["observedMs"], cur["observedMs"])
                if data.get("longTaskSupported")
                else None,
                "timestampAgeMs": cur.get("outputTimestampAgeMs"),
                "repeatedTimestamp": cur.get("repeatedOutputTimestamp"),
            }
        )
    return {
        "intervals": intervals,
        "unavailable": unavailable,
        "phaseChangesOver10ms": len(changes),
        "withFrameGap": sum(step["frameGap"] for step in changes),
        "withLongTask": sum(step["longTask"] is True for step in changes)
        if data.get("longTaskSupported")
        else None,
        "changes": changes,
    }


def timing_excursions(fresh: list[tuple[int, float]]) -> list[dict[str, Any]]:
    """Contiguous out-of-tolerance beats, with explicit evidence of recovery.

    A gap in the fresh samples is not a recovery. Count a return to tolerance
    only if the immediately following beat was measured and in range.
    """
    runs: list[dict[str, Any]] = []
    for beat, difference in fresh:
        if abs(difference) > 10:
            if not runs or beat != runs[-1]["lastBeat"] + 1:
                runs.append(
                    {
                        "firstBeat": beat,
                        "lastBeat": beat,
                        "beats": 1,
                        "peakDifferenceMs": difference,
                        "nextBeatInRange": None,
                    }
                )
            else:
                current = runs[-1]
                current["lastBeat"] = beat
                current["beats"] += 1
                if abs(difference) > abs(current["peakDifferenceMs"]):
                    current["peakDifferenceMs"] = difference
        elif runs and beat == runs[-1]["lastBeat"] + 1:
            runs[-1]["nextBeatInRange"] = beat
    for run in runs:
        run["peakDifferenceMs"] = round(run["peakDifferenceMs"], 3)
    return runs


def compare(
    first: dict[str, Any], second: dict[str, Any], *, bpm: float, freshness: float
) -> dict[str, Any]:
    if (
        not math.isfinite(bpm)
        or bpm <= 0
        or not math.isfinite(freshness)
        or freshness < 0
    ):
        raise ValueError("Invalid rate or age")
    interval = 60000 / bpm
    leader, a = index_capture(first, interval)
    member, b = index_capture(second, interval)
    if any(item[0].get("estimatedOutputEpochMs") is None for item in (a, b)):
        raise ValueError(
            "Missing first-click timestamp. Independently align the initial beat."
        )
    if (
        abs(a[0]["estimatedOutputEpochMs"] - b[0]["estimatedOutputEpochMs"])
        >= interval / 2
    ):
        raise ValueError("First beats do not align.")
    fresh_by_beat: list[tuple[int, float]] = []
    stale: list[float] = []
    unavailable = 0
    for beat in sorted(a.keys() & b.keys()):
        pair = [a[beat], b[beat]]
        if any(item.get("estimatedOutputEpochMs") is None for item in pair):
            unavailable += 1
            continue
        difference = (
            pair[1]["estimatedOutputEpochMs"] - pair[0]["estimatedOutputEpochMs"]
        )
        recent = all(
            item.get("outputTimestampAgeMs") is not None
            and abs(item["outputTimestampAgeMs"]) <= freshness
            and item.get("repeatedOutputTimestamp") is False
            for item in pair
        )
        if recent:
            fresh_by_beat.append((beat, difference))
        else:
            stale.append(difference)
    fresh = [difference for _, difference in fresh_by_beat]
    return {
        "bpm": bpm,
        "freshnessMs": freshness,
        "leader": leader,
        "member": member,
        "noCorrespondingBeat": len(a.keys() ^ b.keys()),
        "noTimestampPairs": unavailable,
        "all": summary(fresh + stale),
        "fresh": summary(fresh),
        "freshExcursions": timing_excursions(fresh_by_beat),
        "staleOrRepeated": summary(stale),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("leader", type=Path)
    parser.add_argument("member", type=Path)
    parser.add_argument("--bpm", type=float, default=120)
    parser.add_argument("--freshness-ms", type=float, default=100)
    parser.add_argument(
        "--phase-changes",
        action="store_true",
        help="Also report adjacent changes in graph/output alignment greater than 10ms.",
    )
    args = parser.parse_args()
    left = json.loads(args.leader.read_text())
    right = json.loads(args.member.read_text())
    result = compare(left, right, bpm=args.bpm, freshness=args.freshness_ms)
    if args.phase_changes:
        result["phaseChanges"] = {
            "leader": phase_changes(left),
            "member": phase_changes(right),
        }
    print(json.dumps(result, indent=2))
