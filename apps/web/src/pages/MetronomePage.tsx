import { storageErrorMessage } from '../components/StoragePressureNotice';
import { isNetworkFailure } from '../lib/requestTransport';
import { readPracticeDefaults } from '../lib/practiceDefaults';
import './metronome.css';
import {
  localPracticeCopy,
  nextRehearsalChange,
  rehearsalMaps,
  sectionHeading,
  storeRehearsal,
} from '../lib/tempoRehearsal';
import { NOTE_VALUE_LABELS, tempoMapFromServer } from '../lib/tempoMapRevision';
import {
  assertPlayableTempoMap,
  beatsPerMeasure,
  expandTimeline,
  TempoMapValidationError,
  type TempoMap,
  type TempoSection,
} from '@feelmyrythm/core';
import type { components } from '@feelmyrythm/protocol';
import { BeatVisualizer, Button, Card, Field, Modal, StatusBadge, useToast } from '@feelmyrythm/ui';
import {
  Check,
  ChevronDown,
  Expand,
  Gauge,
  Music2,
  Settings2,
  Shrink,
  SlidersHorizontal,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import {
  useCallback,
  useContext,
  useMemo,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { localDb, type LocalTempoMap } from '../lib/localDb';
import { useMetronome } from '../lib/useMetronome';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';
import { measureTap } from '../lib/tapTempo';
import { RouteHeadingReadyContext } from '../components/PageHeader';
import { MetronomePerformance } from '../components/MetronomePerformance';
import { readSectionPractice, saveSectionPractice } from '../lib/sectionPractice';

const METER_OPTIONS = ['2/4', '3/4', '4/4', '5/4', '6/8', '9/8', '12/8'];

function meterBeatCount(section: TempoSection): number {
  return beatsPerMeasure(section);
}

function accentLabel(accent: number): '무음' | '보통' | '강박' {
  if (accent === 0) return '무음';
  if (accent === 2) return '강박';
  return '보통';
}

export function normalizeBpm(value: number): number | null {
  if (!Number.isFinite(value) || value < 20 || value > 400) return null;
  return Math.round(value);
}

type TempoMapLoadState =
  | {
      status: 'local-loading' | 'local-ready' | 'remote-loading' | 'remote-ready';
    }
  | {
      status: 'local-error' | 'remote-cached' | 'remote-error';
      message: string;
    };

function isMobileMetronomeViewport() {
  return window.innerWidth < 600 || (window.innerWidth < 840 && window.innerHeight < 600);
}

export function MetronomePage() {
  const { user } = useAuth();
  const [query] = useSearchParams();
  return (
    <Rehearsal key={JSON.stringify([user?.id, query.get('tempoMap'), query.get('repertoire')])} />
  );
}

function Rehearsal() {
  const { notify } = useToast();
  const { user, client } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const repertoireItemId = searchParams.get('repertoire');
  const requestedLocalMapId = searchParams.get('tempoMap');
  const [map, setMap] = useState<LocalTempoMap>(() => createDefaultTempoMap());
  const [original, setOriginal] = useState<LocalTempoMap>();
  const [sourceMap, setSourceMap] = useState<LocalTempoMap>();
  const [modified, setModified] = useState(false);
  const [savedHere, setSavedHere] = useState(false);
  const [writeError, setWriteError] = useState<string>();
  const [startMeasure, setStartMeasure] = useState(() => searchParams.get('measure') ?? '1');
  const [preparing, setPreparing] = useState(false);
  const [playbackError, setPlaybackError] = useState<string>();
  const readyHeading = useContext(RouteHeadingReadyContext);
  const [meterError, setMeterError] = useState<string>();
  const [editingId, setEditingId] = useState<string>();
  const [countPreference, setCountPreference] = useState<'score' | 'settings'>('score');
  const startRequest = useRef(0);
  const [tapTarget, setTapTarget] = useState<string>();
  const totalTaps = useRef(0);
  const saving = useRef<Promise<boolean> | undefined>(undefined);
  const [withCountIn, setWithCountIn] = useState(() => {
    try {
      return localStorage.getItem('fmr.countInEnabled') !== 'false';
    } catch {
      return true;
    }
  });
  const [volume, setVolume] = useState(() => readPracticeDefaults().volume);
  const [fullscreen, setFullscreen] = useState(false);
  const [mobileViewport, setMobileViewport] = useState(isMobileMetronomeViewport);
  const mobileStage = mobileViewport && !fullscreen;
  const workspaceStage = !mobileViewport && !fullscreen;
  const [focused, setFocused] = useState(false);
  const mobileFocus = mobileStage && focused;
  const [bpmDialogOpen, setBpmDialogOpen] = useState(false);
  const [meterDialogOpen, setMeterDialogOpen] = useState(false);
  const [sectionPractice, setSectionPractice] = useState(false);
  const [sectionTab, setSectionTab] = useState(false);
  const [bpmDraft, setBpmDraft] = useState('');
  const [bpmError, setBpmError] = useState<string>();
  const [tapFeedback, setTapFeedback] = useState('');
  const [tapPadOpen, setTapPadOpen] = useState(false);
  const [shortSettingsOpen, setShortSettingsOpen] = useState(false);
  const [tempoMapLoadAttempt, setTempoMapLoadAttempt] = useState(0);
  const [tempoMapLoadState, setTempoMapLoadState] = useState<TempoMapLoadState>({
    status: repertoireItemId ? 'remote-loading' : 'local-loading',
  });
  const tapsRef = useRef<number[]>([]);
  const tapPressAtRef = useRef<number | undefined>(undefined);
  const fullscreenTapRef = useRef<{ x: number; y: number; time: number } | undefined>(undefined);
  const fullscreenContact = useRef<{ id: number; x: number; y: number; time: number } | undefined>(
    undefined,
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const bpmTriggerRef = useRef<HTMLButtonElement>(null);
  const bpmInputRef = useRef<HTMLInputElement>(null);
  const meterTriggerRef = useRef<HTMLButtonElement>(null);
  const numberTriggerRef = useRef<HTMLButtonElement>(null);
  const shortSettingsTriggerRef = useRef<HTMLButtonElement>(null);
  const tapTriggerRef = useRef<HTMLButtonElement>(null);
  const tapPadRef = useRef<HTMLButtonElement>(null);
  const tapFeedbackFrameRef = useRef<number | undefined>(undefined);
  const tapFeedbackExpiresAtRef = useRef(0);
  const usesRemoteMap = Boolean(repertoireItemId);
  const metronome = useMetronome(map, countPreference);
  const timeline = useMemo(
    () => metronome.timeline ?? expandTimeline(map),
    [metronome.timeline, map],
  );
  const sections = useMemo(
    () => new Map(map.sections.map((section) => [section.id, section])),
    [map.sections],
  );
  const stopMetronome = metronome.stop;
  const requestedStart = Number(startMeasure);
  const startIndex = useMemo(
    () => timeline.entries.findIndex((entry) => entry.measureNumber === requestedStart),
    [timeline, requestedStart],
  );
  const validStartMeasure = startIndex >= 0 ? requestedStart : timeline.entries[0]!.measureNumber;
  const measureError =
    !Number.isSafeInteger(requestedStart) ||
    requestedStart < 1 ||
    requestedStart > map.totalMeasures
      ? '시작 마디는 1부터 ' + map.totalMeasures + ' 사이의 정수로 입력하세요.'
      : startIndex < 0
        ? '연주 순서에 없는 마디입니다. ' + validStartMeasure + '마디에서 시작할 수 있습니다.'
        : undefined;
  const mapReadyForPlayback = usesRemoteMap
    ? (tempoMapLoadState.status === 'remote-ready' ||
        tempoMapLoadState.status === 'remote-cached') &&
      map.repertoireItemId === repertoireItemId
    : (tempoMapLoadState.status === 'local-ready' ||
        (tempoMapLoadState.status === 'local-error' && !requestedLocalMapId)) &&
      map.repertoireItemId === 'local' &&
      (!requestedLocalMapId ||
        map.id === requestedLocalMapId ||
        original?.id === requestedLocalMapId);
  const remoteMapLoading =
    usesRemoteMap &&
    tempoMapLoadState.status !== 'remote-ready' &&
    tempoMapLoadState.status !== 'remote-cached' &&
    tempoMapLoadState.status !== 'remote-error';
  const localMapLoading =
    !usesRemoteMap &&
    tempoMapLoadState.status !== 'local-ready' &&
    tempoMapLoadState.status !== 'local-error';

  const resetTapMeasurement = useCallback(() => {
    tapsRef.current.length = 0;
    setTapTarget(undefined);
    totalTaps.current = 0;
    setTapFeedback('');
    if (tapFeedbackFrameRef.current !== undefined) {
      window.cancelAnimationFrame(tapFeedbackFrameRef.current);
      tapFeedbackFrameRef.current = undefined;
    }
  }, []);

  const handleTapPadOpenChange = useCallback(
    (open: boolean) => {
      resetTapMeasurement();
      setTapPadOpen(open);
      if (!open) queueMicrotask(() => tapTriggerRef.current?.focus({ preventScroll: true }));
    },
    [resetTapMeasurement],
  );

  useEffect(() => {
    if (tapPadOpen && mobileStage) tapPadRef.current?.focus({ preventScroll: true });
  }, [tapPadOpen, mobileStage]);

  useEffect(() => {
    const updateViewport = () => {
      const mobile = isMobileMetronomeViewport();
      setMobileViewport(mobile);
      if (!mobile) setFocused(false);
      if (!mobile && tapPadOpen) handleTapPadOpenChange(false);
    };
    window.addEventListener('resize', updateViewport);
    return () => window.removeEventListener('resize', updateViewport);
  }, [handleTapPadOpenChange, tapPadOpen]);

  useEffect(() => {
    let cancelled = false;
    startRequest.current += 1;
    stopMetronome();
    if (!user && repertoireItemId) {
      queueMicrotask(() => {
        if (!cancelled)
          setTempoMapLoadState({
            status: 'remote-error',
            message: '이 프로젝트의 템포맵을 열려면 로그인하세요.',
          });
      });
      return () => {
        cancelled = true;
      };
    }
    if (user && repertoireItemId) {
      const request = new AbortController();
      type ServerTempoMap = components['schemas']['TempoMapOut'];
      queueMicrotask(() => {
        if (!cancelled) setTempoMapLoadState({ status: 'remote-loading' });
      });
      const remoteCacheScope = { userId: user.id };
      const cachedMap = localDb
        .getTempoMapForRepertoire(repertoireItemId, remoteCacheScope)
        .catch(() => undefined);
      void (async () => {
        try {
          const response = await client.get<ServerTempoMap>(
            `/repertoire/${encodeURIComponent(repertoireItemId)}/tempomap`,
            request.signal,
          );
          const nextMap = tempoMapFromServer(response, repertoireItemId);
          if (cancelled) return;
          setOriginal(nextMap);
          setModified(false);
          setMap(nextMap);
          setTempoMapLoadState({ status: 'remote-ready' });
          void localDb.putTempoMap(nextMap, remoteCacheScope).catch((error: unknown) => {
            notify({
              title: '오프라인 템포맵 캐시를 저장하지 못했습니다.',
              description: storageErrorMessage(error),
              tone: 'neutral',
            });
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!isNetworkFailure(error)) {
            if (cancelled) return;
            setTempoMapLoadState({ status: 'remote-error', message });
            notify({
              title: '레퍼토리 템포맵을 불러오지 못했습니다.',
              description: message,
              tone: 'danger',
            });
            return;
          }
          let cached: TempoMap | undefined;
          try {
            cached = await cachedMap;
            if (cached) assertPlayableTempoMap(cached);
          } catch {
            cached = undefined;
          }
          if (cancelled) return;
          if (cached) {
            setOriginal(cached);
            setModified(false);
            setMap(cached);
            setTempoMapLoadState({ status: 'remote-cached', message });
            notify({
              title: '저장된 템포맵으로 오프라인 연습을 엽니다.',
              description: message,
              tone: 'info',
            });
          } else {
            setTempoMapLoadState({ status: 'remote-error', message });
            notify({
              title: '레퍼토리 템포맵을 불러오지 못했습니다.',
              description: message,
              tone: 'danger',
            });
          }
        }
      })();
      return () => {
        request.abort();
        cancelled = true;
      };
    }
    queueMicrotask(() => {
      if (cancelled) return;
      const draft = createDefaultTempoMap();
      draft.countIn.measures = readPracticeDefaults().countInMeasures ?? draft.countIn.measures;
      setMap(draft);
      setOriginal(undefined);
      setSourceMap(undefined);
      setSectionPractice(false);
      setModified(false);
      setSavedHere(false);
      setWriteError(undefined);
      setTempoMapLoadState({ status: 'local-loading' });
    });
    void Promise.resolve()
      .then(async () => {
        if (cancelled) return;
        if (!requestedLocalMapId) {
          try {
            const practice = readSectionPractice();
            if (practice?.enabled) {
              setMap(practice.map);
              setSectionPractice(true);
              setTempoMapLoadState({ status: 'local-ready' });
              return;
            }
          } catch (error) {
            notify({
              title: '구간 연습 설정을 읽지 못했습니다.',
              description: storageErrorMessage(error),
              tone: 'danger',
            });
          }
        }
        return rehearsalMaps();
      })
      .then((maps) => {
        if (cancelled || !maps) return;
        const localMaps = maps.filter((candidate) => candidate.repertoireItemId === 'local');
        let activeId = requestedLocalMapId;
        if (!activeId) {
          try {
            activeId = localStorage.getItem('fmr.activeTempoMap');
          } catch {
            throw new Error('최근 사용 기록을 확인하지 못했습니다. 저장된 맵을 직접 선택하세요.');
          }
        }
        const active =
          localMaps.find((candidate) => candidate.id === activeId) ??
          (activeId ? undefined : localMaps[0]);
        if (activeId && !requestedLocalMapId && !active)
          throw new Error(
            '최근 사용한 템포맵이 이 기기에 없습니다. 다른 곡을 고르거나 기본 맵에서 연습하세요.',
          );
        if (requestedLocalMapId && !active) {
          throw new Error('선택한 템포맵을 이 기기에서 찾지 못했습니다. 편집기에서 저장해 주세요.');
        }
        if (active) {
          assertPlayableTempoMap(active);
          setMap(active);
          setOriginal(active);
          setSourceMap(
            active.sourceId && active.sourceId !== active.id
              ? localMaps.find((item) => item.id === active.sourceId)
              : undefined,
          );
          if (requestedLocalMapId) {
            try {
              localStorage.setItem('fmr.activeTempoMap', active.id);
            } catch {
              notify({ title: '최근 선택한 템포맵을 기억하지 못했습니다.', tone: 'info' });
            }
          }
        }
        setTempoMapLoadState({ status: 'local-ready' });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        setTempoMapLoadState({ status: 'local-error', message });
        notify({
          title: '이 기기의 템포맵을 불러오지 못했습니다.',
          description: message,
          tone: 'danger',
        });
      });
    return () => {
      cancelled = true;
    };
  }, [
    client,
    notify,
    repertoireItemId,
    requestedLocalMapId,
    stopMetronome,
    tempoMapLoadAttempt,
    user,
  ]);

  useEffect(() => {
    let cancelled = false;
    const nextMeasure = searchParams.get('measure') ?? '1';
    queueMicrotask(() => {
      if (!cancelled) setStartMeasure(nextMeasure);
    });
    return () => {
      cancelled = true;
    };
  }, [searchParams]);

  useEffect(() => {
    const onFullscreen = () => {
      const active = document.fullscreenElement === containerRef.current;
      setFullscreen(active);
      if (active && tapPadOpen) {
        resetTapMeasurement();
        setTapPadOpen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => document.removeEventListener('fullscreenchange', onFullscreen);
  }, [resetTapMeasurement, tapPadOpen]);

  useEffect(() => {
    if (!fullscreen && !mobileFocus) return undefined;

    const shellChrome = [
      ...document.querySelectorAll<HTMLElement>(
        '.app-shell > .skip-link, .app-shell > .topbar, .app-shell > .sidebar, .app-shell > .bottom-nav',
      ),
    ];
    const previous = shellChrome.map((element) => ({
      element,
      ariaHidden: element.getAttribute('aria-hidden'),
      inert: element.inert,
    }));
    for (const element of shellChrome) {
      element.inert = true;
      element.setAttribute('aria-hidden', 'true');
    }

    return () => {
      for (const state of previous) {
        state.element.inert = state.inert;
        if (state.ariaHidden === null) state.element.removeAttribute('aria-hidden');
        else state.element.setAttribute('aria-hidden', state.ariaHidden);
      }
    };
  }, [fullscreen, mobileFocus]);

  useEffect(() => {
    if (!mobileFocus || bpmDialogOpen || meterDialogOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event
          .composedPath()
          .some(
            (element) => element instanceof Element && element.getAttribute('role') === 'dialog',
          )
      )
        return;
      event.preventDefault();
      setFocused(false);
      numberTriggerRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [bpmDialogOpen, meterDialogOpen, mobileFocus]);

  useEffect(() => {
    document.title = '메트로놈 · FeelMyRythm';
  }, []);

  useEffect(() => {
    if (readyHeading) readyHeading();
    else headingRef.current?.focus({ preventScroll: true });
  }, [readyHeading]);

  useEffect(
    () => () => {
      if (tapFeedbackFrameRef.current !== undefined) {
        window.cancelAnimationFrame(tapFeedbackFrameRef.current);
      }
      startRequest.current += 1;
    },
    [],
  );

  // A visual offset can put the controls on either side of an audio boundary.
  // Begin an edit in the section the player can see. A dialog or series of
  // taps keeps its initial target even while the performance moves on.
  const displayPosition = metronome.visualPosition ?? metronome.position;
  const displayMeasure = metronome.playing ? displayPosition.measureNumber : validStartMeasure;
  const currentSection =
    (metronome.playing ? sections.get(displayPosition.sectionId) : undefined) ??
    map.sections.find(
      (section) => section.startMeasure <= displayMeasure && displayMeasure <= section.endMeasure,
    ) ??
    map.sections[0]!;
  const tappingSection = (tapTarget ? sections.get(tapTarget) : undefined) ?? currentSection;
  const displayedSection =
    metronome.playing && metronome.displaySections && metronome.displaySections !== map.sections
      ? (metronome.displaySections.find((section) => section.id === currentSection.id) ??
        currentSection)
      : currentSection;
  const unitLabel = NOTE_VALUE_LABELS[displayedSection.beatUnit];
  const displayIndex = useMemo(
    () =>
      metronome.playing
        ? timeline.entries.findIndex(
            (entry) =>
              entry.measureNumber === displayMeasure && entry.pass === displayPosition.pass,
          )
        : Math.max(0, startIndex),
    [metronome.playing, timeline, displayMeasure, displayPosition.pass, startIndex],
  );
  const nextChange = useMemo(
    () => nextRehearsalChange(timeline, sections, displayIndex),
    [timeline, sections, displayIndex],
  );
  const nextSection = !!nextChange;
  const stoppedFrame = useCallback(() => {
    const entry = timeline.entries[Math.max(0, startIndex)]!;
    const first = entry.beats[0]!;
    return {
      measureNumber: entry.measureNumber,
      pass: entry.pass,
      sectionId: entry.sectionId,
      beatIndex: first.beatIndex,
      beatCount: meterBeatCount(currentSection),
      progress: 0,
      accent: first.accent,
    };
  }, [currentSection, timeline, startIndex]);
  const frameSource = metronome.playing ? metronome.frameSource : stoppedFrame;
  const sectionBpm =
    currentSection.tempoChange?.type === 'aTempo'
      ? currentSection.tempoChange.targetBpm
      : currentSection.bpm;
  const effectiveBpm = metronome.playing
    ? displayPosition.bpm
    : timeline.entries[Math.max(0, startIndex)]?.beats[0]?.bpm;
  const displayedBpm = Math.round((effectiveBpm ?? sectionBpm) * 10) / 10;
  const targetSection = (editingId ? sections.get(editingId) : undefined) ?? currentSection;
  const meterOf = (section: TempoSection) =>
    section.timeSignature.num + '/' + section.timeSignature.denom;
  const meterOptions = (section: TempoSection) =>
    METER_OPTIONS.includes(meterOf(section)) ? METER_OPTIONS : [meterOf(section), ...METER_OPTIONS];
  const controlsLocked =
    !mapReadyForPlayback || preparing || (!metronome.playing && !!measureError);

  function saveRehearsal(next: LocalTempoMap, expected: number | null) {
    setWriteError(undefined);
    const operation = storeRehearsal(next, expected);
    saving.current = operation;
    void operation.then(
      (remembered) => {
        if (saving.current !== operation) return;
        setSavedHere(true);
        if (!remembered)
          notify({
            title: '템포맵은 저장했지만 최근 사용 기록을 갱신하지 못했습니다.',
            description: '편집기에서 저장된 맵을 열 수 있습니다.',
            tone: 'info',
          });
      },
      (error) => {
        if (saving.current !== operation) return;
        const message = storageErrorMessage(error);
        setWriteError(message);
        notify({
          title: '메트로놈 설정을 저장하지 못했습니다.',
          description: message,
          tone: 'danger',
        });
      },
    );
    return operation;
  }

  function updateSection(patch: Partial<TempoSection>, target = currentSection) {
    if (controlsLocked || !sections.has(target.id)) return false;
    const adjusted = {
      ...map,
      sections: map.sections.map((item) => (item.id === target.id ? { ...item, ...patch } : item)),
    };
    try {
      assertPlayableTempoMap(adjusted);
    } catch (error) {
      const issue = error instanceof TempoMapValidationError ? error.issues[0] : undefined;
      const expressionIndex = issue?.path.match(/measureExpressions\[(\d+)\]/)?.[1];
      const expression =
        expressionIndex === undefined
          ? undefined
          : map.measureExpressions?.[Number(expressionIndex)];
      const reason = issue?.path.includes('fermata')
        ? (expression ? expression.measure + '마디 ' : '') +
          (expression?.fermata?.beat ?? target.fermata?.beat ?? '마지막') +
          '박의 페르마타를 먼저 바꾸세요.'
        : issue?.code === 'tempo'
          ? '기본 속도가 감속·가속 목표와 맞지 않습니다. 편집기에서 변속 목표를 확인하세요.'
          : '박자표와 박 단위, 마디별 연주 표현을 편집기에서 확인하세요.';
      const message = sectionHeading(target) + ' · ' + reason;
      setMeterError(message);
      setBpmError(message);
      notify({ title: '템포맵 표현을 확인해 주세요.', description: message, tone: 'danger' });
      return false;
    }
    setMeterError(undefined);
    if (JSON.stringify(adjusted.sections) === JSON.stringify(map.sections)) return true;
    if (sectionPractice) {
      try {
        setMap(saveSectionPractice(adjusted, map.revision));
        return true;
      } catch (error) {
        const message = storageErrorMessage(error);
        setMeterError(message);
        setBpmError(message);
        notify({ title: '구간 연습을 저장하지 못했습니다.', description: message, tone: 'danger' });
        return false;
      }
    }
    setModified(true);
    if (usesRemoteMap) {
      setMap(adjusted);
      return true;
    }
    // Scores and editor links own their original. Rehearsal edits are saved
    // separately, with optimistic checks even for two rapid consecutive edits.
    const shouldCopy = !!original && !modified;
    const expected = shouldCopy || (!modified && !savedHere) ? null : map.revision;
    const next = shouldCopy
      ? localPracticeCopy(adjusted, original.id)
      : { ...adjusted, revision: (expected ?? 0) + 1 };
    setMap(next);
    void saveRehearsal(next, expected);
    return true;
  }

  async function openEditor() {
    if (!mapReadyForPlayback || preparing) return;
    if (sectionPractice) {
      void navigate('/editor?practice=sections');
      return;
    }
    if (usesRemoteMap) {
      void navigate('/editor/' + encodeURIComponent(map.repertoireItemId));
      return;
    }
    try {
      if (saving.current) await saving.current;
      else if (!original && !savedHere) await saveRehearsal(map, null);
      void navigate('/editor/' + encodeURIComponent(map.id) + '?source=local');
    } catch (error) {
      setWriteError(error instanceof Error ? error.message : String(error));
    }
  }

  async function saveNewCopy() {
    const next = localPracticeCopy(
      map,
      original?.repertoireItemId === 'local' ? original.id : undefined,
    );
    try {
      await saveRehearsal(next, null);
      void navigate('/?tempoMap=' + encodeURIComponent(next.id) + '&measure=' + validStartMeasure);
    } catch (error) {
      setWriteError(error instanceof Error ? error.message : String(error));
    }
  }

  async function resetOriginal() {
    if (!original || !mapReadyForPlayback || metronome.playing || preparing) return;
    let target = original;
    if (!usesRemoteMap) {
      const request = ++startRequest.current;
      setTempoMapLoadState({ status: 'local-loading' });
      try {
        // This also waits for the copy's pending write before selecting a different map.
        const maps = await rehearsalMaps();
        if (request !== startRequest.current) return;
        const latest = maps.find(
          (candidate) => candidate.repertoireItemId === 'local' && candidate.id === original.id,
        );
        if (!latest) throw new Error('이 기기에서 원본을 찾지 못했습니다.');
        assertPlayableTempoMap(latest);
        target = latest;
        setOriginal(latest);
        setSourceMap(
          latest.sourceId && latest.sourceId !== latest.id
            ? maps.find((item) => item.repertoireItemId === 'local' && item.id === latest.sourceId)
            : undefined,
        );
      } catch (error) {
        if (request === startRequest.current) {
          const reason = error instanceof Error ? error.message : String(error);
          setWriteError('최신 원본을 열지 못해 현재 연습 설정을 유지합니다. ' + reason);
        }
        return;
      } finally {
        if (request === startRequest.current) setTempoMapLoadState({ status: 'local-ready' });
      }
    }
    setMap(target);
    setModified(false);
    setSavedHere(false);
    setWriteError(undefined);
    saving.current = undefined;
    if (!usesRemoteMap) {
      try {
        localStorage.setItem('fmr.activeTempoMap', target.id);
      } catch {
        setWriteError('원본은 열었지만 최근 선택을 기억하지 못했습니다.');
      }
    }
  }

  function setBpm(next: number, target = currentSection) {
    const normalized = normalizeBpm(next);
    if (normalized === null) return false;
    return updateSection(
      {
        bpm: normalized,
        ...(target.tempoChange?.type === 'aTempo'
          ? { tempoChange: { type: 'aTempo', targetBpm: normalized } }
          : {}),
      },
      target,
    );
  }
  const stepBpm = (amount: number) => setBpm(Math.min(400, Math.max(20, sectionBpm + amount)));
  const setMeter = (meter: string, target = currentSection) => {
    if (meter === meterOf(target)) return true;
    const [num, denom] = meter.split('/').map(Number);
    const nextSection: TempoSection = {
      ...target,
      timeSignature: { num: num ?? 4, denom: denom ?? 4 },
      beatUnit: denom === 8 && (num ?? 0) % 3 === 0 ? 'dottedQuarter' : 'quarter',
    };
    return updateSection(
      {
        timeSignature: nextSection.timeSignature,
        beatUnit: nextSection.beatUnit,
        accentPattern: Array.from(
          { length: meterBeatCount(nextSection) },
          (_, beat) => target.accentPattern?.[beat] ?? (beat === 0 ? 2 : 1),
        ),
      },
      target,
    );
  };

  const handleMeterDialogOpenChange = useCallback((open: boolean) => {
    setMeterDialogOpen(open);
    if (!open) {
      setEditingId(undefined);
      setMeterError(undefined);
      queueMicrotask(() => (meterTriggerRef.current ?? headingRef.current)?.focus());
    }
  }, []);

  function openMeterSettings() {
    setSectionTab(sectionPractice);
    setMeterError(undefined);
    setEditingId(currentSection.id);
    handleMeterDialogOpenChange(true);
  }

  function editSectionPractice() {
    const practiceDraft = createDefaultTempoMap();
    const { timeSignature, beatUnit, bpm } = currentSection;
    practiceDraft.sections[0] = {
      ...practiceDraft.sections[0]!,
      timeSignature,
      beatUnit,
      bpm,
      accentPattern: Array.from(
        { length: meterBeatCount(currentSection) },
        (_, index) => currentSection.accentPattern?.[index] ?? (index ? 1 : 2),
      ),
    };
    void navigate('/editor?practice=sections', { state: { practiceDraft } });
  }

  function leaveSectionPractice() {
    try {
      saveSectionPractice(map, map.revision, false);
      handleMeterDialogOpenChange(false);
      setStartMeasure('1');
      setTempoMapLoadState({ status: 'local-loading' });
      setTempoMapLoadAttempt((attempt) => attempt + 1);
    } catch (error) {
      setMeterError(storageErrorMessage(error));
    }
  }

  const toggleMobileFocus = () => {
    resetTapMeasurement();
    setTapPadOpen(false);
    setFocused((current) => !current);
  };

  const handleBpmDialogOpenChange = useCallback(
    (open: boolean) => {
      setBpmDialogOpen(open);
      if (!open) {
        setBpmError(undefined);
        setEditingId(undefined);
        queueMicrotask(() => bpmTriggerRef.current?.focus());
      }
    },
    [setBpmError],
  );

  const handleShortSettingsOpenChange = useCallback((open: boolean) => {
    setShortSettingsOpen(open);
    if (!open) {
      queueMicrotask(() => {
        const focusIfAvailable = (element: HTMLElement | null): boolean => {
          if (
            !element ||
            element.matches(':disabled') ||
            element.closest('[inert], [aria-hidden="true"]') ||
            window.getComputedStyle(element).display === 'none' ||
            window.getComputedStyle(element).visibility === 'hidden'
          ) {
            return false;
          }
          element.focus({ preventScroll: true });
          return document.activeElement === element;
        };

        if (focusIfAvailable(shortSettingsTriggerRef.current)) return;
        const inlineSetting =
          containerRef.current?.querySelector<HTMLElement>(
            '.quick-settings input:not(:disabled), .metronome-settings .start-measure-field input:not(:disabled)',
          ) ??
          containerRef.current?.querySelector<HTMLElement>(
            '.metronome-settings button:not(:disabled), .metronome-settings input:not(:disabled), .metronome-settings select:not(:disabled)',
          ) ??
          null;
        if (!focusIfAvailable(inlineSetting)) headingRef.current?.focus({ preventScroll: true });
      });
    }
  }, []);

  useEffect(() => {
    if (!bpmDialogOpen) return undefined;

    const frame = window.requestAnimationFrame(() => {
      const input = bpmInputRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      const dialog = input.closest<HTMLElement>('.fmr-dialog__content');
      if (!dialog) {
        input.scrollIntoView?.({ block: 'center', inline: 'nearest' });
        return;
      }

      const inputRect = input.getBoundingClientRect();
      const dialogRect = dialog.getBoundingClientRect();
      const focusMargin = 4;
      const visibleTop = Math.max(dialogRect.top, 0) + focusMargin;
      const visibleBottom = Math.min(dialogRect.bottom, window.innerHeight) - focusMargin;
      if (inputRect.bottom > visibleBottom) {
        dialog.scrollTop += inputRect.bottom - visibleBottom;
      } else if (inputRect.top < visibleTop) {
        dialog.scrollTop -= visibleTop - inputRect.top;
      }
    });

    return () => window.cancelAnimationFrame(frame);
  }, [bpmDialogOpen]);

  const rememberTapPress = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.isPrimary && event.button === 0) tapPressAtRef.current = performance.now();
  };
  const tapTempo = (event: ReactMouseEvent<HTMLButtonElement>) => {
    const { activatedAt, taps, bpm } = measureTap(
      tapsRef.current,
      event.detail > 0 ? tapPressAtRef.current : undefined,
    );
    tapPressAtRef.current = undefined;
    tapsRef.current = taps;
    const target = taps.length === 1 ? currentSection : tappingSection;
    if (taps.length === 1) {
      setTapTarget(target.id);
      totalTaps.current = 1;
    } else totalTaps.current += 1;
    const feedback =
      taps.length === 1 ? '다시 탭' : bpm === null ? '범위 밖' : String(totalTaps.current) + '회';
    setTapFeedback(feedback);
    tapFeedbackExpiresAtRef.current = activatedAt + 2000;
    if (tapFeedbackFrameRef.current !== undefined) {
      window.cancelAnimationFrame(tapFeedbackFrameRef.current);
    }
    const clearExpiredFeedback = (frameTime: number) => {
      if (frameTime >= tapFeedbackExpiresAtRef.current) {
        setTapFeedback('');
        tapFeedbackFrameRef.current = undefined;
        return;
      }
      tapFeedbackFrameRef.current = window.requestAnimationFrame(clearExpiredFeedback);
    };
    tapFeedbackFrameRef.current = window.requestAnimationFrame(clearExpiredFeedback);
    if (bpm !== null) {
      if (!setBpm(bpm, target)) setTapFeedback('적용 실패');
      else if (target.id !== currentSection.id)
        notify({ title: sectionHeading(target) + ' 탭 속도를 변경했습니다.', tone: 'info' });
    }
  };

  const toggleAccent = (index: number) => {
    const count = meterBeatCount(currentSection);
    const pattern = Array.from(
      { length: count },
      (_, beat) => currentSection.accentPattern?.[beat] ?? (beat === 0 ? 2 : 1),
    );
    const value = pattern[index] ?? 0;
    pattern[index] = ((value + 1) % 3) as 0 | 1 | 2;
    updateSection({ accentPattern: pattern });
  };

  const resetStandTap = () => {
    fullscreenContact.current = undefined;
    fullscreenTapRef.current = undefined;
  };

  useEffect(() => {
    if (!fullscreen) return;
    const leaveStand = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.fullscreenElement) return;
      event.preventDefault();
      setFullscreen(false);
    };
    document.addEventListener('keydown', leaveStand);
    window.addEventListener('blur', resetStandTap);
    return () => {
      resetStandTap();
      document.removeEventListener('keydown', leaveStand);
      window.removeEventListener('blur', resetStandTap);
    };
  }, [fullscreen]);

  const toggleFullscreen = async () => {
    const container = containerRef.current;
    if (!container) return;
    setPlaybackError(undefined);
    resetStandTap();
    if (fullscreen) {
      if (document.fullscreenElement !== container) {
        setFullscreen(false);
        return;
      }
      try {
        await document.exitFullscreen();
      } catch {
        setPlaybackError(
          '보면대 모드를 종료하지 못했습니다. 다시 나가거나 기기의 전체 화면 닫기를 사용해 주세요.',
        );
      }
      return;
    }
    try {
      if (container.requestFullscreen && document.fullscreenEnabled !== false) {
        await container.requestFullscreen();
        if (document.fullscreenElement === container) return;
      }
    } catch {
      // Embedded views can reject fullscreen even when the method exists.
    }
    if (containerRef.current !== container) return;
    setFullscreen(true);
    resetTapMeasurement();
    setTapPadOpen(false);
  };

  const beginStandTap = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!fullscreen || event.pointerType !== 'touch') return;
    if (
      !event.isPrimary ||
      fullscreenContact.current ||
      (event.target instanceof Element &&
        event.target.closest('button, input, select, textarea, a, [role="button"]'))
    ) {
      resetStandTap();
      return;
    }
    fullscreenContact.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      time: event.timeStamp,
    };
  };

  const handleFullscreenTap = (event: ReactPointerEvent<HTMLDivElement>) => {
    const contact = fullscreenContact.current;
    if (!contact || event.pointerType !== 'touch') return;
    if (
      contact.id !== event.pointerId ||
      event.timeStamp - contact.time > 300 ||
      Math.hypot(event.clientX - contact.x, event.clientY - contact.y) > 12
    ) {
      resetStandTap();
      return;
    }
    if (event.type !== 'pointerup') return;
    fullscreenContact.current = undefined;
    const last = fullscreenTapRef.current;
    if (
      last &&
      event.timeStamp - last.time <= 450 &&
      Math.hypot(event.clientX - last.x, event.clientY - last.y) <= 32
    ) {
      void toggleFullscreen();
    } else {
      fullscreenTapRef.current = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    }
  };
  const cancelStart = () => {
    startRequest.current++;
    setPreparing(false);
    stopMetronome();
  };

  const play = async (resume?: { measure: number; pass: number }) => {
    if (!mapReadyForPlayback) {
      notify({
        title: '템포맵을 준비한 뒤 재생할 수 있습니다.',
        tone: 'danger',
      });
      return;
    }
    if ((!resume && measureError) || preparing) return;
    const request = ++startRequest.current;
    setPlaybackError(undefined);
    setPreparing(true);
    try {
      if (resume) setStartMeasure(String(resume.measure));
      await metronome.start(resume?.measure ?? validStartMeasure, resume?.pass ?? 1, withCountIn);
    } catch (error) {
      if (request !== startRequest.current) return;
      setPlaybackError(
        '오디오를 시작하지 못했습니다. ' +
          (error instanceof Error ? error.message : String(error)) +
          ' 출력 장치를 확인한 뒤 재생을 다시 눌러 주세요.',
      );
    } finally {
      if (request === startRequest.current) setPreparing(false);
    }
  };

  const playControl = (
    <button
      type="button"
      className={metronome.playing ? 'play-button play-button--playing' : 'play-button'}
      aria-label={
        preparing ? '재생 준비 취소' : metronome.playing ? '메트로놈 정지' : '메트로놈 재생'
      }
      aria-describedby={
        !mapReadyForPlayback
          ? 'metronome-map-status'
          : playbackError
            ? 'metronome-playback-error'
            : undefined
      }
      disabled={!mapReadyForPlayback || (!metronome.playing && !preparing && !!measureError)}
      onClick={() => (metronome.playing || preparing ? cancelStart() : void play())}
    >
      {metronome.playing || preparing ? (
        <Square size={26} fill="currentColor" />
      ) : (
        <span className="play-triangle" aria-hidden />
      )}
      {workspaceStage ? (
        <span>{preparing ? '취소' : metronome.playing ? '정지' : '재생'}</span>
      ) : null}
    </button>
  );

  const bpmStep = (amount: number) => (
    <Button
      size="icon"
      aria-label={`BPM ${Math.abs(amount)} ${amount < 0 ? '낮추기' : '높이기'}`}
      disabled={controlsLocked || (amount < 0 ? sectionBpm <= 20 : sectionBpm >= 400)}
      onClick={() => stepBpm(amount)}
    >
      <span className="bpm-stepper__amount" aria-hidden>
        {amount < 0 ? '−' : '+'}
        {Math.abs(amount)}
      </span>
    </Button>
  );

  const sectionBeatCount = meterBeatCount(currentSection);
  const accentPattern = Array.from(
    { length: sectionBeatCount },
    (_, index) => currentSection.accentPattern?.[index] ?? (index === 0 ? 2 : 1),
  );
  const contextLine = nextChange ?? '마지막 구간';
  const countInPart =
    displayPosition.countInMeasures === 2
      ? displayPosition.countInMeasure === 1
        ? '1/2마디 · '
        : '마지막 마디 · '
      : '';
  const performanceContext = (
    <div className="performance-context">
      <strong className="fmr-tabular">
        {preparing
          ? '마디 ' + displayMeasure + ' · 오디오 준비 중'
          : !metronome.playing
            ? metronome.completed
              ? '연주 완료 · 총 ' + map.totalMeasures + '마디'
              : '마디 ' + displayMeasure + ' / ' + map.totalMeasures
            : displayPosition.isWaiting
              ? `마디 ${displayMeasure} · 시작 대기`
              : displayPosition.isResting
                ? `마디 ${displayMeasure} · 숨 고르기`
                : displayPosition.isFermata
                  ? `마디 ${displayMeasure} · ${displayPosition.beatIndex + 1}박 페르마타`
                  : displayPosition.isCountIn
                    ? `마디 ${displayMeasure} · 예비박 ${countInPart}${displayPosition.countdown === undefined ? '' : displayPosition.countdown - 1}`
                    : `마디 ${displayMeasure}`}
      </strong>
      {metronome.changeNotice ? (
        <span role="status">{metronome.changeNotice}</span>
      ) : !mobileStage || nextSection ? (
        <span>다음: {contextLine}</span>
      ) : null}
    </div>
  );
  const settingsControls = (
    <>
      <label className="meter-select">
        <span className="fmr-field__label">박자</span>
        <span className="meter-select__control">
          <select
            className="fmr-input"
            disabled={controlsLocked}
            value={`${currentSection.timeSignature.num}/${currentSection.timeSignature.denom}`}
            onChange={(event) => setMeter(event.target.value)}
          >
            {meterOptions(currentSection).map((meter) => (
              <option key={meter}>{meter}</option>
            ))}
          </select>
          <ChevronDown size={18} aria-hidden />
        </span>
      </label>
      {workspaceStage && !shortSettingsOpen ? (
        <label className="start-measure-field">
          <span className="fmr-field__label">시작 마디</span>
          <input
            className="fmr-input"
            type="number"
            min={1}
            max={map.totalMeasures}
            value={startMeasure}
            step={1}
            aria-invalid={!!measureError}
            onChange={(event) => setStartMeasure(event.target.value)}
            disabled={preparing || metronome.playing || !mapReadyForPlayback}
          />
        </label>
      ) : null}
      <div className="accent-editor">
        {(currentSection.subdivision ?? 1) > 1 ? (
          <span>분할마다 막대가 다시 시작하며 원 아래 눈금은 분할 순서입니다.</span>
        ) : null}
        <span className="fmr-field__label">강세 패턴</span>
        <span className="accent-editor__hint">눌러 무음 → 보통 → 강박 순환</span>
        <div>
          {accentPattern.map((accent, index) => {
            const currentLabel = accentLabel(accent);
            const nextLabel = accentLabel((accent + 1) % 3);
            return (
              <button
                key={index}
                type="button"
                className={`accent-dot accent-dot--${accent}`}
                disabled={controlsLocked}
                onClick={() => toggleAccent(index)}
                aria-label={`${index + 1}박, ${currentLabel}. 누르면 ${nextLabel}으로 변경`}
                title={`${index + 1}박 ${currentLabel}`}
              >
                {index + 1}
              </button>
            );
          })}
        </div>
      </div>
      <label className="range-field">
        <Volume2 size={18} aria-label="볼륨" />
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          disabled={controlsLocked}
          onChange={(event) => {
            const next = Number(event.target.value);
            setVolume(next);
            try {
              metronome.setVolume(next);
            } catch {
              notify({
                title: '현재 음량은 변경했지만 기기 설정에 저장하지 못했습니다.',
                tone: 'danger',
              });
            }
          }}
        />
        <output>{Math.round(volume * 100)}%</output>
      </label>
      <Button
        className="count-in-button"
        variant={withCountIn ? 'primary' : 'secondary'}
        disabled={controlsLocked}
        onClick={() => {
          setWithCountIn(!withCountIn);
          try {
            localStorage.setItem('fmr.countInEnabled', String(!withCountIn));
          } catch {
            notify({ title: '예비박 설정은 이번 연습에만 적용됩니다.', tone: 'info' });
          }
        }}
        aria-pressed={withCountIn}
        aria-label="예비박"
      >
        {withCountIn ? <Check size={17} aria-hidden /> : <Settings2 size={17} aria-hidden />}
        <span className="count-in-button__label">예비박</span>
        <span className="count-in-button__state">{withCountIn ? '켬' : '끔'}</span>
      </Button>
      <div className="rehearsal-info">
        <label className="fmr-field">
          <span className="fmr-field__label">예비박 길이</span>
          <select
            aria-label="예비박 길이"
            className="fmr-input"
            value={countPreference}
            disabled={!mapReadyForPlayback || preparing || metronome.playing}
            onChange={(event) =>
              setCountPreference(event.target.value === 'settings' ? 'settings' : 'score')
            }
          >
            <option value="score">곡 설정 따르기 · {map.countIn.measures}마디</option>
            <option value="settings">
              기기 기본값 · {readPracticeDefaults().countInMeasures ?? map.countIn.measures}마디
            </option>
          </select>
        </label>
        {countPreference === 'settings' && (
          <p>
            기기 기본값은 시작할 때만 적용합니다. 쉼 뒤 예비박은 곡의 {map.countIn.measures}마디
            설정을 따릅니다.
          </p>
        )}
        <p>
          {sectionHeading(currentSection)} · {NOTE_VALUE_LABELS[currentSection.beatUnit]} 기준{' '}
          {sectionBpm} BPM · 총 {map.totalMeasures}마디
        </p>
        {displayedSection !== currentSection && metronome.changeNotice ? (
          <p>
            현재 {meterOf(displayedSection)}박자 · {unitLabel} 기준 {displayedBpm} BPM.{' '}
            {metronome.changeNotice}
          </p>
        ) : null}
        {displayedBpm !== sectionBpm ? (
          <p>
            현재 {displayedBpm} BPM입니다. 속도 조절은 구간 기본값을 바꿉니다. 마디별 지시가
            우선합니다.
          </p>
        ) : null}
        {meterError && !meterDialogOpen && !bpmDialogOpen ? <p role="alert">{meterError}</p> : null}
        <p>
          {sectionPractice
            ? '구간 연습은 개인 맵과 별도로 이 기기에 저장됩니다.'
            : usesRemoteMap
              ? '프로젝트 원본은 유지됩니다. 변경은 이번 연습에만 적용됩니다.'
              : original
                ? '조절한 값은 연습 사본에 저장됩니다. 악보에 연결된 원본은 바뀌지 않습니다.'
                : '개인 맵을 이 기기에 저장합니다.'}
        </p>
        <div className="cluster">
          {sourceMap && !modified ? (
            <Button
              disabled={metronome.playing || preparing}
              onClick={() =>
                void navigate(
                  '/?tempoMap=' +
                    encodeURIComponent(sourceMap.id) +
                    '&measure=' +
                    validStartMeasure,
                )
              }
            >
              이 사본의 원본 열기
            </Button>
          ) : null}
          {modified && original ? (
            <Button
              disabled={!mapReadyForPlayback || metronome.playing || preparing}
              onClick={() => void resetOriginal()}
            >
              원본으로 돌아가기
            </Button>
          ) : null}
          {usesRemoteMap || writeError ? (
            <Button disabled={!mapReadyForPlayback || preparing} onClick={() => void saveNewCopy()}>
              개인 사본 저장
            </Button>
          ) : null}
          {mobileStage || !workspaceStage ? (
            <Button disabled={!mapReadyForPlayback || preparing} onClick={() => void openEditor()}>
              {usesRemoteMap ? '프로젝트 원본 편집' : '현재 맵 편집'}
            </Button>
          ) : null}
          <Button onClick={() => void navigate('/editor')}>새 맵 만들기</Button>
          {tempoMapLoadState.status !== 'local-error' && (
            <Button onClick={() => void navigate('/editor?library=1')}>저장한 맵 선택</Button>
          )}
        </div>
        {writeError ? (
          <p role="alert">{writeError} 다른 이름의 개인 사본으로 다시 저장할 수 있습니다.</p>
        ) : null}
      </div>
    </>
  );

  return (
    <div
      ref={containerRef}
      className={[
        'metronome-page',
        fullscreen && 'metronome-page--fullscreen',
        mobileStage && 'metronome-page--screen-progress',
        workspaceStage && 'metronome-page--workspace',
        mobileFocus && 'metronome-page--focused',
      ]
        .filter(Boolean)
        .join(' ')}
      data-count-in={displayPosition.isCountIn || undefined}
      data-beat-tone={
        displayPosition.isCountIn
          ? 'count-in'
          : displayPosition.beatIndex === 0
            ? 'downbeat'
            : 'beat'
      }
      data-playing={
        (metronome.playing &&
          !displayPosition.isWaiting &&
          !displayPosition.isResting &&
          !displayPosition.isFermata) ||
        undefined
      }
      onPointerDown={beginStandTap}
      onPointerMove={handleFullscreenTap}
      onPointerUp={handleFullscreenTap}
      onPointerCancel={resetStandTap}
    >
      {playbackError ? (
        <div role="alert" className="metronome-playback-error" id="metronome-playback-error">
          <span>{playbackError}</span>
          <Button
            variant="ghost"
            size="icon"
            aria-label="재생 안내 닫기"
            onClick={() => {
              setPlaybackError(undefined);
              containerRef.current
                ?.querySelector<HTMLElement>('.play-button')
                ?.focus({ preventScroll: true });
            }}
          >
            <X size={18} aria-hidden />
          </Button>
        </div>
      ) : null}
      {mobileStage ? (
        <BeatVisualizer
          className="metronome-screen-progress"
          variant="progress"
          countInDisplay="hidden"
          showProgress
          running={metronome.playing}
          frameSource={frameSource}
        />
      ) : null}
      <header
        className="metronome-heading"
        inert={mobileFocus || undefined}
        aria-hidden={mobileFocus || undefined}
      >
        <div className="metronome-heading__identity">
          <h1
            ref={headingRef}
            className={workspaceStage ? 'metronome-title' : 'sr-only'}
            tabIndex={-1}
          >
            메트로놈
          </h1>
          <div className="metronome-heading__context" aria-hidden={fullscreen || undefined}>
            {!workspaceStage ? <span className="eyebrow">Local performance</span> : null}
            <div className="cluster">
              <Music2 size={16} aria-hidden />
              <strong>{sectionPractice ? '구간 연습' : '개인 연습'}</strong>
              <StatusBadge>{currentSection.label?.trim() || '구간'}</StatusBadge>
            </div>
          </div>
        </div>
        {mobileStage ? performanceContext : null}
        <div className="cluster metronome-heading__actions">
          {!mobileStage ? (
            <Button
              className="metronome-heading__fullscreen"
              variant="ghost"
              onClick={() => void toggleFullscreen()}
            >
              {fullscreen ? <Shrink size={18} /> : <Expand size={18} />}
              {fullscreen ? '나가기' : '보면대 모드'}
            </Button>
          ) : null}
          <Button
            className="metronome-heading__editor"
            variant="ghost"
            inert={fullscreen ? true : undefined}
            aria-hidden={fullscreen || undefined}
            disabled={controlsLocked}
            onClick={() => void openEditor()}
          >
            <SlidersHorizontal size={18} /> 템포맵
          </Button>
          <Button
            ref={shortSettingsTriggerRef}
            className="metronome-heading__short-settings"
            variant="secondary"
            aria-haspopup="dialog"
            aria-label="세부 설정"
            inert={fullscreen ? true : undefined}
            aria-hidden={fullscreen || undefined}
            onClick={() => handleShortSettingsOpenChange(true)}
          >
            <Settings2 size={18} aria-hidden />
            <span className="metronome-heading__settings-label">세부 설정</span>
          </Button>
        </div>
      </header>

      {!user && repertoireItemId ? (
        <div id="metronome-map-status" className="metronome-map-status" role="alert">
          <span>이 프로젝트의 템포맵을 열려면 로그인하세요.</span>
          <Button
            onClick={() =>
              void navigate('/login', { state: { returnTo: '/?' + searchParams.toString() } })
            }
          >
            로그인 후 돌아오기
          </Button>
          <Button onClick={() => void navigate('/')}>개인 연습 열기</Button>
        </div>
      ) : remoteMapLoading || localMapLoading ? (
        <div
          id="metronome-map-status"
          className="metronome-map-status"
          role="status"
          aria-live="polite"
          aria-busy="true"
        >
          <span>
            {remoteMapLoading
              ? '레퍼토리 템포맵을 불러오는 중입니다. 준비될 때까지 재생할 수 없습니다.'
              : '이 기기의 템포맵을 불러오는 중입니다. 준비될 때까지 재생할 수 없습니다.'}
          </span>
        </div>
      ) : usesRemoteMap && tempoMapLoadState.status === 'remote-error' ? (
        <div id="metronome-map-status" className="metronome-map-status" role="alert">
          <span>템포맵을 불러오지 못했습니다. {tempoMapLoadState.message}</span>
          {repertoireItemId ? (
            <Button
              onClick={() => void navigate('/editor/' + encodeURIComponent(repertoireItemId))}
            >
              편집기에서 확인
            </Button>
          ) : null}
          <Button
            size="compact"
            onClick={() => {
              setTempoMapLoadState({ status: 'remote-loading' });
              setTempoMapLoadAttempt((attempt) => attempt + 1);
            }}
          >
            다시 시도
          </Button>
        </div>
      ) : !usesRemoteMap && tempoMapLoadState.status === 'local-error' ? (
        <div id="metronome-map-status" className="metronome-map-status" role="alert">
          <span>
            {requestedLocalMapId
              ? '선택한 템포맵을 불러오지 못했습니다'
              : '이 기기의 템포맵을 불러오지 못해 기본 템포맵을 사용합니다'}
            · {tempoMapLoadState.message}
          </span>
          <Button onClick={() => void navigate('/editor?library=1')}>저장한 맵 선택</Button>
          <Button
            size="compact"
            onClick={() => {
              setTempoMapLoadState({ status: 'local-loading' });
              setTempoMapLoadAttempt((attempt) => attempt + 1);
            }}
          >
            다시 시도
          </Button>
        </div>
      ) : usesRemoteMap && tempoMapLoadState.status === 'remote-cached' ? (
        <div id="metronome-map-status" className="metronome-map-status">
          <span role="status">서버에 연결할 수 없어 검증된 오프라인 캐시를 사용합니다.</span>
          <Button
            size="compact"
            onClick={() => {
              setTempoMapLoadState({ status: 'remote-loading' });
              setTempoMapLoadAttempt((attempt) => attempt + 1);
            }}
          >
            서버 다시 확인
          </Button>
        </div>
      ) : null}

      {metronome.foregroundAudioOnly && (
        <p className="metronome-map-status" role="status">
          이 기기에서 전경 소리만 사용할 수 있습니다. 화면을 잠그면 재생이 멈출 수 있습니다. 앱을
          업데이트한 뒤 다시 시도해 주세요.
        </p>
      )}
      {metronome.interruption && !metronome.playing ? (
        <div className="metronome-map-status">
          <Button
            disabled={preparing || !mapReadyForPlayback}
            onClick={() => void play(metronome.interruption)}
          >
            {metronome.interruption.measure}마디 {metronome.interruption.pass}회차부터 다시 시작
          </Button>
        </div>
      ) : null}
      {metronome.playbackError ? (
        <p className="metronome-map-status" role="alert">
          {metronome.playbackError}
        </p>
      ) : null}
      {measureError && !remoteMapLoading && !localMapLoading && mapReadyForPlayback ? (
        <p role="alert" className="metronome-map-status">
          {measureError}
        </p>
      ) : null}
      <section className="metronome-stage" aria-label="메트로놈 상태">
        {mobileStage ? (
          <button
            ref={numberTriggerRef}
            type="button"
            className="metronome-number"
            aria-label={mobileFocus ? '집중 화면 나가기' : '집중 화면'}
            aria-pressed={mobileFocus}
            disabled={controlsLocked}
            onClick={toggleMobileFocus}
          >
            <BeatVisualizer
              className="metronome-number__visualizer"
              variant="number"
              countInDisplay="overlay"
              numberScale={0.8}
              showProgress={false}
              progressStyle="background"
              running={metronome.playing}
              frameSource={frameSource}
              label="현재 박 숫자"
            />
          </button>
        ) : null}
        <BeatVisualizer
          className="metronome-visualizer"
          countInDisplay={mobileStage ? 'hidden' : 'overlay'}
          showProgress={!mobileStage}
          running={metronome.playing}
          frameSource={frameSource}
          label="오디오 시계 기준 메트로놈 박"
        />
        <div className={mobileStage ? 'bpm-display bpm-display--mobile' : 'bpm-display'}>
          {mobileStage ? (
            <span className="bpm-display__unit" aria-hidden>
              {unitLabel}
            </span>
          ) : null}
          <button
            ref={bpmTriggerRef}
            type="button"
            className="bpm-display__value"
            aria-label={'현재 BPM ' + displayedBpm + ', 눌러서 직접 입력 · ' + unitLabel + ' 기준'}
            inert={fullscreen ? true : undefined}
            aria-hidden={fullscreen || undefined}
            disabled={controlsLocked}
            onClick={() => {
              setEditingId(currentSection.id);
              setBpmDraft(String(sectionBpm));
              setBpmError(undefined);
              setBpmDialogOpen(true);
            }}
          >
            <span className="fmr-tabular">{displayedBpm}</span>
          </button>
          {fullscreen ? (
            <span className="sr-only" role="status">
              현재 BPM {displayedBpm}, {unitLabel} 기준, {displayedSection.timeSignature.num}/
              {displayedSection.timeSignature.denom}박자
            </span>
          ) : null}
          {mobileStage ? (
            <button
              ref={meterTriggerRef}
              type="button"
              className="bpm-display__meter"
              aria-label={`현재 ${displayedSection.timeSignature.num}/${displayedSection.timeSignature.denom}박자, 눌러서 선택`}
              aria-haspopup="dialog"
              disabled={controlsLocked}
              onClick={openMeterSettings}
            >
              <span>
                {displayedSection.timeSignature.num}/{displayedSection.timeSignature.denom}
              </span>
            </button>
          ) : (
            <div>
              <span>{unitLabel} BPM</span>
              <span aria-hidden>·</span>
              {fullscreen ? (
                <strong>
                  {displayedSection.timeSignature.num}/{displayedSection.timeSignature.denom}
                </strong>
              ) : (
                <button
                  type="button"
                  ref={meterTriggerRef}
                  className="meter-dialog-trigger"
                  aria-haspopup="dialog"
                  aria-label={`현재 ${meterOf(displayedSection)}박자, 눌러서 선택`}
                  disabled={controlsLocked}
                  onClick={openMeterSettings}
                >
                  <strong>{meterOf(displayedSection)}</strong>
                </button>
              )}
            </div>
          )}
        </div>
        {!mobileStage ? performanceContext : null}
      </section>

      <section className="metronome-controls" aria-label="메트로놈 조작">
        {mobileFocus ? (
          playControl
        ) : mobileStage ? (
          <div className="metronome-mobile-transport">
            <div
              className={`metronome-mobile-controls${tapPadOpen ? ' metronome-mobile-controls--hidden' : ''}`}
              inert={tapPadOpen || undefined}
              aria-hidden={tapPadOpen || undefined}
            >
              {bpmStep(-5)}
              {playControl}
              {bpmStep(5)}
              <Button
                ref={tapTriggerRef}
                className="tap-button"
                aria-label="탭 템포"
                onClick={() => handleTapPadOpenChange(true)}
                disabled={controlsLocked}
              >
                탭
              </Button>
            </div>
            {tapPadOpen ? (
              <div
                className="tap-tempo-panel"
                data-native-back="tap"
                role="group"
                aria-label="탭 템포 입력"
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    handleTapPadOpenChange(false);
                  }
                }}
              >
                {metronome.playing ? (
                  <Button
                    className="tap-tempo-stop"
                    aria-label="메트로놈 정지"
                    onClick={cancelStart}
                  >
                    <Square size={18} aria-hidden />
                    정지
                  </Button>
                ) : null}
                <button
                  ref={tapPadRef}
                  type="button"
                  className="tap-tempo-pad"
                  aria-label="박자에 맞춰 탭"
                  aria-describedby="tap-tempo-instructions"
                  data-feedback={tapFeedback || undefined}
                  onPointerDown={rememberTapPress}
                  onPointerCancel={() => {
                    tapPressAtRef.current = undefined;
                  }}
                  onClick={tapTempo}
                  disabled={controlsLocked}
                >
                  <span aria-hidden>{tapFeedback || '탭'}</span>
                  <span id="tap-tempo-instructions" className="sr-only">
                    {tapFeedback
                      ? sectionHeading(tappingSection) + '에서 시작한 속도에 맞춰 계속 탭하세요.'
                      : '원하는 속도로 두 번 이상 탭하세요. 첫 탭을 누른 구간에 적용됩니다.'}
                  </span>
                </button>
                <Button
                  className="tap-tempo-panel__close"
                  size="icon"
                  variant="ghost"
                  aria-label="탭 템포 닫기"
                  onClick={() => handleTapPadOpenChange(false)}
                >
                  <X size={16} aria-hidden />
                </Button>
              </div>
            ) : null}
          </div>
        ) : (
          <>
            {playControl}
            <div
              className="bpm-steppers"
              inert={fullscreen ? true : undefined}
              aria-hidden={fullscreen || undefined}
            >
              {bpmStep(-5)}
              {bpmStep(-1)}
              <Button
                ref={tapTriggerRef}
                className="tap-button"
                aria-label="탭 템포"
                data-feedback={tapFeedback || undefined}
                onPointerDown={rememberTapPress}
                onPointerCancel={() => {
                  tapPressAtRef.current = undefined;
                }}
                onClick={tapTempo}
                disabled={controlsLocked}
              >
                <Gauge size={18} aria-hidden />
                <span className="tap-button__visible-label" aria-hidden>
                  {tapFeedback || (
                    <>
                      탭<span className="tap-button__optional-label"> 템포</span>
                    </>
                  )}
                </span>
              </Button>
              {bpmStep(1)}
              {bpmStep(5)}
            </div>
          </>
        )}

        {tapFeedback ? (
          <span className="sr-only tap-tempo-feedback" role="status" aria-live="polite">
            {tapFeedback === '다시 탭'
              ? '첫 탭을 인식했습니다. 다시 탭하세요.'
              : tapFeedback === '범위 밖'
                ? '탭 속도가 20–400 BPM 범위를 벗어났습니다. 현재 속도를 유지합니다.'
                : tapFeedback === '적용 실패'
                  ? '이 구간에는 탭 속도를 적용하지 못했습니다.'
                  : `탭 템포 ${tapFeedback} 입력했습니다.`}
          </span>
        ) : null}

        {!workspaceStage ? (
          <div
            className={`quick-settings${mobileStage && tapPadOpen ? ' quick-settings--tap-hidden' : ''}`}
            inert={fullscreen || mobileFocus || (mobileStage && tapPadOpen) || undefined}
            aria-hidden={fullscreen || mobileFocus || (mobileStage && tapPadOpen) || undefined}
            hidden={mobileFocus}
          >
            <label>
              <span>시작 마디</span>
              <input
                type="number"
                min={1}
                max={map.totalMeasures}
                value={startMeasure}
                step={1}
                aria-invalid={!!measureError}
                onChange={(event) => setStartMeasure(event.target.value)}
                disabled={preparing || metronome.playing || !mapReadyForPlayback}
              />
            </label>
          </div>
        ) : null}
      </section>

      <Card
        className="metronome-settings"
        inert={fullscreen || mobileFocus || undefined}
        aria-hidden={fullscreen || mobileFocus || undefined}
      >
        {workspaceStage ? (
          <header className="metronome-settings__heading">
            <Settings2 size={18} aria-hidden />
            <h2>재생 설정</h2>
          </header>
        ) : null}
        {settingsControls}
      </Card>

      <Modal
        open={bpmDialogOpen}
        onOpenChange={handleBpmDialogOpenChange}
        title="BPM 직접 입력"
        description={
          sectionHeading(targetSection) +
          '의 기본 속도 · ' +
          NOTE_VALUE_LABELS[targetSection.beatUnit] +
          ' 기준 20에서 400 사이의 정수로 입력하세요. 마디별 지시가 우선합니다.'
        }
      >
        <form
          className="bpm-entry-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            const parsedBpm = Number(bpmDraft);
            if (!Number.isInteger(parsedBpm) || normalizeBpm(parsedBpm) === null) {
              setBpmError('20에서 400 사이의 정수를 입력해 주세요.');
              return;
            }
            if (setBpm(parsedBpm, targetSection)) handleBpmDialogOpenChange(false);
          }}
        >
          <Field
            ref={bpmInputRef}
            label="BPM"
            type="number"
            inputMode="numeric"
            min={20}
            max={400}
            step={1}
            value={bpmDraft}
            {...(bpmError ? { error: bpmError } : {})}
            onChange={(event) => {
              setBpmDraft(event.target.value);
              setBpmError(undefined);
            }}
          />
          <div className="bpm-entry-actions">
            <Button type="button" onClick={() => handleBpmDialogOpenChange(false)}>
              취소
            </Button>
            <Button type="submit" variant="primary">
              적용
            </Button>
          </div>
        </form>
      </Modal>

      {sectionPractice && metronome.playing && !fullscreen && !mobileFocus && (
        <MetronomePerformance map={map} title="구간 연습" player={metronome} onStop={cancelStart} />
      )}
      <Modal open={meterDialogOpen} onOpenChange={handleMeterDialogOpenChange} title="박자 선택">
        {!usesRemoteMap && !requestedLocalMapId && (
          <div className="meter-tabs" role="tablist" aria-label="박자 설정">
            {['기본', '구간별'].map((label, index) => (
              <Button
                key={label}
                role="tab"
                id={'meter-tab-' + index}
                aria-controls="meter-settings-panel"
                variant={sectionTab === Boolean(index) ? 'primary' : 'secondary'}
                aria-selected={sectionTab === Boolean(index)}
                tabIndex={sectionTab === Boolean(index) ? 0 : -1}
                onClick={() => setSectionTab(Boolean(index))}
                onKeyDown={(event) => {
                  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                  event.preventDefault();
                  const next =
                    event.key === 'Home' ? false : event.key === 'End' ? true : !sectionTab;
                  setSectionTab(next);
                  document.getElementById('meter-tab-' + Number(next))?.focus();
                }}
              >
                {label}
              </Button>
            ))}
          </div>
        )}
        <div
          id="meter-settings-panel"
          role={!usesRemoteMap && !requestedLocalMapId ? 'tabpanel' : undefined}
          aria-labelledby={
            !usesRemoteMap && !requestedLocalMapId ? 'meter-tab-' + Number(sectionTab) : undefined
          }
        >
          {meterError ? <p role="alert">{meterError}</p> : null}
          {sectionTab ? (
            <div className="stack">
              <p>
                새 맵과 같은 편집기에서 마디별 박자와 BPM을 정하세요. 곡과 별도로 이 기기에
                저장합니다.
              </p>
              {sectionPractice && (
                <p>
                  총 {map.totalMeasures}마디 · 구간 {map.sections.length}개
                </p>
              )}
              <Button
                variant="primary"
                onClick={editSectionPractice}
                disabled={preparing || metronome.playing || !mapReadyForPlayback}
              >
                구간 설정
              </Button>
            </div>
          ) : sectionPractice ? (
            <div className="stack">
              <p>기본으로 돌아가도 설정한 구간은 이 기기에 남습니다.</p>
              <Button
                variant="primary"
                onClick={leaveSectionPractice}
                disabled={preparing || metronome.playing}
              >
                기본으로 돌아가기
              </Button>
            </div>
          ) : (
            <>
              <p>
                {sectionHeading(targetSection)} · {NOTE_VALUE_LABELS[targetSection.beatUnit]} 기준
              </p>
              <div className="meter-options">
                {meterOptions(targetSection).map((meter) => (
                  <Button
                    key={meter}
                    aria-label={`${meter}박자`}
                    aria-pressed={
                      meter ===
                      `${targetSection.timeSignature.num}/${targetSection.timeSignature.denom}`
                    }
                    variant={
                      meter ===
                      `${targetSection.timeSignature.num}/${targetSection.timeSignature.denom}`
                        ? 'primary'
                        : 'secondary'
                    }
                    disabled={controlsLocked}
                    onClick={() => {
                      if (setMeter(meter, targetSection)) handleMeterDialogOpenChange(false);
                    }}
                  >
                    {meter}
                  </Button>
                ))}
              </div>
            </>
          )}
        </div>
      </Modal>

      <Modal
        open={shortSettingsOpen}
        onOpenChange={handleShortSettingsOpenChange}
        title="메트로놈 세부 설정"
        description="시작 마디, 예비박, 강세 패턴, 볼륨과 박자를 조절할 수 있습니다."
      >
        <div className="metronome-settings-dialog">
          <label className="start-measure-field">
            <span className="fmr-field__label">시작 마디</span>
            <input
              className="fmr-input"
              type="number"
              min={1}
              max={map.totalMeasures}
              value={startMeasure}
              step={1}
              aria-invalid={!!measureError}
              onChange={(event) => setStartMeasure(event.target.value)}
              disabled={preparing || metronome.playing || !mapReadyForPlayback}
            />
          </label>
          {measureError ? <span role="alert">{measureError}</span> : null}
          {settingsControls}
        </div>
      </Modal>
    </div>
  );
}
