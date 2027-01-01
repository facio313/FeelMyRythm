import type { PracticeVersionSummary } from './localDb';

export type PracticeLabels = Pick<PracticeVersionSummary, 'name' | 'group' | 'tags'>;
export const labelFields = ['name', 'group', 'tags'] as const;
export type LabelField = (typeof labelFields)[number];

// Count the full list before search, paging, or moving the active row to the top.
export function practiceCopyLabels(
  versions: readonly Pick<PracticeVersionSummary, 'id' | 'name'>[],
) {
  const idsByName = new Map<string, string[]>();
  for (const { id, name } of versions) {
    const key = name.trim().replace(/\s+/g, ' ').normalize();
    const ids = idsByName.get(key);
    if (ids) ids.push(id);
    else idsByName.set(key, [id]);
  }
  const labels = new Map<string, string>();
  for (const ids of idsByName.values()) {
    if (ids.length < 2) continue;
    ids.forEach((id, index) => labels.set(id, `동명 버전 ${index + 1}/${ids.length}`));
  }
  return labels;
}

export class PracticeLabelConflict extends Error {
  constructor(
    readonly latest: PracticeLabels,
    readonly merged: PracticeLabels,
    readonly conflicts: LabelField[],
  ) {
    super('다른 창에서도 같은 항목을 수정했습니다. 보관할 값을 선택하세요.');
  }
}

export function mergePracticeLabels(
  current: PracticeLabels,
  edited: PracticeLabels,
  original: PracticeLabels,
): PracticeLabels {
  const conflicts: LabelField[] = [];
  const choose = <Field extends LabelField>(field: Field): PracticeLabels[Field] => {
    const before = JSON.stringify(original[field]);
    const mine = JSON.stringify(edited[field]);
    const latest = JSON.stringify(current[field]);
    if (mine === before) return current[field];
    if (latest !== before && latest !== mine) conflicts.push(field);
    return edited[field];
  };
  const merged = { name: choose('name'), group: choose('group'), tags: choose('tags') };
  if (conflicts.length) throw new PracticeLabelConflict(current, merged, conflicts);
  return merged;
}
