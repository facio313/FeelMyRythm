import { midiNoteName } from '@feelmyrythm/audio';
import type { TempoMap } from '@feelmyrythm/core';
import { Button } from '@feelmyrythm/ui';
import { useMemo, useState } from 'react';
import type { MusicXmlPart } from '../lib/musicxml-accompaniment';
import { findOmrMeasureIssues, omrPartCoverage, type MeasureToReview } from '../lib/omr-notation';
import { partEntries, type PartEntry } from '../lib/scoreAccompaniment';
import { canonicalMeasureNumber, type OmrDraft } from '../lib/scoreApi';

export type ReviewRegion = OmrDraft['regions'][number];

export interface OmrReviewLocation {
  map?: TempoMap;
  offset: number;
  savedRegions: readonly ReviewRegion[];
  draft?: OmrDraft;
  onInspect: (region: ReviewRegion, canonical?: number) => void;
}

export interface OmrReviewOptions extends OmrReviewLocation {
  draftRegions: readonly ReviewRegion[];
  onCorrect?: (partId: string, measure: number) => void;
  listeningParts?: string[];
  regionStatus: 'ready' | 'loading' | 'error';
}

const number = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 3 });
function description(issue: MeasureToReview) {
  if (issue.reason === 'alignmentGap')
    return '다른 파트와 번호를 맞춘 자리입니다. 이 파트에는 해당 마디가 기록되지 않았습니다.';
  if (issue.reason === 'empty') return '기보한 음표와 쉼표가 없습니다.';
  if (issue.reason === 'restsOnly') return '쉼표만 있습니다. 기준 마디 길이를 확인할 수 없습니다.';
  const basis = issue.basis === 'map' ? '연결한 템포맵' : '인식한 박자표';
  return (
    '4분음표 기준 ' +
    number.format(issue.written) +
    '개 · ' +
    basis +
    ' ' +
    number.format(issue.expected!) +
    '개보다 ' +
    (issue.reason === 'short' ? '짧습니다.' : '깁니다.')
  );
}

function barText(range: { first: number; last: number }) {
  return (
    (range.first === range.last ? String(range.first) : range.first + '–' + range.last) + '마디'
  );
}

function Coverage({ range }: { range: ReturnType<typeof omrPartCoverage> }) {
  const practice = range.practice;
  return (
    <div>
      <p>
        {range.source
          ? '이 파트의 파일 범위 · 악보 ' + barText(range.source)
          : '인식한 파일에 이 파트의 기보 마디가 없습니다.'}
        {practice &&
          (practice.overlap
            ? ' · 연습 ' + barText(practice.overlap) + ' (전체 ' + practice.total + '마디)'
            : ' · 연결한 연습 ' +
              barText({ first: 1, last: practice.total }) +
              '와 겹치는 구간이 없습니다.')}
      </p>
      {practice ? (
        <>
          {practice.uncovered.length > 0 && (
            <p>
              연습 {practice.uncovered.map(barText).join(', ')}는 파일 범위 밖이어서 이 파트의
              반주가 없습니다. 발췌 악보라면 의도한 범위인지 확인하세요.
            </p>
          )}
          {practice.outsideMap.length > 0 && (
            <p>
              악보 {practice.outsideMap.map(barText).join(', ')}는 연결한 연습 범위 밖에 있습니다.
            </p>
          )}
        </>
      ) : (
        <p>연결한 템포맵이 없어 연습 마디와 파일 범위를 대조할 수 없습니다.</p>
      )}
    </div>
  );
}

function firstPartNote(entry?: PartEntry) {
  const notes = entry?.first?.notes;
  const first = notes?.[0];
  if (!entry?.first || !first) return;
  const pitch = midiNoteName(first.midi);
  const name = first.percussion ? '타악기 MIDI ' + first.midi : '실음 ' + pitch.name + pitch.octave;
  const chord = entry.first.notes.length;
  return {
    measure: entry.first.measure,
    onset: first.onsetQuarters,
    name: chord > 1 ? name + ' 외 ' + (chord - 1) + '음' : name,
  };
}

