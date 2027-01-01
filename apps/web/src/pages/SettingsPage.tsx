import { OfflineLibrary } from '../components/OfflineLibrary';
import { nativeBridge } from '@feelmyrythm/mobile';
import { Button, Card, Field, Modal, StatusBadge, useToast } from '@feelmyrythm/ui';
import { LogOut, MailCheck, Moon, Palette, Sun, Trash2, UserRound, WifiOff } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useBlocker, useLocation, useNavigate } from 'react-router-dom';
import { GoogleSignInButton } from '../components/GoogleSignInButton';
import { PageHeader } from '../components/PageHeader';
import { OfflineAppStatus } from '../components/OfflineAppStatus';
import {
  accountDeletionChallengeStatus,
  captureAccountDeletionChallenge,
  clearAccountDeletionChallenge,
} from '../lib/accountDeletionChallenge';
import type { components } from '@feelmyrythm/protocol';
import { useAsync } from '../lib/useAsync';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { checkDeletionAvailable, PendingCleanupError } from '../lib/sessionCleanup';
import { downloadBlob } from '../lib/download';
import { recoveryCount, exportLocalRecovery, storageEstimate } from '../lib/localDb';
import { readPracticeDefaults, savePracticeDefaults } from '../lib/practiceDefaults';
import { readInterruptedSettings, trackSettingsDraft } from '../lib/settingsRecovery';
import { portfolioSsoEnabled } from '../lib/runtimeMode';
import { applyTheme, readStoredTheme, type AppTheme } from '../lib/theme';
import {
  parseVisualOffsetMs,
  VISUAL_OFFSET_MAX_MS,
  VISUAL_OFFSET_MIN_MS,
} from '../lib/useMetronome';

type StorageEstimateState =
  | { status: 'loading' }
  | { status: 'unsupported' }
  | { status: 'denied' }
  | { status: 'ready'; usage: number | null; quota: number | null }
  | { status: 'error' };

const themes: AppTheme[] = ['dark', 'light'];

export function SettingsPage() {
  const { user } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();
  // Successful deletion clears the active account before local cleanup settles.
  // Keep its final notification here while all form state belongs to the keyed child.
  const current = useRef<{ id: string | undefined } | null>(null);
  useLayoutEffect(() => {
    current.current = { id: user?.id };
    return () => {
      current.current = null;
    };
  }, [user?.id]);
  function deletionFinished(owner: string, localCacheCleared: boolean) {
    if (!current.current || (current.current.id && current.current.id !== owner)) return;
    notify({
      title: '계정을 삭제했습니다.',
      description: localCacheCleared
        ? '이 기기의 로그인 전용 오프라인 사본도 삭제했습니다.'
        : '서버 계정은 삭제됐지만 이 기기의 사이트 데이터를 수동으로 지워 주세요.',
      tone: localCacheCleared ? 'success' : 'info',
    });
    clearAccountDeletionChallenge();
    void navigate('/login', { replace: true });
  }
  return <SettingsForm key={user?.id ?? 'guest'} onDeleted={deletionFinished} />;
}

