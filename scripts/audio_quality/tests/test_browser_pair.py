from __future__ import annotations

from typing import Any
from unittest import TestCase

from scripts.audio_quality.browser_pair import compare, phase_changes


def sample(rate: int, shift: float = 0) -> dict[str, Any]:
    return {
        "truncated": False,
        "sampleRate": rate,
        "schedules": [],
        "missedClicks": [],
        "frameGaps": [{"startMs": 740, "endMs": 820}],
        "longTaskSupported": True,
        "longTasks": [],
        "clicks": [
            {
                "frame": int(i * rate / 2),
                "outputPerformanceTimeMs": 100 + 500 * i + (shift if i >= 2 else 0),
                "outputContextTimeSec": i / 2,
                "observedMs": 100 + 500 * i,
                "contextTimeSec": i / 2,
                "estimatedOutputEpochMs": 500 * i + (shift if i >= 2 else 0),
                "outputTimestampAgeMs": 0.5,
                "repeatedOutputTimestamp": False,
            }
            for i in range(5)
        ],
    }


class BrowserPairTest(TestCase):
    def test_distinguishes_one_output_jump_from_lasting_offset_and_graph_omissions(
        self,
    ) -> None:
        leader, member = sample(44100), sample(48000, 32)
        member["clicks"][3]["repeatedOutputTimestamp"] = True
        result = compare(leader, member, bpm=120, freshness=100)
        self.assertEqual(result["all"]["over10ms"], 3)
        self.assertEqual(result["fresh"]["over10ms"], 2)
        self.assertEqual(result["member"]["missingByInterval"], 0)
        jumps = phase_changes(member)
        self.assertEqual(jumps["phaseChangesOver10ms"], 1)
        self.assertEqual(jumps["withFrameGap"], 1)
        self.assertEqual(jumps["withLongTask"], 0)
        step = jumps["changes"][0]
        self.assertEqual(step["observedPhaseChangeMs"], 0)
        self.assertEqual(step["outputPhaseChangeMs"], 32)
        self.assertEqual(step["graphIntervalMs"], 500)

    def test_recovery_requires_an_immediately_following_fresh_beat(self) -> None:
        leader, member = sample(44100), sample(48000)
        for click, error in zip(member["clicks"], [0, 16, -23, 10, 15], strict=True):
            click["estimatedOutputEpochMs"] += error
        result = compare(leader, member, bpm=120, freshness=100)
        first, final = result["freshExcursions"]
        self.assertEqual(
            first,
            {
                "firstBeat": 1,
                "lastBeat": 2,
                "beats": 2,
                "peakDifferenceMs": -23,
                "nextBeatInRange": 3,
            },
        )
        self.assertEqual(final["firstBeat"], 4)
        self.assertIsNone(final["nextBeatInRange"])
        for field, missing in [
            ("estimatedOutputEpochMs", None),
            ("repeatedOutputTimestamp", True),
            ("outputTimestampAgeMs", 101),
        ]:
            edited = [dict(c) for c in member["clicks"]]
            edited[2][field] = missing
            result = compare(
                leader, {**member, "clicks": edited}, bpm=120, freshness=100
            )
            runs = result["freshExcursions"]
            self.assertEqual([r["beats"] for r in runs], [1, 1])
            self.assertTrue(all(r["nextBeatInRange"] is None for r in runs))
        del member["clicks"][2]
        result = compare(leader, member, bpm=120, freshness=100)
        self.assertIsNone(result["freshExcursions"][0]["nextBeatInRange"])

    def test_invalid_observations_do_not_silently_count_as_accurate(self) -> None:
        for field in ("frame", "estimatedOutputEpochMs", "outputTimestampAgeMs"):
            broken = sample(48000)
            broken["clicks"][2][field] = float("nan")
            with self.assertRaises(ValueError):
                compare(sample(48000), broken, bpm=120, freshness=100)
        with self.assertRaises(ValueError):
            compare(sample(48000), sample(0), bpm=120, freshness=100)

    def test_reservation_limit_is_distinct_from_graph_and_output_intervals(
        self,
    ) -> None:
        left, right = sample(48000), sample(48000, 32)
        left["schedules"] = [
            {"audioTimeSec": t} for t in (0, 0.496, 1.000, 1.492, 2.492, None, 3.492)
        ]
        result = compare(left, right, bpm=120, freshness=100)
        self.assertEqual(
            result["leader"]["scheduledIntervals"],
            {
                "adjacent": 3,
                "nonAdjacent": 1,
                "unavailable": 2,
                "limitMs": 4.0,
                "overLimit": 1,
                "maximumErrorMs": 8.0,
            },
        )
        self.assertIsNone(result["member"]["scheduledIntervals"]["maximumErrorMs"])
        self.assertEqual(result["leader"]["missingByInterval"], 0)
        self.assertEqual(result["all"]["over10ms"], 3)

    def test_missing_output_observations_are_never_counted_as_stable(self) -> None:
        a = sample(48000)
        a["clicks"][2]["outputContextTimeSec"] = None
        a["clicks"][2]["estimatedOutputEpochMs"] = None
        a["longTaskSupported"] = False
        self.assertEqual(phase_changes(a)["unavailable"], 2)
        self.assertIsNone(phase_changes(a)["withLongTask"])
        self.assertEqual(
            compare(a, sample(48000), bpm=120, freshness=100)["noTimestampPairs"], 1
        )

    def test_aligns_following_beats_after_omissions_and_detects_duplicates(
        self,
    ) -> None:
        a = sample(48000)
        del a["clicks"][1]
        a["clicks"].insert(2, {**a["clicks"][1], "frame": 48640})
        result = compare(a, sample(48000), bpm=120, freshness=100)
        self.assertEqual(result["leader"]["missingByInterval"], 1)
        self.assertEqual(result["leader"]["duplicates"], 1)
        self.assertEqual(result["all"]["over10ms"], 0)
        self.assertEqual(result["noCorrespondingBeat"], 1)
