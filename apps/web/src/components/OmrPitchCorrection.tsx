import { Button } from '@feelmyrythm/ui';
import { useMemo, useRef, useState } from 'react';
import { loadOmrPitchEditor, pitchIssue, type OmrPitchEditor } from '../lib/omr-pitch-edit';
import { useAsync } from '../lib/useAsync';
import './OmrPitchCorrection.css';

export interface CorrectionTarget {
  partId: string;
  measure: number;
}
interface Props {
  request?: CorrectionTarget;
  blob: Blob;
  initialPart?: string;
  initialMeasure: number;
  disabled: boolean;
  onPreview: (corrected: Blob, description: string, target: CorrectionTarget) => Promise<void>;
}

type Note = ReturnType<OmrPitchEditor['notes']>[number];
const accidentals = new Map([
  [-2, '𝄫'],
  [-1, '♭'],
  [0, ''],
  [1, '♯'],
  [2, '𝄪'],
]);
function pitchName(note: Pick<Note, 'step' | 'alter' | 'octave'>) {
  return note.step + (accidentals.get(note.alter) ?? `(${note.alter})`) + note.octave;
}

export function OmrPitchCorrection({ blob, ...props }: Props) {
  const [open, setOpen] = useState(Boolean(props.request));
  const details = useRef<HTMLDetailsElement>(null);
  const read = useAsync(async () => (open ? loadOmrPitchEditor(blob) : null), [blob, open]);
  return (
    <details
      className="omr-pitch-correction"
      ref={details}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>한 음의 기보음 교정</summary>
      {open && read.loading && <p role="status">원본 음표를 읽는 중…</p>}
      {open && read.error && (
        <p role="alert">
          {read.error.message} 원본 MusicXML을 내려받아 외부 편집기에서 교정할 수 있습니다.
        </p>
      )}
      {open && read.data && (
        <PitchForm
          {...props}
          {...(props.request
            ? { initialPart: props.request.partId, initialMeasure: props.request.measure }
            : {})}
          editor={read.data}
          onCancel={() => {
            if (!details.current) return;
            details.current.open = false;
            details.current.querySelector('summary')?.focus();
          }}
        />
      )}
    </details>
  );
}

