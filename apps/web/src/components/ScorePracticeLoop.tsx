import { useRef, useState } from 'react';
import { Button, Field } from '@feelmyrythm/ui';
import { expandTimeline, type PracticeLoop, type TempoMap } from '@feelmyrythm/core';

interface Props {
  map: TempoMap;
  currentMeasure: number;
  loop: PracticeLoop | undefined;
  playing: boolean;
  onChange: (loop: PracticeLoop | undefined) => void;
}

export function ScorePracticeLoop({ map, currentMeasure, loop, playing, onChange }: Props) {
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
    try {
      expandTimeline(map, { practiceLoop: next });
    } catch {
      setError(
        '이 범위를 연주할 수 없습니다. 두 마디가 차례로 나오는지 확인하거나 구간과 횟수를 줄여 주세요.',
      );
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
