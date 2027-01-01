import type { LocalScoreSummary } from './localDb';
import type { ScoreListItem } from './scoreApi';

// Before explicit grouping every local file shared the placeholder "local".
export function localSongId(score: Pick<LocalScoreSummary, 'repertoireItemId' | 'id'>) {
  return score.repertoireItemId === 'local' ? 'local:' + score.id : score.repertoireItemId;
}

export function scoreParts(scores: ScoreListItem[]) {
  return scores.sort(
    (a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }) || a.id.localeCompare(b.id),
  );
}

function baseName(score: ScoreListItem) {
  return score.instrument?.trim() || (score.kind === 'full' ? '총보' : score.name);
}

export function scorePartName(score: ScoreListItem, parts: ScoreListItem[]) {
  const base = baseName(score);
  const duplicates = parts.filter((candidate) => baseName(candidate) === base);
  if (duplicates.length < 2) return base;
  const matching = duplicates.filter((candidate) => candidate.name === score.name);
  const filename = base === score.name ? '' : ' · ' + score.name;
  return (
    base +
    filename +
    (matching.length > 1
      ? ' · ' + (matching.findIndex((candidate) => candidate.id === score.id) + 1)
      : '')
  );
}