function PitchForm({
  editor,
  initialPart,
  initialMeasure,
  disabled,
  onPreview,
  onCancel,
}: Omit<Props, 'blob'> & { editor: OmrPitchEditor; onCancel: () => void }) {
  const [partId, setPart] = useState(
    () => editor.parts.find((p) => p.id === initialPart)?.id ?? editor.parts[0]?.id ?? '',
  );
  const [measureText, setMeasure] = useState(() => {
    const available = editor.measures(partId);
    return String(
      available.some((bar) => bar.index === initialMeasure)
        ? initialMeasure
        : (available[0]?.index ?? ''),
    );
  });
  const [changedMeasure, setChangedMeasure] = useState(false);
  const [noteId, setNote] = useState('');
  const measure = Number(measureText);
  const measures = useMemo(() => (partId ? editor.measures(partId) : []), [editor, partId]);
  const bar = measures.find((m) => m.index === measure);
  const notes = useMemo(() => (bar ? editor.notes(partId, bar.index) : []), [editor, partId, bar]);
  const current = notes.find((n) => String(n.id) === noteId && n.editable);
  return (
    <fieldset disabled={disabled}>
      <legend>인식 원본의 음표 선택</legend>
      <label className="fmr-field">
        교정할 파트
        <select
          className="fmr-input"
          value={partId}
          onChange={(e) => {
            const options = editor.measures(e.target.value);
            setPart(e.target.value);
            if (!options.some((bar) => bar.index === measure))
              setMeasure(String(options[0]?.index ?? ''));
            setNote('');
          }}
        >
          {editor.parts.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.id})
            </option>
          ))}
        </select>
      </label>
      <label className="fmr-field">
        교정할 악보 마디
        <input
          type="number"
          className="fmr-input"
          min={1}
          step={1}
          max={measures.at(-1)?.index}
          value={measureText}
          onChange={(e) => {
            setChangedMeasure(true);
            setMeasure(e.target.value);
            setNote('');
          }}
        />
      </label>
      {!changedMeasure && !measures.some((item) => item.index === initialMeasure) ? (
        <p role="status">현재 연습 마디에 대응하는 원본이 없어 이 파트의 첫 마디를 선택했습니다.</p>
      ) : null}
      {!bar && measures.length ? (
        <Button
          onClick={() => {
            setMeasure(String(measures[0]!.index));
            setNote('');
            setChangedMeasure(true);
          }}
        >
          첫 원본 마디로
        </Button>
      ) : null}
      {bar && (
        <span>
          악보 순서 {bar.index}마디 · 원본 번호 {bar.number || '없음'}
        </span>
      )}
      {!bar ? (
        <p>이 파트에서 해당 순서의 마디를 찾을 수 없습니다.</p>
      ) : (
        <label className="fmr-field">
          교정할 음표
          <select className="fmr-input" value={noteId} onChange={(e) => setNote(e.target.value)}>
            <option value="">음표 선택</option>
            {notes.map((n) => (
              <option key={n.id} value={String(n.id)} disabled={!n.editable}>
                {pitchName(n)} · 성부 {n.voice} · 보표 {n.staff} · 시작{' '}
                {Number(n.onsetQuarters.toFixed(4))} · 음표 {n.id + 1}
                {!n.editable && ' (외부 편집)'}
              </option>
            ))}
          </select>
        </label>
      )}
      {bar && !notes.some((n) => n.editable) && (
        <p>이 마디에는 여기서 교정할 수 있는 음표가 없습니다.</p>
      )}
      <small>
        시작 위치는 마디 처음부터 센 4분음표 단위입니다. 붙임줄·꾸밈음·타악기는 원본 MusicXML을 외부
        편집기에서 교정하세요.
      </small>
      {current && (
        <NewPitch
          key={JSON.stringify([partId, measure, current.id])}
          note={current}
          apply={(pitch) => {
            const part = editor.parts.find((p) => p.id === partId);
            const description = `${part?.name ?? partId} · 악보 ${measure}마디 · 성부 ${current.voice} · 보표 ${current.staff} · ${pitchName(current)} → ${pitchName(pitch)} · 파트 ${partId} · 원본 번호 ${bar?.number || '미표기'} · 시작 ${Number(current.onsetQuarters.toFixed(4))} · 음표 ${current.id + 1}`;
            return onPreview(editor.correct(partId, measure, current.id, pitch), description, {
              partId,
              measure,
            });
          }}
        />
      )}
      <Button onClick={onCancel}>교정 취소</Button>
    </fieldset>
  );
}

function NewPitch({
  note,
  apply,
}: {
  note: Note;
  apply: (pitch: Pick<Note, 'step' | 'alter' | 'octave'>) => Promise<void>;
}) {
  const [step, setStep] = useState(note.step);
  const [alter, setAlter] = useState(note.alter);
  const [octave, setOctave] = useState(String(note.octave));
  const [error, setError] = useState('');
  const issue = pitchIssue({ step, alter, octave: Number(octave) }, note);
  const changed = step !== note.step || alter !== note.alter || Number(octave) !== note.octave;
  async function preview() {
    setError('');
    try {
      await apply({ step, alter, octave: Number(octave) });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '교정본을 준비하지 못했습니다.');
    }
  }
  return (
    <>
      <div className="omr-pitch-correction__fields">
        <label className="fmr-field">
          새 음이름
          <select className="fmr-input" value={step} onChange={(e) => setStep(e.target.value)}>
            {[...'CDEFGAB'].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label className="fmr-field">
          새 임시표
          <select
            className="fmr-input"
            value={alter}
            onChange={(e) => setAlter(Number(e.target.value))}
          >
            <option value={-2}>𝄫 겹내림</option>
            <option value={-1}>♭ 내림</option>
            <option value={0}>♮ 제자리</option>
            <option value={1}>♯ 올림</option>
            <option value={2}>𝄪 겹올림</option>
          </select>
        </label>
        <label className="fmr-field">
          새 옥타브
          <input
            className="fmr-input"
            type="number"
            min={0}
            max={9}
            step={1}
            value={octave}
            onChange={(e) => setOctave(e.target.value)}
          />
        </label>
      </div>
      <Button
        disabled={
          !changed ||
          Boolean(issue) ||
          octave === '' ||
          !Number.isInteger(Number(octave)) ||
          Number(octave) < 0 ||
          Number(octave) > 9
        }
        onClick={() => void preview()}
      >
        교정본 미리듣기 준비
      </Button>
      {issue ? <p role="alert">{issue}</p> : error && <p role="alert">{error}</p>}
    </>
  );
}
