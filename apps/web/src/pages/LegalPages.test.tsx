import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountDeletionPage } from './AccountDeletionPage';
import { PrivacyPage } from './PrivacyPage';

const authState = vi.hoisted(() => ({ user: null as null | { id: string } }));

vi.mock('../lib/auth', () => ({ useAuth: () => authState }));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

beforeEach(() => {
  authState.user = null;
});

describe('public legal pages', () => {
  it('publishes privacy contact, microphone handling, retention, and deletion information', () => {
    render(
      <MemoryRouter>
        <PrivacyPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: '개인정보 처리 안내' })).toBeInTheDocument();
    expect(screen.getByText(/원본 오디오를 서버로 전송하거나 저장하지 않습니다/)).toBeVisible();
    expect(screen.getByRole('link', { name: /privacy@bonifacio.work/ })).toHaveAttribute(
      'href',
      'mailto:privacy@bonifacio.work',
    );
    expect(screen.getByRole('link', { name: /계정 삭제 안내 열기/ })).toHaveAttribute(
      'href',
      '/delete-account',
    );
  });

  it.each([null, { id: 'central-identity-1' }])(
    'links the privacy notice to the operator request without a local deletion action (%j)',
    (user) => {
      vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
      authState.user = user;
      render(
        <MemoryRouter initialEntries={['/privacy']}>
          <Routes>
            <Route path="privacy" element={<PrivacyPage />} />
            <Route path="delete-account" element={<AccountDeletionPage />} />
          </Routes>
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByRole('link', { name: /계정 삭제 안내 열기/ }));
      const link = screen.getByRole('link', { name: '삭제 요청 메일 쓰기' });
      const request = new URL(link.getAttribute('href')!);
      expect(request.protocol).toBe('mailto:');
      expect(request.pathname).toBe('privacy@bonifacio.work');
      expect(request.searchParams.get('subject')).toContain('계정 및 데이터 삭제');
      expect(request.searchParams.get('body')).toContain('본인 확인 절차와 삭제 범위');
      expect(request.href).not.toContain('central-identity-1');
      expect(screen.getByText(/본인 확인 방법과 접수 여부/)).toBeVisible();
      expect(screen.getByText(/중앙 로그인 차단만으로는/)).toBeVisible();
      expect(screen.queryByRole('button', { name: /삭제 계속하기/ })).toBeNull();
    },
  );

  it('returns signed-out users to the public deletion resource after login', () => {
    render(
      <MemoryRouter initialEntries={['/delete-account']}>
        <Routes>
          <Route path="delete-account" element={<AccountDeletionPage />} />
          <Route path="login" element={<div>로그인 화면</div>} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: '로그인하고 삭제 계속하기' }));
    expect(screen.getByText('로그인 화면')).toBeInTheDocument();
  });

  it('sends signed-in users directly to account settings', () => {
    authState.user = { id: 'user-1' };
    render(
      <MemoryRouter initialEntries={['/delete-account']}>
        <Routes>
          <Route path="delete-account" element={<AccountDeletionPage />} />
          <Route path="settings" element={<div>계정 설정 화면</div>} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: '계정 설정에서 삭제 계속하기' }));
    expect(screen.getByText('계정 설정 화면')).toBeInTheDocument();
  });
});
