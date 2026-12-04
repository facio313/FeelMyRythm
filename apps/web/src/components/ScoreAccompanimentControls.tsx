import { useState } from 'react';
import { parseMusicXmlAccompaniment, type MusicXmlPart } from '../lib/musicxml-accompaniment';
import { OmrMeasureReview, type OmrReviewOptions } from './OmrMeasureReview';
import { useAsync } from '../lib/useAsync';

interface Props {
  blob: Blob;
  selectedParts: MusicXmlPart[];
  onChange: (parts: MusicXmlPart[]) => void;
  playing: boolean;
  useOmrReleases?: boolean;
  review?: OmrReviewOptions;
}

export function ScoreAccompanimentControls({
  blob,
  selectedParts,
  onChange,
  playing,
  useOmrReleases = false,
  review,
}: Props) {
  const [requested, setRequested] = useState(false);
  const reviewNotation = Boolean(review);
  const shouldParse = requested || reviewNotation;
  const result = useAsync(
    async () =>
      shouldParse
        ? parseMusicXmlAccompaniment(await blob.text(), { useOmrReleases, reviewNotation })
        : null,
    [blob, shouldParse, useOmrReleases, reviewNotation],
  );
  const names = new Map<string, number>();
  for (const part of result.data?.parts ?? [])
    names.set(part.name, (names.get(part.name) ?? 0) + 1);
  return (
    <>
      {review && result.data && (
        <OmrMeasureReview parts={result.data.parts} options={review} disabled={playing} />
      )}
      {review && result.error && (
        <p role="status">인식한 기보의 마디를 검토할 수 없습니다. {result.error.message}</p>
      )}
      <details
        className="score-accompaniment"
        onToggle={(event) => {
          if (event.currentTarget.open) setRequested(true);
        }}
      >
        <summary>
          반주 파트 · {selectedParts.length ? `${selectedParts.length}개 선택` : '클릭만'}
        </summary>
        {result.loading ? <p role="status">반주 파트를 읽고 있습니다.</p> : null}
        {result.error ? (
          <p role="status">이 악보의 반주를 읽지 못했습니다. {result.error.message}</p>
        ) : null}
        {result.data ? (
          <fieldset disabled={playing}>
            <legend>들을 파트</legend>
            {result.data.parts.map((part) => {
              const playable = part.measures.some((measure) => measure.notes.length > 0);
              const checked = selectedParts.some((selected) => selected.id === part.id);
              return (
                <label key={part.id}>
                  <input
                    type="checkbox"
                    disabled={!playable}
                    checked={checked}
                    onChange={() =>
                      onChange(
                        checked
                          ? selectedParts.filter((selected) => selected.id !== part.id)
                          : [...selectedParts, part],
                      )
                    }
                  />
                  {part.name}
                  {(names.get(part.name) ?? 0) > 1 ? ` (${part.id})` : ''}
                  {!playable &&
                    (part.hasUnmappedPercussion ? ' (지원되는 타악기 음색 없음)' : ' (음표 없음)')}
                </label>
              );
            })}
            {result.data.warnings.map((warning) => (
              <p className="subtle" key={warning}>
                {warning}
              </p>
            ))}
          </fieldset>
        ) : null}
      </details>
    </>
  );
}
