import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { bootstrap } from './main';
import type { SafePwaRuntimeOptions } from './lib/pwaCache';

describe('secure application bootstrap', () => {
  it('never loads App when the PWA security transition fails and shows recovery UI', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const establishPwaRuntime = vi.fn().mockRejectedValue(new Error('unsafe legacy worker'));
    const loadApp = vi.fn(async () => ({ App: () => <div>App mounted</div> }));
    const reload = vi.fn();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await bootstrap({ establishPwaRuntime, loadApp, pwaEnabled: true, reload });

    expect(loadApp).not.toHaveBeenCalled();
    expect(
      await screen.findByRole('alert', { name: '보안 업데이트를 완료하지 못했습니다' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('App mounted')).not.toBeInTheDocument();
    screen.getByRole('button', { name: '다시 확인' }).click();
    expect(reload).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });
});

describe('startup recovery', () => {
  it.each([
    ['cache', '저장소 사용 권한'],
    ['registry', '앱 등록 정보'],
    ['registration', '내려받지 못했습니다'],
    ['control', '이 창에 업데이트를 적용하지 못했습니다'],
    ['retirement', '이전 버전의 앱이 아직 실행 중'],
  ] as const)('names the failing %s step without opening the app', async (phase, text) => {
    document.body.innerHTML = '<div id="root"></div>';
    const loadApp = vi.fn();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await bootstrap({
        establishPwaRuntime: async (options?: SafePwaRuntimeOptions) => {
          options?.onPhase?.(phase);
          throw new Error('test');
        },
        loadApp,
        pwaEnabled: true,
      });
      expect(await screen.findByRole('alert')).toHaveTextContent(text);
      expect(loadApp).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: '다시 확인' })).toHaveStyle(
        'min-height: var(--fmr-touch-target, 44px)',
      );
    } finally {
      consoleError.mockRestore();
    }
  });
  it('offers a file retry after the safety check, without suggesting account data erasure', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const reload = vi.fn();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await bootstrap({
        establishPwaRuntime: async () => 'controlled',
        loadApp: async () => {
          throw new TypeError('missing chunk');
        },
        reload,
        pwaEnabled: true,
      });
      expect(await screen.findByRole('alert')).toHaveTextContent('앱 화면에 필요한 파일');
      expect(screen.queryByText(/이전 로그인 데이터/)).toBeNull();
      screen.getByRole('button', { name: '다시 확인' }).click();
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      consoleError.mockRestore();
    }
  });
  it('keeps stored work intact and skips all app imports without randomUUID', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    localStorage.setItem('fmr.activeTempoMap', 'existing');
    vi.stubGlobal('crypto', {});
    const loadApp = vi.fn();
    try {
      await bootstrap({
        establishPwaRuntime: async () => 'uncontrolled',
        loadApp,
        pwaEnabled: true,
      });
      expect(await screen.findByRole('alert')).toHaveTextContent('기존 악보를 지우지 마세요');
      expect(loadApp).not.toHaveBeenCalled();
      expect(localStorage.getItem('fmr.activeTempoMap')).toBe('existing');
    } finally {
      vi.unstubAllGlobals();
      localStorage.removeItem('fmr.activeTempoMap');
    }
  });
});