const pageSize = 12;
export function OmrMeasureReview({
  parts,
  entries,
  options,
  disabled,
}: {
  parts: MusicXmlPart[];
  entries?: ReadonlyMap<string, PartEntry>;
  options: OmrReviewOptions;
  disabled: boolean;
}) {
  const issues = useMemo(
    () => findOmrMeasureIssues(parts, options.offset, options.map),
    [parts, options.offset, options.map],
  );
  const regions = useMemo(() => {
    const combined = new Map<number, { region: ReviewRegion; saved: boolean }>();
    for (const region of options.savedRegions) {
      if (!combined.has(region.measureNumber))
        combined.set(region.measureNumber, { region, saved: true });
    }
    for (const region of options.draftRegions) {
      if (!combined.has(region.measureNumber))
        combined.set(region.measureNumber, { region, saved: false });
    }
    return combined;
  }, [options.savedRegions, options.draftRegions]);
  const [selection, setSelection] = useState('');
  const [start, setStart] = useState(0);
  const totalMeasures = options.map?.totalMeasures;
  const coverages = useMemo(
    () =>
      new Map(parts.map((part) => [part.id, omrPartCoverage(part, options.offset, totalMeasures)])),
    [parts, options.offset, totalMeasures],
  );
  const active = coverages.has(selection)
    ? selection
    : (parts.find(
        (part) => issues.has(part.id) || coverages.get(part.id)?.practice?.uncovered.length,
      )?.id ?? parts[0]?.id);
  const coverage = active ? coverages.get(active) : undefined;
  const openings = useMemo(
    () => entries ?? partEntries(parts, options.map, options.offset),
    [entries, parts, options.map, options.offset],
  );
  const opening = active ? openings.get(active) : undefined;
  const firstNote = firstPartNote(opening);
  const entryRegion = firstNote && regions.get(firstNote.measure);
  const entryMeasure = firstNote && canonicalMeasureNumber(firstNote.measure, options.offset);
  const entryCanonical =
    entryMeasure !== undefined && (totalMeasures === undefined || entryMeasure <= totalMeasures)
      ? entryMeasure
      : undefined;

  const rows = (active ? issues.get(active) : undefined) ?? [];
  const total = [...issues.values()].reduce((count, partRows) => count + partRows.length, 0);
  const first = Math.min(start, Math.max(0, Math.floor((rows.length - 1) / pageSize) * pageSize));
  if (!parts.length) return <p>검토할 파트를 확인하지 못했습니다.</p>;
  return (
    <details open>
      <summary>
        {total ? '원본과 대조할 마디 · 파트별 ' + total + '건' : '인식한 마디 범위'}
      </summary>
      {total > 0 && (
        <p className="subtle">
          표시한 마디를 원본 악보와 대조해 주세요. 음높이와 쉼표를 포함한 전체 인식 정확도는 따로
          확인해야 합니다.
        </p>
      )}
      <label>
        검토할 파트
        <select
          value={active}
          onChange={(event) => {
            setSelection(event.currentTarget.value);
            setStart(0);
          }}
        >
          {parts.map((part) => (
            <option key={part.id} value={part.id}>
              {part.name} ({part.id}) · {issues.get(part.id)?.length ?? 0}건
            </option>
          ))}
        </select>
      </label>
      {active && options.listeningParts?.length && !options.listeningParts.includes(active) ? (
        <p role="status">
          검토하는 파트 {parts.find((part) => part.id === active)?.name} ({active})와 들을 파트{' '}
          {parts
            .filter((part) => options.listeningParts?.includes(part.id))
            .map((part) => part.name + ' (' + part.id + ')')
            .join(', ')}
          가 다릅니다.
        </p>
      ) : null}
      {coverage && <Coverage range={coverage} />}
      {firstNote ? (
        <div>
          <p>
            파일의 첫 반주 음표 · 악보 {firstNote.measure}마디
            {entryCanonical !== undefined &&
              entryCanonical !== firstNote.measure &&
              ' (연습 ' + entryCanonical + '마디)'}
            {firstNote.onset === 0
              ? ' 처음'
              : ' 처음부터 4분음표 ' + number.format(firstNote.onset) + '개 뒤'}
            {' · ' + firstNote.name}
          </p>
          {active && options.onCorrect ? (
            <Button
              disabled={disabled}
              onClick={() => options.onCorrect?.(active, firstNote.measure)}
            >
              이 파트의 첫 음표 마디 교정
            </Button>
          ) : null}
          {entryRegion && (
            <Button
              disabled={disabled}
              onClick={() => options.onInspect(entryRegion.region, entryCanonical)}
            >
              첫 음표 위치 보기 · 원본 {entryRegion.region.page}쪽
            </Button>
          )}
        </div>
      ) : opening?.silentTie ? (
        <p>
          파일 처음부터 연주하면 붙임줄의 첫 음이 무음이라 소리가 나지 않습니다.
          {opening.restartMeasure && ` 악보 ${opening.restartMeasure}마디부터 따로 들어 보세요.`}
        </p>
      ) : (
        <p>이 파트에서 반주로 읽은 음표가 없습니다.</p>
      )}
      {coverage?.source && !rows.length && (
        <p>이 파트의 기보 범위에서 빈 기보나 확인할 길이 차이를 찾지 못했습니다.</p>
      )}
      <ul>
        {rows.slice(first, first + pageSize).map((issue) => {
          const match = regions.get(issue.scoreMeasure);
          return (
            <li key={issue.scoreMeasure}>
              <strong>악보 {issue.scoreMeasure}마디</strong>
              {issue.canonical === undefined
                ? ' · 연습 범위 밖'
                : issue.canonical !== issue.scoreMeasure
                  ? ' · 연습 ' + issue.canonical + '마디'
                  : ''}
              {' · ' + description(issue)}
              {active && options.onCorrect ? (
                <Button
                  disabled={disabled}
                  onClick={() => options.onCorrect?.(active, issue.scoreMeasure)}
                >
                  이 파트의 {issue.scoreMeasure}마디 교정
                </Button>
              ) : null}
              {match ? (
                <Button
                  disabled={disabled}
                  onClick={() => options.onInspect(match.region, issue.canonical)}
                >
                  원본 {match.region.page}쪽 보기 · {match.saved ? '저장 영역' : '인식 초안 영역'}
                </Button>
              ) : (
                <span className="subtle">
                  {' '}
                  {options.regionStatus === 'loading'
                    ? '원본 위치 확인 중'
                    : options.regionStatus === 'error'
                      ? '인식 초안 위치 확인 실패'
                      : '원본 위치 미지정'}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length > pageSize && (
        <div>
          <Button disabled={first === 0} onClick={() => setStart(first - pageSize)}>
            이전 마디
          </Button>
          <span>
            {first + 1}–{Math.min(first + pageSize, rows.length)} / {rows.length}
          </span>
          <Button
            disabled={first + pageSize >= rows.length}
            onClick={() => setStart(first + pageSize)}
          >
            다음 마디
          </Button>
        </div>
      )}
    </details>
  );
}
