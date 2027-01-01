import { expandTimeline, type TempoMap } from '@feelmyrythm/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';
import { scaleScoreTimeline } from '../lib/scorePracticeSpeed';
import { ScorePracticeLoop } from './ScorePracticeLoop';

afterEach(cleanup);

function score(totalMeasures: number): TempoMap {
  const map = createDefaultTempoMap();
  map.totalMeasures = totalMeasures;
  map.sections[0]!.endMeasure = totalMeasures;
  map.sections[0]!.bpm = 120;
  return map;
}

function editor(map: TempoMap, currentMeasure = 1) {
  const onChange = vi.fn();
  const panel = (speed: number) => (
    <ScorePracticeLoop
      map={map}
      loop={undefined}
      playing={false}
      onChange={onChange}
      currentMeasure={currentMeasure}
      practiceSpeedPercent={speed}
    />
  );
  const view = render(panel(100));
  fireEvent.click(screen.getByText('연습 구간 · 전체 악보'));
  return {
    apply: () => fireEvent.click(screen.getByText('구간 적용')),
    last: (value: string) =>
      fireEvent.change(screen.getByLabelText('끝 마디'), { target: { value } }),
    times: (value: string) =>
      fireEvent.change(screen.getByLabelText('연주 횟수'), { target: { value } }),
    speed: (value: number) => view.rerender(panel(value)),
    onChange,
  };
}

it('previews the actual ending order and scaled duration including the final breath but no final reentry cue', () => {
  const map = score(4);
  map.jumps = [
    {
      type: 'repeat',
      startMeasure: 1,
      endMeasure: 3,
      times: 2,
      endings: [
        { measures: [2, 2], forPass: [1] },
        { measures: [3, 3], forPass: [2] },
      ],
    },
  ];
  map.measureExpressions = [{ measure: 4, breath: { durationSec: 1, countIn: true } }];
  const ui = editor(map);
  ui.last('4');
  expect(screen.getByText(/한 회의 연주 순서/)).toHaveTextContent('5마디 · 1 → 2 → 1 → 3 → 4');
  expect(screen.getByText(/연습 속도 100%/)).toHaveTextContent('전체 2회 약 24초');
  ui.speed(50);
  expect(screen.getByText(/연습 속도 50%/)).toHaveTextContent('전체 2회 약 48초');
  ui.last('2');
  expect(screen.getByText(/한 회의 연주 순서/)).toHaveTextContent(
    /^한 회의 연주 순서 · 2마디 · 1 → 2$/,
  );
  expect(screen.getByText(/연습 속도 50%/)).toHaveTextContent('전체 2회 약 16초');
  ui.last('4');
  ui.apply();
  const range = { startMeasure: 1, endMeasure: 4, times: 2 };
  expect(ui.onChange).toHaveBeenCalledWith(range);
  const actual = scaleScoreTimeline(expandTimeline(map, { practiceLoop: range }), 50);
  expect(actual.entries.map((e) => e.measureNumber)).toEqual([1, 2, 1, 3, 4, 1, 2, 1, 3, 4]);
  expect(actual.totalDurationSec).toBe(48);
});

it('suggests a reachable range when the ending containing the last bar has already passed', () => {
  const map = score(4);
  map.jumps = [
    {
      type: 'repeat',
      startMeasure: 1,
      endMeasure: 3,
      times: 2,
      endings: [
        { measures: [2, 2], forPass: [2] },
        { measures: [3, 3], forPass: [1] },
      ],
    },
  ];
  const ui = editor(map, 2);
  ui.last('3');
  ui.apply();
  expect(ui.onChange).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent(/1 → 3 → 1 → 2 → 4.*2~2마디를 1회/);
  ui.last('2');
  ui.times('1');
  ui.apply();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(ui.onChange).toHaveBeenCalledExactlyOnceWith({
    startMeasure: 2,
    endMeasure: 2,
    times: 1,
  });
});

it('provides a playable boundary pair when a return to Fine ends before the selected bar', () => {
  const map = score(4);
  map.jumps = [{ type: 'dc', atMeasure: 3, alFine: 2 }];
  const ui = editor(map, 2);
  ui.last('4');
  ui.apply();
  expect(screen.getByRole('alert')).toHaveTextContent(/1 → 2 → 3 → 1 → 2.*2~3마디를 1회/);
  expect(ui.onChange).not.toHaveBeenCalled();
  ui.last('3');
  ui.times('1');
  expect(screen.queryByRole('alert')).toBeNull();
  ui.apply();
  expect(ui.onChange).toHaveBeenCalledWith({ startMeasure: 2, endMeasure: 3, times: 1 });
});

it.each(['visits', 'clicks'])(
  'identifies the exceeded %s budget before applying the range',
  (limit) => {
    const visits = limit === 'visits';
    const map = score(visits ? 2000 : 1000);
    if (visits) {
      map.jumps = [{ type: 'repeat', startMeasure: 1, endMeasure: 1999, times: 7 }];
    } else {
      map.sections[0]!.timeSignature.num = 8;
      map.sections[0]!.accentPattern = [2, 1, 1, 1, 1, 1, 1, 1];
      map.sections[0]!.subdivision = 4;
    }
    const ui = editor(map);
    ui.times('8');
    ui.last(String(map.totalMeasures));
    ui.apply();
    expect(screen.getByRole('alert')).toHaveTextContent(
      visits ? /마디 방문 수.*연주 횟수를 줄이세요/ : /클릭 수.*박 분할을 낮추세요/,
    );
    expect(ui.onChange).not.toHaveBeenCalled();
    ui.times('1');
    expect(screen.queryByRole('alert')).toBeNull();
    ui.apply();
    expect(ui.onChange).toHaveBeenCalledExactlyOnceWith({
      startMeasure: 1,
      endMeasure: map.totalMeasures,
      times: 1,
    });
  },
);

it('keeps the complete order available on demand without exposing a long passage by default', async () => {
  const ui = editor(score(64));
  ui.last('64');
  expect(screen.getByText(/한 회의 연주 순서/)).toHaveTextContent(/64마디 · 1 → 2.*….*63 → 64$/);
  const complete = Array.from({ length: 64 }, (_, i) => i + 1).join(' → ');
  expect(screen.queryByText(complete)).toBeNull();
  fireEvent.click(screen.getByText('한 회의 전체 순서 보기'));
  expect(await screen.findByText(complete)).toBeVisible();
});
