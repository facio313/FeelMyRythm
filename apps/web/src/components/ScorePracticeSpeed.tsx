import { Button } from '@feelmyrythm/ui';
import { MIN_PRACTICE_SPEED, ORIGINAL_SPEED } from '../lib/scorePracticeSpeed';

export function ScorePracticeSpeed({
  percent,
  playing,
  onChange,
}: {
  percent: number;
  playing: boolean;
  onChange: (percent: number) => void;
}) {
  return (
    <details className="score-practice-speed score-tempo-link">
      <summary>연습 속도 · {percent}%</summary>
      <div>
        <label>
          연습 속도 (%)
          <input
            type="range"
            min={MIN_PRACTICE_SPEED}
            max={ORIGINAL_SPEED}
            step={1}
            value={percent}
            aria-valuetext={`${percent}%`}
            disabled={playing}
            onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
          />
        </label>
        <Button
          disabled={playing || percent === ORIGINAL_SPEED}
          onClick={() => onChange(ORIGINAL_SPEED)}
        >
          원속도로
        </Button>
      </div>
      <p className="subtle">
        {playing ? '정지 후 속도를 변경할 수 있습니다.' : '원곡의 25~100%로 연습합니다.'}
      </p>
    </details>
  );
}
