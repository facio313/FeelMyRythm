import { it, expect } from 'vitest';
import { exportedMarks, markFingerprint, reportMarks } from './annotatedPdfMarks';
import type { VersionedAnnotation } from './scoreApi';
import { projectMeasureAnnotations } from './scoreAnnotations';

const mark: VersionedAnnotation = {
  id: 'a',
  scoreId: 's',
  kind: 'text',
  scope: 'project',
  page: 1,
  updatedAt: '',
  payload: { text: 'piano', x: 0.4, y: 0.5 },
};
it('keeps exports open for unrelated pages of a different part and private changes outside the requested scope', () => {
  const marks = [
    mark,
    { ...mark, id: 'other', scoreId: 'other' },
    { ...mark, id: 'private', scope: 'private' as const, authorId: 'owner' },
    { ...mark, id: 'peer', scope: 'private' as const, authorId: 'someone' },
  ];
  const signature = markFingerprint([mark], 's', 'owner', false);
  expect(markFingerprint(marks, 's', 'owner', false)).toBe(signature);
  expect(markFingerprint([{ ...mark, revision: 2 }], 's', 'owner', false)).not.toBe(signature);
  expect(exportedMarks(marks, 's', 'owner', true).map((item) => item.id)).toEqual(['a', 'private']);
});

it('counts a shared projected mark once across two pages and reports the missing canonical bar', () => {
  const anchor = {
    ...mark,
    payload: { anchorType: 'measure', text: 'piano' },
    scoreId: 'other',
    measureNumber: 11,
  };
  const marks = exportedMarks(
    [anchor, { ...anchor, id: 'b', measureNumber: 12 }],
    's',
    'owner',
    false,
  );
  const placements = projectMeasureAnnotations(
    marks,
    [1, 2].map((page) => ({
      id: String(page),
      page,
      measureNumber: 1,
      rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.2 },
    })),
    10,
  );
  expect(placements.map((p) => p.page)).toEqual([1, 2]);
  expect(reportMarks(marks, new Set(placements.map((p) => p.annotation.id)))).toEqual({
    count: 1,
    missingCount: 1,
    missingMeasures: [12],
  });
});
