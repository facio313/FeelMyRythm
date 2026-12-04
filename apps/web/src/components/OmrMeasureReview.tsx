import type { TempoMap } from '@feelmyrythm/core';
import { Button } from '@feelmyrythm/ui';
import { useMemo, useState } from 'react';
import type { MusicXmlPart } from '../lib/musicxml-accompaniment';
import { findOmrMeasureIssues, type MeasureToReview } from '../lib/omr-notation';
import type { OmrDraft } from '../lib/scoreApi';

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
  regionStatus: 'ready' | 'loading' | 'error';
}

const number = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 3 });
function description(issue: MeasureToReview) {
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

const pageSize = 12;
export function OmrMeasureReview({
  parts,
  options,
  disabled,
}: {
  parts: MusicXmlPart[];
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
  const active = issues.has(selection) ? selection : issues.keys().next().value;
  const rows = active ? issues.get(active)! : [];
  const total = [...issues.values()].reduce((count, partRows) => count + partRows.length, 0);
  const first = Math.min(start, Math.max(0, Math.floor((rows.length - 1) / pageSize) * pageSize));
  if (!total) return <p>마디 검토에서 빈 기보나 확인할 길이 차이를 찾지 못했습니다.</p>;
  return (
    <details open>
      <summary>원본과 대조할 마디 · 파트별 {total}건</summary>
      <p className="subtle">
        표시한 마디를 원본 악보와 대조해 주세요. 음높이와 쉼표를 포함한 전체 인식 정확도는 따로
        확인해야 합니다.
      </p>
      <label>
        검토할 파트
        <select
          value={active}
          onChange={(event) => {
            setSelection(event.currentTarget.value);
            setStart(0);
          }}
        >
          {parts
            .filter((part) => issues.has(part.id))
            .map((part) => (
              <option key={part.id} value={part.id}>
                {part.name} ({part.id}) · {issues.get(part.id)!.length}건
              </option>
            ))}
        </select>
      </label>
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
