import { isSupportedPercussionKey } from '@feelmyrythm/audio';
import { children, firstChild } from './musicxml-elements';

// Every declaration counts, including instruments whose playback mapping is unavailable.
export type DrumKit = Map<string, number | undefined>;

function midiValue(node: Element, tag: string, fallback?: number): number | undefined {
  const entries = [...children(node, tag)];
  if (!entries.length) return fallback;
  const value = entries[0]?.textContent?.trim() ?? '';
  if (entries.length !== 1 || entries[0]?.childElementCount || !/^\+?[0-9]+$/.test(value))
    return undefined;
  return Number(value);
}

export function readDrumKit(part?: Element): DrumKit {
  const kit: DrumKit = new Map();
  if (!part) return kit;
  const ambiguous = new Set<string>();
  for (const instrument of children(part, 'score-instrument')) {
    const id = instrument.getAttribute('id')?.trim() ?? '';
    if (kit.has(id) || !id) ambiguous.add(id);
    kit.set(id, undefined);
  }
  const seen = new Set<string>();
  for (const instrument of children(part, 'midi-instrument')) {
    const id = instrument.getAttribute('id')?.trim() ?? '';
    if (!kit.has(id)) continue;
    const key = (midiValue(instrument, 'midi-unpitched') ?? NaN) - 1;
    const usable =
      !ambiguous.has(id) &&
      !seen.has(id) &&
      midiValue(instrument, 'midi-channel', 10) === 10 &&
      midiValue(instrument, 'midi-bank', 1) === 1 &&
      midiValue(instrument, 'midi-program', 1) === 1 &&
      isSupportedPercussionKey(key);
    kit.set(id, usable ? key : undefined);
    seen.add(id);
  }
  return kit;
}

export function omitChangingDrums(measure: Element, kit: DrumKit) {
  if (!kit.size) return;
  // A MIDI remap in the middle of a bar may apply only to some repeats or simultaneous voices.
  // Omit hits of the affected instrument from this bar onward; other instruments remain playable.
  for (const setting of measure.getElementsByTagNameNS('*', 'midi-instrument')) {
    const sound = setting.parentElement;
    if (sound?.localName !== 'sound') continue;
    const id = setting.getAttribute('id')?.trim();
    if (
      id &&
      kit.has(id) &&
      ['midi-channel', 'midi-bank', 'midi-program', 'midi-unpitched'].some((tag) =>
        firstChild(setting, tag),
      )
    ) {
      kit.set(id, undefined);
    }
  }
}

export function drumKey(note: Element, kit: DrumKit): number | undefined {
  const references = [...children(note, 'instrument')];
  if (!references.length) return kit.size === 1 ? kit.values().next().value : undefined;
  const id = references[0]?.getAttribute('id')?.trim();
  return references.length === 1 && id ? kit.get(id) : undefined;
}
