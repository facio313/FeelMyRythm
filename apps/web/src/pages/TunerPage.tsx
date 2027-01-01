import { nativeBridge } from '@feelmyrythm/mobile';
import {
  midiNoteName,
  playTunerReferenceTone,
  REFERENCE_TONE_SECONDS,
  TUNER_A4_PRESETS,
  TunerEngine,
  type TunerReading,
  type TunerReferenceTone,
} from '@feelmyrythm/audio';
import { Button, Card, StatusBadge } from '@feelmyrythm/ui';
import { AlertTriangle, Mic, MicOff, Radio, Volume2, VolumeX, Waves } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from 'react';
import { PageHeader } from '../components/PageHeader';
import { readTunerA4Preference, tunerA4StorageKey } from '../lib/tunerPreference';

const targetGroups = [
  { label: '기준음', notes: { A4: 69 } },
  { label: '바이올린', notes: { G3: 55, D4: 62, A4: 69, E5: 76 } },
  { label: '비올라', notes: { C3: 48, G3: 55, D4: 62, A4: 69 } },
  { label: '첼로', notes: { C2: 36, G2: 43, D3: 50, A3: 57 } },
  { label: '더블베이스·베이스 기타', notes: { B0: 23, E1: 28, A1: 33, D2: 38, G2: 43 } },
  { label: '기타', notes: { E2: 40, A2: 45, D3: 50, G3: 55, B3: 59, E4: 64 } },
].map(({ label, notes }) => ({
  label,
  options: Object.entries(notes).map(([note, midi]) => ({ id: `${label}-${note}`, note, midi })),
}));
const targets = targetGroups.flatMap(({ options }) => options);

// The offsets convert the detected concert pitch to the usual treble-clef part.
const concertNotation = { id: 'concert', label: '실음', semitones: 0 };
const notationOptions = [
  concertNotation,
  { id: 'bb', label: 'B♭ 클라리넷·트럼펫', semitones: 2 },
  { id: 'f-horn', label: 'F 호른', semitones: 7 },
  { id: 'eb-alto', label: 'E♭ 알토 색소폰', semitones: 9 },
  { id: 'bb-tenor', label: 'B♭ 테너 색소폰', semitones: 14 },
];
function notationFor(id: string | null) {
  return notationOptions.find((option) => option.id === id) ?? concertNotation;
}

const flats: Readonly<Record<string, string>> = {
  'C♯': 'D♭',
  'D♯': 'E♭',
  'F♯': 'G♭',
  'G♯': 'A♭',
  'A♯': 'B♭',
};

function tunerNote(midi: number, preferFlats: boolean) {
  const note = midiNoteName(midi);
  return { name: (preferFlats && flats[note.name]) || note.name, octave: note.octave };
}

function spokenPitch(label: string) {
  return label.replaceAll('♯', ' 샵 ').replaceAll('♭', ' 플랫 ').trim();
}

function microphoneErrorMessage(error: unknown) {
  if (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'tuner-unsupported' || error.code === 'audio-context-unsupported')
  ) {
    return '이 브라우저에서는 마이크 튜너를 사용할 수 없어요. 마이크를 지원하는 브라우저에서 다시 여세요.';
  }
  const cause = error instanceof Error && error.cause ? error.cause : error;
  if (typeof cause === 'object' && cause !== null && 'name' in cause) {
    if (cause.name === 'NotAllowedError' || cause.name === 'SecurityError') {
      if (nativeBridge.native) {
        const guide =
          nativeBridge.platform === 'ios'
            ? '설정의 개인정보 보호 및 보안에서 마이크를 열고 이 앱을 허용하세요.'
            : '기기 설정의 앱 목록에서 이 앱을 선택하고 권한에서 마이크를 허용하세요.';
        return guide + ' 앱으로 돌아와 다시 시도하세요. 기준음은 마이크 없이 들을 수 있습니다.';
      }
      return '브라우저와 기기 설정에서 이 사이트의 마이크 권한을 허용한 뒤 다시 시도하세요.';
    }
    if (cause.name === 'NotFoundError')
      return '사용할 마이크를 찾지 못했어요. 마이크를 연결한 뒤 다시 시도하세요.';
    if (cause.name === 'NotReadableError')
      return '마이크를 열 수 없어요. 다른 앱의 마이크 사용이나 장치 연결을 확인하세요.';
  }
  return '마이크 연결과 브라우저의 마이크 권한을 확인한 뒤 다시 시도하세요.';
}

