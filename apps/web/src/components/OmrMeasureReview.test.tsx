import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';
import { parseMusicXmlAccompaniment, type MusicXmlPart } from '../lib/musicxml-accompaniment';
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

it('shows missing practice ranges once per part even when all its source bars are healthy full rests', () => {
  const map = createDefaultTempoMap();
  const rest = { notes: [], durationQuarters: 4, notation: { kind: 'fullRest' as const } };
  const parts = [
    { id: 'a', name: '바이올린', measures: [rest, rest] },
    { id: 'b', name: '피아노', measures: Array.from({ length: map.totalMeasures }, () => rest) },
  ];
  const options = {
    savedRegions: [],
    draftRegions: [],
    regionStatus: 'ready' as const,
    offset: 0,
    onInspect: vi.fn(),
  };
  const view = render(
    <OmrMeasureReview parts={parts} options={{ ...options, map }} disabled={false} />,
  );
  expect(screen.getByText(/악보 1–2마디 · 연습 1–2마디 \(전체 64마디\)/)).toBeInTheDocument();
  expect(screen.getByText(/연습 3–64마디는 파일 범위 밖/)).toHaveTextContent('발췌 악보');
  expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  fireEvent.change(screen.getByLabelText('검토할 파트'), { target: { value: 'b' } });
  expect(screen.getByText(/연습 1–64마디 \(전체 64마디\)/)).toBeInTheDocument();
  expect(screen.queryByText(/파트의 반주가 없습니다/)).toBeNull();
  view.rerender(<OmrMeasureReview parts={parts} options={options} disabled={false} />);
  expect(screen.getByText(/연결한 템포맵이 없어/)).toBeInTheDocument();
  expect(screen.queryByText(/전체 64마디/)).toBeNull();
});

it('locates the first parsed note in score order after rests, transposition, and a second voice', () => {
  const score =
    '<score-partwise><part id="C"><measure number="0"><attributes><divisions>2</divisions>' +
    '<transpose><chromatic>-2</chromatic></transpose></attributes><note><rest/><duration>8</duration></note></measure>' +
    '<measure number="1"><forward><duration>4</duration></forward><note><pitch><step>F</step><octave>4</octave></pitch><duration>2</duration></note>' +
    '<backup><duration>5</duration></backup><note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>2</voice></note>' +
    '<note><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration><voice>2</voice></note></measure></part></score-partwise>';
  const { parts } = parseMusicXmlAccompaniment(score, { reviewNotation: true });
  const region = { page: 3, measureNumber: 2, rect: { x: 0.2, y: 0.4, w: 0.4, h: 0.2 } };
  const options = {
    savedRegions: [region],
    draftRegions: [],
    regionStatus: 'ready' as const,
    offset: 1,
    onInspect: vi.fn(),
  };
  const view = render(<OmrMeasureReview parts={parts} options={options} disabled={false} />);
  expect(screen.getByText(/파일의 첫 반주 음표/)).toHaveTextContent(
    '악보 2마디 (연습 3마디) 처음부터 4분음표 0.5개 뒤 · 실음 C4 외 1음',
  );
  const jump = screen.getByRole('button', { name: '첫 음표 위치 보기 · 원본 3쪽' });
  fireEvent.click(jump);
  expect(options.onInspect).toHaveBeenCalledWith(region, 3);
  view.rerender(<OmrMeasureReview parts={parts} options={options} disabled />);
  expect(jump).toBeDisabled();
});
