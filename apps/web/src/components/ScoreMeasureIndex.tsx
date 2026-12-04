import { useState } from 'react';
import type { ScoreRegion } from '../lib/musicxml-layout';

export function ScoreMeasureIndex({
  page,
  measures,
  current,
  onSelect,
}: {
  page: number;
  measures: Array<[number, ScoreRegion]>;
  current: number;
  onSelect: (measure: number, page: number) => void;
}) {
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  if (!measures.length) return null;
  const compact = measures.length > 12;
  const active = measures.findIndex(([number]) => number >= current);
  const from = Math.max(
    1,
    Math.min(measures.length - 8, (active === -1 ? measures.length - 1 : active) - 3),
  );
  const listed = compact
    ? [measures[0]!, ...measures.slice(from, from + 7), measures[measures.length - 1]!]
    : measures;
  return (
    <nav className="score-measure-index" aria-label={`${page}페이지 마디 선택`}>
      {listed.map(([number, region], index) => (
        <span key={number}>
          {compact &&
          ((index === 1 && from > 1) ||
            (index === listed.length - 1 && from + 7 < measures.length - 1)) ? (
            <span aria-hidden="true"> … </span>
          ) : null}
          <button
            type="button"
            aria-current={current === number ? 'true' : undefined}
            onClick={() => onSelect(number, region.page)}
          >
            {number}마디
          </button>
        </span>
      ))}
      {compact ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const target = measures.find(([number]) => number === Number(input));
            if (!target) {
              setError('이 페이지에 표시된 마디 번호를 입력하세요.');
              return;
            }
            setError('');
            onSelect(target[0], target[1].page);
          }}
        >
          <label>
            마디 바로 찾기{' '}
            <input
              type="number"
              min={measures[0]![0]}
              max={measures.at(-1)![0]}
              required
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                setError('');
              }}
            />
          </label>
          <button type="submit">이동</button>
          {error ? <span role="status">{error}</span> : null}
        </form>
      ) : null}
    </nav>
  );
}
