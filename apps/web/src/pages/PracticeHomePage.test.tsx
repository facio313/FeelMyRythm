import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '../lib/api';
import { connectionFailure, ReadTimeoutError } from '../lib/requestTransport';
import { rememberJournal, recentJournalIds } from '../lib/recentJournals';
import { PracticeHomePage } from './PracticeHomePage';

const get = vi.hoisted(() => vi.fn());
const downloads = vi.hoisted(() => vi.fn());
vi.mock('../lib/localDb', () => ({ listDownloads: downloads }));
const client = { get };
vi.mock('../lib/auth', () => ({ useAuth: () => ({ user: { id: 'participant' }, client }) }));
afterEach(() => {
  cleanup();
  get.mockReset();
  downloads.mockReset();
});

it('opens the active account downloads on transport failure and rechecks the server when back online', async () => {
  get
    .mockRejectedValueOnce(connectionFailure(new TypeError('연결 실패')))
    .mockResolvedValueOnce([]);
  downloads.mockResolvedValueOnce([
    { id: 'map-only', scores: [], tempo: 'Adagio', journal: false },
    { id: 'journal-only', scores: [], journal: true },
  ]);
  render(
    <MemoryRouter>
      <PracticeHomePage />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('link', { name: '템포맵 연습' })).toHaveAttribute(
    'href',
    '/?repertoire=map-only',
  );
  expect(downloads).toHaveBeenCalledWith({ userId: 'participant' });
  expect(screen.getByRole('link', { name: '연습 일지' })).toHaveAttribute(
    'href',
    '/practice/journal-only',
  );
  expect(screen.getByRole('link', { name: '이 기기의 개인 일지' })).toHaveAttribute(
    'href',
    '/practice/local',
  );
  fireEvent(window, new Event('online'));
  expect(await screen.findByText('아직 연습할 곡이 없습니다')).toBeVisible();
  expect(screen.queryByRole('region', { name: '현재 계정의 기기 사본' })).not.toBeInTheDocument();
  expect(get).toHaveBeenCalledTimes(2);
});

it.each([
  new ApiError(403, { detail: 'Forbidden' }),
  new ApiError(404, { detail: 'Deleted' }),
  new ReadTimeoutError(),
  new TypeError('Invalid data'),
])('does not replace server errors or delays with a download list (%s)', async (error) => {
  get.mockRejectedValueOnce(error);
  render(
    <MemoryRouter>
      <PracticeHomePage />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('button', { name: '다시 시도' })).toBeEnabled();
  expect(downloads).not.toHaveBeenCalled();
  expect(screen.queryByRole('region', { name: '현재 계정의 기기 사본' })).not.toBeInTheDocument();
});

it('limits recent journals to accessible songs and filters similar titles by project', async () => {
  get.mockImplementation(async (path: string) => {
    if (path === '/groups')
      return [
        { id: 'a', name: '앙상블' },
        { id: 'b', name: '오케스트라' },
      ];
    if (path.endsWith('/members')) return [];
    const id = path.split('/')[2];
    if (path.endsWith('/projects')) return [{ id, name: id === 'a' ? '봄' : '가을' }];
    return [{ id, title: '협주곡', openTodoCount: 2 }];
  });
  rememberJournal('participant', 'b');
  rememberJournal('participant', 'revoked');
  expect(recentJournalIds('another')).toEqual([]);
  render(
    <MemoryRouter>
      <PracticeHomePage />
    </MemoryRouter>,
  );
  const recent = await screen.findByRole('region', { name: '최근 연습 일지' });
  expect(within(recent).getByRole('link')).toHaveAttribute('href', '/practice/b');
  expect(within(recent).getByRole('link')).toHaveTextContent('오케스트라 / 가을');
  expect(await screen.findByText(/앙상블 \/ 봄/)).toBeVisible();
  expect(document.querySelector('a[href="/practice/revoked"]')).toBeNull();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '봄' } });
  expect(screen.getByRole('link', { name: /협주곡/ })).toHaveAttribute('href', '/practice/a');
});
it('shows setup only after confirming no songs are available', async () => {
  get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
  render(
    <MemoryRouter>
      <PracticeHomePage />
    </MemoryRouter>,
  );
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  expect(screen.getByRole('link', { name: '이 기기의 개인 일지' })).toHaveAttribute(
    'href',
    '/practice/local',
  );
  fireEvent.click(retry);
  expect(await screen.findByText('아직 연습할 곡이 없습니다')).toBeVisible();
  expect(screen.getByRole('link', { name: '프로젝트 관리' })).toHaveAttribute('href', '/dashboard');
});
