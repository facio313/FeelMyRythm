import { useMemo, useRef, useState } from 'react';
import { Button, Field } from '@feelmyrythm/ui';
import {
  expandTimeline,
  TimelineExpansionError,
  type PracticeLoop,
  type TempoMap,
} from '@feelmyrythm/core';
import { practiceSpeedRatio } from '../lib/scorePracticeSpeed';

const orderPreviewLimit = 16;

function compactOrder(order: number[]) {
  if (order.length <= orderPreviewLimit) return order.join(' → ');
  return order.slice(0, 6).join(' → ') + ' → … → ' + order.slice(-6).join(' → ');
}

function suggestedRange(map: TempoMap, { startMeasure, endMeasure }: PracticeLoop) {
  const { entries } = expandTimeline(map);
  const route = entries.map((entry) => entry.measureNumber);
  const start = route.includes(startMeasure)
    ? startMeasure
    : (route.find((measure) => measure >= startMeasure && measure <= endMeasure) ?? route[0]!);
  let end = start;
  for (let i = route.indexOf(start); i < route.length; i++) {
    const measure = route[i]!;
    if (measure > end && measure <= endMeasure) end = measure;
  }
  return `전곡 순서 · ${compactOrder(route)}. 예를 들어 ${start}~${end}마디를 1회로 설정해 보세요.`;
}

function rangeError(map: TempoMap, range: PracticeLoop, cause: Error) {
  const code = cause instanceof TimelineExpansionError ? cause.code : undefined;
  if (code === 'range-order') {
    return (
      '도돌이나 이동 지시 때문에 선택한 시작과 끝 마디를 순서대로 지나지 않습니다. ' +
      suggestedRange(map, range)
    );
  }
  if (code === 'visit-limit') {
    return '도돌이를 포함한 마디 방문 수가 한도를 넘습니다. 반복되는 마디가 적은 구간을 고르거나 연주 횟수를 줄이세요.';
  }
  if (code === 'click-limit') {
    return '예비박과 분할박을 포함한 클릭 수가 한도를 넘습니다. 구간이나 연주 횟수를 줄이거나 템포맵의 박 분할을 낮추세요.';
  }
  return '이 범위를 연주할 수 없습니다. 템포맵의 박자와 이동 지시를 확인하세요. ' + cause.message;
}

function duration(seconds: number) {
  const tenths = Math.round(seconds * 10);
  if (!tenths) return '0.1초 미만';
  const minutes = Math.floor(tenths / 600);
  return (minutes ? `${minutes}분 ` : '') + String((tenths % 600) / 10) + '초';
}

function OrderPreview({ order }: { order: number[] }) {
  const [showAll, setShowAll] = useState(false);
  return (
    <>
      <p>
        한 회의 연주 순서 · {order.length}마디 · {compactOrder(order)}
      </p>
      {order.length > orderPreviewLimit && (
        <details onToggle={(event) => setShowAll(event.currentTarget.open)}>
          <summary>한 회의 전체 순서 보기</summary>
          {showAll && <p>{order.join(' → ')}</p>}
        </details>
      )}
    </>
  );
}

interface Props {
  map: TempoMap;
  currentMeasure: number;
  practiceSpeedPercent: number;
  loop: PracticeLoop | undefined;
  playing: boolean;
  validate?: (loop: PracticeLoop) => string | undefined;
  onChange: (loop: PracticeLoop | undefined) => void;
}

