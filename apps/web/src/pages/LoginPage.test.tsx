import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as FeelMyRythmUi from '@feelmyrythm/ui';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nativeState = vi.hoisted(() => ({ native: false }));
interface MockAuthUser {
  id: string;
  email: string;
  displayName: string;
  hasPassword: boolean;
}

const auth = vi.hoisted(() => ({
  user: null as MockAuthUser | null,
  login: vi.fn(),
  register: vi.fn(),
  verifyEmail: vi.fn(),
  previewEmailLink: vi.fn(),
  resendVerification: vi.fn(),
  requestPasswordReset: vi.fn(),
  resetPassword: vi.fn(),
  loginWithGoogle: vi.fn(),
  logout: vi.fn(),
}));
const notify = vi.hoisted(() => vi.fn());

vi.mock('@feelmyrythm/mobile', () => ({ nativeBridge: nativeState }));

vi.mock('../lib/auth', () => ({
  useAuth: () => auth,
}));

vi.mock('../components/GoogleSignInButton', () => ({
  GoogleSignInButton: ({
    clientId,
    onCredential,
  }: {
    clientId: string;
    onCredential: (token: string) => Promise<void>;
  }) => (
    <button type="button" onClick={() => void onCredential('credential').catch(() => undefined)}>
      Google 로그인 ({clientId})
    </button>
  ),
}));

vi.mock('@feelmyrythm/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof FeelMyRythmUi>();
  return {
    ...actual,
    useToast: () => ({ notify }),
  };
});

import { ApiError } from '../lib/api';
import { RegistrationStorageError } from '../lib/emailActions';
import {
  registrationInvitation,
  rememberInvitation,
  forgetInvitation,
} from '../lib/registrationReturn';
import {
  captureAccountDeletionChallenge,
  clearAccountDeletionChallenge,
} from '../lib/accountDeletionChallenge';
import {
  LoginPage,
  loginReturnTarget,
  validateAuthFields,
  validatePasswordCompletion,
} from './LoginPage';

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location-hash">{location.hash || 'empty'}</output>;
}

