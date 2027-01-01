import type { TempoMap } from '@feelmyrythm/core';
import { BeatVisualizer, Modal } from '@feelmyrythm/ui';
import { Square } from 'lucide-react';
import type { MetronomeController } from '../lib/useMetronome';
import './metronome-performance.css';

export function MetronomePerformance({
  map,
  title,
  player,
  onStop,
}: {
  map: TempoMap;
  title: string;
  player: MetronomeController;
  onStop: () => void;
}) {
  const position = player.visualPosition ?? player.position;
  const section = map.sections.find((item) => item.id === position.sectionId) ?? map.sections[0]!;
  const meter = section.timeSignature.num + '/' + section.timeSignature.denom;
  const bpm = Math.round((position.bpm ?? section.bpm) * 10) / 10;
  const count = position.beatCount;
  return (
    <Modal
      open
      title={title}
      onOpenChange={(open) => {
        if (!open) onStop();
      }}
    >
      <section className="performance-stage fmr-tabular" aria-label="메트로놈 재생 화면">
        <BeatVisualizer
          className="performance-stage__progress"
          running
          frameSource={player.frameSource}
          variant="progress"
          showProgress
          countInDisplay="hidden"
        />
        <header>
          <span>마디 {position.measureNumber}</span>
          <strong>{title}</strong>
        </header>
        <BeatVisualizer
          className="performance-stage__number"
          running
          frameSource={player.frameSource}
          variant="number"
          progressStyle="background"
          countInDisplay="overlay"
          label="현재 박 숫자"
        />
        <div className="performance-stage__beats" aria-hidden>
          {count <= 12 ? (
            Array.from({ length: count }, (_, index) => (
              <span
                key={index}
                data-current={
                  index === position.beatIndex && !position.isCountIn && !position.isResting
                }
              >
                {index + 1}
              </span>
            ))
          ) : (
            <strong>
              {position.beatIndex + 1} / {count}
            </strong>
          )}
        </div>
        <div className="performance-stage__tempo">
          <strong>{bpm}</strong>
          <span className="sr-only"> BPM </span>
          <span>{meter}</span>
        </div>
        <button type="button" aria-label="메트로놈 정지" onClick={onStop}>
          <Square size={26} fill="currentColor" aria-hidden />
        </button>
      </section>
    </Modal>
  );
}