export function ScorePracticeLoop({
  map,
  currentMeasure,
  practiceSpeedPercent,
  loop,
  playing,
  validate,
  onChange,
}: Props) {
  const panel = useRef<HTMLDetailsElement>(null);
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [times, setTimes] = useState('2');
  const [error, setError] = useState('');

  function openEditor() {
    const measure = Math.min(map.totalMeasures, Math.max(1, currentMeasure));
    setFirst(String(loop?.startMeasure ?? measure));
    setLast(String(loop?.endMeasure ?? measure));
    setTimes(String(loop?.times ?? 2));
    setError('');
  }

  function closeEditor() {
    if (!panel.current) return;
    panel.current.open = false;
    panel.current.querySelector('summary')?.focus();
  }

  const check = useMemo(() => {
    const next = { startMeasure: Number(first), endMeasure: Number(last), times: Number(times) };
    if (
      !first ||
      !last ||
      !times ||
      !Number.isInteger(next.startMeasure) ||
      !Number.isInteger(next.endMeasure) ||
      !Number.isInteger(next.times) ||
      next.startMeasure < 1 ||
      next.endMeasure < next.startMeasure ||
      next.endMeasure > map.totalMeasures ||
      next.times < 1 ||
      next.times > 8
    )
      return;
    try {
      const { entries, totalDurationSec } = expandTimeline(map, { practiceLoop: next });
      const order = entries
        .filter((entry) => entry.practiceIteration === 1)
        .map((entry) => entry.measureNumber);
      const skipped = next.endMeasure - next.startMeasure + 1 - new Set(order).size;
      return { order, totalDurationSec, skipped };
    } catch (reason) {
      return { error: reason instanceof Error ? reason : new Error(String(reason)) };
    }
  }, [first, last, times, map]);

  function apply() {
    const next = { startMeasure: Number(first), endMeasure: Number(last), times: Number(times) };
    if (
      !Number.isInteger(next.startMeasure) ||
      !Number.isInteger(next.endMeasure) ||
      next.startMeasure < 1 ||
      next.endMeasure < next.startMeasure ||
      next.endMeasure > map.totalMeasures
    ) {
      setError(`시작과 끝을 1~${map.totalMeasures}마디 안에서 순서대로 입력해 주세요.`);
      return;
    }
    if (!Number.isInteger(next.times) || next.times < 1 || next.times > 8) {
      setError('연주 횟수는 1~8회 사이의 정수로 입력해 주세요.');
      return;
    }
    const issue = check?.error ? rangeError(map, next, check.error) : validate?.(next);
    if (issue) {
      setError(issue);
      return;
    }
    onChange(next);
    closeEditor();
    setError('');
  }

  return (
    <details ref={panel} className="score-tempo-link score-loop">
      <summary
        onClick={() => {
          if (!panel.current?.open) openEditor();
        }}
      >
        연습 구간 ·{' '}
        {loop ? `${loop.startMeasure}–${loop.endMeasure}마디 · ${loop.times}회` : '전체 악보'}
      </summary>
      <form
        onChange={() => setError('')}
        onSubmit={(event) => {
          event.preventDefault();
          apply();
        }}
      >
        <Field
          label="시작 마디"
          type="number"
          inputMode="numeric"
          min={1}
          max={map.totalMeasures}
          value={first}
          onChange={(event) => setFirst(event.target.value)}
          disabled={playing}
          required
        />
        <Field
          label="끝 마디"
          type="number"
          inputMode="numeric"
          min={1}
          max={map.totalMeasures}
          value={last}
          onChange={(event) => setLast(event.target.value)}
          disabled={playing}
          required
        />
        <Field
          label="연주 횟수"
          type="number"
          inputMode="numeric"
          min={1}
          max={8}
          value={times}
          onChange={(event) => setTimes(event.target.value)}
          disabled={playing}
          required
        />
        {check?.order ? (
          <div className="score-loop__preview subtle">
            <OrderPreview key={first + '-' + last} order={check.order} />
            <p>
              끝 마디를 처음 연주하면 한 회가 끝납니다. 구간 밖 마디는 건너뜁니다.
              {check.skipped > 0 &&
                ` 이 구간에서도 이동 지시로 ${check.skipped}개 마디를 건너뜁니다.`}
            </p>
            <p>
              연습 속도 {practiceSpeedPercent}% · 전체 {times}회 약{' '}
              {duration(check.totalDurationSec / practiceSpeedRatio(practiceSpeedPercent))} (처음
              예비박 제외, 쉼과 재진입 예비박 포함)
            </p>
          </div>
        ) : null}
        {error && <p role="alert">{error}</p>}
        <div className="inline-actions">
          <Button type="submit" disabled={playing}>
            구간 적용
          </Button>
          {loop && (
            <Button
              type="button"
              disabled={playing}
              onClick={() => {
                onChange(undefined);
                closeEditor();
              }}
            >
              전체 악보로
            </Button>
          )}
        </div>
      </form>
    </details>
  );
}
