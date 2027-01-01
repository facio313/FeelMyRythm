import { isSupportedPercussionKey } from '@feelmyrythm/audio';
import { children, firstChild } from './musicxml-elements';

// Every declaration counts, including instruments whose playback mapping is unavailable.
interface KitSettings {
  label: string;
  channel: number | undefined;
  bank: number | undefined;
  program: number | undefined;
  key: number | undefined;
  unknown: boolean;
}
export type DrumKit = Map<string, KitSettings | undefined>;

function supported(setting: KitSettings | undefined) {
  return setting &&
    !setting.unknown &&
    setting.channel === 10 &&
    setting.bank === 1 &&
    setting.program === 1 &&
    setting.key !== undefined &&
    isSupportedPercussionKey(setting.key)
    ? setting.key
    : undefined;
}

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
  const labels = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const instrument of children(part, 'score-instrument')) {
    const id = instrument.getAttribute('id')?.trim() ?? '';
    if (kit.has(id) || !id) ambiguous.add(id);
    labels.set(id, firstChild(instrument, 'instrument-name')?.textContent?.trim() || id);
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
    const label = labels.get(id) ?? id;
    kit.set(
      id,
      usable ? { label, channel: 10, bank: 1, program: 1, key, unknown: false } : undefined,
    );
    seen.add(id);
  }
  return kit;
}

export function applyDrumChange(
  sound: Element,
  kit: DrumKit,
  bar: number,
  onset: number,
  warnings: Set<string>,
  uncertain = false,
) {
  for (const setting of children(sound, 'midi-instrument')) {
    const id = setting.getAttribute('id')?.trim();
    const current = id ? kit.get(id) : undefined;
    if (
      !current ||
      !id ||
      !['midi-channel', 'midi-bank', 'midi-program', 'midi-unpitched'].some((name) =>
        firstChild(setting, name),
      )
    )
      continue;
    const key = midiValue(
      setting,
      'midi-unpitched',
      current.key === undefined ? undefined : current.key + 1,
    );
    const next: KitSettings = {
      label: current.label,
      channel: midiValue(setting, 'midi-channel', current.channel),
      bank: midiValue(setting, 'midi-bank', current.bank),
      program: midiValue(setting, 'midi-program', current.program),
      key: key === undefined ? undefined : key - 1,
      unknown: uncertain || sound.hasAttribute('time-only'),
    };
    const offset = onset === 0 ? '' : `에서 4분음표 ${Number(onset.toFixed(4)) || onset}개 뒤`;
    const position = `${current.label} (${id}) · ${bar}마디 시작${offset}`;
    if (supported(next) === undefined && supported(current) !== undefined)
      warnings.add(
        position +
          '부터 음색이나 전환 시점을 확인할 수 없어 다음 지원 음색 지시까지 이 악기의 타격만 생략합니다.',
      );
    else if (supported(next) !== undefined && supported(current) === undefined)
      warnings.add(position + '부터 지원 음색으로 연주를 재개합니다.');
    kit.set(id, next);
  }
}

export function drumKey(note: Element, kit: DrumKit): number | undefined {
  const references = [...children(note, 'instrument')];
  if (!references.length) return kit.size === 1 ? supported(kit.values().next().value) : undefined;
  const id = references[0]?.getAttribute('id')?.trim();
  return references.length === 1 && id ? supported(kit.get(id)) : undefined;
}
