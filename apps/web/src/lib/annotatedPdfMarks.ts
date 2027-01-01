import type { VersionedAnnotation } from './scoreApi';

export function exportedMarks(
  annotations: readonly VersionedAnnotation[],
  scoreId: string,
  userId: string | undefined,
  includePrivate: boolean,
) {
  return annotations.filter(
    (annotation) =>
      (annotation.scoreId === scoreId ||
        (userId !== undefined && annotation.payload.anchorType === 'measure')) &&
      (annotation.scope === 'project' ||
        (includePrivate &&
          annotation.scope === 'private' &&
          (userId === undefined || annotation.authorId === userId))),
  );
}

export function reportMarks(targets: readonly VersionedAnnotation[], drawn: ReadonlySet<string>) {
  const missing = targets.filter((mark) => !drawn.has(mark.id) || mark.legacyPen?.unreadable);
  const missingMeasures = [
    ...new Set(
      missing.flatMap((mark) => (mark.measureNumber === undefined ? [] : [mark.measureNumber])),
    ),
  ].sort((a, b) => a - b);
  return {
    count: drawn.size,
    missingCount: new Set(missing.map((mark) => mark.id)).size,
    missingMeasures,
  };
}

// Realtime snapshots frequently replace object identity without changing the marks in this file.
export function markFingerprint(
  annotations: readonly VersionedAnnotation[],
  scoreId: string,
  userId: string | undefined,
  includePrivate: boolean,
) {
  return exportedMarks(annotations, scoreId, userId, includePrivate)
    .map(({ id, revision, kind, page, measureNumber, payload, scope, legacyPen }) =>
      JSON.stringify([id, revision, kind, page, measureNumber, payload, scope, legacyPen?.source]),
    )
    .sort()
    .join('\n');
}
