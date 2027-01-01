import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as Ui from '@feelmyrythm/ui';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { AuthProvider } from '../lib/auth';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';
import { editorAction } from '../test/editorJourney';
import { EditorPage } from './EditorPage';

vi.mock('@feelmyrythm/mobile', () => ({
  nativeBridge: { native: false },
  platformStorage: {
    secure: false,
    getItem: async (key: string) => localStorage.getItem(key),
    setItem: async (key: string, value: string) => localStorage.setItem(key, value),
    removeItem: async (key: string) => localStorage.removeItem(key),
  },
}));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@feelmyrythm/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof Ui>();
  return { ...actual, useToast: () => ({ notify }) };
});

const key = 'fmr.auth.session.v1';

function identity(id: string) {
  return {
    tokens: {
      accessToken: 'session-' + id,
      refreshToken: 'refresh-' + id,
      tokenType: 'bearer',
      expiresIn: 900,
    },
    user: { id, displayName: id, email: id + '@example.test', hasPassword: false },
  };
}

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubEnv('VITE_FMR_SSO_ENABLED', 'true');
  vi.stubGlobal('localStorage', {
    getItem: (id: string) => values.get(id) ?? null,
    setItem: (id: string, value: string) => values.set(id, value),
    removeItem: (id: string) => values.delete(id),
  });
  sessionStorage.clear();
  localStorage.setItem(key, JSON.stringify(identity('original')));
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each(['same', 'retry', 'other', 'demoted', 'newer'])(
  'keeps the server version and rechecks the draft owner and role after a rejected save (%s)',
  async (scenario) => {
    const piece = 'map-' + scenario;
    let rejected = false;
    let exchanges = 0;
    const writes: string[] = [];
    const accessChecks: string[] = [];
    const next = identity(scenario === 'other' ? 'other' : 'original');
    const initial = createDefaultTempoMap();
    const api = vi.fn<typeof fetch>(async (url, init) => {
      const path = new URL(url instanceof Request ? url.url : url, 'http://localhost').pathname;
      if (path.endsWith('/users/me')) return Response.json(identity('original').user);
      if (path.endsWith('/auth/refresh'))
        return Response.json({ detail: 'expired' }, { status: 401 });
      if (path.endsWith('/auth/sso')) {
        exchanges++;
        if (scenario === 'retry' && exchanges === 1)
          return Response.json({ detail: 'unavailable' }, { status: 503 });
        return Response.json({ ...next.tokens, user: next.user });
      }
      if (path.endsWith('/access')) {
        accessChecks.push(new Headers(init?.headers).get('Authorization') ?? '');
        return Response.json({ role: rejected && scenario === 'demoted' ? 'member' : 'leader' });
      }
      if (path.endsWith('/tempomap')) {
        if (init?.method === 'PUT') {
          if (typeof init.body !== 'string') throw new Error('Expected a JSON body');
          writes.push(init.body);
          rejected = true;
          return Response.json({ detail: 'expired' }, { status: 401 });
        }
        const newer = rejected && scenario === 'newer';
        const revision = newer ? 4 : 3;
        const data = {
          ...initial,
          id: piece,
          repertoireItemId: piece,
          revision,
          sections: initial.sections.map((section) => ({ ...section, bpm: newer ? 150 : 100 })),
        };
        return Response.json({ id: piece, revision, data });
      }
      throw new Error('Unexpected endpoint ' + path);
    });
    vi.stubGlobal('fetch', api);
    const router = createMemoryRouter([{ path: '/editor/:tempoMapId', element: <EditorPage /> }], {
      initialEntries: ['/editor/' + piece],
    });
    render(
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>,
    );
    const original = await screen.findByLabelText('BPM');
    fireEvent.change(original, { target: { value: '126' } });
    await screen.findByText('저장 안 됨', { exact: true });
    fireEvent.click(editorAction('저장'));
    if (scenario === 'retry') {
      const retry = await screen.findByRole('button', { name: '중앙 세션 다시 확인' });
      expect(screen.queryByLabelText('BPM')).toBeNull();
      expect(screen.queryByText('임시 초안 복구')).toBeNull();
      fireEvent.click(retry);
    }
    await waitFor(() =>
      expect(accessChecks).toEqual([
        'Bearer session-original',
        'Bearer ' + next.tokens.accessToken,
      ]),
    );
    const verified = await screen.findByLabelText('BPM');
    expect(verified).toHaveValue(scenario === 'newer' ? 150 : 100);
    if (scenario === 'demoted' || scenario === 'other') {
      expect(screen.queryByText('임시 초안 복구')).toBeNull();
      if (scenario === 'demoted') expect(verified).toBeDisabled();
      else expect(verified).toBeEnabled();
    } else {
      fireEvent.click(await screen.findByText('임시 초안 복구'));
      if (scenario === 'newer') {
        const conflict = await screen.findByRole('dialog', { name: '저장 충돌을 해결하세요' });
        expect(conflict).toHaveTextContent('150 BPM');
        expect(conflict).toHaveTextContent('126 BPM');
      } else expect(screen.getByLabelText('BPM')).toHaveValue(126);
    }
    expect(exchanges).toBe(scenario === 'retry' ? 2 : 1);
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0]!)).toMatchObject({
      expectedRevision: 3,
      data: { sections: [{ bpm: 126 }] },
    });
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ user: { id: next.user.id } });
  },
);
