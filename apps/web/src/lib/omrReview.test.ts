import { expect, it } from 'vitest';
import { omrReplacement, omrFailureKind } from './omrReview';
import type { OmrDraft } from './scoreApi';

const rect = { x: 0.2, y: 0.1, w: 0.2, h: 0.1 };
const draft: OmrDraft = {
  id: 'one',
  requestedById: 'u',
  scoreId: 's',
  expectedMeasureMapRevision: 3,
  status: 'succeeded',
  regions: [{ page: 2, measureNumber: 3, rect }],
  warnings: [],
  error: null,
  createdAt: '',
  updatedAt: '',
};
const current = [1, 2, 3].map((page) => ({
  id: String(page),
  page,
  measureNumber: page,
  rect,
  noteColumns: [{ quarters: 1, x: 0.5 }],
}));
it('preserves untouched sheets and reports lost and split bars before a selected-page write', () => {
  const result = omrReplacement(draft, current, [2]);
  expect(result.regions).toEqual([current[0], { ...draft.regions[0], id: 'one:0' }, current[2]]);
  expect(result).toMatchObject({
    changedPages: [2],
    missing: [2],
    overlapping: [3],
    replaced: 1,
    added: 1,
  });
  expect(
    omrReplacement(
      draft,
      result.regions.map((r) => ({ ...r, id: 'rest' })),
      [2],
    ).same,
  ).toEqual([2]);
  expect(omrReplacement(draft, current)).toMatchObject({
    changedPages: [1, 2, 3],
    missing: [1, 2],
    overlapping: [],
    replaced: 3,
  });
  expect(omrReplacement(draft, current, [])).toMatchObject({
    regions: current,
    added: 0,
    replaced: 0,
  });
});
it('distinguishes settings, source and retry failures', () => {
  expect(omrFailureKind('Audiveris executable is not installed on the server')).toBe('server');
  expect(
    omrFailureKind('큰 프로그레시브 JPEG는 긴 변 3,000픽셀로 줄인 사본을 사용해 주세요.'),
  ).toBe('source');
  expect(omrFailureKind('Audiveris recognition timed out')).toBe('retry');
});
