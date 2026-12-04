"""Match the browser's basic General MIDI kit when validating a shared companion."""

import re
from xml.etree.ElementTree import Element

SUPPORTED_PERCUSSION_KEYS = frozenset(
    {35, 36, 37, 38, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 55, 56, 57, 59}
)
type DrumKit = dict[str, int | None]


def _midi_value(instrument: Element, tag: str, fallback: int | None = None) -> int | None:
    nodes = instrument.findall("{*}" + tag)
    if not nodes:
        return fallback
    text = (nodes[0].text or "").strip()
    if len(nodes) != 1 or len(nodes[0]) or not re.fullmatch(r"\+?[0-9]+", text):
        return None
    digits = text.removeprefix("+").lstrip("0")
    return int(digits or "0") if len(digits) <= 3 else None


def read_drum_kit(part: Element) -> DrumKit:
    kit: DrumKit = {}
    ambiguous: set[str] = set()
    for instrument in part.findall("{*}score-instrument"):
        identifier = (instrument.get("id") or "").strip()
        if identifier in kit or not identifier:
            ambiguous.add(identifier)
        kit[identifier] = None
    seen: set[str] = set()
    for instrument in part.findall("{*}midi-instrument"):
        identifier = (instrument.get("id") or "").strip()
        if identifier not in kit:
            continue
        key = (_midi_value(instrument, "midi-unpitched") or 0) - 1
        usable = (
            identifier not in ambiguous
            and identifier not in seen
            and _midi_value(instrument, "midi-channel", 10) == 10
            and _midi_value(instrument, "midi-bank", 1) == 1
            and _midi_value(instrument, "midi-program", 1) == 1
            and key in SUPPORTED_PERCUSSION_KEYS
        )
        kit[identifier] = key if usable else None
        seen.add(identifier)
    return kit


def omit_changing_drums(measure: Element, kit: DrumKit) -> None:
    if not kit:
        return
    for setting in measure.iterfind(".//{*}sound/{*}midi-instrument"):
        identifier = (setting.get("id") or "").strip()
        if (
            identifier
            and identifier in kit
            and any(
                setting.find("{*}" + tag) is not None
                for tag in ("midi-channel", "midi-bank", "midi-program", "midi-unpitched")
            )
        ):
            kit[identifier] = None


def mapped_drum_key(note: Element, kit: DrumKit) -> int | None:
    refs = note.findall("{*}instrument")
    if not refs:
        return next(iter(kit.values())) if len(kit) == 1 else None
    identifier = (refs[0].get("id") or "").strip()
    return kit.get(identifier) if len(refs) == 1 and identifier else None
