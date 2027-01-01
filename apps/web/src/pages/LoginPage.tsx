import { Button, Card, Field, useToast } from '@feelmyrythm/ui';
import { nativeBridge } from '@feelmyrythm/mobile';
import { KeyRound, LogIn, MailCheck, Music2, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { GoogleSignInButton } from '../components/GoogleSignInButton';
import {
  accountDeletionChallengeStatus,
  clearAccountDeletionChallenge,
} from '../lib/accountDeletionChallenge';
import { RegistrationStorageError } from '../lib/emailActions';
import {
  registrationInvitation,
  rememberInvitation,
  consumeInvitation,
  forgetInvitation,
} from '../lib/registrationReturn';
import { ApiError } from '../lib/api';
import { useAuth, type EmailLinkPreview } from '../lib/auth';
import {
  authActionError,
  useEmailCooldown,
  type PasswordCompletionKind,
} from '../lib/emailActions';
import { managedLocalSsoModeEnabled, portfolioSsoEnabled } from '../lib/runtimeMode';

interface AuthFieldErrors {
  displayName?: string;
  email?: string;
  password?: string;
  passwordConfirmation?: string;
}

const EMAIL_COMPLETION_MARKER = 'fmr.auth.email-completion.v1';

function readCompletionMarker(state: unknown): PasswordCompletionKind | null {
  if (!state || typeof state !== 'object' || !('emailCompletion' in state)) return null;
  try {
    const value = window.sessionStorage.getItem(EMAIL_COMPLETION_MARKER);
    return state.emailCompletion === value &&
      (value === 'registration' || value === 'password-reset')
      ? value
      : null;
  } catch {
    return null;
  }
}

function writeCompletionMarker(kind: PasswordCompletionKind | null): void {
  try {
    if (kind) window.sessionStorage.setItem(EMAIL_COMPLETION_MARKER, kind);
    else window.sessionStorage.removeItem(EMAIL_COMPLETION_MARKER);
  } catch {
    // The marker contains no credential; private storage failure only removes reload guidance.
  }
}

export function validateAuthFields(
  mode: 'login' | 'register',
  values: { displayName: string; email: string; password: string },
): AuthFieldErrors {
  const errors: AuthFieldErrors = {};
  if (mode === 'register' && !values.displayName.trim()) {
    errors.displayName = '이름을 입력하세요.';
  }
  if (mode === 'register' && Array.from(values.displayName.trim()).length > 120)
    errors.displayName = '이름은 120자 이내로 입력하세요.';
  const email = values.email.trim();
  if (!email) errors.email = '이메일을 입력하세요.';
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = '올바른 이메일 주소를 입력하세요.';
  }
  if (mode === 'login') {
    if (!values.password) errors.password = '비밀번호를 입력하세요.';
    else if (Array.from(values.password).length < 8)
      errors.password = '비밀번호는 8자 이상 입력하세요.';
  }
  return errors;
}

export function validatePasswordCompletion(values: {
  password: string;
  passwordConfirmation: string;
}): Pick<AuthFieldErrors, 'password' | 'passwordConfirmation'> {
  const errors: Pick<AuthFieldErrors, 'password' | 'passwordConfirmation'> = {};
  if (!values.password) errors.password = '새 비밀번호를 입력하세요.';
  else if (Array.from(values.password).length < 8)
    errors.password = '비밀번호는 8자 이상 입력하세요.';
  else if (Array.from(values.password).length > 128)
    errors.password = '비밀번호는 128자 이하로 입력하세요.';
  if (!values.passwordConfirmation) {
    errors.passwordConfirmation = '새 비밀번호를 한 번 더 입력하세요.';
  } else if (values.password !== values.passwordConfirmation) {
    errors.passwordConfirmation = '비밀번호가 일치하지 않습니다.';
  }
  return errors;
}

function descriptionIds(
  fieldId: string,
  hasFieldDescription: boolean,
  hasSubmitError: boolean,
): string | undefined {
  const ids = [
    hasFieldDescription ? `${fieldId}-description` : undefined,
    hasSubmitError ? 'auth-form-error' : undefined,
  ].filter((value): value is string => Boolean(value));
  return ids.length > 0 ? ids.join(' ') : undefined;
}

function withoutFieldError(errors: AuthFieldErrors, field: keyof AuthFieldErrors): AuthFieldErrors {
  const next = { ...errors };
  delete next[field];
  return next;
}

export function loginReturnTarget(state: unknown): string {
  if (typeof state !== 'object' || state === null) return '/dashboard';
  const returnTo = (state as { returnTo?: unknown }).returnTo;
  return typeof returnTo === 'string' && returnTo.startsWith('/') && !returnTo.startsWith('//')
    ? returnTo
    : '/dashboard';
}