function accountDeleteProof(user: Pick<MockAuthUser, 'id' | 'email'>): string {
  const encode = (value: object) =>
    window.btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    typ: 'account_delete',
    sub: user.id,
    email: user.email,
    google_sub: 'google-delete-user',
    gen: 2,
  })}.${'A'.repeat(43)}`;
}

describe('LoginPage accessibility and secure email flows', () => {
  beforeEach(() => {
    nativeState.native = false;
    auth.user = null;
    clearAccountDeletionChallenge();
    auth.login.mockReset().mockResolvedValue(undefined);
    auth.register.mockReset().mockResolvedValue({
      email: 'new-player@example.test',
      expiresIn: 1800,
      message: 'Check your email.',
    });
    auth.previewEmailLink.mockReset().mockResolvedValue({
      userId: 'new-account',
      maskedEmail: 'n***@example.test',
      displayName: 'Owner',
    });
    auth.verifyEmail.mockReset().mockResolvedValue(undefined);
    auth.resendVerification.mockReset().mockResolvedValue(undefined);
    auth.requestPasswordReset.mockReset().mockResolvedValue(undefined);
    auth.resetPassword.mockReset().mockResolvedValue(undefined);
    auth.loginWithGoogle.mockReset().mockResolvedValue(undefined);
    auth.logout.mockReset();
    notify.mockReset();
    window.sessionStorage.clear();
    document.title = 'FeelMyRythm';
  });

  afterEach(() => {
    cleanup();
    forgetInvitation();
    clearAccountDeletionChallenge();
    vi.unstubAllEnvs();
    window.sessionStorage.clear();
  });

  it.each(['email', 'google'])(
    'keeps one %s sign-in active and abandons it on navigation',
    async (provider) => {
      vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'browser-client-id');
      const method = provider === 'google' ? auth.loginWithGoogle : auth.login;
      const other = provider === 'google' ? auth.login : auth.loginWithGoogle;
      let complete!: () => void;
      method.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
      );
      render(
        <MemoryRouter initialEntries={['/login']}>
          <Link to="/practice">개인 연습으로</Link>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/practice" element={<p>이전 화면 유지</p>} />
            <Route path="*" element={<p>잘못된 로그인 이동</p>} />
          </Routes>
        </MemoryRouter>,
      );
      fireEvent.change(screen.getByLabelText(/이메일/), {
        target: { value: 'player@example.test' },
      });
      fireEvent.change(screen.getByLabelText(/^비밀번호$/), { target: { value: 'password-123' } });
      const email = screen.getByRole('button', { name: '로그인' });
      const google = screen.getByRole('button', { name: /Google 로그인/ });
      fireEvent.click(provider === 'google' ? google : email);
      expect(method).toHaveBeenCalledOnce();
      fireEvent.click(provider === 'google' ? email : google);
      expect(other).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('link', { name: '개인 연습으로' }));
      await screen.findByText('이전 화면 유지');
      expect(method.mock.calls[0]!.at(-1)).toMatchObject({ aborted: true });
      await act(async () => complete());
      expect(screen.getByText('이전 화면 유지')).toBeVisible();
      expect(notify).not.toHaveBeenCalled();
    },
  );

  it('validates each login field and links its inline error to the input', () => {
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    expect(document.title).toBe('로그인 · FeelMyRythm');
    expect(screen.getByRole('status')).toHaveTextContent('Google 로그인이 설정되지 않았습니다');
    fireEvent.click(screen.getByRole('button', { name: '로그인' }));

    const email = screen.getByLabelText(/이메일/);
    const password = screen.getByLabelText(/^비밀번호$/);
    expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(email).toHaveAttribute('aria-describedby', 'auth-email-description');
    expect(document.getElementById('auth-email-description')).toHaveTextContent(
      '이메일을 입력하세요.',
    );
    expect(password).toHaveAttribute('aria-invalid', 'true');
    expect(password).toHaveAttribute('aria-describedby', 'auth-password-description');
    expect(document.getElementById('auth-password-description')).toHaveTextContent(
      '비밀번호를 입력하세요.',
    );
    expect(email).toHaveFocus();
    expect(auth.login).not.toHaveBeenCalled();
  });

  it('offers only central login in managed-local SSO builds', () => {
    vi.stubEnv('VITE_FMR_MANAGED_LOCAL_SSO', 'true');
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'configured-but-disabled-client');
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    expect(screen.getByText(/중앙 관리자가 만든 통합 로그인 계정/)).toBeVisible();
    expect(screen.getByRole('button', { name: '중앙 세션 다시 확인' })).toBeEnabled();
    expect(screen.queryByLabelText(/이메일/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/비밀번호/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '로그인' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '계정 만들기' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '비밀번호를 잊으셨나요?' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '인증 메일 다시 보내기' })).not.toBeInTheDocument();
    expect(document.querySelector('.google-sign-in')).not.toBeInTheDocument();
    expect(auth.login).not.toHaveBeenCalled();
  });

  it('does not request or validate a password during initial registration', async () => {
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: '처음인가요? 계정 만들기' }));

    expect(document.title).toBe('계정 만들기 · FeelMyRythm');
    expect(screen.queryByLabelText(/^비밀번호$/)).not.toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('이 단계에서는 비밀번호를 받지 않습니다');
    fireEvent.change(screen.getByLabelText(/이름/), { target: { value: 'New Player' } });
    fireEvent.change(screen.getByLabelText(/이메일/), {
      target: { value: 'new-player@example.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: '계정 만들기' }));

    expect(
      await screen.findByRole('heading', { name: '메일을 확인해 주세요' }),
    ).toBeInTheDocument();
    expect(auth.register).toHaveBeenCalledWith('New Player', 'new-player@example.test');
    expect(document.title).toBe('이메일 확인 · FeelMyRythm');
    expect(screen.getByText(/새 비밀번호를 설정하면/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '인증 메일 다시 보내기' }));
    await waitFor(() => {
      expect(auth.resendVerification).toHaveBeenCalledWith('new-player@example.test');
    });
  });

  it('moves from reset and registration fields to the email step and restores each entry button', async () => {
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    const button = (name: string) => screen.getByRole('button', { name });
    const reset = '비밀번호를 잊으셨나요?';
    const register = '처음인가요? 계정 만들기';
    button(reset).focus();
    fireEvent.click(button(reset));
    expect(screen.getByLabelText('재설정 이메일')).toHaveFocus();
    expect(document.title).toBe('비밀번호 재설정 요청 · FeelMyRythm');
    fireEvent.click(button('로그인으로 돌아가기'));
    expect(button(reset)).toHaveFocus();
    fireEvent.click(button(register));
    expect(screen.getByLabelText('이름')).toHaveFocus();
    fireEvent.click(button('이미 계정이 있나요? 로그인'));
    expect(button(register)).toHaveFocus();
    fireEvent.click(button(register));
    fireEvent.change(screen.getByLabelText('이름'), { target: { value: 'Player' } });
    fireEvent.change(screen.getByLabelText('이메일'), {
      target: { value: 'new-player@example.test' },
    });
    fireEvent.click(button('계정 만들기'));
    expect(await screen.findByRole('heading', { name: '메일을 확인해 주세요' })).toHaveFocus();
    fireEvent.click(button('로그인으로 돌아가기'));
    expect(button(register)).toHaveFocus();
    expect(document.title).toBe('로그인 · FeelMyRythm');
  });

  it.each([
    [new ApiError(401, {}), '이메일 또는 비밀번호를 확인해 주세요.'],
    [new ApiError(429, {}), '지금 요청이 많습니다.'],
    [new ApiError(503, {}), '지금 요청이 많습니다.'],
    [new TypeError('Connection failed'), '연결을 확인한 뒤 다시 시도해 주세요.'],
  ] as const)('keeps a failed sign-in actionable (%s)', async (reason, message) => {
    auth.login.mockRejectedValueOnce(reason);
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText('이메일'), { target: { value: 'player@example.test' } });
    fireEvent.change(screen.getByLabelText('비밀번호'), { target: { value: 'password-123' } });
    const button = screen.getByRole('button', { name: '로그인' });
    fireEvent.click(button);
    const error = await screen.findByRole('alert');
    expect(error).toHaveTextContent(message);
    await waitFor(() => expect(error).toHaveFocus());
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(auth.login).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('locks reset input for the address actually submitted, then releases it', async () => {
    let accept!: (seconds: number) => void;
    auth.requestPasswordReset.mockReturnValueOnce(
      new Promise<number>((resolve) => {
        accept = resolve;
      }),
    );
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: '비밀번호를 잊으셨나요?' }));
    const email = screen.getByLabelText('재설정 이메일');
    fireEvent.change(email, { target: { value: 'pending@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: '재설정 메일 보내기' }));
    expect(email).toBeDisabled();
    expect(screen.getByRole('button', { name: '로그인으로 돌아가기' })).toBeDisabled();
    expect(auth.requestPasswordReset).toHaveBeenCalledExactlyOnceWith('pending@example.test');
    await act(async () => {
      accept(60);
    });
    expect(email).toBeEnabled();
    expect(screen.getByRole('timer')).toHaveTextContent('60초');
    fireEvent.change(email, { target: { value: 'different@example.test' } });
    expect(screen.queryByRole('timer')).toBeNull();
    expect(screen.queryByText(/메일함과 스팸함/)).toBeNull();
  });

  it('retains both submitted values and rejects repeated completion while the server is pending', async () => {
    let accept!: () => void;
    auth.resetPassword.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        accept = resolve;
      }),
    );
    render(
      <MemoryRouter initialEntries={['/login#passwordResetToken=reset-token']}>
        <LoginPage />
      </MemoryRouter>,
    );
    const password = await screen.findByLabelText('새 비밀번호');
    const confirmation = screen.getByLabelText('새 비밀번호 확인');
    for (const field of [password, confirmation])
      fireEvent.change(field, { target: { value: 'pending-password' } });
    const submit = screen.getByRole('button', { name: '새 비밀번호 저장' });
    fireEvent.click(submit);
    expect(password).toBeDisabled();
    expect(confirmation).toBeDisabled();
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(auth.resetPassword).toHaveBeenCalledExactlyOnceWith(
      'reset-token',
      'pending-password',
      'pending-password',
    );
    await act(async () => {
      accept();
    });
    expect(screen.getByLabelText('비밀번호')).toHaveValue('');
    expect(screen.queryByLabelText('새 비밀번호')).toBeNull();
  });

  it('validates registration identity fields without accepting a preclaim password', () => {
    expect(
      validateAuthFields('register', {
        displayName: ' ',
        email: 'not-an-email',
        password: 'short',
      }),
    ).toEqual({
      displayName: '이름을 입력하세요.',
      email: '올바른 이메일 주소를 입력하세요.',
    });
    expect(
      validatePasswordCompletion({ password: 'password-123', passwordConfirmation: 'different' }),
    ).toEqual({ passwordConfirmation: '비밀번호가 일치하지 않습니다.' });
  });

  it('links a server submit error to both login credential fields', async () => {
    auth.login.mockRejectedValue(new Error('이메일 또는 비밀번호를 확인하세요.'));
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByLabelText(/이메일/), {
      target: { value: 'player@example.test' },
    });
    fireEvent.change(screen.getByLabelText(/^비밀번호$/), {
      target: { value: 'password-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '로그인' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '이메일 또는 비밀번호를 확인하세요.',
    );
    expect(notify).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByLabelText(/이메일/)).toHaveAttribute(
        'aria-describedby',
        'auth-form-error',
      );
      expect(screen.getByLabelText(/^비밀번호$/)).toHaveAttribute(
        'aria-describedby',
        'auth-password-description auth-form-error',
      );
    });
  });

  it('returns to a same-app invitation route after login and rejects external targets', async () => {
    render(
      <MemoryRouter
        initialEntries={[
          { pathname: '/login', state: { returnTo: '/session/invited-room?from=invite' } },
        ]}
      >
        <Routes>
          <Route path="login" element={<LoginPage />} />
          <Route path="session/:roomId" element={<div>초대 세션으로 복귀</div>} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText(/이메일/), {
      target: { value: 'player@example.test' },
    });
    fireEvent.change(screen.getByLabelText(/^비밀번호$/), {
      target: { value: 'password-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '로그인' }));

    expect(await screen.findByText('초대 세션으로 복귀')).toBeInTheDocument();
    expect(loginReturnTarget({ returnTo: '//evil.example' })).toBe('/dashboard');
    expect(loginReturnTarget({ returnTo: 'https://evil.example' })).toBe('/dashboard');
  });

  it('guides a logged-out deletion-link arrival without rendering or persisting its proof', () => {
    const owner = { id: 'delete-owner', email: 'owner@example.test' };
    const proof = accountDeleteProof(owner);
    expect(captureAccountDeletionChallenge(proof)).toBe(true);

    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/login',
            state: { returnTo: '/settings', accountDeletionChallenge: true },
          },
        ]}
      >
        <LoginPage />
      </MemoryRouter>,
    );

    expect(
      screen.getByText('탈퇴 확인 링크를 계속하려면 링크를 요청한 계정으로 로그인해 주세요.'),
    ).toHaveTextContent('탈퇴 확인 링크를 계속하려면 링크를 요청한 계정으로 로그인해 주세요');
    expect(document.body).not.toHaveTextContent(proof);
    expect(window.sessionStorage.getItem('fmr.account-delete-link-consumed.v1')).toBeNull();
  });

  it('requires switching accounts when a deletion link belongs to another user', () => {
    const proof = accountDeleteProof({ id: 'delete-owner', email: 'owner@example.test' });
    expect(captureAccountDeletionChallenge(proof)).toBe(true);
    auth.user = {
      id: 'other-user',
      email: 'other@example.test',
      displayName: 'Other Player',
      hasPassword: false,
    };

    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/login',
            state: { returnTo: '/settings', accountDeletionChallenge: true },
          },
        ]}
      >
        <LoginPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      '현재 로그인한 계정은 탈퇴 확인 링크를 요청한 계정과 다릅니다',
    );
    expect(screen.queryByRole('button', { name: '탈퇴 절차 계속' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '다른 계정으로 로그인' }));
    expect(auth.logout).toHaveBeenCalledOnce();
    expect(document.body).not.toHaveTextContent(proof);
  });

  it('resumes deletion only for the matching authenticated account', async () => {
    const owner = { id: 'delete-owner', email: 'owner@example.test' };
    expect(captureAccountDeletionChallenge(accountDeleteProof(owner))).toBe(true);
    auth.user = {
      ...owner,
      displayName: 'Delete Owner',
      hasPassword: false,
    };

    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/login',
            state: { returnTo: '/settings', accountDeletionChallenge: true },
          },
        ]}
      >
        <Routes>
          <Route path="login" element={<LoginPage />} />
          <Route path="settings" element={<div>계정 삭제 확인 화면</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByRole('status')).toHaveTextContent('올바른 계정을 확인했습니다');
    fireEvent.click(screen.getByRole('button', { name: '탈퇴 절차 계속' }));
    expect(await screen.findByText('계정 삭제 확인 화면')).toBeInTheDocument();
  });

  it('offers resend when login is blocked for an unverified email', async () => {
    auth.login.mockRejectedValue(
      new ApiError(403, {
        detail: {
          code: 'EMAIL_VERIFICATION_REQUIRED',
          message: 'Verify your email before signing in.',
        },
      }),
    );
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText(/이메일/), {
      target: { value: 'pending@example.test' },
    });
    fireEvent.change(screen.getByLabelText(/^비밀번호$/), {
      target: { value: 'password-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '로그인' }));

    expect(
      await screen.findByRole('heading', { name: '메일을 확인해 주세요' }),
    ).toBeInTheDocument();
    expect(screen.getByText('pending@example.test')).toBeInTheDocument();
  });

  it('removes a verification token fragment before the owner sets a new password', async () => {
    render(
      <MemoryRouter initialEntries={['/login#verificationToken=signed-token']}>
        <LocationProbe />
        <Routes>
          <Route path="login" element={<LoginPage />} />
          <Route path="dashboard" element={<div>인증 후 대시보드</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: '계정 비밀번호 설정' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location-hash')).toHaveTextContent('empty'));
    expect(auth.verifyEmail).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('새 비밀번호'), {
      target: { value: 'owner-password-123' },
    });
    fireEvent.change(screen.getByLabelText('새 비밀번호 확인'), {
      target: { value: 'owner-password-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 설정하고 계정 만들기' }));

    expect(await screen.findByText('인증 후 대시보드')).toBeInTheDocument();
    expect(auth.verifyEmail).toHaveBeenCalledWith(
      'signed-token',
      'owner-password-123',
      'owner-password-123',
      'Owner',
      expect.any(AbortSignal),
    );
    expect(window.sessionStorage.getItem('fmr.auth.email-completion.v1')).toBeNull();
  });

  it('returns to the invited room by normal login after successful registration and a device write failure', async () => {
    const room = '/session/12345678-1111-4111-8111-111111111111';
    const invitation = registrationInvitation(room)!;
    rememberInvitation(invitation, 600);
    auth.previewEmailLink.mockResolvedValueOnce({
      userId: 'new-account',
      maskedEmail: 'n***@example.test',
      displayName: 'Owner',
      returnId: invitation.returnId,
    });
    auth.verifyEmail.mockRejectedValueOnce(
      new RegistrationStorageError(
        '가입은 완료됐지만 이 기기에 로그인을 저장하지 못했습니다. 새 비밀번호로 로그인해 주세요.',
      ),
    );
    render(
      <MemoryRouter initialEntries={['/login#verificationToken=single-use']}>
        <LocationProbe />
        <Routes>
          <Route path="login" element={<LoginPage />} />
          <Route path="dashboard" element={<div>프로젝트</div>} />
          <Route path="session/:roomId" element={<div>초대받은 방</div>} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: '계정 비밀번호 설정' });
    for (const label of ['새 비밀번호', '새 비밀번호 확인'])
      fireEvent.change(screen.getByLabelText(label), { target: { value: 'owner-password-123' } });
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 설정하고 계정 만들기' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('가입은 완료됐지만');
    expect(screen.getByTestId('location-hash')).toHaveTextContent('empty');
    expect(window.sessionStorage.getItem('fmr.auth.email-completion.v1')).toBeNull();
    expect(screen.queryByLabelText('새 비밀번호')).toBeNull();
    expect(screen.getByLabelText(/^비밀번호$/)).toHaveValue('');
    expect(auth.login).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/이메일/), {
      target: { value: 'new-player@example.test' },
    });
    fireEvent.change(screen.getByLabelText(/^비밀번호$/), {
      target: { value: 'owner-password-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '로그인' }));
    expect(await screen.findByText('초대받은 방')).toBeVisible();
    expect(auth.login).toHaveBeenCalledExactlyOnceWith(
      'new-player@example.test',
      'owner-password-123',
      expect.any(AbortSignal),
    );
    expect(auth.verifyEmail).toHaveBeenCalledOnce();
    expect(auth.register).not.toHaveBeenCalled();
    expect(auth.resendVerification).not.toHaveBeenCalled();
  });

  it('shows a recovery action for the completed account without automatically logging out the current one', async () => {
    auth.user = {
      id: 'previous',
      email: 'older@example.test',
      displayName: '기존 단원',
      hasPassword: true,
    };
    auth.verifyEmail.mockRejectedValueOnce(
      new RegistrationStorageError(
        '가입은 완료됐지만 이 기기에 로그인을 저장하지 못했습니다. 새 비밀번호로 로그인해 주세요.',
      ),
    );
    render(
      <MemoryRouter initialEntries={['/login#verificationToken=single-use']}>
        <LoginPage />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: '새 계정 가입과 전환 계속' }));
    for (const label of ['새 비밀번호', '새 비밀번호 확인'])
      fireEvent.change(screen.getByLabelText(label), { target: { value: 'owner-password-123' } });
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 설정하고 계정 만들기' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('가입은 완료됐지만');
    expect(screen.getByText(/older@example.test/)).toBeVisible();
    expect(auth.logout).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '로그아웃 후 새 계정으로 로그인' }));
    expect(auth.logout).toHaveBeenCalledOnce();
    expect(auth.verifyEmail).toHaveBeenCalledOnce();
  });

  it('keeps a completion token in memory when validation or the server rejects it', async () => {
    auth.verifyEmail.mockRejectedValueOnce(new ApiError(503, {}));
    render(
      <MemoryRouter initialEntries={['/login#verificationToken=signed-token']}>
        <LoginPage />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: '계정 비밀번호 설정' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('새 비밀번호'), {
      target: { value: 'owner-password-123' },
    });
    fireEvent.change(screen.getByLabelText('새 비밀번호 확인'), {
      target: { value: 'mismatch-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 설정하고 계정 만들기' }));
    expect(screen.getByText('비밀번호가 일치하지 않습니다.')).toBeInTheDocument();
    expect(auth.verifyEmail).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('새 비밀번호 확인'), {
      target: { value: 'owner-password-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 설정하고 계정 만들기' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('잠시 후 다시 시도해 주세요.');

    fireEvent.click(screen.getByRole('button', { name: '비밀번호 설정하고 계정 만들기' }));
    await waitFor(() => expect(auth.verifyEmail).toHaveBeenCalledTimes(2));
    expect(auth.verifyEmail).toHaveBeenLastCalledWith(
      'signed-token',
      'owner-password-123',
      'owner-password-123',
      'Owner',
      expect.any(AbortSignal),
    );
  });

  it('uses a generic reset request and completes a one-time reset link', async () => {
    const firstRender = render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: '비밀번호를 잊으셨나요?' }));
    fireEvent.change(screen.getByLabelText('재설정 이메일'), {
      target: { value: 'player@example.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: '재설정 메일 보내기' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      '비밀번호를 설정한 계정이라면 메일함과 스팸함을 확인해 주세요',
    );
    expect(auth.requestPasswordReset).toHaveBeenCalledWith('player@example.test');
    firstRender.unmount();

    render(
      <MemoryRouter initialEntries={['/login#passwordResetToken=reset-token']}>
        <LocationProbe />
        <LoginPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: '새 비밀번호 설정' })).toBeInTheDocument();
    expect(document.title).toBe('새 비밀번호 설정 · FeelMyRythm');
    await waitFor(() => expect(screen.getByTestId('location-hash')).toHaveTextContent('empty'));
    fireEvent.change(screen.getByLabelText('새 비밀번호'), {
      target: { value: 'replacement-password' },
    });
    fireEvent.change(screen.getByLabelText('새 비밀번호 확인'), {
      target: { value: 'replacement-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: '새 비밀번호 저장' }));

    await waitFor(() => {
      expect(auth.resetPassword).toHaveBeenCalledWith(
        'reset-token',
        'replacement-password',
        'replacement-password',
      );
    });
    expect(auth.logout).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: '로그인' })).toBeInTheDocument();
  });

  it('does not restore a secret token after reload and tells the user to reopen the email', () => {
    window.sessionStorage.setItem('fmr.auth.email-completion.v1', 'password-reset');
    render(
      <MemoryRouter
        initialEntries={[{ pathname: '/login', state: { emailCompletion: 'password-reset' } }]}
      >
        <LoginPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      '보안을 위해 비밀번호 재설정 링크는 새로고침 후 복원하지 않습니다',
    );
    expect(window.sessionStorage.getItem('fmr.auth.email-completion.v1')).toBe('password-reset');
  });

  it('hides Google GIS in every native build while keeping it in the browser', () => {
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'browser-client-id');
    nativeState.native = true;
    const nativeRender = render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('button', { name: /Google 로그인/ })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      '모바일 앱에서는 이메일 가입과 로그인만 지원합니다',
    );
    nativeRender.unmount();

    nativeState.native = false;
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('button', { name: /Google 로그인/ })).toBeInTheDocument();
  });

  it('validates password length in Unicode code points as the server does', () => {
    const eight = '🎹'.repeat(8);
    expect(
      validateAuthFields('login', {
        displayName: '',
        email: 'reader@example.com',
        password: '🎹'.repeat(4),
      }).password,
    ).toBeDefined();
    expect(validatePasswordCompletion({ password: eight, passwordConfirmation: eight })).toEqual(
      {},
    );
    const max = '🎹'.repeat(128);
    expect(validatePasswordCompletion({ password: max, passwordConfirmation: max })).toEqual({});
    expect(
      validatePasswordCompletion({ password: max + 'a', passwordConfirmation: max + 'a' }).password,
    ).toBeDefined();
  });

  it.each(['verificationToken', 'passwordResetToken'])(
    'clears an old %s without requesting local credentials before central login',
    async (field) => {
      vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
      render(
        <MemoryRouter initialEntries={['/login#' + field + '=old-link']}>
          <LocationProbe />
          <LoginPage />
        </MemoryRouter>,
      );
      await screen.findByText('중앙 계정으로 관리하는 서비스입니다');
      expect(screen.getByTestId('location-hash')).toHaveTextContent('empty');
      expect(auth.previewEmailLink).not.toHaveBeenCalled();
      expect(screen.queryByLabelText('새 비밀번호')).not.toBeInTheDocument();
      expect(auth.logout).not.toHaveBeenCalled();
    },
  );

  it.each(
    ['verificationToken', 'passwordResetToken'].flatMap((field) =>
      [8, 128].map((length) => ({ field, length })),
    ),
  )(
    'checks the Unicode boundaries before submitting $field with $length characters',
    async ({ field, length }) => {
      const registration = field === 'verificationToken';
      render(
        <MemoryRouter initialEntries={['/login#' + field + '=link']}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/dashboard" element={<div>등록됨</div>} />
          </Routes>
        </MemoryRouter>,
      );
      const form = await screen.findByLabelText('새 비밀번호', { exact: true });
      const confirmation = screen.getByLabelText('새 비밀번호 확인', { exact: true });
      const submit = screen.getByRole('button', {
        name: registration ? '비밀번호 설정하고 계정 만들기' : '새 비밀번호 저장',
      });
      const finish = registration ? auth.verifyEmail : auth.resetPassword;
      const value = '한🎻'.repeat(length / 2);
      for (const [secret, repeated] of [
        ['한🎻한🎻한🎻한', '한🎻한🎻한🎻한'],
        ['한🎻'.repeat(64) + '한', '한🎻'.repeat(64) + '한'],
        [value, '다' + value.slice(1)],
      ]) {
        fireEvent.change(form, { target: { value: secret } });
        fireEvent.change(confirmation, { target: { value: repeated } });
        fireEvent.click(submit);
        expect(finish).not.toHaveBeenCalled();
        expect(secret === repeated ? form : confirmation).toHaveFocus();
      }
      fireEvent.change(confirmation, { target: { value } });
      if (registration)
        fireEvent.change(screen.getByLabelText('표시 이름'), {
          target: { value: '확정한 이름 🎻' },
        });
      await act(async () => {
        fireEvent.click(submit);
      });
      expect(finish).toHaveBeenCalledOnce();
      expect(finish.mock.calls[0]).toEqual(
        registration
          ? ['link', value, value, '확정한 이름 🎻', expect.any(AbortSignal)]
          : ['link', value, value],
      );
    },
  );

  it.each(['accepted', 'expired'])(
    'keeps a newer mail link when the previous reset has a late %s reply',
    async (result) => {
      let resolve!: () => void;
      let reject!: (reason: Error) => void;
      auth.resetPassword.mockImplementationOnce(
        () =>
          new Promise<void>((accept, fail) => {
            resolve = accept;
            reject = fail;
          }),
      );
      render(
        <MemoryRouter initialEntries={['/login#passwordResetToken=first']}>
          <Link to="/login#verificationToken=second">다른 메일 열기</Link>
          <LoginPage />
        </MemoryRouter>,
      );
      await screen.findByLabelText('새 비밀번호', { exact: true });
      for (const label of ['새 비밀번호', '새 비밀번호 확인'])
        fireEvent.change(screen.getByLabelText(label), { target: { value: 'test-fixture' } });
      fireEvent.click(screen.getByRole('button', { name: '새 비밀번호 저장' }));
      expect(auth.resetPassword).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByText('다른 메일 열기'));
      await screen.findByRole('heading', { name: '계정 비밀번호 설정' });
      await act(async () => {
        if (result === 'expired') reject(new ApiError(400, {}));
        else resolve();
      });
      expect(screen.getByRole('heading', { name: '계정 비밀번호 설정' })).toBeVisible();
      expect(screen.getByLabelText('새 비밀번호', { exact: true })).toHaveValue('');
      expect(screen.getByRole('button', { name: '비밀번호 설정하고 계정 만들기' })).toBeEnabled();
      expect(auth.verifyEmail).not.toHaveBeenCalled();
    },
  );

  it.each(['verificationToken', 'passwordResetToken'])(
    'strips old %s without local requests even for a signed-in central user',
    async (kind) => {
      vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
      auth.user = {
        id: 'central',
        email: 'central@example.test',
        displayName: 'Current',
        hasPassword: false,
      };
      render(
        <MemoryRouter initialEntries={[`/login#${kind}=mail-secret`]}>
          <LocationProbe />
          <LoginPage />
        </MemoryRouter>,
      );
      expect(await screen.findByText('중앙 계정으로 관리하는 서비스입니다')).toBeInTheDocument();
      expect(screen.getByTestId('location-hash')).toHaveTextContent('empty');
      expect(auth.previewEmailLink).not.toHaveBeenCalled();
      expect(screen.queryByLabelText('새 비밀번호')).not.toBeInTheDocument();
      expect(auth.logout).not.toHaveBeenCalled();
    },
  );

  it('allows cancelling a registration before replacing a current account', async () => {
    auth.user = {
      id: 'other',
      email: 'other@example.test',
      displayName: 'Current',
      hasPassword: true,
    };
    render(
      <MemoryRouter initialEntries={['/login#verificationToken=other']}>
        <LoginPage />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: '취소하고 현재 계정 유지' }));
    expect(screen.getByText(/other@example.test/)).toBeInTheDocument();
    expect(auth.verifyEmail).not.toHaveBeenCalled();
    expect(auth.logout).not.toHaveBeenCalled();
  });

  it.each(['other', 'new-account'])(
    'only logs out the reset account when the active session is %s',
    async (id) => {
      auth.user = { id, email: 'reader@example.test', displayName: 'Current', hasPassword: true };
      render(
        <MemoryRouter initialEntries={['/login#passwordResetToken=temporary']}>
          <LoginPage />
        </MemoryRouter>,
      );
      expect(await screen.findByText(/n\*\*\*@example.test/)).toBeInTheDocument();
      expect(screen.queryByLabelText('새 비밀번호')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '비밀번호 재설정 계속' }));
      for (const label of ['새 비밀번호', '새 비밀번호 확인'])
        fireEvent.change(screen.getByLabelText(label), { target: { value: 'replaced-password' } });
      fireEvent.click(screen.getByRole('button', { name: '새 비밀번호 저장' }));
      await waitFor(() =>
        expect(notify).toHaveBeenCalledWith(
          expect.objectContaining({ title: '새 비밀번호를 저장했습니다.' }),
        ),
      );
      expect(auth.logout).toHaveBeenCalledTimes(id === 'new-account' ? 1 : 0);
    },
  );

  it('offers a fresh request instead of resubmitting an expired proof', async () => {
    auth.previewEmailLink.mockRejectedValueOnce(new ApiError(400, {}));
    render(
      <MemoryRouter initialEntries={['/login#passwordResetToken=expired']}>
        <LoginPage />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: '비밀번호 재설정 다시 요청하기' }));
    expect(screen.getByLabelText('재설정 이메일')).toHaveFocus();
    expect(screen.queryByLabelText('새 비밀번호')).not.toBeInTheDocument();
    expect(auth.resetPassword).not.toHaveBeenCalled();
  });

  it('does not combine an old password with another reset address or apply one cooldown to both', async () => {
    auth.requestPasswordReset.mockResolvedValueOnce(90);
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText('비밀번호'), { target: { value: 'original-password' } });
    fireEvent.click(screen.getByRole('button', { name: '비밀번호를 잊으셨나요?' }));
    const input = screen.getByLabelText('재설정 이메일');
    fireEvent.change(input, { target: { value: 'player@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: '재설정 메일 보내기' }));
    expect(await screen.findByRole('timer')).toHaveTextContent('90초');
    expect(screen.getByRole('button', { name: '재설정 메일 보내기' })).toBeDisabled();
    fireEvent.change(input, { target: { value: 'new@example.test' } });
    expect(screen.getByRole('button', { name: '재설정 메일 보내기' })).toBeEnabled();
    expect(screen.queryByText(/요청을 접수/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '로그인으로 돌아가기' }));
    expect(screen.getByLabelText('비밀번호')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: '처음인가요? 계정 만들기' }));
    expect(screen.getByLabelText('이름')).toHaveFocus();
  });
});
