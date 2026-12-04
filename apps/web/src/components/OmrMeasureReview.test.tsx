import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { MusicXmlPart } from '../lib/musicxml-accompaniment';
import { OmrMeasureReview } from './OmrMeasureReview';

afterEach(cleanup);

it('paginates per part, uses the saved rectangle over a draft, and offers physical locations before or outside the practice range', () => {
  const blank = { notes: [], durationQuarters: 0, notation: { kind: 'empty' as const } };
  const parts: MusicXmlPart[] = [
    { id: 'p', name: '피아노', measures: Array(14).fill(blank) },
    { id: 'v', name: '성악', measures: [blank] },
  ];
  const region = { page: 2, measureNumber: 2, rect: { x: 0.1, y: 0.2, w: 0.4, h: 0.3 } };
  const draft = { ...region, page: 1 };
  const inspect = vi.fn();
  render(
    <OmrMeasureReview
      parts={parts}
      options={{
        offset: -2,
        savedRegions: [region],
        draftRegions: [draft, { ...draft, measureNumber: 3 }],
        regionStatus: 'ready',
        onInspect: inspect,
      }}
      disabled={false}
    />,
  );
  expect(screen.getByText('원본과 대조할 마디 · 파트별 15건')).toBeDefined();
  expect(screen.queryByText('악보 13마디')).toBeNull();
  const second = screen.getByText('악보 2마디').closest('li')!;
  expect(second.textContent).toContain('연습 범위 밖');
  fireEvent.click(within(second).getByRole('button', { name: /원본 2쪽 보기 · 저장 영역/ }));
  expect(inspect).toHaveBeenLastCalledWith(region, undefined);
  const third = screen.getByText('악보 3마디').closest('li')!;
  expect(third.textContent).toContain('연습 1마디');
  fireEvent.click(within(third).getByRole('button', { name: /원본 1쪽 보기 · 인식 초안 영역/ }));
  expect(inspect).toHaveBeenLastCalledWith({ ...draft, measureNumber: 3 }, 1);
  fireEvent.click(screen.getByRole('button', { name: '다음 마디' }));
  expect(screen.getByText('악보 14마디')).toBeDefined();
  fireEvent.change(screen.getByLabelText('검토할 파트'), { target: { value: 'v' } });
  expect(screen.getByText('악보 1마디')).toBeDefined();
  expect(screen.getByText('원본 위치 미지정')).toBeDefined();
  expect(screen.queryByRole('button')).toBeNull();
});