export function LoginPage() {
  const {
    user,
    login,
    register,
    previewEmailLink,
    verifyEmail,
    resendVerification,
    requestPasswordReset,
    resetPassword,
    loginWithGoogle,
    logout,
  } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo = loginReturnTarget(location.state);
  const accountDeletionRequested =
    typeof location.state === 'object' &&
    location.state !== null &&
    (location.state as { accountDeletionChallenge?: unknown }).accountDeletionChallenge === true;
  const accountDeletionChallenge = accountDeletionRequested
    ? accountDeletionChallengeStatus(user)
    : { kind: 'none' as const };
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [displayName, setDisplayName] = useState('');
  const resettingOwnAccount =
    !!user &&
    !portfolioSsoEnabled() &&
    !!(location.state as { requestPasswordReset?: boolean } | null)?.requestPasswordReset;
  const [email, setEmail] = useState(resettingOwnAccount ? (user?.email ?? '') : '');
  const [password, setPassword] = useState('');
  const [passwordConfirmation, setPasswordConfirmation] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const signIn = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (signIn.current?.signal.aborted) {
      signIn.current = null;
      setSubmitting(false);
    }
    return () => signIn.current?.abort();
  }, [location.key]);
  const [resending, setResending] = useState(false);
  const [submitError, setSubmitError] = useState<string>();
  const [registrationRecoveryUser, setRegistrationRecoveryUser] = useState<string>();
  const [verificationEmail, setVerificationEmail] = useState<string>();
  const [resetRequestOpen, setResetRequestOpen] = useState(resettingOwnAccount);
  const [resetRequestSent, setResetRequestSent] = useState(false);
  const [passwordCompletion, setPasswordCompletion] = useState<{
    kind: PasswordCompletionKind;
    token: string;
  }>();
  const [completionNeedsReopen, setCompletionNeedsReopen] = useState<PasswordCompletionKind | null>(
    () => readCompletionMarker(location.state),
  );
  const [target, setTarget] = useState<EmailLinkPreview>();
  const [linkState, setLinkState] = useState<'checking' | 'ready' | 'invalid' | 'retry'>(
    'checking',
  );
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [confirmedUser, setConfirmedUser] = useState<string>();
  const activeUser = useRef(user?.id);
  useLayoutEffect(() => {
    activeUser.current = user?.id;
  }, [user?.id]);
  const cooldown = useEmailCooldown(
    resetRequestOpen ? 'password-reset' : 'registration',
    verificationEmail ?? email,
  );
  const [fieldErrors, setFieldErrors] = useState<AuthFieldErrors>({});
  const registerButton = useRef<HTMLButtonElement>(null);
  const resetButton = useRef<HTMLButtonElement>(null);
  const mailHeading = useRef<HTMLHeadingElement>(null);
  const loginAlert = useRef<HTMLParagraphElement>(null);
  const returnFocus = useRef<'register' | 'reset' | 'email' | null>(null);
  const displayNameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const passwordConfirmationRef = useRef<HTMLInputElement>(null);
  const processedCompletionTokenRef = useRef<string | null>(null);
  const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim();
  const managedLocalSsoMode = managedLocalSsoModeEnabled();
  const ssoMode = portfolioSsoEnabled() || managedLocalSsoMode;
  const [centralLink, setCentralLink] = useState(false);
  function clearMarker() {
    writeCompletionMarker(null);
    setCompletionNeedsReopen(null);
  }
  function closeLink() {
    forgetInvitation();
    clearMarker();
    setPasswordCompletion(undefined);
    setTarget(undefined);
    setConfirmedUser(undefined);
    setPassword('');
    setPasswordConfirmation('');
    setFieldErrors({});
    setSubmitError(undefined);
    setDisplayName('');
  }
  useEffect(() => {
    if (passwordCompletion) return;
    if (verificationEmail) mailHeading.current?.focus();
    else if (resetRequestOpen) emailRef.current?.focus();
    else if (mode === 'register') displayNameRef.current?.focus();
    else if (returnFocus.current) {
      const target =
        returnFocus.current === 'reset'
          ? resetButton.current
          : returnFocus.current === 'register'
            ? registerButton.current
            : emailRef.current;
      returnFocus.current = null;
      target?.focus();
    }
  }, [mode, verificationEmail, passwordCompletion, resetRequestOpen]);
  useEffect(() => {
    if (submitError && !submitting) loginAlert.current?.focus();
  }, [submitError, submitting]);
  useEffect(() => {
    if (!passwordCompletion || ssoMode) return;
    const { kind, token } = passwordCompletion;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    let active = true;
    void previewEmailLink(kind, token, controller.signal)
      .then(
        (result) => {
          if (!active) return;
          setTarget(result);
          setDisplayName(result.displayName ?? '');
          setLinkState('ready');
        },
        (error: unknown) => {
          if (!active) return;
          if (error instanceof ApiError && [400, 404, 409, 422].includes(error.status)) {
            setLinkState('invalid');
            writeCompletionMarker(null);
          } else setLinkState('retry');
        },
      )
      .finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [passwordCompletion, ssoMode, previewEmailLink, previewAttempt]);

  useEffect(() => {
    const completion = passwordCompletion?.kind ?? completionNeedsReopen;
    const step = ssoMode
      ? '중앙 로그인'
      : completion
        ? completion === 'registration'
          ? '가입 비밀번호 설정'
          : '새 비밀번호 설정'
        : verificationEmail
          ? '이메일 확인'
          : resetRequestOpen
            ? '비밀번호 재설정 요청'
            : mode === 'register'
              ? '계정 만들기'
              : '로그인';
    document.title = step + ' · FeelMyRythm';
  }, [
    completionNeedsReopen,
    mode,
    passwordCompletion,
    resetRequestOpen,
    ssoMode,
    verificationEmail,
  ]);

  useLayoutEffect(() => {
    const fragment = new URLSearchParams(location.hash.replace(/^#/, ''));
    const verificationToken = fragment.get('verificationToken');
    const passwordResetToken = fragment.get('passwordResetToken');
    if (!fragment.has('verificationToken') && !fragment.has('passwordResetToken')) {
      processedCompletionTokenRef.current = null;
      return;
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
      // React Router removes the fragment immediately below when History is unavailable.
    }
    const kind: PasswordCompletionKind = verificationToken ? 'registration' : 'password-reset';
    const token = verificationToken ?? passwordResetToken;
    const malformed =
      !token ||
      fragment.getAll('verificationToken').length + fragment.getAll('passwordResetToken').length !==
        1;
    if (ssoMode || malformed || !token) {
      void Promise.resolve().then(() => {
        writeCompletionMarker(null);
        setPasswordCompletion(undefined);
        setCompletionNeedsReopen(null);
        setPassword('');
        setPasswordConfirmation('');
        if (ssoMode) setCentralLink(true);
        else setSubmitError('유효한 링크를 다시 열어 주세요.');
      });
      return;
    }
    if (processedCompletionTokenRef.current === `${kind}:${token}`) return;
    processedCompletionTokenRef.current = `${kind}:${token}`;
    writeCompletionMarker(kind);
    void Promise.resolve().then(() => {
      setLinkState('checking');
      setConfirmedUser(undefined);
      setTarget(undefined);
      setPasswordCompletion({ kind, token });
      setCompletionNeedsReopen(null);
      setVerificationEmail(undefined);
      setResetRequestOpen(false);
      setResetRequestSent(false);
      setPassword('');
      setPasswordConfirmation('');
      setFieldErrors({});
      setSubmitError(undefined);
    });
  }, [location.hash, location.pathname, location.search, location.state, navigate, ssoMode]);

  // Replace browser history before paint, then synchronise the router once
  // its initial navigation listener is mounted, including on a cold deep link.
  useEffect(() => {
    const fragment = new URLSearchParams(location.hash.slice(1));
    if (!fragment.has('verificationToken') && !fragment.has('passwordResetToken')) return;
    const kind = fragment.get('verificationToken') ? 'registration' : 'password-reset';
    const malformed =
      (!fragment.get('verificationToken') && !fragment.get('passwordResetToken')) ||
      fragment.getAll('verificationToken').length + fragment.getAll('passwordResetToken').length !==
        1;
    const previousState: unknown = location.state;
    void navigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: {
        ...(typeof previousState === 'object' && previousState !== null ? previousState : {}),
        emailCompletion: ssoMode || malformed ? null : kind,
      },
    });
  }, [location.hash, location.pathname, location.search, location.state, navigate, ssoMode]);

  const submitGoogleCredential = useCallback(
    async (idToken: string) => {
      if (signIn.current || submitting || resending) return;
      const attempt = new AbortController();
      signIn.current = attempt;
      setSubmitting(true);
      setSubmitError(undefined);
      try {
        writeCompletionMarker(null);
        await loginWithGoogle(idToken, attempt.signal);
        if (attempt.signal.aborted) return;
        forgetInvitation();
        notify({ title: 'Google 계정으로 로그인했습니다.', tone: 'success' });
        void navigate(returnTo, { replace: true });
      } catch (error) {
        if (
          attempt.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
        )
          return;
        notify({
          title: 'Google 계정으로 로그인하지 못했습니다.',
          description: authActionError(error),
          tone: 'danger',
        });
        throw error;
      } finally {
        if (signIn.current === attempt && !attempt.signal.aborted) {
          signIn.current = null;
          setSubmitting(false);
        }
      }
    },
    [loginWithGoogle, navigate, notify, returnTo, submitting, resending],
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (signIn.current || submitting || resending || (mode === 'register' && cooldown.seconds > 0))
      return;
    clearMarker();
    const errors = validateAuthFields(mode, { displayName, email, password });
    setFieldErrors(errors);
    const firstInvalid =
      (errors.displayName ? displayNameRef.current : null) ??
      (errors.email ? emailRef.current : null) ??
      (errors.password ? passwordRef.current : null);
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }
    const attempt = mode === 'login' ? new AbortController() : null;
    signIn.current = attempt;
    setSubmitting(true);
    setSubmitError(undefined);
    try {
      if (attempt) {
        await login(email.trim(), password, attempt.signal);
        if (attempt.signal.aborted) return;
        forgetInvitation();
        notify({ title: '로그인했습니다.', tone: 'success' });
        void navigate(returnTo, { replace: true });
      } else {
        const invitation = registrationInvitation(returnTo);
        const pending = invitation
          ? await register(displayName.trim(), email.trim(), invitation.returnId)
          : await register(displayName.trim(), email.trim());
        rememberInvitation(invitation, pending.expiresIn);
        cooldown.waitFor('registration', pending.email, pending.retryAfterSec);
        setVerificationEmail(pending.email);
        setPassword('');
        notify({
          title: '가입 요청을 접수했습니다.',
          description: '가입할 수 있는 주소라면 받은편지함과 스팸함을 확인해 주세요.',
          tone: 'success',
        });
      }
    } catch (error) {
      if (
        attempt?.signal.aborted ||
        (attempt && error instanceof DOMException && error.name === 'AbortError')
      )
        return;
      if (
        mode === 'login' &&
        error instanceof ApiError &&
        error.status === 403 &&
        error.payload.code === 'EMAIL_VERIFICATION_REQUIRED'
      ) {
        setVerificationEmail(email.trim().toLowerCase());
        setPassword('');
        notify({ title: '로그인 전에 이메일 인증이 필요합니다.' });
        return;
      }
      setSubmitError(authActionError(error));
    } finally {
      if (signIn.current === attempt && !attempt?.signal.aborted) {
        signIn.current = null;
        setSubmitting(false);
      }
    }
  }

  async function completePassword(event: FormEvent) {
    event.preventDefault();
    if (
      signIn.current ||
      !passwordCompletion ||
      !target ||
      linkState !== 'ready' ||
      submitting ||
      ssoMode ||
      (user && confirmedUser !== user.id)
    )
      return;
    if (
      passwordCompletion.kind === 'registration' &&
      (!displayName.trim() || Array.from(displayName.trim()).length > 120)
    ) {
      setFieldErrors({ displayName: '이름은 1~120자로 입력하세요.' });
      displayNameRef.current?.focus();
      return;
    }
    const errors = validatePasswordCompletion({ password, passwordConfirmation });
    setFieldErrors(errors);
    const firstInvalid =
      (errors.password ? passwordRef.current : null) ??
      (errors.passwordConfirmation ? passwordConfirmationRef.current : null);
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    // A new mail link can replace this one without unmounting the login route.
    const attempt = new AbortController();
    signIn.current = attempt;
    setSubmitting(true);
    setSubmitError(undefined);
    try {
      if (passwordCompletion.kind === 'registration') {
        await verifyEmail(
          passwordCompletion.token,
          password,
          passwordConfirmation,
          displayName.trim(),
          attempt.signal,
        );
        if (attempt.signal.aborted) return;
        writeCompletionMarker(null);
        setCompletionNeedsReopen(null);
        setPasswordCompletion(undefined);
        notify({ title: '이메일 확인과 비밀번호 설정을 완료했습니다.', tone: 'success' });
        const invitation = consumeInvitation(target.returnId);
        void navigate(invitation ?? returnTo, { replace: true });
      } else {
        await resetPassword(passwordCompletion.token, password, passwordConfirmation);
        if (attempt.signal.aborted) return;
        const resetCurrent = activeUser.current === target.userId;
        if (resetCurrent) logout();
        writeCompletionMarker(null);
        setCompletionNeedsReopen(null);
        setPasswordCompletion(undefined);
        setPassword('');
        setPasswordConfirmation('');
        setMode('login');
        notify({
          title: '새 비밀번호를 저장했습니다.',
          description:
            !resetCurrent && activeUser.current
              ? '현재 로그인한 다른 계정은 유지됩니다.'
              : '새 비밀번호로 로그인해 주세요.',
          tone: 'success',
        });
      }
    } catch (error) {
      if (attempt.signal.aborted) return;
      if (error instanceof RegistrationStorageError) {
        // The server already consumed the verification link. Retain just the
        // verified invitation route for the separate password login.
        const invitation = consumeInvitation(target.returnId);
        closeLink();
        setMode('login');
        setEmail('');
        setRegistrationRecoveryUser(user?.id);
        setSubmitError(error.message);
        void navigate(location.pathname, {
          replace: true,
          state: { returnTo: invitation ?? returnTo },
        });
        notify({
          title: '가입 완료 · 이 기기에서 다시 로그인해 주세요',
          description: error.message,
          tone: 'info',
        });
        return;
      }
      if (error instanceof ApiError && [400, 404, 409].includes(error.status)) {
        clearMarker();
        setLinkState('invalid');
        setPassword('');
        setPasswordConfirmation('');
        return;
      }
      setSubmitError(authActionError(error));
    } finally {
      if (signIn.current === attempt && !attempt.signal.aborted) {
        signIn.current = null;
        setSubmitting(false);
      }
    }
  }

  async function requestReset(event: FormEvent) {
    event.preventDefault();
    if (submitting || cooldown.seconds > 0) return;
    const errors = validateAuthFields('register', { displayName: 'reset', email, password: '' });
    const emailError = errors.email;
    setFieldErrors(emailError ? { email: emailError } : {});
    if (emailError) {
      emailRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setSubmitError(undefined);
    try {
      const delay = await requestPasswordReset(email.trim());
      cooldown.waitFor('password-reset', email, delay);
      setResetRequestSent(true);
      notify({
        title: '비밀번호 재설정 메일을 요청했습니다.',
        description: '이메일 인증과 비밀번호 설정을 완료한 계정의 메일함을 확인해 주세요.',
        tone: 'success',
      });
    } catch (error) {
      setSubmitError(authActionError(error));
    } finally {
      setSubmitting(false);
    }
  }

  async function resend(targetEmail = verificationEmail ?? email.trim()) {
    if (submitting || resending || cooldown.seconds > 0) return;
    clearMarker();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
      setFieldErrors((current) => ({ ...current, email: '올바른 이메일 주소를 입력하세요.' }));
      emailRef.current?.focus();
      return;
    }
    setResending(true);
    setSubmitError(undefined);
    try {
      const invitation = registrationInvitation(returnTo);
      const delay = invitation
        ? await resendVerification(targetEmail, invitation.returnId)
        : await resendVerification(targetEmail);
      if (invitation) rememberInvitation(invitation, 3600);
      cooldown.waitFor('registration', targetEmail, delay);
      setPassword('');
      notify({
        title: '인증 메일 전송을 요청했습니다.',
        description: '메일이 오지 않으면 스팸함도 확인해 주세요.',
        tone: 'success',
      });
    } catch (error) {
      setSubmitError(authActionError(error));
    } finally {
      setResending(false);
    }
  }

  const waitText =
    cooldown.seconds > 0 ? (
      <p className="subtle" role="timer">
        같은 주소로 다시 요청하려면 {cooldown.seconds}초 기다려 주세요. 먼저 최근 메일을 확인하세요.
      </p>
    ) : null;
  if (ssoMode && centralLink) {
    return (
      <div className="page page--narrow auth-page">
        <Card className="auth-card">
          <h1>중앙 계정으로 관리하는 서비스입니다</h1>
          <p role="status">
            이전 가입 및 비밀번호 재설정 링크는 여기에서 사용할 수 없습니다. 비밀번호 변경은 중앙
            계정 관리자에게 요청해 주세요.
          </p>
          <Button onClick={() => void navigate(user ? returnTo : '/', { replace: true })}>
            {user ? '연습으로 돌아가기' : '홈으로 돌아가기'}
          </Button>
        </Card>
      </div>
    );
  }
  if (ssoMode && !user) {
    return (
      <div className="page page--narrow auth-page">
        <Card className="auth-card">
          <LogIn className="auth-card__icon" size={40} aria-hidden />
          <h1>중앙 로그인 세션을 확인해 주세요</h1>
          <p className="subtle" role="status">
            중앙 관리자가 만든 통합 로그인 계정으로 접속합니다. 앱의 별도 이메일·비밀번호 로그인은
            사용하지 않습니다.
          </p>
          <Button variant="primary" onClick={() => window.location.reload()}>
            중앙 세션 다시 확인
          </Button>
        </Card>
      </div>
    );
  }

  if (!ssoMode && passwordCompletion) {
    const isRegistration = passwordCompletion.kind === 'registration';
    if (linkState !== 'ready' || !target) {
      return (
        <div className="page page--narrow auth-page">
          <Card className="auth-card">
            <h1>
              {linkState === 'invalid'
                ? '사용할 수 없는 메일 링크'
                : linkState === 'retry'
                  ? '메일 링크 확인 실패'
                  : '메일 링크 확인 중'}
            </h1>
            {linkState === 'invalid' ? (
              <>
                <p role="alert">
                  링크가 만료됐거나 이미 사용됐습니다. 가장 최근에 받은 메일을 확인해 주세요.
                </p>
                {!user ? (
                  <Button
                    variant="primary"
                    onClick={() => {
                      closeLink();
                      setResetRequestOpen(!isRegistration);
                      setMode(isRegistration ? 'register' : 'login');
                    }}
                  >
                    {isRegistration ? '가입 메일 다시 요청하기' : '비밀번호 재설정 다시 요청하기'}
                  </Button>
                ) : null}
              </>
            ) : linkState === 'retry' ? (
              <>
                <p role="alert">
                  연결을 확인해 주세요. 확인이 끝나기 전에는 계정이 바뀌지 않습니다.
                </p>
                <Button
                  onClick={() => {
                    setLinkState('checking');
                    setPreviewAttempt((i) => i + 1);
                  }}
                >
                  다시 확인
                </Button>
              </>
            ) : (
              <p role="status">링크와 대상 계정을 확인하고 있습니다.</p>
            )}
            <Button onClick={closeLink}>취소하고 돌아가기</Button>
          </Card>
        </div>
      );
    }
    if (user && confirmedUser !== user.id) {
      const same = user.id === target.userId;
      return (
        <div className="page page--narrow auth-page">
          <Card className="auth-card">
            <h1>메일의 대상 계정 확인</h1>
            <p>현재 {user.email} 계정으로 로그인되어 있습니다.</p>
            <p role="status">
              메일 대상은 {target.maskedEmail}입니다.{' '}
              {isRegistration
                ? '가입을 마치면 이 기기에서 새 계정으로 전환됩니다.'
                : same
                  ? '현재 계정의 비밀번호를 바꾸면 모든 기기에서 다시 로그인해야 합니다.'
                  : '다른 계정의 비밀번호를 바꿉니다. 현재 로그인한 계정은 유지됩니다.'}
            </p>
            <Button variant="primary" onClick={() => setConfirmedUser(user.id)}>
              {isRegistration ? '새 계정 가입과 전환 계속' : '비밀번호 재설정 계속'}
            </Button>
            <Button onClick={closeLink}>취소하고 현재 계정 유지</Button>
          </Card>
        </div>
      );
    }
    return (
      <div className="page page--narrow auth-page">
        <Card className="auth-card">
          <KeyRound className="auth-card__icon" size={40} aria-hidden />
          <h1>{isRegistration ? '계정 비밀번호 설정' : '새 비밀번호 설정'}</h1>
          <p>대상 계정 · {target.maskedEmail}</p>
          <p className="subtle" role="status">
            {isRegistration
              ? '메일 링크를 연 본인이 사용할 새 비밀번호를 정하면 계정 생성과 이메일 확인이 완료됩니다.'
              : '새 비밀번호를 저장하면 다른 기기의 로그인 세션도 모두 만료됩니다.'}
          </p>
          <form
            className="stack"
            aria-describedby={submitError ? 'auth-form-error' : undefined}
            noValidate
            onSubmit={(event) => void completePassword(event)}
          >
            <fieldset disabled={submitting} className="auth-fields stack">
              {isRegistration ? (
                <Field
                  ref={displayNameRef}
                  id="auth-owner-name"
                  label="표시 이름"
                  value={displayName}
                  autoComplete="name"
                  hint="그룹과 합주에 표시할 이름입니다. 이전에 입력된 이름을 확인해 주세요."
                  {...(fieldErrors.displayName ? { error: fieldErrors.displayName } : {})}
                  onChange={(event) => {
                    setDisplayName(event.target.value);
                    setFieldErrors((current) => withoutFieldError(current, 'displayName'));
                  }}
                />
              ) : null}
              <Field
                ref={passwordRef}
                id="auth-new-password"
                label="새 비밀번호"
                aria-label="새 비밀번호"
                type="password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setFieldErrors((current) => withoutFieldError(current, 'password'));
                  setSubmitError(undefined);
                }}
                autoComplete="new-password"
                hint="8자 이상 128자 이하로 입력하세요."
                {...(fieldErrors.password ? { error: fieldErrors.password } : {})}
                aria-describedby={descriptionIds('auth-new-password', true, Boolean(submitError))}
              />
              <Field
                ref={passwordConfirmationRef}
                id="auth-password-confirmation"
                label="새 비밀번호 확인"
                aria-label="새 비밀번호 확인"
                type="password"
                value={passwordConfirmation}
                onChange={(event) => {
                  setPasswordConfirmation(event.target.value);
                  setFieldErrors((current) => withoutFieldError(current, 'passwordConfirmation'));
                  setSubmitError(undefined);
                }}
                autoComplete="new-password"
                {...(fieldErrors.passwordConfirmation
                  ? { error: fieldErrors.passwordConfirmation }
                  : {})}
                aria-describedby={descriptionIds(
                  'auth-password-confirmation',
                  Boolean(fieldErrors.passwordConfirmation),
                  Boolean(submitError),
                )}
              />
            </fieldset>
            <Button variant="primary" type="submit" disabled={submitting}>
              <KeyRound size={18} aria-hidden />
              {submitting
                ? '저장 중…'
                : isRegistration
                  ? '비밀번호 설정하고 계정 만들기'
                  : '새 비밀번호 저장'}
            </Button>
            <Button type="button" disabled={submitting} onClick={closeLink}>
              {user ? '취소하고 현재 계정 유지' : '취소하고 로그인으로 돌아가기'}
            </Button>
            {submitError ? (
              <p id="auth-form-error" className="auth-form-error" role="alert">
                {submitError}
              </p>
            ) : null}
          </form>
        </Card>
      </div>
    );
  }

  if (user && !resetRequestOpen) {
    const registrationRecovery = registrationRecoveryUser === user.id && Boolean(submitError);
    const wrongDeletionAccount =
      accountDeletionRequested && accountDeletionChallenge.kind === 'wrong-account';
    const readyDeletionAccount =
      accountDeletionRequested && accountDeletionChallenge.kind === 'ready';
    return (
      <div className="page page--narrow auth-page">
        <Card className="auth-card">
          <Music2 className="auth-card__icon" size={36} aria-hidden />
          <h1>{user.displayName}님</h1>
          <p className="subtle">{user.email} 계정으로 로그인되어 있습니다.</p>
          {registrationRecovery && (
            <p role="alert" className="auth-form-error">
              {submitError} 지금 로그인한 계정은 유지됩니다.
            </p>
          )}
          {wrongDeletionAccount ? (
            <p className="auth-form-error" role="alert">
              현재 로그인한 계정은 탈퇴 확인 링크를 요청한 계정과 다릅니다. 링크를 요청한 계정으로
              다시 로그인해 주세요.
            </p>
          ) : readyDeletionAccount ? (
            <p role="status">올바른 계정을 확인했습니다. 계정 삭제 확인으로 계속할 수 있습니다.</p>
          ) : accountDeletionRequested ? (
            <p className="auth-form-error" role="alert">
              보안을 위해 탈퇴 확인 링크는 새로고침 후 복원하지 않습니다. 받은 메일의 링크를 다시
              열어 주세요.
            </p>
          ) : null}
          <div className="cluster auth-card__actions">
            {wrongDeletionAccount ? (
              <Button
                variant="primary"
                onClick={() => {
                  logout();
                  notify({ title: '다른 계정으로 로그인해 주세요.' });
                }}
              >
                다른 계정으로 로그인
              </Button>
            ) : (
              <Button
                variant="primary"
                onClick={() => {
                  void navigate(registrationRecovery ? '/dashboard' : returnTo, { replace: true });
                }}
              >
                {readyDeletionAccount
                  ? '탈퇴 절차 계속'
                  : registrationRecovery
                    ? '현재 계정 유지'
                    : '프로젝트 열기'}
              </Button>
            )}
            {wrongDeletionAccount ? (
              <Button
                onClick={() => {
                  clearAccountDeletionChallenge();
                  void navigate('/dashboard', { replace: true });
                }}
              >
                탈퇴 취소
              </Button>
            ) : (
              <Button
                onClick={() => {
                  if (accountDeletionRequested) clearAccountDeletionChallenge();
                  logout();
                }}
              >
                {registrationRecovery ? '로그아웃 후 새 계정으로 로그인' : '로그아웃'}
              </Button>
            )}
          </div>
        </Card>
      </div>
    );
  }

  if (verificationEmail) {
    return (
      <div className="page page--narrow auth-page">
        <Card className="auth-card">
          <MailCheck className="auth-card__icon" size={40} aria-hidden />
          <h1 ref={mailHeading} tabIndex={-1}>
            메일을 확인해 주세요
          </h1>
          <p className="subtle" role="status">
            <strong>{verificationEmail}</strong> 주소로 가입 요청을 접수했습니다. 가입할 수 있는
            주소라면 가장 최근의 메일을 열고 새 비밀번호를 설정하면 계정 생성이 완료됩니다.
          </p>
          <p>
            이미 가입했다면 기존 계정으로 로그인하세요. 메일이 오지 않으면 주소와 스팸함을
            확인하세요. 새 링크가 발급되면 이전 링크는 바로 만료됩니다.
          </p>
          {waitText}
          <div className="stack auth-card__actions">
            <Button
              type="button"
              disabled={submitting || resending || cooldown.seconds > 0}
              onClick={() => void resend()}
            >
              <RotateCw size={18} aria-hidden />
              {resending ? '전송 중…' : '인증 메일 다시 보내기'}
            </Button>
            <Button
              type="button"
              disabled={resending}
              onClick={() => {
                returnFocus.current = mode === 'register' ? 'register' : 'email';
                forgetInvitation();
                setVerificationEmail(undefined);
                setMode('login');
                setSubmitError(undefined);
              }}
            >
              로그인으로 돌아가기
            </Button>
          </div>
          {submitError ? (
            <p className="auth-form-error" role="alert">
              {submitError}
            </p>
          ) : null}
        </Card>
      </div>
    );
  }

  if (resetRequestOpen) {
    return (
      <div className="page page--narrow auth-page">
        <Card className="auth-card">
          <KeyRound className="auth-card__icon" size={40} aria-hidden />
          <h1>비밀번호 재설정</h1>
          <p className="subtle">
            이메일 인증과 비밀번호 설정을 마친 계정에만 재설정 링크가 발급됩니다. Google로만
            가입했다면 Google로 로그인하세요. 가입 중이라면 최신 가입 메일에서 먼저 설정을 마치세요.
            계정이 있는지는 여기서 알려 드리지 않습니다.
          </p>
          {resetRequestSent ? (
            <p className="auth-card__google-note" role="status">
              <strong>{email.trim()}</strong> 주소로 요청을 접수했습니다. 비밀번호를 설정한
              계정이라면 메일함과 스팸함을 확인해 주세요.
            </p>
          ) : null}
          <form
            className="stack"
            aria-describedby={submitError ? 'auth-form-error' : undefined}
            noValidate
            onSubmit={(event) => void requestReset(event)}
          >
            <Field
              ref={emailRef}
              id="auth-reset-email"
              readOnly={resettingOwnAccount}
              disabled={submitting}
              label="이메일"
              aria-label="재설정 이메일"
              type="email"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setFieldErrors((current) => withoutFieldError(current, 'email'));
                setSubmitError(undefined);
                setResetRequestSent(false);
              }}
              autoComplete="email"
              {...(fieldErrors.email ? { error: fieldErrors.email } : {})}
              aria-describedby={descriptionIds(
                'auth-reset-email',
                Boolean(fieldErrors.email),
                Boolean(submitError),
              )}
            />
            {waitText}
            <Button variant="primary" type="submit" disabled={submitting || cooldown.seconds > 0}>
              <MailCheck size={18} aria-hidden />
              {submitting ? '요청 중…' : '재설정 메일 보내기'}
            </Button>
            <Button
              type="button"
              disabled={submitting}
              onClick={() => {
                if (resettingOwnAccount) void navigate('/settings', { replace: true });
                else returnFocus.current = 'reset';
                setResetRequestOpen(false);
                setResetRequestSent(false);
                setFieldErrors({});
                setSubmitError(undefined);
              }}
            >
              로그인으로 돌아가기
            </Button>
            {submitError ? (
              <p id="auth-form-error" className="auth-form-error" role="alert">
                {submitError}
              </p>
            ) : null}
          </form>
        </Card>
      </div>
    );
  }

  return (
    <div className="page page--narrow auth-page">
      <Card className="auth-card">
        <div className="auth-card__heading">
          <span className="brand__mark" aria-hidden>
            F
          </span>
          <div>
            <span className="eyebrow">Ensemble workspace</span>
            <h1>{mode === 'login' ? '다시 연습을 시작하세요' : '개인 계정 만들기'}</h1>
          </div>
        </div>
        <p className="subtle">
          솔로 메트로놈은 로그인 없이 쓸 수 있습니다. 그룹 공유와 동기 세션에는 계정이 필요합니다.
        </p>
        {managedLocalSsoMode ? (
          <p className="auth-card__google-note" role="status">
            중앙 관리자가 만든 통합 로그인 계정으로 접속합니다. 앱의 별도 회원가입·비밀번호·이메일
            재설정은 사용하지 않습니다.
          </p>
        ) : null}
        {accountDeletionRequested ? (
          accountDeletionChallenge.kind === 'login-required' ? (
            <p role="status">탈퇴 확인 링크를 계속하려면 링크를 요청한 계정으로 로그인해 주세요.</p>
          ) : (
            <p className="auth-form-error" role="alert">
              보안을 위해 탈퇴 확인 링크는 새로고침 후 복원하지 않습니다. 받은 메일의 링크를 다시
              열어 주세요.
            </p>
          )
        ) : null}
        {accountDeletionRequested ? (
          <Button
            type="button"
            onClick={() => {
              clearAccountDeletionChallenge();
              void navigate('/settings', { replace: true });
            }}
          >
            탈퇴 취소
          </Button>
        ) : null}
        {completionNeedsReopen ? (
          <p className="auth-form-error" role="alert">
            보안을 위해 {completionNeedsReopen === 'registration' ? '계정 설정' : '비밀번호 재설정'}{' '}
            링크는 새로고침 후 복원하지 않습니다. 받은 메일의 링크를 다시 열어 주세요.
            <Button onClick={clearMarker}>안내 닫기</Button>
          </p>
        ) : null}
        {!managedLocalSsoMode && googleClientId && !nativeBridge.native ? (
          <>
            <p className="subtle">
              Google의 확인된 이메일과 이름을 사용합니다. 같은 이메일의 기존 계정에 연결될 수
              있습니다.{' '}
              <Link className="text-link" to="/privacy">
                개인정보 처리 안내
              </Link>
            </p>
            <div inert={submitting || resending}>
              <GoogleSignInButton clientId={googleClientId} onCredential={submitGoogleCredential} />
            </div>
          </>
        ) : managedLocalSsoMode ? null : (
          <p className="auth-card__google-note" role="status">
            {nativeBridge.native
              ? '모바일 앱에서는 이메일 가입과 로그인만 지원합니다.'
              : '현재 배포에서는 Google 로그인이 설정되지 않았습니다. 아래 이메일 로그인을 이용해 주세요.'}
          </p>
        )}
        {!managedLocalSsoMode && googleClientId && !nativeBridge.native ? (
          <div className="auth-card__divider" aria-hidden>
            <span>또는</span>
          </div>
        ) : null}
        {mode === 'register' ? (
          <p className="subtle" role="note">
            이 단계에서는 비밀번호를 받지 않습니다. 이름과 이메일은 본인 확인과 그룹 내 표시에
            사용합니다. 메일에서 비밀번호를 설정하면 개인 계정이 생기며 그룹은 이후에 만들거나
            가입합니다.{' '}
            <Link className="text-link" to="/privacy">
              개인정보 처리 안내
            </Link>
          </p>
        ) : null}
        <form
          className="stack"
          aria-describedby={submitError ? 'auth-form-error' : undefined}
          noValidate
          onSubmit={(event) => void submit(event)}
        >
          {mode === 'register' ? (
            <Field
              ref={displayNameRef}
              id="auth-display-name"
              disabled={submitting || resending}
              label="이름"
              aria-label="이름"
              value={displayName}
              onChange={(event) => {
                setDisplayName(event.target.value);
                setFieldErrors((current) => withoutFieldError(current, 'displayName'));
                setSubmitError(undefined);
              }}
              autoComplete="name"
              {...(fieldErrors.displayName ? { error: fieldErrors.displayName } : {})}
              aria-describedby={descriptionIds(
                'auth-display-name',
                Boolean(fieldErrors.displayName),
                Boolean(submitError),
              )}
            />
          ) : null}
          <Field
            ref={emailRef}
            id="auth-email"
            disabled={submitting || resending}
            label="이메일"
            aria-label="이메일"
            type="email"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              setFieldErrors((current) => withoutFieldError(current, 'email'));
              setSubmitError(undefined);
            }}
            autoComplete="email"
            {...(fieldErrors.email ? { error: fieldErrors.email } : {})}
            aria-describedby={descriptionIds(
              'auth-email',
              Boolean(fieldErrors.email),
              Boolean(submitError),
            )}
          />
          {mode === 'login' ? (
            <Field
              ref={passwordRef}
              id="auth-password"
              disabled={submitting || resending}
              label="비밀번호"
              aria-label="비밀번호"
              type="password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                setFieldErrors((current) => withoutFieldError(current, 'password'));
                setSubmitError(undefined);
              }}
              autoComplete="current-password"
              hint="8자 이상 입력하세요."
              {...(fieldErrors.password ? { error: fieldErrors.password } : {})}
              aria-describedby={descriptionIds('auth-password', true, Boolean(submitError))}
            />
          ) : null}
          {waitText}
          {submitError ? (
            <p
              ref={loginAlert}
              tabIndex={-1}
              id="auth-form-error"
              className="auth-form-error"
              role="alert"
            >
              {submitError}
            </p>
          ) : null}
          <Button
            variant="primary"
            type="submit"
            disabled={submitting || resending || (mode === 'register' && cooldown.seconds > 0)}
          >
            <LogIn size={18} aria-hidden />
            {submitting ? '처리 중…' : mode === 'login' ? '로그인' : '계정 만들기'}
          </Button>
          {mode === 'login' ? (
            managedLocalSsoMode ? null : (
              <>
                <Button
                  ref={resetButton}
                  type="button"
                  disabled={submitting || resending}
                  onClick={() => {
                    clearMarker();
                    setPassword('');
                    setPasswordConfirmation('');
                    setResetRequestOpen(true);
                    setResetRequestSent(false);
                    setFieldErrors({});
                    setSubmitError(undefined);
                  }}
                >
                  <KeyRound size={18} aria-hidden />
                  비밀번호를 잊으셨나요?
                </Button>
                <Button
                  type="button"
                  disabled={submitting || resending || cooldown.seconds > 0}
                  onClick={() => void resend()}
                >
                  <RotateCw size={18} aria-hidden />
                  {resending ? '전송 중…' : '인증 메일 다시 보내기'}
                </Button>
              </>
            )
          ) : null}
        </form>
        {managedLocalSsoMode ? null : (
          <button
            ref={registerButton}
            disabled={submitting || resending}
            className="auth-card__mode"
            type="button"
            onClick={() => {
              clearMarker();
              if (mode === 'register') returnFocus.current = 'register';
              setMode((current) => (current === 'login' ? 'register' : 'login'));
              setPassword('');
              setFieldErrors({});
              setSubmitError(undefined);
            }}
          >
            {mode === 'login' ? '처음인가요? 계정 만들기' : '이미 계정이 있나요? 로그인'}
          </button>
        )}
      </Card>
    </div>
  );
}
