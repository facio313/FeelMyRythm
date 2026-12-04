import { requireConcertAHz, TUNER_A4_PRESETS, type ConcertAPreset } from '@feelmyrythm/audio';

export function ScoreConcertPitch({
  hz,
  playing,
  fixed,
  onChange,
}: {
  hz: ConcertAPreset;
  playing: boolean;
  fixed: boolean;
  onChange: (hz: ConcertAPreset) => void;
}) {
  return (
    <details className="score-tempo-link">
      <summary>반주 기준음 · A4 {hz} Hz</summary>
      {fixed ? (
        <p>이 연습 버전에 저장한 기준음입니다.</p>
      ) : (
        <label>
          반주 A4 기준음
          <select
            className="fmr-input"
            value={hz}
            disabled={playing}
            onChange={(event) => onChange(requireConcertAHz(Number(event.currentTarget.value)))}
          >
            {TUNER_A4_PRESETS.map((preset) => (
              <option key={preset} value={preset}>
                {preset} Hz
              </option>
            ))}
          </select>
        </label>
      )}
    </details>
  );
}