function SettingsForm({
  onDeleted,
}: {
  onDeleted: (owner: string, localCacheCleared: boolean) => void;
}) {
  const { notify } = useToast();
  const {
    user,
    client,
    logout,
    deleteAccount,
    requestAccountDeletionChallenge,
    updateDisplayName,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [theme, setTheme] = useState<AppTheme>(() => readStoredTheme());
  const [saved, setSaved] = useState(() => readPracticeDefaults());
  const [recovered] = useState(() => readInterruptedSettings(user?.id, location.key));
  const [tapMode, setTapMode] = useState(recovered?.tapMode ?? saved.tapMode);
  const [countIn, setCountIn] = useState<1 | 2>(recovered?.countIn ?? saved.countInMeasures ?? 1);
  const [volume, setVolume] = useState(recovered?.volume ?? saved.volume);
  const [beatHaptics, setBeatHaptics] = useState(
    recovered?.beatHaptics ?? saved.beatHaptics !== false,
  );
  const [visualOffsetInput, setVisualOffsetInput] = useState(
    () => recovered?.visualOffsetInput ?? String(saved.visualOffsetMs),
  );
  const [saveError, setSaveError] = useState(false);
  const [leavingFor, setLeavingFor] = useState<'logout' | 'delete'>();
  const leavingAfterConfirmation = useRef(false);
  const [storageState, setStorageState] = useState<StorageEstimateState>({ status: 'loading' });
  const [storageCheckAttempt, setStorageCheckAttempt] = useState(0);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const challengeRequest = useRef(0);
  const [emailTouched, setEmailTouched] = useState(false);
  const [passwordTouched, setPasswordTouched] = useState(false);
  const reviewFlight = useRef<{
    userId: string;
    request: Promise<components['schemas']['DeletionReview']>;
  } | null>(null);
  function resetChallenge() {
    challengeRequest.current++;
    setDeleteChallengeSent(false);
    setDeleteChallengeError(undefined);
    setRequestingDeleteChallenge(false);
    setEmailTouched(false);
    setPasswordTouched(false);
  }
  const [deleteEmail, setDeleteEmail] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteGoogleIdToken, setDeleteGoogleIdToken] = useState<string>();
  const [deleteAccountToken, setDeleteAccountToken] = useState<string>();
  const [browserDeletionHelp, setBrowserDeletionHelp] = useState<
    'login-required' | 'wrong-account' | 'incomplete' | 'central'
  >();
  const [deleteChallengeSent, setDeleteChallengeSent] = useState(false);
  const [requestingDeleteChallenge, setRequestingDeleteChallenge] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState<string>();
  const [deleteChallengeError, setDeleteChallengeError] = useState<string>();
  const themeRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const processedAccountDeleteTokenRef = useRef<string | null>(null);
  const invalidDeletionLink = useRef(false);
  const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim();
  const ssoMode = portfolioSsoEnabled();
  const recovery = useAsync(recoveryCount, []);
  const [savingRecovery, setSavingRecovery] = useState(false);
  async function saveRecovery() {
    if (savingRecovery) return;
    setSavingRecovery(true);
    try {
      const result = await downloadBlob(await exportLocalRecovery(), 'FeelMyRythm-recovery.json');
      if (result !== 'cancelled')
        notify({
          title:
            result === 'saved' ? '복구 자료를 저장했습니다.' : '복구 자료 다운로드를 요청했습니다.',
          tone: 'success',
        });
    } catch {
      notify({
        title: '복구 자료를 저장하지 못했습니다. 이 기기의 자료는 그대로입니다.',
        tone: 'danger',
      });
    } finally {
      setSavingRecovery(false);
    }
  }
  const attached = useRef(true);
  const deleting = useRef(false);
  useEffect(() => {
    attached.current = true;
    return () => {
      attached.current = false;
    };
  }, []);
  const review = useAsync(async () => {
    if (!user || !deleteOpen || ssoMode) return null;
    if (reviewFlight.current?.userId === user.id) return reviewFlight.current.request;
    const request = checkDeletionAvailable().then(() =>
      client.post<components['schemas']['DeletionReview']>('/users/me/deletion-review'),
    );
    reviewFlight.current = { userId: user.id, request };
    try {
      return await request;
    } finally {
      if (reviewFlight.current?.request === request) reviewFlight.current = null;
    }
  }, [client, user?.id, deleteOpen, ssoMode]);
  const owned = review.data?.groups.filter((group) => group.owned) ?? [];
  const joined = review.data?.groups.filter((group) => !group.owned) ?? [];
  const visualOffsetMs = parseVisualOffsetMs(visualOffsetInput);
  const wrongPrecision = visualOffsetMs !== null && !Number.isInteger(visualOffsetMs * 10);
  const dirty =
    countIn !== (saved.countInMeasures ?? 1) ||
    tapMode !== saved.tapMode ||
    volume !== saved.volume ||
    saved.visualOffsetMs !== visualOffsetMs ||
    beatHaptics !== (saved.beatHaptics !== false);
  useLayoutEffect(() => {
    if (!ssoMode || !user || !dirty) return;
    return trackSettingsDraft({
      userId: user.id,
      entry: location.key,
      tapMode,
      countIn,
      volume,
      beatHaptics,
      visualOffsetInput,
    });
  }, [
    ssoMode,
    user,
    dirty,
    location.key,
    tapMode,
    countIn,
    volume,
    beatHaptics,
    visualOffsetInput,
  ]);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty &&
      !leavingAfterConfirmation.current &&
      currentLocation.pathname === location.pathname &&
      currentLocation.pathname !== nextLocation.pathname,
  );
  const visualOffsetError =
    visualOffsetInput.trim() === ''
      ? '시각 오프셋을 입력하세요.'
      : visualOffsetMs === null
        ? `${VISUAL_OFFSET_MIN_MS}ms에서 ${VISUAL_OFFSET_MAX_MS}ms 사이의 값을 입력하세요.`
        : wrongPrecision
          ? '0.1ms 단위로 입력하세요.'
          : undefined;
  const deleteEmailMatches =
    Boolean(user) && deleteEmail.trim().toLowerCase() === user?.email.toLowerCase();
  const deletePasswordMissing = Boolean(user?.hasPassword && !deletePassword);
  const deleteIdentityProofMissing = Boolean(
    user && !user.hasPassword && !deleteGoogleIdToken && !deleteAccountToken,
  );

  useLayoutEffect(() => {
    const fragment = new URLSearchParams(location.hash.replace(/^#/, ''));
    const entries = [...fragment.entries()];
    if (!entries.some(([key]) => key === 'accountDeleteToken')) return;
    const [key, proof] = entries[0] ?? [];
    const exactProof = entries.length === 1 && key === 'accountDeleteToken' && proof ? proof : null;
    processedAccountDeleteTokenRef.current = null;
    invalidDeletionLink.current =
      ssoMode || !exactProof || !captureAccountDeletionChallenge(exactProof);
    if (invalidDeletionLink.current) {
      clearAccountDeletionChallenge();
    }
    try {
      if (window.location.hash) {
        window.history.replaceState(
          window.history.state,
          '',
          `${window.location.pathname}${window.location.search}`,
        );
      }
    } catch {
      // React Router also removes the fragment as soon as its navigation effect is active.
    }
    void navigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: location.state as unknown,
    });
  }, [location.hash, location.pathname, location.search, location.state, navigate, ssoMode]);

  useEffect(() => {
    let active = true;
    // Both the browser and the native bridge may deliver the link during
    // initial navigation. Re-evaluate the latest proof once the route is mounted.
    queueMicrotask(() => {
      if (!active) return;
      const openRequested =
        typeof location.state === 'object' &&
        location.state !== null &&
        (location.state as { openAccountDeletion?: unknown }).openAccountDeletion === true;
      const challenge = accountDeletionChallengeStatus(user);
      if (invalidDeletionLink.current) {
        invalidDeletionLink.current = false;
        resetChallenge();
        setBrowserDeletionHelp(ssoMode ? 'central' : 'incomplete');
        setDeleteOpen(false);
        setDeleteAccountToken(undefined);
        setDeleteGoogleIdToken(undefined);
        setDeletePassword('');
        setDeleteEmail('');
        void navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
        return;
      }
      if (challenge.kind === 'login-required' || challenge.kind === 'wrong-account') {
        if (nativeBridge.native) {
          clearAccountDeletionChallenge();
          void navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
          setDeleteOpen(false);
          setDeleteAccountToken(undefined);
          setDeleteGoogleIdToken(undefined);
          setDeletePassword('');
          setDeleteEmail('');
          setBrowserDeletionHelp(challenge.kind);
          return;
        }
        void navigate('/login', {
          replace: true,
          state: { returnTo: '/settings', accountDeletionChallenge: true },
        });
        return;
      }

      if (
        challenge.kind === 'ready' &&
        processedAccountDeleteTokenRef.current !== challenge.proof
      ) {
        setBrowserDeletionHelp(undefined);
        processedAccountDeleteTokenRef.current = challenge.proof;
        clearAccountDeletionChallenge();
        void navigate(`${location.pathname}${location.search}`, {
          replace: true,
          state: openRequested ? null : (location.state as unknown),
        });
        setDeleteAccountToken(user?.hasPassword ? undefined : challenge.proof);
        setDeleteGoogleIdToken(undefined);
        resetChallenge();
        setDeleteEmail('');
        setDeletePassword('');
        setDeleteError(undefined);
        setDeleteChallengeError(undefined);
        setDeleteOpen(true);
        return;
      }

      if (user && openRequested) {
        clearAccountDeletionChallenge();
        void navigate(
          { pathname: location.pathname, search: location.search, hash: '' },
          { replace: true, state: null },
        );
        void Promise.resolve().then(() => {
          setDeleteEmail('');
          setDeletePassword('');
          setDeleteGoogleIdToken(undefined);
          setDeleteAccountToken(undefined);
          resetChallenge();
          setDeleteError(undefined);
          setDeleteChallengeError(undefined);
          setDeleteOpen(true);
        });
      }
    });
    return () => {
      active = false;
    };
  }, [location.hash, location.pathname, location.search, location.state, navigate, ssoMode, user]);

  function chooseTheme(next: AppTheme) {
    setTheme(next);
    applyTheme(next);
  }
  useEffect(() => {
    const root = document.documentElement;
    function syncTheme() {
      if (root.dataset.theme === 'dark' || root.dataset.theme === 'light')
        setTheme(root.dataset.theme);
    }
    const observer = new MutationObserver(syncTheme);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    syncTheme();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      if (leavingAfterConfirmation.current) return;
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  useEffect(() => {
    let cancelled = false;
    void storageEstimate()
      .then((estimate) => {
        if (cancelled) return;
        setStorageState(
          estimate
            ? { status: 'ready', usage: estimate.usage, quota: estimate.quota }
            : { status: 'unsupported' },
        );
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const name = typeof error === 'object' && error && 'name' in error ? error.name : undefined;
        if (name === 'SecurityError' || name === 'NotAllowedError')
          setStorageState({ status: 'denied' });
        else if (name === 'NotSupportedError') setStorageState({ status: 'unsupported' });
        else setStorageState({ status: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [storageCheckAttempt]);

  const handleThemeKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | undefined;
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIndex = (index - 1 + themes.length) % themes.length;
        break;
      case 'ArrowRight':
      case 'ArrowDown':
        nextIndex = (index + 1) % themes.length;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = themes.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const nextTheme = themes[nextIndex];
    if (!nextTheme) return;
    chooseTheme(nextTheme);
    themeRefs.current[nextIndex]?.focus();
  };

  const save = () => {
    if (visualOffsetMs === null || wrongPrecision) return false;
    const next = {
      ...saved,
      countInMeasures: countIn === (saved.countInMeasures ?? 1) ? saved.countInMeasures : countIn,
      tapMode,
      volume,
      visualOffsetMs,
      ...(nativeBridge.native ? { beatHaptics } : {}),
    };
    try {
      savePracticeDefaults(next);
      setSaved(next);
      setSaveError(false);
    } catch {
      setSaveError(true);
      return false;
    }
    notify({ title: '연습 설정을 저장했습니다.', tone: 'success' });
    return true;
  };

  function signOut() {
    leavingAfterConfirmation.current = true;
    logout();
    void navigate('/login', { replace: true });
  }

  function cancelLeave() {
    setLeavingFor(undefined);
    if (blocker.state === 'blocked') blocker.reset();
  }

  function leave(saveFirst: boolean) {
    if (saveFirst && !save()) return;
    // Reset discarded values before the URL changes. A quick Back while the
    // destination is still loading must not reopen the same confirmation.
    if (!saveFirst) {
      setCountIn(saved.countInMeasures ?? 1);
      setTapMode(saved.tapMode);
      setVolume(saved.volume);
      setBeatHaptics(saved.beatHaptics !== false);
      setVisualOffsetInput(String(saved.visualOffsetMs));
      setSaveError(false);
    }
    if (leavingFor) {
      cancelLeave();
      if (leavingFor === 'logout') signOut();
      else openDeleteDialog();
    } else if (blocker.state === 'blocked') blocker.proceed();
  }

  const closeDeleteDialog = () => {
    if (deletingAccount) return;
    resetChallenge();
    clearAccountDeletionChallenge();
    processedAccountDeleteTokenRef.current = null;
    setDeleteOpen(false);
    setDeleteEmail('');
    setDeletePassword('');
    setDeleteGoogleIdToken(undefined);
    setDeleteAccountToken(undefined);
    setDeleteChallengeSent(false);
    setDeleteError(undefined);
    setDeleteChallengeError(undefined);
  };

  const openDeleteDialog = () => {
    resetChallenge();
    setBrowserDeletionHelp(undefined);
    clearAccountDeletionChallenge();
    processedAccountDeleteTokenRef.current = null;
    setDeleteEmail('');
    setDeletePassword('');
    setDeleteGoogleIdToken(undefined);
    setDeleteAccountToken(undefined);
    setDeleteChallengeSent(false);
    setDeleteError(undefined);
    setDeleteChallengeError(undefined);
    setDeleteOpen(true);
  };

  const acceptGoogleDeleteProof = (idToken: string): Promise<void> => {
    clearAccountDeletionChallenge();
    processedAccountDeleteTokenRef.current = null;
    resetChallenge();
    setDeleteError(undefined);
    setDeleteGoogleIdToken(idToken);
    setDeleteAccountToken(undefined);
    setDeleteChallengeError(undefined);
    return Promise.resolve();
  };

  const requestDeleteChallenge = async () => {
    if (requestingDeleteChallenge || deletingAccount) return;
    const request = ++challengeRequest.current;
    setRequestingDeleteChallenge(true);
    setDeleteChallengeSent(false);
    setDeleteChallengeError(undefined);
    setDeleteError(undefined);
    setDeleteAccountToken(undefined);
    setDeleteGoogleIdToken(undefined);
    clearAccountDeletionChallenge();
    try {
      await requestAccountDeletionChallenge();
      if (request === challengeRequest.current && attached.current) setDeleteChallengeSent(true);
    } catch {
      if (request === challengeRequest.current && attached.current)
        setDeleteChallengeError('연결을 확인한 뒤 다시 요청해 주세요.');
    } finally {
      if (request === challengeRequest.current && attached.current)
        setRequestingDeleteChallenge(false);
    }
  };

  const removeAccount = async () => {
    if (!user || !deleteEmailMatches || deletePasswordMissing || deleteIdentityProofMissing) return;
    const proof = user.hasPassword
      ? { currentPassword: deletePassword }
      : deleteGoogleIdToken
        ? { googleIdToken: deleteGoogleIdToken }
        : deleteAccountToken
          ? { accountDeleteToken: deleteAccountToken }
          : undefined;
    if (!proof || !review.data || deleting.current) return;
    deleting.current = true;
    setDeletingAccount(true);
    setDeleteError(undefined);
    try {
      const result = await deleteAccount(deleteEmail.trim(), {
        ...proof,
        reviewId: review.data.reviewId,
      });
      if (!result.superseded) onDeleted(user.id, result.localCacheCleared);
    } catch (error) {
      if (!attached.current) return;
      if (error instanceof ApiError && error.status === 409) {
        setDeleteError('삭제 범위가 변경되었습니다. 새 목록을 확인한 뒤 다시 결정해 주세요.');
        setDeletePassword('');
        review.reload();
      } else {
        if (
          error instanceof ApiError &&
          (error.status === 400 || error.status === 422 || error.status === 401)
        ) {
          if (user.hasPassword) {
            setDeletePassword('');
            setDeleteError('이메일과 현재 비밀번호를 확인한 뒤 다시 입력해 주세요.');
          } else {
            setDeleteGoogleIdToken(undefined);
            setDeleteAccountToken(undefined);
            clearAccountDeletionChallenge();
            resetChallenge();
            setDeleteError(
              nativeBridge.native
                ? '본인 확인이 거절됐습니다. 링크가 만료됐거나 유효하지 않을 수 있습니다. 새 탈퇴 확인 이메일을 요청해 주세요.'
                : '본인 확인이 거절됐습니다. 현재 계정의 Google 정보를 다시 선택하거나 새 탈퇴 메일을 요청해 주세요.',
            );
          }
        } else {
          setDeleteError(
            error instanceof Error && /[가-힣]/.test(error.message)
              ? error.message
              : '삭제 처리 결과를 확인하지 못했습니다. 연결을 확인한 후 다시 시도해 주세요.',
          );
        }
        if (!(error instanceof ApiError)) review.reload();
      }
    } finally {
      deleting.current = false;
      setDeletingAccount(false);
    }
  };

  return (
    <div className="page page--narrow settings-page">
      <PageHeader
        eyebrow="Preferences"
        title="설정"
        description="기기별 연습 설정과 오프라인 저장 공간"
      />
      <div className="stack settings-grid">
        {browserDeletionHelp === 'incomplete' || browserDeletionHelp === 'central' ? (
          <Card>
            <h2>탈퇴 확인 링크를 열 수 없습니다</h2>
            {browserDeletionHelp === 'central' ? (
              <>
                <p role="alert">
                  중앙 계정은 이 메일로 삭제할 수 없습니다. 계정은 삭제되지 않았습니다.
                </p>
                <Link className="text-link" to="/delete-account">
                  중앙 계정 삭제 요청 방법 보기
                </Link>
              </>
            ) : (
              <>
                <p role="alert">
                  탈퇴 확인 링크가 올바르지 않습니다. 계정은 삭제되지 않았습니다. 받은 메일의 전체
                  링크를 다시 열어 주세요.
                </p>
                {user && !user.hasPassword ? (
                  <Button onClick={() => (dirty ? setLeavingFor('delete') : openDeleteDialog())}>
                    새 탈퇴 메일 요청 화면 열기
                  </Button>
                ) : null}
              </>
            )}
            <Button variant="secondary" onClick={() => setBrowserDeletionHelp(undefined)}>
              탈퇴 확인 안내 닫기
            </Button>
          </Card>
        ) : browserDeletionHelp ? (
          <Card>
            <h2>브라우저에서 탈퇴 확인하기</h2>
            <p role="alert">
              {browserDeletionHelp === 'wrong-account'
                ? '이 앱에 로그인한 계정과 탈퇴를 요청한 계정이 다릅니다.'
                : '이 앱에서는 Google 계정으로 로그인할 수 없습니다.'}{' '}
              휴대폰이나 컴퓨터의 브라우저에서 탈퇴를 요청한 Google 계정으로 로그인하고, 받은 메일의
              보안 링크를 같은 브라우저에서 다시 열어 주세요. 링크가 만료됐다면 브라우저의 설정에서
              탈퇴 확인 이메일을 다시 요청해 주세요.
            </p>
            <Button variant="secondary" onClick={() => setBrowserDeletionHelp(undefined)}>
              탈퇴 확인 안내 닫기
            </Button>
          </Card>
        ) : null}
        <Card className="settings-theme">
          <div className="settings-heading">
            <Palette aria-hidden />
            <div>
              <h2>화면 테마</h2>
              <p className="subtle">선택 즉시 적용됩니다. 기본값은 다크입니다.</p>
            </div>
          </div>
          <div className="theme-picker" role="radiogroup" aria-label="화면 테마">
            <Button
              ref={(element) => {
                themeRefs.current[0] = element;
              }}
              role="radio"
              aria-checked={theme === 'dark'}
              tabIndex={theme === 'dark' ? 0 : -1}
              variant={theme === 'dark' ? 'primary' : 'secondary'}
              onClick={() => chooseTheme('dark')}
              onKeyDown={(event) => handleThemeKeyDown(event, 0)}
            >
              <Moon size={18} aria-hidden /> 다크
            </Button>
            <Button
              ref={(element) => {
                themeRefs.current[1] = element;
              }}
              role="radio"
              aria-checked={theme === 'light'}
              tabIndex={theme === 'light' ? 0 : -1}
              variant={theme === 'light' ? 'primary' : 'secondary'}
              onClick={() => chooseTheme('light')}
              onKeyDown={(event) => handleThemeKeyDown(event, 1)}
            >
              <Sun size={18} aria-hidden /> 라이트
            </Button>
          </div>
        </Card>

        <Card className="settings-defaults">
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <h2>메트로놈 기본값</h2>
            <p className="subtle">
              {dirty
                ? '저장하지 않은 설정이 있습니다. 화면을 나가기 전에 저장하세요.'
                : '저장을 누르면 적용됩니다.'}
            </p>
            <label className="fmr-field">
              <span className="fmr-field__label">탭 템포 입력 방식</span>
              <select
                className="fmr-input"
                value={tapMode}
                onChange={(event) =>
                  setTapMode(event.target.value === 'classic' ? 'classic' : 'full-range')
                }
              >
                <option value="full-range">전체 범위</option>
                <option value="classic">기존 방식</option>
              </select>
            </label>
            <p className="subtle">
              {tapMode === 'classic'
                ? '홈과 편집기 모두 클릭한 시각을 씁니다. 가운데 간격이 두 개면 긴 쪽을 쓰고 2초를 넘겨 쉬면 새로 측정합니다.'
                : '홈과 편집기 모두 누른 시각으로 20~400 BPM을 측정합니다. 가운데 간격이 두 개면 두 값의 평균을 씁니다.'}
            </p>
            <label className="fmr-field">
              <span className="fmr-field__label">예비박 마디</span>
              <select
                className="fmr-input"
                value={countIn}
                onChange={(event) => setCountIn(event.target.value === '2' ? 2 : 1)}
              >
                <option value={1}>1마디</option>
                <option value={2}>2마디</option>
              </select>
            </label>
            <label className="range-field">
              <span>볼륨</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={volume}
                onChange={(event) => setVolume(Number(event.target.value))}
              />
              <output className="fmr-tabular">{Math.round(volume * 100)}%</output>
            </label>
            {nativeBridge.native && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 48 }}>
                <input
                  type="checkbox"
                  checked={beatHaptics}
                  onChange={(event) => setBeatHaptics(event.target.checked)}
                />
                주요 박에 맞춰 진동
              </label>
            )}
            <Field
              label="시각 오프셋 (ms)"
              type="number"
              min={VISUAL_OFFSET_MIN_MS}
              max={VISUAL_OFFSET_MAX_MS}
              step={0.1}
              value={visualOffsetInput}
              onChange={(event) => setVisualOffsetInput(event.target.value)}
              hint="양수는 늦게 보이는 박 표시를 앞당기고, 음수는 늦춥니다. 오디오 클릭 시점은 바뀌지 않습니다."
              {...(visualOffsetError ? { error: visualOffsetError } : {})}
            />
            {saveError && (
              <p role="alert">
                연습 설정을 저장하지 못했습니다. 이전 설정이 유지됩니다. 기기 저장 공간을 확인하고
                저장을 다시 눌러 주세요.
              </p>
            )}
            <Button variant="primary" type="submit" disabled={Boolean(visualOffsetError)}>
              저장
            </Button>
            <Link className="settings-calibration" to="/calibration">
              출력 보정
            </Link>
          </form>
        </Card>

        <Card>
          <div className="settings-heading">
            <WifiOff aria-hidden />
            <div>
              <h2 id="offline" tabIndex={-1}>
                오프라인 데이터
              </h2>
              <p className="subtle">
                {ssoMode
                  ? '설치한 앱도 새로 열거나 새로고침할 때 중앙 로그인 확인을 위해 인터넷이 필요합니다. 연결을 끊기 전에 이 창에서 연습할 악보와 템포맵을 열어 두세요.'
                  : '개인 연습 자료는 이 기기에 보관됩니다. 로그인 계정별로 저장된 그룹 자료는 연결이 끊기면 읽기 전용입니다.'}
              </p>
            </div>
          </div>
          {!nativeBridge.native && <OfflineAppStatus />}
          {recovery.error ? (
            <div role="alert">
              <p>{recovery.error.message}</p>
              <Button onClick={recovery.reload}>이전 자료 다시 확인</Button>
            </div>
          ) : recovery.data ? (
            <div role="status">
              <p>
                형식을 읽을 수 없는 이전 개인 자료 {recovery.data}건은 이 기기에 별도로
                보관했습니다. 정상 자료는 계속 열 수 있습니다. 복구 파일에는 악보와 필기가 포함될 수
                있으니 안전한 곳에 보관하세요.
              </p>
              <Button disabled={savingRecovery} onClick={() => void saveRecovery()}>
                이전 개인 자료 복구 파일 저장
              </Button>
            </div>
          ) : null}
          <p className="subtle">
            용량은 같은 사이트에서 사용하는 전체 저장 공간의 추정치입니다. 이 기기의 개인 자료와
            현재 계정으로 내려받은 읽기 전용 사본이 함께 포함될 수 있습니다.
          </p>
          <Link className="text-link" to="/scores">
            기기에 저장한 개인 악보 확인
          </Link>
          {user ? (
            <OfflineLibrary
              key={user.id}
              userId={user.id}
              onCleared={() => {
                setStorageState({ status: 'loading' });
                setStorageCheckAttempt((attempt) => attempt + 1);
              }}
            />
          ) : null}
          {storageState.status === 'loading' ? (
            <div role="status" aria-live="polite" aria-busy="true">
              <StatusBadge>저장 공간 확인 중…</StatusBadge>
            </div>
          ) : storageState.status === 'ready' ? (
            <div role="status">
              <StatusBadge tone="info">
                {storageState.usage === null
                  ? '사용량 미확인'
                  : (storageState.usage / 1024 / 1024).toFixed(1) + 'MB 사용'}
                {' · '}
                {storageState.quota === null
                  ? '한도 미확인'
                  : storageState.quota === 0
                    ? '저장 가능 한도 0MB'
                    : '한도 ' + (storageState.quota / 1024 / 1024).toFixed(1) + 'MB'}
              </StatusBadge>
            </div>
          ) : storageState.status === 'unsupported' ? (
            <div role="status">
              <StatusBadge>이 브라우저는 저장 공간 용량 확인을 지원하지 않습니다.</StatusBadge>
            </div>
          ) : storageState.status === 'denied' ? (
            <p role="alert">
              브라우저가 저장 공간 정보 조회를 차단했습니다. 사이트 설정을 확인한 뒤 이 화면을 다시
              열어 주세요.
            </p>
          ) : (
            <div className="settings-storage-error" role="alert">
              <span>저장 공간 정보를 확인하지 못했습니다. 잠시 후 다시 시도하세요.</span>
              <Button
                size="compact"
                variant="ghost"
                onClick={() => {
                  setStorageState({ status: 'loading' });
                  setStorageCheckAttempt((attempt) => attempt + 1);
                }}
              >
                다시 시도
              </Button>
            </div>
          )}
        </Card>

        {user ? (
          <Card>
            <div className="settings-heading">
              <UserRound aria-hidden />
              <div>
                <h2 id="account" tabIndex={-1}>
                  계정
                </h2>
                <p className="subtle">
                  {user.displayName} · {user.email}
                </p>
              </div>
            </div>
            {!ssoMode ? (
              <ProfileName key={user.id} name={user.displayName} save={updateDisplayName} />
            ) : null}
            <div className="cluster">
              <Button onClick={() => (dirty ? setLeavingFor('logout') : signOut())}>
                <LogOut size={18} aria-hidden /> 로그아웃
              </Button>
              {ssoMode ? (
                <Link className="text-link" to="/delete-account">
                  계정과 데이터 삭제 요청 안내
                </Link>
              ) : (
                <Button
                  variant="danger"
                  onClick={() => (dirty ? setLeavingFor('delete') : openDeleteDialog())}
                >
                  <Trash2 size={18} aria-hidden /> 계정 삭제
                </Button>
              )}
            </div>
          </Card>
        ) : null}
      </div>

      <Modal
        open={blocker.state === 'blocked' || leavingFor !== undefined}
        title="연습 설정을 저장할까요?"
        description={
          leavingFor === 'logout'
            ? '로그아웃하기 전에 변경한 메트로놈 기본값을 저장할 수 있습니다. 테마는 이미 적용되었습니다.'
            : '메트로놈 기본값에 저장하지 않은 변경이 있습니다. 테마는 이미 적용되었습니다.'
        }
        onOpenChange={(open) => {
          if (!open) cancelLeave();
        }}
      >
        {visualOffsetError ? (
          <p role="alert">{visualOffsetError}</p>
        ) : saveError ? (
          <p role="alert">저장할 수 없습니다. 저장 공간을 확인한 뒤 다시 시도하세요.</p>
        ) : null}
        <div className="cluster modal-actions">
          <Button variant="ghost" onClick={cancelLeave}>
            계속 편집
          </Button>
          <Button variant="secondary" onClick={() => leave(false)}>
            변경 버리고 계속
          </Button>
          <Button
            variant="primary"
            disabled={Boolean(visualOffsetError)}
            onClick={() => leave(true)}
          >
            저장하고 계속
          </Button>
        </div>
      </Modal>
      <Modal
        open={Boolean(user && !ssoMode && deleteOpen)}
        onOpenChange={(open) => {
          if (!open) closeDeleteDialog();
        }}
        title="계정을 영구 삭제합니다"
        description="이 작업은 되돌릴 수 없습니다. 소유한 그룹·프로젝트·악보 원본과 개인 필기·연습 기록·보정값이 삭제되며, 다른 그룹의 공유 주석과 할 일은 작성자를 익명으로 표시해 보존합니다. 내 연습일지에 연결된 할 일은 별도 목록으로 옮기고, 내가 맡은 할 일은 담당자를 해제합니다. 이 기기의 개인 연습 데이터는 유지됩니다. 다른 기기의 서버 세션은 만료되며 오프라인 기기는 연결 후 계정을 다시 확인할 때까지 예전 화면이나 사본을 표시할 수 있습니다."
      >
        {review.loading ? (
          <p role="status">삭제할 그룹과 자료를 확인하고 있습니다.</p>
        ) : review.error ? (
          <div role="alert">
            <p>
              {review.error instanceof PendingCleanupError
                ? review.error.message
                : '삭제 범위를 확인하지 못했습니다. 연결을 확인해 주세요.'}
            </p>
            <Button type="button" onClick={review.reload}>
              삭제 범위 다시 확인
            </Button>
          </div>
        ) : review.data ? (
          <section className="stack" aria-label="계정 삭제 영향">
            <h3>함께 삭제할 소유 그룹 {owned.length}개</h3>
            {owned.length > 0 ? (
              <>
                <p>다른 구성원도 아래 그룹의 자료를 더 이상 사용할 수 없습니다.</p>
                <ul>
                  {owned.map((group) => (
                    <li key={group.groupId}>
                      {group.name} · 구성원 {group.members}명 · 프로젝트 {group.projects}개 · 악보{' '}
                      {group.scores}개
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            <h3>탈퇴 후에도 유지되는 참여 그룹 {joined.length}개</h3>
            {joined.length > 0 ? (
              <ul className="stack">
                {joined.map((group) => (
                  <li key={group.groupId}>
                    <strong>{group.name}</strong>
                    {group.privateAnnotations != null &&
                    group.sharedAnnotations != null &&
                    group.practiceLogs != null &&
                    group.detachedTodos != null ? (
                      <>
                        <p>
                          내 개인 필기 {group.privateAnnotations}개와 일지 {group.practiceLogs}개를
                          삭제합니다.
                        </p>
                        <p>
                          내 공유 주석 {group.sharedAnnotations}개는 익명으로 남고 할 일{' '}
                          {group.detachedTodos}개는 별도 목록에 남습니다.
                        </p>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            {!deletingAccount ? (
              <Link to="/dashboard" onClick={closeDeleteDialog}>
                그룹 자료 먼저 확인하기
              </Link>
            ) : null}
          </section>
        ) : null}
        {user && !user.hasPassword && !nativeBridge.native ? (
          <div className="stack">
            <p className="subtle">Google 계정으로 다시 확인하거나 이메일 보안 링크를 여세요.</p>
            {googleClientId ? (
              <GoogleSignInButton
                clientId={googleClientId}
                onCredential={acceptGoogleDeleteProof}
              />
            ) : (
              <p className="subtle" role="status">
                현재 배포에서는 Google 재인증을 사용할 수 없습니다. 이메일 보안 링크를 이용해
                주세요.
              </p>
            )}
            {deleteGoogleIdToken ? (
              <p role="status" aria-live="polite">
                Google 정보를 받았습니다. 영구 삭제 요청 시 서버에서 현재 계정과 일치하는지
                확인합니다.
              </p>
            ) : null}
          </div>
        ) : null}
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            void removeAccount();
          }}
        >
          {user ? (
            <p id="delete-account-address" className="subtle">
              확인할 계정 · {user.email}
            </p>
          ) : null}
          <Field
            id="delete-account-email"
            aria-describedby={
              emailTouched && !deleteEmailMatches
                ? 'delete-account-address delete-account-email-description'
                : 'delete-account-address'
            }
            label="계정 이메일 확인"
            type="email"
            autoComplete="email"
            value={deleteEmail}
            onChange={(event) => setDeleteEmail(event.target.value)}
            onBlur={() => setEmailTouched(true)}
            {...(emailTouched && !deleteEmailMatches
              ? { error: '현재 계정 이메일과 일치하지 않습니다.' }
              : {})}
          />
          {user?.hasPassword ? (
            <>
              <p className="subtle">
                비밀번호가 등록된 계정입니다. Google로 로그인했더라도 삭제할 때는 현재 비밀번호가
                필요합니다. 잊었다면 비밀번호를 다시 설정한 뒤 재로그인하고 탈퇴를 새로 시작하세요.
              </p>
              <Link
                className="text-link"
                to="/login"
                state={{ requestPasswordReset: true }}
                onClick={closeDeleteDialog}
              >
                비밀번호 재설정으로 이동
              </Link>
              <Field
                label="현재 비밀번호"
                type="password"
                autoComplete="current-password"
                value={deletePassword}
                onChange={(event) => setDeletePassword(event.target.value)}
                onBlur={() => setPasswordTouched(true)}
                {...(passwordTouched && deletePasswordMissing && deleteEmailMatches
                  ? { error: '현재 비밀번호를 입력하세요.' }
                  : {})}
              />
            </>
          ) : (
            <div className="stack">
              {nativeBridge.native ? (
                <p className="subtle">
                  모바일 앱에서는 탈퇴 확인 이메일의 보안 링크로 본인 확인을 완료해야 합니다.
                </p>
              ) : null}
              {deleteAccountToken ? (
                <p role="status" aria-live="polite">
                  이메일 보안 링크를 받았습니다. 영구 삭제 요청 시 서버에서 유효한지 확인합니다.
                </p>
              ) : deleteIdentityProofMissing && !nativeBridge.native ? (
                <p className="subtle">
                  계정을 삭제하려면 먼저 Google 또는 이메일 보안 링크로 본인 확인을 완료하세요.
                </p>
              ) : null}
              <Button
                type="button"
                onClick={() => void requestDeleteChallenge()}
                disabled={requestingDeleteChallenge || deletingAccount}
              >
                <MailCheck size={18} aria-hidden />
                {requestingDeleteChallenge
                  ? '전송 중…'
                  : deleteChallengeSent
                    ? '탈퇴 확인 이메일 다시 보내기'
                    : '탈퇴 확인 이메일 보내기'}
              </Button>
              {deleteChallengeSent ? (
                <p role="status" aria-live="polite">
                  {nativeBridge.native
                    ? '탈퇴 확인 요청을 접수했습니다. 이 앱에 같은 계정으로 로그인한 상태에서 가장 최근의 메일 링크를 여세요. 다시 로그인해야 한다면 브라우저에서 해당 Google 계정으로 로그인한 뒤 원본 메일의 링크를 여세요.'
                    : '탈퇴 확인 요청을 접수했습니다. 현재 계정으로 로그인한 브라우저에서 가장 최근의 메일 링크를 열어 주세요. 다른 탭에서도 가능합니다.'}
                </p>
              ) : null}
              {deleteChallengeError ? (
                <p role="alert" className="field-error">
                  탈퇴 메일을 요청하지 못했습니다. {deleteChallengeError}
                </p>
              ) : null}
            </div>
          )}
          {deleteError ? (
            <p role="alert" className="field-error">
              {deleteError}
            </p>
          ) : null}
          <div className="conflict-actions">
            <Button
              type="submit"
              variant="danger"
              disabled={
                !review.data ||
                !deleteEmailMatches ||
                deletePasswordMissing ||
                deleteIdentityProofMissing ||
                deletingAccount
              }
            >
              <Trash2 size={18} aria-hidden />
              {deletingAccount ? '삭제 중…' : '계정 영구 삭제'}
            </Button>
            <Button type="button" onClick={closeDeleteDialog} disabled={deletingAccount}>
              취소
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

function ProfileName({ name, save }: { name: string; save: (value: string) => Promise<void> }) {
  const [draft, setDraft] = useState<string>();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const value = draft ?? name;
  const valid = value.trim().length > 0 && Array.from(value.trim()).length <= 120;
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || pending || value.trim() === name) return;
        setPending(true);
        setNotice('');
        void save(value.trim())
          .then(
            () => {
              setDraft(undefined);
              setNotice('표시 이름을 저장했습니다.');
            },
            () => setNotice('표시 이름을 저장하지 못했습니다. 연결 상태를 확인해 주세요.'),
          )
          .finally(() => setPending(false));
      }}
    >
      <Field
        id="settings-display-name"
        label="표시 이름"
        value={value}
        disabled={pending}
        onChange={(event) => {
          setDraft(event.target.value);
          setNotice('');
        }}
        hint="그룹과 합주에 표시되는 이름입니다. 1~120자로 입력하세요."
      />
      <Button type="submit" disabled={!valid || pending || name === value.trim()}>
        {pending ? '저장 중…' : '표시 이름 저장'}
      </Button>
      {notice ? <p role="status">{notice}</p> : null}
    </form>
  );
}
