import { readPracticeDefaults } from '../lib/practiceDefaults';
import { ApiError } from '../lib/api';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from '@feelmyrythm/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, Outlet, RouterProvider, useLocation } from 'react-router-dom';
import {
  VISUAL_OFFSET_MAX_MS,
  VISUAL_OFFSET_MIN_MS,
  VISUAL_OFFSET_STORAGE_KEY,
} from '../lib/useMetronome';
import {
  accountDeletionChallengeStatus,
  clearAccountDeletionChallenge,
} from '../lib/accountDeletionChallenge';
import { storageEstimate, listDownloads, clearDownloads } from '../lib/localDb';
import { THEME_COLORS, THEME_STORAGE_KEY } from '../lib/theme';
import { AccountDeletionPage } from './AccountDeletionPage';
import { SettingsPage } from './SettingsPage';

vi.mock('../lib/localDb', () => ({
  storageEstimate: vi.fn(),
  listDownloads: vi.fn(async () => []),
  clearDownloads: vi.fn(async () => undefined),
  recoveryCount: vi.fn(async () => 0),
  exportLocalRecovery: vi.fn(),
}));

const mobileState = vi.hoisted(() => ({
  platformStorage: {
    secure: false,
    getItem: async (key: string) => window.localStorage.getItem(key),
  },
  nativeBridge: {
    native: false,
    setSystemBarsTheme: vi.fn(async () => undefined),
  },
}));

vi.mock('@feelmyrythm/mobile', () => mobileState);

vi.mock('../components/GoogleSignInButton', () => ({
  GoogleSignInButton: ({ onCredential }: { onCredential: (idToken: string) => Promise<void> }) => (
    <button type="button" onClick={() => void onCredential('google-delete-id-token')}>
      Google 계정으로 다시 확인
    </button>
  ),
}));

interface MockAuthUser {
  id: string;
  email: string;
  displayName: string;
  hasPassword: boolean;
}

const authState = vi.hoisted(() => ({
  user: {
    id: 'settings-user',
    email: 'settings@example.test',
    displayName: 'Settings Player',
    hasPassword: true,
  } as MockAuthUser | null,
  client: {
    post: vi.fn(async () => ({
      reviewId: 'a'.repeat(64),
      groups: [
        { name: 'Owned', groupId: 'a', owned: true, members: 3, projects: 2, scores: 8 },
        {
          name: 'Joined',
          groupId: 'b',
          owned: false,
          members: 0,
          projects: 0,
          scores: 0,
          privateAnnotations: 2,
          sharedAnnotations: 3,
          practiceLogs: 4,
          detachedTodos: 5,
        },
      ],
    })),
  },
  logout: vi.fn(),
  deleteAccount: vi.fn(async () => ({ localCacheCleared: true })),
  requestAccountDeletionChallenge: vi.fn(async (): Promise<void> => undefined),
}));

vi.mock('../lib/auth', () => ({
  useAuth: () => authState,
}));

const storedValues = new Map<string, string>();
const sessionStoredValues = new Map<string, string>();

