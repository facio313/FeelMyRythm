import type { TempoMap, TempoSection, TempoMapValidationIssue } from '@feelmyrythm/core';

export function sectionTitle(section: TempoSection, index: number) {
  return section.label?.trim() || '구간 ' + (index + 1);
}
export function sectionRange(section: TempoSection, index: number) {
  return (
    sectionTitle(section, index) + ' · ' + section.startMeasure + '–' + section.endMeasure + '마디'
  );
}
export function timelineLayout(map: TempoMap) {
  const ends: number[] = [];
  // Allocate one lane per overlapping repeat, then reuse it after its final bar.
  const repeats = map.jumps
    .filter((jump) => jump.type === 'repeat')
    .sort((a, b) => a.startMeasure - b.startMeasure || b.endMeasure - a.endMeasure)
    .map((jump) => {
      let lane = ends.findIndex((end) => end < jump.startMeasure);
      if (lane < 0) lane = ends.length;
      ends[lane] = jump.endMeasure;
      return { ...jump, lane };
    });
  const minimum = map.sections.reduce(
    (size, section) => Math.min(size, section.endMeasure - section.startMeasure + 1),
    map.totalMeasures,
  );
  // At 50% zoom the shortest repeat still needs 1.5rem for its ×N label.
  const repeatRemPerMeasure = repeats.reduce(
    (size, jump) => Math.max(size, 3 / Math.max(1, jump.endMeasure - jump.startMeasure + 1)),
    0,
  );
  return {
    repeats,
    laneCount: ends.length,
    perMeasure: Math.max(18, 96 / Math.max(1, minimum)),
    repeatRemPerMeasure,
  };
}
const issueNames: Record<string, string> = {
  name: '이름',
  label: '구간 이름',
  startMeasure: '시작 마디',
  endMeasure: '끝 마디',
  bpm: 'BPM',
  tempoChange: '템포 변화',
  timeSignature: '박자표',
  num: '박자 분자',
  denom: '박자 분모',
  beatUnit: '박 단위',
  fermata: '페르마타',
  breath: '숨 고르기',
  subdivision: '분할',
  accentPattern: '강세',
  targetBpm: '도착 BPM',
  extraBeats: '연장 박 수',
  durationSec: '쉼 길이',
  times: '반복 횟수',
  endings: '반복 괄호',
  alFine: 'Fine',
  alCoda: 'Coda',
  atMeasure: '이동 마디',
  segnoMeasure: '세뇨',
  toCodaMeasure: 'To Coda',
  codaMeasure: 'Coda',
  countIn: '예비박',
  anacrusis: '못갖춘마디',
  totalMeasures: '총 마디 수',
  measure: '마디 번호',
};
export function issueLocation(map: TempoMap, issue: TempoMapValidationIssue) {
  const { path } = issue;
  const match = /^(sections|measureExpressions|jumps)\[(\d+)\]/.exec(path);
  const index = Number(match?.[2]);
  const section = match?.[1] === 'sections' ? map.sections[index] : undefined;
  const expression =
    match?.[1] === 'measureExpressions' ? map.measureExpressions?.[index] : undefined;
  const jump = match?.[1] === 'jumps' ? map.jumps[index] : undefined;
  const name = section
    ? sectionRange(section, index)
    : expression
      ? expression.measure + '마디 표현'
      : jump
        ? index + 1 + '번 ' + { dc: 'D.C.', ds: 'D.S.', repeat: '도돌이', coda: 'Coda' }[jump.type]
        : '곡 전체';
  const fields = path.split('.').flatMap((part) => {
    const label = issueNames[part.split('[')[0]!];
    return label ? [label] : [];
  });
  return {
    name: [name, ...fields].join(' · '),
    section,
    scope: section
      ? 'tempo-section'
      : expression
        ? 'tempo-expression-' + index
        : jump
          ? 'tempo-jump-' + index
          : 'tempo-settings',
    field: fields.at(-1),
  };
}

export function focusTempoIssue(scope: string, field: string | undefined) {
  window.requestAnimationFrame(() => {
    const panel = document.getElementById(scope);
    if (!panel) return;
    const controls = Array.from(
      panel.querySelectorAll<HTMLElement>(
        'input:not(:disabled), select:not(:disabled), button:not(:disabled)',
      ),
    );
    const invalid = controls.filter((control) => control.getAttribute('aria-invalid') === 'true');
    const preferred = field
      ? invalid.find((item) => item.closest('label')?.textContent?.includes(field))
      : undefined;
    const target = preferred ?? invalid[0] ?? controls[0] ?? panel;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: 'center', inline: 'nearest' });
  });
}