function StableTuningMessage({ message }: { message: string }) {
  const [announced, setAnnounced] = useState('한 음을 길게 연주하세요');
  const lastMeasurement = useRef<number | null>(null);

  useEffect(() => {
    if (message === announced) return;
    // Cancel a pending direction if the player crosses the threshold again.
    const remaining =
      lastMeasurement.current === null ? 0 : 1500 - (performance.now() - lastMeasurement.current);
    const timer = window.setTimeout(
      () => {
        lastMeasurement.current = performance.now();
        setAnnounced(message);
      },
      Math.max(500, remaining),
    );
    return () => window.clearTimeout(timer);
  }, [announced, message]);

  return announced;
}

function readDisplayChoice(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function TunerPage() {
  const [unsavedPreferences, setUnsavedPreferences] = useState<string[]>([]);
  const remember = (key: string, value: string) => {
    try {
      localStorage.setItem(key, value);
      setUnsavedPreferences((keys) => keys.filter((item) => item !== key));
    } catch {
      setUnsavedPreferences((keys) => (keys.includes(key) ? keys : [...keys, key]));
    }
  };
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [selectedA4, setA4] = useState<number | null>(readTunerA4Preference);
  const a4 = selectedA4 ?? 440;
  const [targetId, setTargetId] = useState('auto');
  const [notation, setNotation] = useState(() =>
    notationFor(readDisplayChoice('fmr.tuner.notation')),
  );
  const [preferFlats, setPreferFlats] = useState(
    () => readDisplayChoice('fmr.tuner.accidental') === 'flat',
  );
  const [reading, setReading] = useState<TunerReading | null>(null);
  const [startError, setStartError] = useState<string>();
  const engineRef = useRef<TunerEngine | null>(null);
  const startRequestRef = useRef(0);
  const startPendingRef = useRef(false);
  const [tonePhase, setTonePhase] = useState<'off' | 'playing' | 'stopping'>('off');
  const [toneError, setToneError] = useState(false);
  const toneRef = useRef<TunerReferenceTone | null>(null);
  const micDesired = useRef(false);
  const restoreMic = useRef(false);
  const presetRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    const tuner = new TunerEngine({ windowSize: 4096 });
    tuner.onReading = (nextReading) => {
      if (engineRef.current === tuner && !toneRef.current) setReading(nextReading);
    };
    tuner.onInputLost = (reason) => {
      if (engineRef.current !== tuner || !micDesired.current) return;
      micDesired.current = false;
      restoreMic.current = false;
      startRequestRef.current += 1;
      startPendingRef.current = false;
      setStarting(false);
      setRunning(false);
      setReading(null);
      setStartError(
        (reason === 'ended' ? '마이크 연결이 종료됐습니다.' : '마이크 입력이 끊겼습니다.') +
          ' 장치 연결과 앱의 권한을 확인하고 다시 시도하세요.',
      );
    };
    engineRef.current = tuner;
    return () => {
      startRequestRef.current += 1;
      startPendingRef.current = false;
      engineRef.current = null;
      micDesired.current = false;
      restoreMic.current = false;
      tuner.onInputLost = null;
      tuner.onReading = null;
      tuner.stop();
      toneRef.current?.dispose();
      toneRef.current = null;
    };
  }, []);

  async function start() {
    const engine = engineRef.current;
    if (!engine || startPendingRef.current || toneRef.current || document.hidden) return;
    micDesired.current = true;
    const request = ++startRequestRef.current;
    startPendingRef.current = true;
    setStarting(true);
    engine.setA4(a4);
    setStartError(undefined);
    try {
      await engine.start();
      if (request !== startRequestRef.current || engineRef.current !== engine) {
        if (engineRef.current !== engine || !micDesired.current) engine.stop();
        return;
      }
      setRunning(true);
    } catch (error) {
      if (request !== startRequestRef.current || engineRef.current !== engine) {
        if (engineRef.current !== engine || !micDesired.current) engine.stop();
        return;
      }
      micDesired.current = false;
      setStartError(microphoneErrorMessage(error));
    } finally {
      if (request === startRequestRef.current && engineRef.current === engine) {
        startPendingRef.current = false;
        setStarting(false);
      }
    }
  }

  function stop() {
    micDesired.current = false;
    startRequestRef.current += 1;
    startPendingRef.current = false;
    engineRef.current?.stop();
    setStarting(false);
    setRunning(false);
    setReading(null);
  }

  const suspendPage = useEffectEvent(() => {
    restoreMic.current ||= running;
    if (micDesired.current) stop();
    toneRef.current?.dispose();
  });
  const resumePage = useEffectEvent(() => {
    if (!restoreMic.current || document.hidden) return;
    restoreMic.current = false;
    void start();
  });
  useEffect(() => {
    const hide = () => suspendPage();
    const show = () => resumePage();
    const visible = () => (document.hidden ? hide() : show());
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    return () => {
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
    };
  }, []);

  const setConcertA = (value: number) => {
    setA4(value);
    setReading(null);
    engineRef.current?.setA4(value);
    remember(tunerA4StorageKey, String(value));
  };

  const handlePresetKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | undefined;
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIndex = (index - 1 + TUNER_A4_PRESETS.length) % TUNER_A4_PRESETS.length;
        break;
      case 'ArrowRight':
      case 'ArrowDown':
        nextIndex = (index + 1) % TUNER_A4_PRESETS.length;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = TUNER_A4_PRESETS.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const nextPreset = TUNER_A4_PRESETS[nextIndex];
    if (nextPreset === undefined) return;
    setConcertA(nextPreset);
    presetRefs.current[nextIndex]?.focus();
  };

  const target = targets.find(({ id }) => id === targetId);
  const referenceHz = a4 * 2 ** (((target?.midi ?? 69) - 69) / 12);
  useEffect(() => {
    toneRef.current?.setFrequency(referenceHz);
  }, [referenceHz]);

  function toggleReference() {
    if (toneRef.current) {
      setTonePhase('stopping');
      toneRef.current.stop();
      return;
    }
    const tuner = engineRef.current;
    if (!tuner || document.hidden) return;
    if (startPendingRef.current) stop();
    setToneError(false);
    setReading(null);
    tuner.setInputPaused(true);
    const finished = (error?: Error) => {
      if (engineRef.current !== tuner) return;
      toneRef.current = null;
      tuner.setInputPaused(false);
      setTonePhase('off');
      setToneError(Boolean(error));
    };
    try {
      toneRef.current = playTunerReferenceTone(referenceHz, finished);
      setTonePhase('playing');
    } catch (error) {
      finished(error instanceof Error ? error : new Error('Reference audio unavailable.'));
    }
  }

  const written = !target && notation.semitones > 0;
  const soundingNote = reading && tunerNote(reading.midi, !target && preferFlats);
  const displayNote =
    reading && written ? tunerNote(reading.midi + notation.semitones, preferFlats) : soundingNote;
  const soundingName = soundingNote ? `${soundingNote.name}${soundingNote.octave}` : '';
  const displayedName = displayNote ? `${displayNote.name}${displayNote.octave}` : '';
  const reference = target?.note ?? displayedName;
  const meterReference = written ? `기보 ${reference} · 실음 ${soundingName}` : reference;
  const writtenA = written ? tunerNote(69 + notation.semitones, preferFlats) : null;
  const referenceLabel = writtenA
    ? `실음 A4 · 기보 ${writtenA.name}${writtenA.octave}`
    : (target?.note ?? 'A4');
  const rawCents = reading ? reading.cents + (target ? 100 * (reading.midi - target.midi) : 0) : 0;
  // Use the precision actually shown for the needle, spoken direction and tolerance.
  const cents = Number(rawCents.toFixed(1));
  const meterCents = Math.max(-50, Math.min(50, cents));
  const inTune = Math.abs(cents) <= 3;
  let guidance = '튜닝 시작을 누르세요';
  if (starting) guidance = '마이크 권한을 확인하세요';
  if (running) guidance = '한 음을 길게 연주하세요';
  if (reading) {
    if (inTune) guidance = '음정이 맞아요';
    else if (target && Math.abs(cents) >= 100) {
      guidance =
        cents < 0
          ? '목표보다 낮아요. 줄과 옥타브를 확인하세요'
          : '목표보다 높아요. 줄과 옥타브를 확인하세요';
    } else guidance = cents < 0 ? '조금 높이세요' : '조금 낮추세요';
  }
  if (tonePhase !== 'off')
    guidance = running ? '기준음 재생 중 · 마이크 측정 일시정지' : '기준음을 듣고 있어요';
  const deviation = `${cents > 0 ? '+' : ''}${cents.toFixed(1)}센트`;

  return (
    <div className="page page--narrow tuner-page">
      <PageHeader
        eyebrow="Chromatic tuner"
        title="튜너"
        description="한 음씩 연주하며 바늘이 가운데에 오도록 음높이를 맞추세요."
        actions={
          starting ? (
            <StatusBadge>마이크 권한 확인 중…</StatusBadge>
          ) : running ? (
            <StatusBadge tone="success">
              <Radio size={13} /> {tonePhase === 'off' ? '마이크 사용 중' : '마이크 측정 대기'}
            </StatusBadge>
          ) : (
            <StatusBadge>마이크 꺼짐</StatusBadge>
          )
        }
      />
      {selectedA4 === null && (
        <p role="status">
          저장한 기준음을 읽지 못해 440 Hz로 시작했습니다. 필요한 기준음을 선택하세요.
        </p>
      )}
      {unsavedPreferences.length > 0 && (
        <p role="status">
          이 기기에 바뀐 조율 설정을 저장하지 못했습니다. 이번 사용 중에는 선택한 설정을 적용합니다.
        </p>
      )}
      {startError ? (
        <Card className="error-panel tuner-error" role="alert">
          <AlertTriangle size={20} aria-hidden />
          <div>
            <strong>
              {startError.startsWith('마이크 연') || startError.startsWith('마이크 입력')
                ? '마이크를 다시 연결해 주세요.'
                : '마이크를 시작하지 못했어요.'}
            </strong>
            <span>{startError}</span>
          </div>
          <Button disabled={tonePhase !== 'off'} onClick={() => void start()}>
            다시 시도
          </Button>
        </Card>
      ) : null}
      <Card className="tuner-card">
        <div className="tuner-note">
          <span className="sr-only">
            {displayNote
              ? `${written ? '기보음' : '측정한 음'} ${spokenPitch(displayNote.name)}, ${displayNote.octave}옥타브${written ? `, 실음 ${spokenPitch(soundingName)}` : ''}`
              : '측정한 음 없음'}
          </span>
          <span className="tuner-note__name" aria-hidden>
            {displayNote?.name ?? '—'}
          </span>
          <span className="tuner-note__octave" aria-hidden>
            {displayNote?.octave ?? ''}
          </span>
        </div>
        <div
          className="tuner-meter"
          role={reading ? 'meter' : undefined}
          aria-hidden={reading ? undefined : true}
          aria-label={reading ? '튜닝 편차' : undefined}
          aria-valuemin={reading ? -50 : undefined}
          aria-valuemax={reading ? 50 : undefined}
          aria-valuenow={reading ? meterCents : undefined}
          aria-valuetext={reading ? `${spokenPitch(meterReference)} 기준 ${deviation}` : undefined}
        >
          <div className="tuner-meter__ticks" aria-hidden>
            {[-50, -25, 0, 25, 50].map((value) => (
              <span key={value} style={{ left: `${value + 50}%` }}>
                {value}
              </span>
            ))}
          </div>
          {reading ? (
            <div
              className={inTune ? 'tuner-needle tuner-needle--in-tune' : 'tuner-needle'}
              style={{ left: `${meterCents + 50}%` }}
            />
          ) : null}
        </div>
        <div className="tuner-reading">
          <strong aria-hidden>{guidance}</strong>
          <span className="sr-only" role="status" aria-label="조율 안내" aria-atomic="true">
            {running && tonePhase === 'off' ? (
              <StableTuningMessage
                message={
                  reading
                    ? `${written ? '기보 ' : ''}${spokenPitch(reference)} 기준. ${guidance}`
                    : guidance
                }
              />
            ) : (
              guidance
            )}
          </span>
          {reading ? (
            <span className="fmr-tabular">
              {meterReference} 기준 {deviation}
            </span>
          ) : null}
        </div>
        <Button
          className="tuner-mic-button"
          variant={running ? 'danger' : 'primary'}
          disabled={!running && tonePhase !== 'off'}
          onClick={() => (running || starting ? stop() : void start())}
        >
          {running ? <MicOff size={22} /> : <Mic size={22} />}
          {starting ? '마이크 요청 취소' : running ? '마이크 끄기' : '튜닝 시작'}
        </Button>
      </Card>

      <Card className="tuner-target-card">
        <label htmlFor="tuner-target">목표음 (실제 울리는 음)</label>
        <select
          id="tuner-target"
          className="fmr-input"
          value={targetId}
          onChange={(event) => setTargetId(event.target.value)}
        >
          <option value="auto">자동 · 가장 가까운 음</option>
          {targetGroups.map(({ label, options }) => (
            <optgroup key={label} label={label}>
              {options.map(({ id, note }) => (
                <option key={id} value={id}>
                  {label} · {note}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <div className="tuner-reference-control">
          <Button
            variant="secondary"
            aria-describedby="tuner-reference-pitch"
            disabled={tonePhase === 'stopping'}
            onClick={toggleReference}
          >
            {tonePhase === 'off' ? (
              <Volume2 size={18} aria-hidden />
            ) : (
              <VolumeX size={18} aria-hidden />
            )}
            {tonePhase === 'off' ? '기준음 듣기' : '기준음 끄기'}
          </Button>
          <small id="tuner-reference-pitch">
            <span aria-hidden>{referenceLabel}</span>
            <span className="sr-only">{spokenPitch(referenceLabel)}</span> ·{' '}
            {Number(referenceHz.toFixed(2))} Hz · {REFERENCE_TONE_SECONDS}초
          </small>
        </div>
        {toneError && (
          <p role="alert">
            기준음을 재생할 수 없어요. 기기의 오디오 출력을 확인한 뒤 다시 눌러 주세요.
          </p>
        )}
      </Card>
      <Card className="concert-a-card">
        <div>
          <Waves size={22} aria-hidden />
          <span>
            <strong>기준음 A4</strong>
            <small>고악기·오케스트라 피치에 맞춰 선택하세요.</small>
          </span>
        </div>
        <div className="concert-a-options" role="radiogroup" aria-label="기준음 A4, 단위 Hz">
          {TUNER_A4_PRESETS.map((preset, index) => (
            <Button
              key={preset}
              ref={(element) => {
                presetRefs.current[index] = element;
              }}
              role="radio"
              aria-checked={a4 === preset}
              tabIndex={a4 === preset ? 0 : -1}
              variant={a4 === preset ? 'primary' : 'secondary'}
              onClick={() => setConcertA(preset)}
              onKeyDown={(event) => handlePresetKeyDown(event, index)}
            >
              <span className="fmr-tabular">{preset}</span>
            </Button>
          ))}
        </div>
      </Card>
      <details className="tuner-signal">
        <summary>{target ? '측정 상세' : '측정 상세 · 기보음 설정'}</summary>
        {!target && (
          <div className="fmr-field">
            <label htmlFor="tuner-notation">음이름 표시</label>
            <select
              id="tuner-notation"
              className="fmr-input"
              value={notation.id}
              onChange={(event) => {
                const next = notationFor(event.target.value);
                setNotation(next);
                remember('fmr.tuner.notation', next.id);
              }}
            >
              {notationOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            <label htmlFor="tuner-accidental">임시표 표기</label>
            <select
              id="tuner-accidental"
              className="fmr-input"
              value={preferFlats ? 'flat' : 'sharp'}
              onChange={(event) => {
                const flat = event.target.value === 'flat';
                setPreferFlats(flat);
                remember('fmr.tuner.accidental', flat ? 'flat' : 'sharp');
              }}
            >
              <option value="sharp">♯ 올림표</option>
              <option value="flat">♭ 내림표</option>
            </select>
          </div>
        )}
        {reading ? (
          <p className="fmr-tabular">
            {reading.frequency.toFixed(2)} Hz · 신호 주기성 {Math.round(reading.clarity * 100)}%
          </p>
        ) : (
          <p>음을 감지하면 주파수와 신호의 반복 정도를 표시합니다.</p>
        )}
      </details>
    </div>
  );
}
