import type { PerformanceTimeline, TempoMap, TempoSection } from '@feelmyrythm/core';
import { Button, Field } from '@feelmyrythm/ui';
import { useState } from 'react';

export function TempoBoundary({
  section,
  side,
  adjacent,
  change,
}: {
  section: TempoSection;
  side: 'startMeasure' | 'endMeasure';
  adjacent: TempoSection | undefined;
  change: (value: number) => void;
}) {
  const [text, setText] = useState<string>();
  const [warning, setWarning] = useState<string>();
  const start = side === 'startMeasure';
  const min = start ? (adjacent?.startMeasure ?? 0) + 1 : section.startMeasure;
  const max = start ? section.endMeasure : (adjacent?.endMeasure ?? section.endMeasure + 1) - 1;
  const commit = () => {
    if (!adjacent || text === undefined) return;
    const value = Number(text);
    setText(undefined);
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      setWarning(min + '–' + max + ' 사이의 정수만 가능합니다. 원래 경계를 유지했습니다.');
      return;
    }
    setWarning(undefined);
    if (value !== section[side]) change(value);
  };
  return (
    <Field
      label={start ? '시작 마디' : '끝 마디'}
      type="number"
      min={min}
      max={max}
      value={text ?? section[side]}
      readOnly={!adjacent}
      {...(warning
        ? { error: warning }
        : {
            hint: adjacent
              ? (start ? '앞' : '다음') + ' 구간의 경계도 같이 이동합니다.'
              : start
                ? '첫 구간은 1마디에서 시작합니다.'
                : '마지막 경계는 총 마디 수에서 바꿉니다.',
          })}
      onChange={(event) => {
        setText(event.target.value);
        setWarning(undefined);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        }
        if (event.key === 'Escape') {
          setText(undefined);
          setWarning(undefined);
        }
      }}
    />
  );
}

export function TempoMapPreview({
  timeline,
  map,
  select,
}: {
  timeline: PerformanceTimeline;
  map: TempoMap;
  select: (id: string) => void;
}) {
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState(false);
  const { entries } = timeline;
  const size = 24;
  const pages = Math.ceil(entries.length / size);
  const current = Math.min(page, pages - 1);
  const start = current * size;
  return (
    <details className="tempo-order" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>연주 순서와 회차 확인</summary>
      {open && (
        <>
          <p>
            처음부터 재생할 때 곡의 예비박은 {map.countIn.measures}마디입니다. 표시된 시간에는 첫
            예비박이 포함되지 않습니다.
          </p>
          {pages > 1 && (
            <div className="cluster">
              <Button disabled={current === 0} onClick={() => setPage(current - 1)}>
                앞 순서
              </Button>
              <span role="status">
                {current + 1} / {pages}
              </span>
              <Button disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>
                다음 순서
              </Button>
            </div>
          )}
          <ol start={start + 1}>
            {entries.slice(start, start + size).map((entry, index) => {
              const previous = entries[start + index - 1];
              const jumped = previous && previous.measureNumber + 1 !== entry.measureNumber;
              return (
                <li key={start + index}>
                  <Button variant="ghost" onClick={() => select(entry.sectionId)}>
                    {jumped ? previous.measureNumber + '마디에서 이동 → ' : ''}
                    {entry.measureNumber}마디 · {entry.pass}회차
                    {entry.fermata ? ' · 페르마타' : ''}
                    {entry.breath
                      ? ' · 쉼 ' +
                        Number((entry.breath.endTimeSec - entry.breath.startTimeSec).toFixed(2)) +
                        '초'
                      : ''}
                    {entry.resumeCountIn?.length
                      ? ' · 재개 예비박 ' + entry.resumeCountIn.length + '박'
                      : ''}
                  </Button>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </details>
  );
}
