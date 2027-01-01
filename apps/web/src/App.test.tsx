import { act, cleanup, render, screen } from '@testing-library/react';
import { Modal } from '@feelmyrythm/ui';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppRouter, dismissNativeLayer, practiceSurface, RouteLoadingFallback } from './App';

afterEach(cleanup);

it('dismisses only one layer on Android back before handing off to app history', () => {
  function Layers() {
    const [dialog, setDialog] = useState(true);
    const [tap, setTap] = useState(true);
    return (
      <>
        <Modal open={dialog} onOpenChange={setDialog} title="속도 입력">
          BPM
        </Modal>
        {tap ? (
          <div
            data-native-back="tap"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setTap(false);
              }
            }}
          >
            탭 입력판
          </div>
        ) : null}
      </>
    );
  }
  const exitFocus = vi.fn((event: KeyboardEvent) => {
    if (event.key === 'Escape' && !event.defaultPrevented) event.preventDefault();
  });
  render(<Layers />);
  act(() => {
    expect(dismissNativeLayer()).toBe(true);
  });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByText('탭 입력판')).toBeVisible();
  act(() => {
    expect(dismissNativeLayer()).toBe(true);
  });
  expect(screen.queryByText('탭 입력판')).toBeNull();
  document.addEventListener('keydown', exitFocus, { once: true });
  expect(dismissNativeLayer()).toBe(true);
  expect(exitFocus).toHaveBeenCalledOnce();
  expect(dismissNativeLayer()).toBe(false);
});

describe('route loading fallback', () => {
  it('announces lazy route loading outside the busy region', () => {
    render(<RouteLoadingFallback />);

    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByRole('status')).not.toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('화면을 준비하는 중');
  });
});

describe('practice route boundary', () => {
  it('keeps explicit device journals reachable and project links scoped through sign-in', () => {
    expect(practiceSurface(true, undefined)).toBe('home');
    expect(practiceSurface(true, 'local')).toBe('personal');
    expect(practiceSurface(true, 'repertoire-1')).toBe('project');
    expect(practiceSurface(false, undefined)).toBe('personal');
    expect(practiceSurface(false, 'local')).toBe('personal');
    expect(practiceSurface(false, 'repertoire-1')).toBe('project');
  });
});

describe('app data router', () => {
  it.each([
    ['/feelmyrythm', '/feelmyrythm/editor/map-1'],
    ['/', '/editor/map-1'],
  ])('matches editor routes with the %s basename', (basename, pathname) => {
    const originalPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    window.history.replaceState(null, '', pathname);
    const router = createAppRouter(basename);

    expect(router.basename).toBe(basename);
    expect(router.state.matches.at(-1)?.params).toEqual({ tempoMapId: 'map-1' });

    router.dispose();
    window.history.replaceState(null, '', originalPath);
  });
});