function memoryStorage(values: Map<string, string>): Storage {
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

const browserStorage = memoryStorage(storedValues);
const browserSessionStorage = memoryStorage(sessionStoredValues);

function LocationProbe() {
  const location = useLocation();
  const accountDeletionRequested =
    typeof location.state === 'object' &&
    location.state !== null &&
    (location.state as { openAccountDeletion?: unknown }).openAccountDeletion === true;
  return (
    <output
      data-testid="settings-location"
      data-pathname={location.pathname}
      data-hash={location.hash}
      data-account-deletion-requested={String(accountDeletionRequested)}
      data-account-deletion-login={String(
        typeof location.state === 'object' &&
          location.state !== null &&
          (location.state as { accountDeletionChallenge?: unknown }).accountDeletionChallenge ===
            true,
      )}
    />
  );
}

function accountDeleteProof(user: Pick<MockAuthUser, 'id' | 'email'>): string {
  const encode = (value: object) =>
    window.btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    typ: 'account_delete',
    sub: user.id,
    email: user.email,
    google_sub: 'google-settings-user',
    gen: 4,
  })}.${'A'.repeat(43)}`;
}

function renderSettings(initialEntry = '/settings', state?: unknown) {
  const router = createMemoryRouter(
    [
      {
        element: (
          <ToastProvider>
            <LocationProbe />
            <Outlet />
          </ToastProvider>
        ),
        children: [
          { path: '/settings', element: <SettingsPage /> },
          { path: '/delete-account', element: <AccountDeletionPage /> },
          { path: '/login', element: <div>로그인 화면</div> },
          { path: '/calibration', element: <div>보정 화면</div> },
        ],
      },
    ],
    { initialEntries: state === undefined ? [initialEntry] : [{ pathname: initialEntry, state }] },
  );
  return { ...render(<RouterProvider router={router} />), router };
}

describe('SettingsPage visual offset', () => {
  beforeEach(() => {
    browserStorage.clear();
    browserSessionStorage.clear();
    vi.stubGlobal('localStorage', browserStorage);
    vi.stubGlobal('sessionStorage', browserSessionStorage);
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'settings-google-client');
    vi.mocked(storageEstimate).mockReset().mockResolvedValue(null);
    mobileState.nativeBridge.native = false;
    mobileState.nativeBridge.setSystemBarsTheme.mockReset().mockResolvedValue(undefined);
    authState.user = {
      id: 'settings-user',
      email: 'settings@example.test',
      displayName: 'Settings Player',
      hasPassword: true,
    };
    clearAccountDeletionChallenge();
    authState.logout.mockReset();
    authState.deleteAccount.mockReset().mockResolvedValue({ localCacheCleared: true });
    authState.requestAccountDeletionChallenge.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    clearAccountDeletionChallenge();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('explains the same two tap estimators on the home screen and in the editor', () => {
    renderSettings();
    const tapMode = screen.getByRole('combobox', { name: '탭 템포 입력 방식' });
    fireEvent.change(tapMode, { target: { value: 'classic' } });
    expect(screen.getByText(/홈과 편집기 모두 클릭/)).toHaveTextContent('긴 쪽을 쓰고 2초를 넘겨');
    fireEvent.change(tapMode, { target: { value: 'full-range' } });
    expect(screen.getByText(/홈과 편집기 모두 누른/)).toHaveTextContent('두 값의 평균');
  });

  it('explains the direction, validates the range, and persists a valid value', () => {
    browserStorage.setItem(VISUAL_OFFSET_STORAGE_KEY, '16');
    renderSettings();

    const input = screen.getByRole('spinbutton', { name: /시각 오프셋 \(ms\)/ });
    const saveButton = screen.getByRole('button', { name: '저장' });
    expect(input).toHaveValue(16);
    expect(input).toHaveAttribute('min', String(VISUAL_OFFSET_MIN_MS));
    expect(input).toHaveAttribute('max', String(VISUAL_OFFSET_MAX_MS));
    expect(input).toHaveAccessibleDescription(
      '양수는 늦게 보이는 박 표시를 앞당기고, 음수는 늦춥니다. 오디오 클릭 시점은 바뀌지 않습니다.',
    );

    fireEvent.change(input, { target: { value: String(VISUAL_OFFSET_MAX_MS + 1) } });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(
      `${VISUAL_OFFSET_MIN_MS}ms에서 ${VISUAL_OFFSET_MAX_MS}ms 사이의 값을 입력하세요.`,
    );
    expect(saveButton).toBeDisabled();
    expect(browserStorage.getItem(VISUAL_OFFSET_STORAGE_KEY)).toBe('16');

    fireEvent.change(input, { target: { value: '-24.5' } });
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(saveButton).toBeEnabled();
    fireEvent.click(saveButton);

    expect(readPracticeDefaults(browserStorage).visualOffsetMs).toBe(-24.5);
    expect(browserStorage.getItem(VISUAL_OFFSET_STORAGE_KEY)).toBe('16');
    expect(screen.getByText('연습 설정을 저장했습니다.')).toBeInTheDocument();
  });

  it('keeps the previous beat vibration default and saves a native opt-out independently', () => {
    mobileState.nativeBridge.native = true;
    renderSettings();
    const toggle = screen.getByRole('checkbox', { name: '주요 박에 맞춰 진동' });
    expect(toggle).toBeChecked();
    const previous = readPracticeDefaults(browserStorage);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(readPracticeDefaults(browserStorage)).toEqual({ ...previous, beatHaptics: false });
  });

  it('rejects offsets finer than a tenth and restricts count-in to the supported choices', () => {
    renderSettings();
    const input = screen.getByRole('spinbutton', { name: /시각 오프셋/ });
    fireEvent.change(input, { target: { value: '10.08' } });
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    expect(input).toHaveAccessibleDescription('0.1ms 단위로 입력하세요.');
    expect(
      screen.getByRole('combobox', { name: '예비박 마디' }).querySelectorAll('option'),
    ).toHaveLength(2);
  });
  it('shows an external theme change and keeps edited defaults when the quota is exceeded', async () => {
    renderSettings();
    document.documentElement.dataset.theme = 'light';
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: '라이트' })).toHaveAttribute('aria-checked', 'true'),
    );
    const input = screen.getByRole('spinbutton', { name: /시각 오프셋/ });
    fireEvent.change(input, { target: { value: '17.5' } });
    const fail = vi.spyOn(browserStorage, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    try {
      fireEvent.click(screen.getByRole('button', { name: '저장' }));
      expect(screen.getByText(/이전 설정이 유지됩니다/)).toBeInTheDocument();
      expect(input).toHaveValue(17.5);
      expect(readPracticeDefaults(browserStorage).visualOffsetMs).toBe(0);
      fireEvent.click(screen.getByRole('button', { name: '저장' }));
      expect(readPracticeDefaults(browserStorage).visualOffsetMs).toBe(17.5);
    } finally {
      fail.mockRestore();
      delete document.documentElement.dataset.theme;
    }
  });

  it('keeps account deletion out of the app when portfolio SSO owns the identity', () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    renderSettings();

    expect(screen.getByText('Settings Player · settings@example.test')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '계정 삭제' })).not.toBeInTheDocument();
    expect(screen.getByText(/중앙 로그인 확인을 위해 인터넷/)).toHaveTextContent('새로고침');
    expect(screen.getByText(/이 창에서 연습할 악보/)).toBeVisible();
  });

  it('opens an operator request from central account settings on a device', async () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    mobileState.nativeBridge.native = true;
    authState.user!.hasPassword = false;
    renderSettings();
    fireEvent.click(screen.getByRole('link', { name: '계정과 데이터 삭제 요청 안내' }));
    const link = await screen.findByRole('link', { name: '삭제 요청 메일 쓰기' });
    const request = new URL((link as HTMLAnchorElement).href);
    expect(request.protocol).toBe('mailto:');
    expect(request.pathname).toBe('privacy@bonifacio.work');
    expect(decodeURIComponent(request.href)).not.toContain(authState.user!.email);
    expect(screen.queryByRole('button', { name: /삭제 계속하기/ })).toBeNull();
    expect(authState.deleteAccount).not.toHaveBeenCalled();
    expect(authState.requestAccountDeletionChallenge).not.toHaveBeenCalled();
  });

  it('uses roving focus and arrow/Home/End keys for theme radios', () => {
    const themeColorMeta = document.createElement('meta');
    themeColorMeta.name = 'theme-color';
    document.head.append(themeColorMeta);
    renderSettings();
    const dark = screen.getByRole('radio', { name: '다크' });
    const light = screen.getByRole('radio', { name: '라이트' });
    expect(dark).toHaveAttribute('tabindex', '0');
    expect(light).toHaveAttribute('tabindex', '-1');

    dark.focus();
    fireEvent.keyDown(dark, { key: 'ArrowRight' });
    expect(light).toHaveFocus();
    expect(light).toHaveAttribute('aria-checked', 'true');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(themeColorMeta.content).toBe(THEME_COLORS.light);
    expect(browserStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(mobileState.nativeBridge.setSystemBarsTheme).toHaveBeenLastCalledWith('light');

    fireEvent.keyDown(light, { key: 'Home' });
    expect(dark).toHaveFocus();
    expect(dark).toHaveAttribute('aria-checked', 'true');
    fireEvent.keyDown(dark, { key: 'End' });
    expect(light).toHaveFocus();
    themeColorMeta.remove();
  });

  it('distinguishes missing values from zero, cancels and retries cleanup without removing personal data', async () => {
    vi.mocked(storageEstimate)
      .mockResolvedValueOnce({ usage: null, quota: 0 })
      .mockResolvedValueOnce({ usage: 0, quota: null });
    vi.mocked(listDownloads).mockResolvedValueOnce([
      { id: 'song-1', scores: ['First part'], journal: true, tempo: 'Andante' },
    ]);
    vi.mocked(clearDownloads).mockRejectedValueOnce(new Error('locked'));
    renderSettings();
    expect(await screen.findByText(/사용량 미확인 · 저장 가능 한도 0MB/)).toBeVisible();
    expect(await screen.findByRole('link', { name: '악보 1개' })).toHaveAttribute(
      'href',
      '/repertoire/song-1/scores',
    );
    fireEvent.click(screen.getByRole('button', { name: '내려받은 사본 정리' }));
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(clearDownloads).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '내려받은 사본 정리' }));
    expect(screen.getByRole('button', { name: '선택한 사본 지우기' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: '템포맵' }));
    fireEvent.click(screen.getByRole('button', { name: '선택한 사본 지우기' }));
    expect(await screen.findByText(/정리하지 못했습니다/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '선택한 사본 지우기' }));
    expect(await screen.findByText(/0.0MB 사용 · 한도 미확인/)).toBeVisible();
    expect(clearDownloads).toHaveBeenCalledTimes(2);
    expect(clearDownloads).toHaveBeenLastCalledWith({ userId: 'settings-user' }, ['tempoMaps']);
  });

  it.each(['SecurityError', 'NotAllowedError'])(
    'explains storage estimate restrictions without a blind retry (%s)',
    async (name) => {
      vi.mocked(storageEstimate).mockRejectedValueOnce(new DOMException('Storage denied', name));
      renderSettings();
      const notice = await screen.findByRole('alert');
      expect(notice).toHaveTextContent('브라우저가 저장 공간 정보 조회를 차단했습니다.');
      expect(notice).toHaveTextContent('사이트 설정');
      expect(notice).not.toHaveTextContent('Storage denied');
      expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    },
  );

  it('recognizes an unsupported storage estimate even if a browser exposes the method', async () => {
    vi.mocked(storageEstimate).mockRejectedValueOnce(
      new DOMException('Unsupported', 'NotSupportedError'),
    );
    renderSettings();
    expect(
      await screen.findByText('이 브라우저는 저장 공간 용량 확인을 지원하지 않습니다.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('distinguishes unsupported storage estimates from errors and retries errors', async () => {
    vi.mocked(storageEstimate)
      .mockRejectedValueOnce(new DOMException('Estimate interrupted', 'AbortError'))
      .mockResolvedValueOnce(null);
    renderSettings();

    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('저장 공간 정보를 확인하지 못했습니다.');
    expect(notice).not.toHaveTextContent('Estimate interrupted');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(storageEstimate).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByText('이 브라우저는 저장 공간 용량 확인을 지원하지 않습니다.'),
    ).toBeInTheDocument();
  });

  it('does not replace a deletion receipt pending in an already open tab', async () => {
    renderSettings();
    authState.client.post.mockClear();
    window.localStorage.setItem(
      'fmr.auth.deletion-pending.v1',
      JSON.stringify({ userId: authState.user!.id, reviewId: 'f'.repeat(64) }),
    );
    fireEvent.click(screen.getByRole('button', { name: '계정 삭제' }));
    expect(await screen.findByText(/앞선 삭제 요청의 처리 결과/)).toBeVisible();
    expect(screen.getByRole('button', { name: '계정 영구 삭제' })).toBeDisabled();
    expect(authState.client.post).not.toHaveBeenCalled();
    window.localStorage.removeItem('fmr.auth.deletion-pending.v1');
    fireEvent.click(screen.getByRole('button', { name: '삭제 범위 다시 확인' }));
    expect(await screen.findByRole('region', { name: '계정 삭제 영향' })).toBeVisible();
    expect(authState.client.post).toHaveBeenCalledOnce();
  });

  it('requires account identity and password before destructive deletion', async () => {
    renderSettings();

    fireEvent.click(screen.getByRole('button', { name: '계정 삭제' }));
    const dialog = screen.getByRole('dialog', { name: '계정을 영구 삭제합니다' });
    const confirm = screen.getByRole('button', { name: '계정 영구 삭제' });
    const emailField = screen.getByRole('textbox', { name: /^계정 이메일 확인/ });
    expect(dialog).toHaveTextContent('이 기기의 개인 연습 데이터는 유지됩니다');
    expect(await screen.findByText('Owned · 구성원 3명 · 프로젝트 2개 · 악보 8개')).toBeVisible();
    expect(screen.getByText('Joined')).toBeVisible();
    expect(dialog).toHaveTextContent('내 개인 필기 2개와 일지 4개를 삭제합니다.');
    expect(dialog).toHaveTextContent(
      '내 공유 주석 3개는 익명으로 남고 할 일 5개는 별도 목록에 남습니다.',
    );
    expect(confirm).toBeDisabled();

    fireEvent.change(emailField, {
      target: { value: 'wrong@example.test' },
    });
    expect(emailField).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.blur(emailField);
    expect(emailField).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/확인할 계정/)).toHaveTextContent(authState.user!.email);
    fireEvent.change(emailField, {
      target: { value: authState.user!.email },
    });
    fireEvent.change(screen.getByLabelText(/^현재 비밀번호/), {
      target: { value: 'password-123' },
    });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(authState.deleteAccount).toHaveBeenCalledWith(authState.user!.email, {
        reviewId: 'a'.repeat(64),
        currentPassword: 'password-123',
      }),
    );
    expect(await screen.findByText('로그인 화면')).toBeInTheDocument();
  });

  it('keeps manual changes across cancelled navigation and blocks leaving when the save fails', async () => {
    renderSettings();
    const input = screen.getByRole('spinbutton', { name: /시각 오프셋/ });
    fireEvent.change(input, { target: { value: '12.5' } });
    const move = screen.getByRole('link', { name: '출력 보정' });
    fireEvent.click(move);
    fireEvent.click(await screen.findByRole('button', { name: '계속 편집' }));
    expect(input).toHaveValue(12.5);
    fireEvent.click(move);
    const fail = vi.spyOn(browserStorage, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    try {
      fireEvent.click(await screen.findByRole('button', { name: '저장하고 계속' }));
      expect(await screen.findByText(/저장할 수 없습니다/)).toBeVisible();
      expect(screen.queryByText('보정 화면')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '저장하고 계속' }));
      expect(await screen.findByText('보정 화면')).toBeVisible();
      expect(readPracticeDefaults(browserStorage).visualOffsetMs).toBe(12.5);
    } finally {
      fail.mockRestore();
    }
  });

  it('asks before signing out and leaves an immediate theme independent of discarded defaults', async () => {
    renderSettings();
    fireEvent.click(screen.getByRole('radio', { name: '라이트' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: /시각 오프셋/ }), {
      target: { value: '0.05' },
    });
    fireEvent.click(screen.getByRole('button', { name: '로그아웃' }));
    expect(authState.logout).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: '저장하고 계속' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '변경 버리고 계속' }));
    expect(authState.logout).toHaveBeenCalledOnce();
    expect(await screen.findByText('로그인 화면')).toBeVisible();
    expect(browserStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(readPracticeDefaults(browserStorage).visualOffsetMs).toBe(0);
  });

  it('keeps logout directly reachable from settings', async () => {
    renderSettings();
    fireEvent.click(screen.getByRole('button', { name: '로그아웃' }));
    expect(authState.logout).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('로그인 화면')).toBeInTheDocument();
  });

  it('requires a fresh Google proof before a browser Google-only account can be deleted', async () => {
    authState.user!.hasPassword = false;
    renderSettings();

    fireEvent.click(screen.getByRole('button', { name: '계정 삭제' }));
    expect(screen.queryByLabelText(/^현재 비밀번호/)).not.toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: '계정 영구 삭제' });
    const emailField = screen.getByRole('textbox', { name: /^계정 이메일 확인/ });
    expect(confirm).toBeDisabled();
    expect(screen.getByText(/먼저 Google 또는 이메일 보안 링크로 본인 확인/)).toBeVisible();

    fireEvent.change(emailField, {
      target: { value: 'wrong@example.test' },
    });
    expect(emailField).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.blur(emailField);
    expect(emailField).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/확인할 계정/)).toHaveTextContent(authState.user!.email);
    expect(confirm).toBeDisabled();
    fireEvent.change(emailField, {
      target: { value: authState.user!.email },
    });
    expect(confirm).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Google 계정으로 다시 확인' }));
    expect(
      await screen.findByText(
        'Google 정보를 받았습니다. 영구 삭제 요청 시 서버에서 현재 계정과 일치하는지 확인합니다.',
      ),
    ).toBeInTheDocument();
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(authState.deleteAccount).toHaveBeenCalledWith(authState.user!.email, {
        reviewId: 'a'.repeat(64),
        googleIdToken: 'google-delete-id-token',
      }),
    );
  });

  it.each(['email', 'google'])(
    'discards a rejected %s proof and requires a fresh one',
    async (source) => {
      authState.user!.hasPassword = false;
      authState.deleteAccount.mockRejectedValueOnce(new ApiError(400, {}));
      if (source === 'email') {
        renderSettings('/settings#accountDeleteToken=' + accountDeleteProof(authState.user!));
      } else {
        renderSettings();
        fireEvent.click(screen.getByRole('button', { name: '계정 삭제' }));
        fireEvent.click(screen.getByRole('button', { name: 'Google 계정으로 다시 확인' }));
      }
      await screen.findByText(/영구 삭제 요청 시 서버에서/);
      const field = screen.getByRole('textbox', { name: /^계정 이메일 확인/ });
      fireEvent.change(field, { target: { value: authState.user!.email } });
      const confirm = screen.getByRole('button', { name: '계정 영구 삭제' });
      await waitFor(() => expect(confirm).toBeEnabled());
      fireEvent.click(confirm);
      expect(await screen.findByText(/본인 확인이 거절됐습니다/)).toBeVisible();
      expect(confirm).toBeDisabled();
      expect(accountDeletionChallengeStatus(authState.user)).toEqual({ kind: 'none' });
      expect(screen.queryByText(/영구 삭제 요청 시 서버에서/)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Google 계정으로 다시 확인' }));
      await waitFor(() => expect(confirm).toBeEnabled());
      expect(screen.queryByText(/본인 확인이 거절됐습니다/)).toBeNull();
      expect(authState.deleteAccount).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['close', 'google'])(
    'ignores an old email delivery response after %s',
    async (reason) => {
      authState.user!.hasPassword = false;
      renderSettings();
      const open = () => fireEvent.click(screen.getByRole('button', { name: '계정 삭제' }));
      open();
      const request = () =>
        fireEvent.click(screen.getByRole('button', { name: /탈퇴 확인 이메일 (다시 )?보내기/ }));
      request();
      expect(await screen.findByText(/탈퇴 확인 요청을 접수했습니다/)).toBeVisible();
      authState.requestAccountDeletionChallenge.mockRejectedValueOnce(new TypeError());
      request();
      expect(await screen.findByText(/탈퇴 메일을 요청하지 못했습니다/)).toBeVisible();
      expect(screen.queryByText(/탈퇴 확인 요청을 접수했습니다/)).toBeNull();
      let release!: () => void;
      authState.requestAccountDeletionChallenge.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      request();
      if (reason === 'close') {
        fireEvent.click(screen.getByRole('button', { name: '취소' }));
        open();
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Google 계정으로 다시 확인' }));
      }
      await act(async () => {
        release();
      });
      expect(
        screen.queryByText(/탈퇴 확인 요청을 접수했습니다|탈퇴 메일을 요청하지 못했습니다/),
      ).toBeNull();
      if (reason === 'google') expect(screen.getByText(/Google 정보를 받았습니다/)).toBeVisible();
      expect(screen.getByRole('button', { name: '탈퇴 확인 이메일 보내기' })).toBeEnabled();
    },
  );

  it('keeps the full target address in the field description through correction', () => {
    const address = 'first.very.long.display.name+orchestra.rehearsal@music.example.test';
    authState.user!.email = address;
    renderSettings();
    fireEvent.click(screen.getByRole('button', { name: '계정 삭제' }));
    const input = screen.getByRole('textbox', { name: /^계정 이메일 확인/ });
    for (const length of [1, 10, address.length - 1]) {
      fireEvent.change(input, { target: { value: address.slice(0, length) } });
      expect(input).toHaveAccessibleDescription('확인할 계정 · ' + address);
    }
    fireEvent.blur(input);
    expect(input).toHaveAccessibleDescription(
      '확인할 계정 · ' + address + ' 현재 계정 이메일과 일치하지 않습니다.',
    );
    fireEvent.change(input, { target: { value: address } });
    expect(input).toHaveAccessibleDescription('확인할 계정 · ' + address);
  });

  it('hides Google reauthentication in the narrow native modal and offers email proof', async () => {
    authState.user!.hasPassword = false;
    mobileState.nativeBridge.native = true;
    vi.stubGlobal('innerWidth', 360);
    renderSettings();

    fireEvent.click(screen.getByRole('button', { name: '계정 삭제' }));
    const dialog = screen.getByRole('dialog', { name: '계정을 영구 삭제합니다' });
    const confirm = screen.getByRole('button', { name: '계정 영구 삭제' });
    expect(dialog).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Google 계정으로 다시 확인' })).toBeNull();
    expect(dialog).toHaveTextContent('모바일 앱에서는 탈퇴 확인 이메일의 보안 링크');
    expect(dialog).not.toHaveTextContent('Google 또는');
    expect(confirm).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '탈퇴 확인 이메일 보내기' }));
    await waitFor(() => expect(authState.requestAccountDeletionChallenge).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByText(
        '탈퇴 확인 요청을 접수했습니다. 이 앱에 같은 계정으로 로그인한 상태에서 가장 최근의 메일 링크를 여세요. 다시 로그인해야 한다면 브라우저에서 해당 Google 계정으로 로그인한 뒤 원본 메일의 링크를 여세요.',
      ),
    ).toBeVisible();
    expect(confirm).toBeDisabled();
  });

  it('recovers from an expired Google deletion proof on a device without an in-app Google sign-in', async () => {
    authState.user!.hasPassword = false;
    mobileState.nativeBridge.native = true;
    authState.deleteAccount.mockRejectedValueOnce(
      new ApiError(400, { detail: 'invalid or expired account deletion token' }),
    );
    const proof = accountDeleteProof(authState.user!);
    renderSettings('/settings#accountDeleteToken=' + proof);
    const dialog = await screen.findByRole('dialog', { name: '계정을 영구 삭제합니다' });
    fireEvent.change(screen.getByRole('textbox', { name: /^계정 이메일 확인/ }), {
      target: { value: authState.user!.email },
    });
    const confirm = screen.getByRole('button', { name: '계정 영구 삭제' });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    expect(await screen.findByText(/새 탈퇴 확인 이메일을 요청해 주세요/)).toBeVisible();
    expect(dialog).not.toHaveTextContent('Google 정보를 다시 선택');
    expect(dialog).not.toHaveTextContent('Google 또는');
    expect(confirm).toBeDisabled();
    expect(accountDeletionChallengeStatus(authState.user)).toEqual({ kind: 'none' });
    expect(authState.requestAccountDeletionChallenge).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '탈퇴 확인 이메일 보내기' }));
    expect(await screen.findByText(/브라우저에서 해당 Google 계정으로 로그인/)).toBeVisible();
    expect(authState.requestAccountDeletionChallenge).toHaveBeenCalledOnce();
    expect(confirm).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(authState.deleteAccount).toHaveBeenCalledOnce();
    expect(JSON.stringify([...storedValues, ...sessionStoredValues])).not.toContain(proof);
  });

  it('removes a damaged deletion fragment and gives a recovery action without opening deletion', async () => {
    mobileState.nativeBridge.native = true;
    renderSettings('/settings#accountDeleteToken=damaged');
    expect(await screen.findByText(/탈퇴 확인 링크가 올바르지 않습니다/)).toBeVisible();
    await waitFor(() =>
      expect(screen.getByTestId('settings-location')).toHaveAttribute('data-hash', ''),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(accountDeletionChallengeStatus(authState.user)).toEqual({ kind: 'none' });
  });

  it('clears an old local deletion link in central mode without prompting for credentials', async () => {
    vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
    authState.user!.hasPassword = false;
    renderSettings('/settings#accountDeleteToken=' + accountDeleteProof(authState.user!));
    expect(await screen.findByText(/중앙 계정은 이 메일로 삭제할 수 없습니다/)).toBeVisible();
    expect(screen.getByTestId('settings-location')).toHaveAttribute('data-hash', '');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(accountDeletionChallengeStatus(authState.user)).toEqual({ kind: 'none' });
    expect(authState.requestAccountDeletionChallenge).not.toHaveBeenCalled();
    expect(authState.deleteAccount).not.toHaveBeenCalled();
  });

  it.each(['empty', 'missing', 'short', 'duplicate'])(
    'offers recovery without sending a second email for a %s link',
    async (damage) => {
      authState.user!.hasPassword = false;
      const full = accountDeleteProof(authState.user!);
      const value =
        damage === 'empty'
          ? ''
          : damage === 'missing'
            ? full.slice(0, -43)
            : damage === 'short'
              ? full.slice(0, -1)
              : full + '&accountDeleteToken=' + full;
      renderSettings('/settings#accountDeleteToken=' + value);
      expect(await screen.findByText(/탈퇴 확인 링크가 올바르지 않습니다/)).toHaveTextContent(
        '계정은 삭제되지 않았습니다',
      );
      expect(screen.getByTestId('settings-location')).toHaveAttribute('data-hash', '');
      expect(accountDeletionChallengeStatus(authState.user)).toEqual({ kind: 'none' });
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '새 탈퇴 메일 요청 화면 열기' }));
      expect(await screen.findByRole('button', { name: '탈퇴 확인 이메일 보내기' })).toBeEnabled();
      expect(authState.requestAccountDeletionChallenge).not.toHaveBeenCalled();
      expect(authState.deleteAccount).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: '계정 영구 삭제' })).toBeDisabled();
    },
  );

  it('consumes an email proof fragment, keeps it memory-only, and passes it to deletion', async () => {
    authState.user!.hasPassword = false;
    mobileState.nativeBridge.native = true;
    const proof = accountDeleteProof(authState.user!);
    renderSettings(`/settings#accountDeleteToken=${proof}`);

    expect(await screen.findByRole('dialog', { name: '계정을 영구 삭제합니다' })).toBeVisible();
    await waitFor(() =>
      expect(screen.getByTestId('settings-location')).toHaveAttribute('data-hash', ''),
    );
    expect(
      screen.getByText(
        '이메일 보안 링크를 받았습니다. 영구 삭제 요청 시 서버에서 유효한지 확인합니다.',
      ),
    ).toBeVisible();
    expect(JSON.stringify([...sessionStoredValues.entries()])).not.toContain(proof);
    expect([...sessionStoredValues.values()]).toEqual([]);

    fireEvent.change(screen.getByRole('textbox', { name: /^계정 이메일 확인/ }), {
      target: { value: authState.user!.email },
    });
    const confirm = screen.getByRole('button', { name: '계정 영구 삭제' });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(authState.deleteAccount).toHaveBeenCalledWith(authState.user!.email, {
        reviewId: 'a'.repeat(64),
        accountDeleteToken: proof,
      }),
    );
  });

  it('does not restore a proof after a fresh runtime reload', async () => {
    authState.user!.hasPassword = false;
    const proof = accountDeleteProof(authState.user!);
    const firstView = renderSettings(`/settings#accountDeleteToken=${proof}`);

    expect(
      await screen.findByText(
        '이메일 보안 링크를 받았습니다. 영구 삭제 요청 시 서버에서 유효한지 확인합니다.',
      ),
    ).toBeVisible();
    await waitFor(() =>
      expect(screen.getByTestId('settings-location')).toHaveAttribute('data-hash', ''),
    );
    firstView.unmount();
    clearAccountDeletionChallenge();

    renderSettings('/settings');
    expect(screen.queryByRole('dialog', { name: '계정을 영구 삭제합니다' })).toBeNull();
    expect(JSON.stringify([...sessionStoredValues.entries()])).not.toContain(proof);
  });

  it.each([true, false])(
    'directs native Google deletion to the original email in a browser (signed in %s)',
    async (signedIn) => {
      mobileState.nativeBridge.native = true;
      if (!signedIn) authState.user = null;
      const owner = { id: 'other-user', email: 'other@example.test' };
      const proof = accountDeleteProof(owner);
      renderSettings(`/settings#accountDeleteToken=${proof}`);

      const message = await screen.findByRole('alert');
      expect(message).toHaveTextContent(
        signedIn ? '계정이 다릅니다' : 'Google 계정으로 로그인할 수 없습니다',
      );
      expect(message).toHaveTextContent('같은 브라우저에서 다시 열어');
      await waitFor(() =>
        expect(screen.getByTestId('settings-location')).toHaveAttribute('data-hash', ''),
      );
      expect(screen.getByTestId('settings-location')).toHaveAttribute('data-pathname', '/settings');
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(accountDeletionChallengeStatus(owner)).toEqual({ kind: 'none' });
      expect(JSON.stringify([...storedValues, ...sessionStoredValues])).not.toContain(proof);
      expect(authState.logout).not.toHaveBeenCalled();
      expect(authState.deleteAccount).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '탈퇴 확인 안내 닫기' }));
      expect(screen.queryByText('브라우저에서 탈퇴 확인하기')).toBeNull();
    },
  );

  it('strips a logged-out arrival and routes to login without persisting the proof', async () => {
    const proof = accountDeleteProof({ id: 'settings-user', email: 'settings@example.test' });
    authState.user = null;

    renderSettings(`/settings#accountDeleteToken=${proof}`);

    expect(await screen.findByText('로그인 화면')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('settings-location')).toHaveAttribute('data-pathname', '/login');
      expect(screen.getByTestId('settings-location')).toHaveAttribute('data-hash', '');
      expect(screen.getByTestId('settings-location')).toHaveAttribute(
        'data-account-deletion-login',
        'true',
      );
    });
    expect(
      JSON.stringify([...storedValues.entries(), ...sessionStoredValues.entries()]),
    ).not.toContain(proof);
  });

  it('does not open the deletion modal for the wrong authenticated account', async () => {
    const proof = accountDeleteProof({ id: 'settings-user', email: 'settings@example.test' });
    authState.user = {
      id: 'other-user',
      email: 'other@example.test',
      displayName: 'Other Player',
      hasPassword: false,
    };

    renderSettings(`/settings#accountDeleteToken=${proof}`);

    expect(await screen.findByText('로그인 화면')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '계정을 영구 삭제합니다' })).toBeNull();
    expect(authState.deleteAccount).not.toHaveBeenCalled();
  });

  it('opens deletion from the public-guide location state and immediately consumes it', async () => {
    renderSettings('/settings', { openAccountDeletion: true });

    expect(await screen.findByRole('dialog', { name: '계정을 영구 삭제합니다' })).toBeVisible();
    await waitFor(() =>
      expect(screen.getByTestId('settings-location')).toHaveAttribute(
        'data-account-deletion-requested',
        'false',
      ),
    );
  });
});
