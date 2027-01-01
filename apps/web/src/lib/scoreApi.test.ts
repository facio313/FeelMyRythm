import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from './api';
import { penStrokes } from './scoreAnnotations';
import {
  annotationFromRecord,
  canonicalMeasureNumber,
  createOmrDraft,
  deleteAnnotation,
  downloadScore,
  getScoreSettings,
  getMeasureMap,
  listAnnotations,
  listRepertoireAnnotations,
  measureMapFromOmrDraft,
  putMeasureMap,
  scoreMeasureNumber,
  tempoMapFromMusicXmlDraft,
  updateAnnotation,
  updateScoreMetadata,
  updateScoreSettings,
  uploadScore,
  type ScoreRecord,
} from './scoreApi';

const jsonResponse = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const score: ScoreRecord = {
  id: 'score-1',
  repertoireId: 'repertoire-1',
  kind: 'full',
  instrument: '',
  filename: 'score.pdf',
  contentType: 'application/pdf',
  sizeBytes: 3,
  uploadStatus: 'ready',
  createdAt: '2026-08-14T00:00:00Z',
  updatedAt: '2026-08-14T00:00:00Z',
};

const client = (): ApiClient => {
  const tokens = {
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    tokenType: 'bearer' as const,
    expiresIn: 3600,
  };
  return new ApiClient(
    () => tokens,
    () => undefined,
  );
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('score API', () => {
  it('preserves a legacy pen source and restores independently positioned strokes with author and scope intact', () => {
    const data = {
      page: 2,
      strokes: [
        [
          { x: 0, y: 0.2 },
          { x: 1, y: 0.3 },
        ],
        {
          points: [
            [0.2, 0.6],
            [0.3, 0.7],
          ],
        },
        {
          page: 4,
          points: [
            [0.4, 0.8],
            [0.5, 0.9],
          ],
        },
        {
          page: 1,
          points: [
            [0.5, 0.4],
            [640, 560],
            [0.5, 0.7],
          ],
        },
      ],
    };
    const record = {
      id: 'old',
      scoreId: 'score-1',
      authorId: 'member',
      authorName: '악장',
      scope: 'project' as const,
      revision: 4,
      createdAt: score.createdAt,
      updatedAt: score.updatedAt,
      data,
    };
    const note = annotationFromRecord(record);
    expect(note).toMatchObject({
      id: 'old',
      scoreId: 'score-1',
      kind: 'pen',
      page: 2,
      authorId: 'member',
      authorName: '악장',
      scope: 'project',
      revision: 4,
    });
    expect(note.legacyPen).toMatchObject({ source: data, unreadable: 1, pages: [2, 4] });
    expect(penStrokes(note, 1)).toEqual([]);
    expect(penStrokes(note, 2)).toEqual([
      data.strokes[0],
      [
        { x: 0.2, y: 0.6 },
        { x: 0.3, y: 0.7 },
      ],
    ]);
    expect(penStrokes(note, 4)).toEqual([
      [
        { x: 0.4, y: 0.8 },
        { x: 0.5, y: 0.9 },
      ],
    ]);
    for (const source of [
      { strokes: [] },
      {
        strokes: [
          {
            points: [
              [0, 0],
              [1, 1],
            ],
          },
        ],
      },
      {
        page: 0,
        strokes: [
          [
            [0, 0],
            [1, 1],
          ],
        ],
      },
    ]) {
      const old = annotationFromRecord({ ...record, scope: 'private', data: source });
      expect(old).toMatchObject({
        kind: 'pen',
        scope: 'private',
        legacyPen: { source, lines: [], pages: [] },
      });
      expect(penStrokes(old, 1)).toEqual([]);
    }
    const current = annotationFromRecord({
      ...record,
      data: { kind: 'pen', page: 3, payload: { points: data.strokes[0] } },
    });
    expect(current.legacyPen).toBeUndefined();
    expect(penStrokes(current, 3)).toEqual([data.strokes[0]]);
  });
  it('keeps a canonical measure while switching scores with numbering offsets', () => {
    expect(canonicalMeasureNumber(1, 10)).toBe(11);
    expect(scoreMeasureNumber(11, 10)).toBe(1);
    expect(scoreMeasureNumber(5, 10)).toBeUndefined();
    expect(canonicalMeasureNumber(1, -1)).toBeUndefined();
    expect(canonicalMeasureNumber(2, -1)).toBe(1);
  });
  it('turns a server MusicXML draft into a validated TempoMap', () => {
    const map = tempoMapFromMusicXmlDraft(
      {
        title: 'Etude',
        totalMeasures: 2,
        anacrusis: { beats: 1 },
        sections: [
          {
            startMeasure: 1,
            endMeasure: 2,
            timeSignature: { num: 6, denom: 8 },
            bpm: 72,
            beatUnit: 'dottedQuarter',
          },
        ],
        jumps: [{ type: 'repeat', startMeasure: 1, endMeasure: 2, times: 2 }],
        countIn: { measures: 1, useSectionMeter: true },
        warnings: [],
      },
      'repertoire-1',
      3,
      'map-1',
    );
    expect(map).toMatchObject({
      id: 'map-1',
      repertoireItemId: 'repertoire-1',
      revision: 3,
      totalMeasures: 2,
      anacrusis: { beats: 1 },
    });
    expect(map.sections[0]).toMatchObject({ label: 'Etude', bpm: 72 });
  });

  it('reads a consistent score/map pair and distinguishes a deleted score from an absent map', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ score, measureMap: null }))
      .mockResolvedValueOnce(jsonResponse({ detail: 'measure map not found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ detail: 'score not found' }, 404));
    vi.stubGlobal('fetch', fetchMock);
    await expect(getScoreSettings(client(), score.id)).resolves.toEqual({
      score,
      omrEnabled: false,
      measureMap: undefined,
    });
    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/\/scores\/score-1\/settings$/);
    await expect(getMeasureMap(client(), score.id)).resolves.toBeUndefined();
    await expect(getMeasureMap(client(), score.id)).rejects.toMatchObject({ status: 404 });
  });

  it.each([
    ['%PDF-x', 'application/pdf', 40, '크기'],
    ['<html>', 'text/html', 6, '문서'],
    ['<html>', 'application/pdf', 6, 'PDF'],
  ] as const)(
    'rejects incorrect successful downloads of %s (%s)',
    async (body, type, sizeBytes, message) => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse({ url: 'https://example.invalid/signed' }))
        .mockResolvedValueOnce(new Response(body, { headers: { 'Content-Type': type } }));
      vi.stubGlobal('fetch', fetchMock);
      await expect(downloadScore(client(), { ...score, sizeBytes })).rejects.toThrow(message);
    },
  );

  it.each([403, 404, 410])(
    'distinguishes an expired link (%i) from a deleted score',
    async (status) => {
      const cancel = new AbortController();
      const request = vi.fn<typeof fetch>();
      vi.stubGlobal('fetch', request);
      for (const removed of [true, false]) {
        request
          .mockResolvedValueOnce(jsonResponse({ url: 'https://example.invalid/signed' }))
          .mockResolvedValueOnce(new Response('', { status }))
          .mockResolvedValueOnce(
            removed ? jsonResponse({ detail: 'score not found' }, 404) : jsonResponse(score),
          );
        const result = downloadScore(client(), score, cancel.signal);
        if (removed) await expect(result).rejects.toMatchObject({ status: 404 });
        else await expect(result).rejects.toThrow('악보 다운로드 실패');
        expect(request.mock.calls.at(-1)?.[0]).toMatch(/\/scores\/score-1$/);
        expect(request.mock.calls.at(-1)?.[1]?.signal).toBeInstanceOf(AbortSignal);
      }
    },
  );

  it('passes cancellation through both the authenticated target and raw download', async () => {
    const cancel = new AbortController();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ url: 'https://example.invalid/signed' }))
      .mockResolvedValueOnce(
        new Response('%PDF-x', { headers: { 'Content-Type': 'application/octet-stream' } }),
      );
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      downloadScore(client(), { ...score, sizeBytes: 6 }, cancel.signal),
    ).resolves.toMatchObject({ type: 'application/pdf' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every((call) => call[1]?.signal instanceof AbortSignal)).toBe(true);
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toBeUndefined();
  });

  it.each([0, 1])(
    'aborts the in-flight download stage %i when the caller cancels',
    async (stage) => {
      const cancel = new AbortController();
      const request = vi.fn<typeof fetch>();
      if (stage === 1)
        request.mockResolvedValueOnce(jsonResponse({ url: 'https://example.invalid/signed' }));
      let observed: AbortSignal | null | undefined;
      let started!: () => void;
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      request.mockImplementationOnce(async (_url, init) => {
        observed = init?.signal;
        started();
        return new Promise<Response>(() => {});
      });
      vi.stubGlobal('fetch', request);
      const pending = downloadScore(client(), score, cancel.signal);
      await ready;
      cancel.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(observed?.aborted).toBe(true);
      expect(request).toHaveBeenCalledTimes(stage + 1);
    },
  );

  it('updates score kind and instrument metadata', async () => {
    const updated = { ...score, kind: 'part' as const, instrument: 'Violin' };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(updated));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      updateScoreMetadata(client(), score.id, { kind: 'part', instrument: 'Violin' }),
    ).resolves.toEqual(updated);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ kind: 'part', instrument: 'Violin' }),
    );
  });

  it('updates score metadata and its measure map in one revision-checked request', async () => {
    const updated = { ...score, kind: 'part' as const, instrument: 'Violin' };
    const mapRecord = {
      id: 'map-1',
      scoreId: score.id,
      revision: 5,
      regions: [{ page: 1, measureNumber: 1, rect: { x: 0, y: 0, w: 0.5, h: 0.2 } }],
      measureNumberOffset: 10,
      updatedAt: '2026-08-14T00:00:00Z',
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ score: updated, measureMap: mapRecord }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await updateScoreSettings(client(), score.id, {
      kind: 'part',
      instrument: 'Violin',
      measureMap: {
        scoreId: score.id,
        measureNumberOffset: 10,
        regions: [{ id: 'ui-only', ...mapRecord.regions[0]! }],
        updatedAt: mapRecord.updatedAt,
      },
      expectedMeasureMapRevision: 4,
    });

    expect(result.score).toEqual(updated);
    expect(result.measureMap.revision).toBe(5);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({
        kind: 'part',
        instrument: 'Violin',
        expectedMeasureMapRevision: 4,
        regions: mapRecord.regions,
        measureNumberOffset: 10,
      }),
    );
  });

  it('presigns, performs an unauthenticated raw PUT with returned headers, then completes', async () => {
    const file = new File(['pdf'], 'score.pdf', { type: 'application/pdf' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            scoreId: score.id,
            storageKey: 'scores/score.pdf',
            uploadUrl: 'https://uploads.example/score.pdf',
            method: 'PUT',
            headers: { 'Content-Type': 'application/pdf', 'x-upload-token': 'signed' },
            fields: {},
            expiresAt: '2026-08-14T00:10:00Z',
          },
          201,
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse(score));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      uploadScore(client(), score.repertoireId, file, {
        contentType: file.type,
        kind: 'part',
        instrument: 'Cello I',
      }),
    ).resolves.toEqual(score);

    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({
        filename: file.name,
        contentType: file.type,
        sizeBytes: file.size,
        kind: 'part',
        instrument: 'Cello I',
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'https://uploads.example/score.pdf', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf', 'x-upload-token': 'signed' },
      body: file,
    });
    expect(fetchMock.mock.calls[2]?.[1]?.body).toBe(JSON.stringify({ sizeBytes: file.size }));
  });

  it.each([false, true])(
    'retains a committed score after lost completion responses (both lost %s)',
    async (bothLost) => {
      const file = new File(['pdf'], 'score.pdf', { type: score.contentType });
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          jsonResponse(
            {
              scoreId: score.id,
              uploadUrl: 'https://uploads.example/score.pdf',
              method: 'PUT',
              headers: {},
            },
            201,
          ),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'));
      if (bothLost) fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      fetchMock.mockResolvedValueOnce(jsonResponse(score));
      vi.stubGlobal('fetch', fetchMock);
      await expect(
        uploadScore(client(), score.repertoireId, file, { contentType: file.type, kind: 'full' }),
      ).resolves.toEqual(score);
      expect(
        fetchMock.mock.calls
          .slice(2, 4)
          .map(([url]) =>
            typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
          ),
      ).toEqual([
        expect.stringContaining('/scores/score-1/complete'),
        expect.stringContaining('/scores/score-1/complete'),
      ]);
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
      if (bothLost) expect(fetchMock.mock.calls.at(-1)?.[0]).toMatch(/\/scores\/score-1$/);
    },
  );

  it.each(['transfer', 'confirmation'])(
    'identifies server capacity failures during %s without retrying a full volume',
    async (phase) => {
      const file = new File(['pdf'], 'score.pdf', { type: 'application/pdf' });
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        jsonResponse(
          {
            scoreId: score.id,
            uploadUrl: 'https://uploads.example/score.pdf',
            method: 'PUT',
            headers: {},
          },
          201,
        ),
      );
      if (phase === 'confirmation')
        fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ detail: 'full' }, 507))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      vi.stubGlobal('fetch', fetchMock);
      await expect(
        uploadScore(client(), score.repertoireId, file, { contentType: file.type, kind: 'part' }),
      ).rejects.toThrow(/서버 저장 공간/);
      expect(fetchMock).toHaveBeenCalledTimes(phase === 'transfer' ? 3 : 4);
      expect(fetchMock.mock.lastCall?.[0]).toContain('/scores/score-1?pendingOnly=true');
      expect(fetchMock.mock.lastCall?.[1]?.method).toBe('DELETE');
    },
  );

  it('cancels a presign still waiting for the server without starting a file transfer', async () => {
    const controller = new AbortController();
    const file = new File(['pdf'], 'score.pdf', { type: 'application/pdf' });
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      if (!init?.signal) throw new Error('missing abort signal');
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Cancelled', 'AbortError')),
          { once: true },
        );
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const upload = uploadScore(client(), score.repertoireId, file, {
      contentType: file.type,
      kind: 'part',
      signal: controller.signal,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    controller.abort();
    await expect(upload).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each(['PUT', 'POST'])(
    'can cancel %s at the end of transfer and retry the same file without deleting a committed score',
    async (method) => {
      const file = new File(['pdf'], 'score.pdf', { type: 'application/pdf' });
      const controller = new AbortController();
      const target = {
        scoreId: score.id,
        uploadUrl: 'https://uploads.example/part',
        method,
        headers: {},
        fields: {},
      };
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse(target, 201))
        .mockImplementationOnce(async () => {
          controller.abort();
          return new Response(null, { status: 204 });
        })
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(jsonResponse(target, 201))
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(jsonResponse(score));
      vi.stubGlobal('fetch', fetchMock);
      const request = client();
      await expect(
        uploadScore(request, score.repertoireId, file, {
          contentType: file.type,
          kind: 'part',
          signal: controller.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(fetchMock.mock.calls[2]?.[0]).toMatch(/pendingOnly=true$/);
      expect(fetchMock.mock.calls[2]?.[1]?.method).toBe('DELETE');
      const retry = new AbortController();
      await expect(
        uploadScore(request, score.repertoireId, file, {
          contentType: file.type,
          kind: 'part',
          signal: retry.signal,
          onPhase: (phase) => {
            if (phase === 'confirming') retry.abort();
          },
        }),
      ).resolves.toEqual(score);
      expect(fetchMock).toHaveBeenCalledTimes(6);
      expect(fetchMock.mock.calls[5]?.[0]).toMatch(/score-1\/complete$/);
    },
  );

  it('keeps a proxy upload rejection identifiable when the response is HTML', async () => {
    const file = new File(['pdf'], 'score.pdf', { type: 'application/pdf' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            scoreId: score.id,
            uploadUrl: 'https://uploads.example/part',
            method: 'PUT',
            headers: {},
          },
          201,
        ),
      )
      .mockResolvedValueOnce(new Response('<html>too large</html>', { status: 413 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      uploadScore(client(), score.repertoireId, file, { contentType: file.type, kind: 'part' }),
    ).rejects.toMatchObject({ status: 413 });
    expect(fetchMock.mock.calls[2]?.[0]).toMatch(/pendingOnly=true$/);
  });

  it('removes a pending score when its raw upload fails', async () => {
    const file = new File(['pdf'], 'score.pdf', { type: 'application/pdf' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            scoreId: score.id,
            storageKey: 'scores/score.pdf',
            uploadUrl: 'https://uploads.example/score.pdf',
            method: 'PUT',
            headers: {},
            fields: {},
            expiresAt: '2026-08-14T00:10:00Z',
          },
          201,
        ),
      )
      .mockResolvedValueOnce(new Response('upload failed', { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      uploadScore(client(), score.repertoireId, file, {
        contentType: file.type,
        kind: 'full',
      }),
    ).rejects.toThrow('악보 원본 업로드 실패 (500)');
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe('DELETE');
    expect(fetchMock.mock.calls[2]?.[0]).toMatch(/\/scores\/score-1\?pendingOnly=true$/);
  });

  it('deletes an annotation through its canonical endpoint', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await deleteAnnotation(client(), 'annotation-1');
    expect(fetchMock.mock.calls[0]?.[0]).toContain('/annotations/annotation-1');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('DELETE');
  });

  it('carries the measure-map revision into the next write and omits UI-only region ids', async () => {
    const current = {
      id: 'map-1',
      scoreId: score.id,
      revision: 4,
      regions: [{ page: 1, measureNumber: 1, rect: { x: 0, y: 0, w: 0.5, h: 0.2 } }],
      measureNumberOffset: 0,
      updatedAt: '2026-08-14T00:00:00Z',
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(current))
      .mockResolvedValueOnce(jsonResponse({ ...current, revision: 5 }));
    vi.stubGlobal('fetch', fetchMock);

    const loaded = await getMeasureMap(client(), score.id);
    expect(loaded?.revision).toBe(4);
    if (!loaded) throw new Error('measure map fixture was not loaded');
    await putMeasureMap(client(), loaded.map, loaded.revision);

    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(
      JSON.stringify({
        expectedRevision: 4,
        regions: current.regions,
        measureNumberOffset: 0,
      }),
    );
  });

  it('starts an OMR job with the current map revision and converts only a completed draft', async () => {
    const draft = {
      id: 'omr-1',
      scoreId: score.id,
      requestedById: 'leader-1',
      expectedMeasureMapRevision: 4,
      status: 'succeeded' as const,
      regions: [{ page: 1, measureNumber: 1, rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.1 } }],
      warnings: ['best effort'],
      error: null,
      createdAt: '2026-08-15T00:00:00Z',
      updatedAt: '2026-08-15T00:00:01Z',
    };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(draft, 202));
    vi.stubGlobal('fetch', fetchMock);

    await expect(createOmrDraft(client(), score.id, 4)).resolves.toEqual(draft);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ expectedMeasureMapRevision: 4 }),
    );
    expect(measureMapFromOmrDraft(draft)).toEqual({
      scoreId: score.id,
      measureNumberOffset: 0,
      regions: [{ id: 'omr-1:0', ...draft.regions[0]! }],
      updatedAt: draft.updatedAt,
    });
    expect(() => measureMapFromOmrDraft({ ...draft, status: 'running' })).toThrow(
      '완료되지 않은 OMR 작업',
    );
  });

  it('lists annotation revisions and sends expectedRevision on update', async () => {
    const annotation = {
      id: 'annotation-1',
      scoreId: score.id,
      authorId: 'user-1',
      scope: 'private',
      revision: 2,
      data: {
        kind: 'text',
        page: 1,
        measureNumber: 3,
        payload: { x: 0.2, y: 0.4, text: 'crescendo' },
      },
      createdAt: '2026-08-14T00:00:00Z',
      updatedAt: '2026-08-14T00:00:00Z',
    } as const;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse([annotation]))
      .mockResolvedValueOnce(jsonResponse({ ...annotation, revision: 3 }));
    vi.stubGlobal('fetch', fetchMock);

    const [loaded] = await listAnnotations(client(), score.id);
    if (!loaded) throw new Error('annotation fixture was not loaded');
    const updated = await updateAnnotation(client(), loaded);

    expect(updated.revision).toBe(3);
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(
      JSON.stringify({ expectedRevision: 2, data: annotation.data }),
    );
  });

  it('lists visible annotations across every score in a repertoire', async () => {
    const record = {
      id: 'annotation-cross-part',
      scoreId: 'score-2',
      authorId: 'user-1',
      scope: 'project',
      revision: 1,
      data: {
        kind: 'text',
        page: 1,
        measureNumber: 12,
        payload: { anchorType: 'measure', text: 'shared bowing' },
      },
      createdAt: '2026-08-14T00:00:00Z',
      updatedAt: '2026-08-14T00:00:00Z',
    } as const;
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse([record]));
    vi.stubGlobal('fetch', fetchMock);

    await expect(listRepertoireAnnotations(client(), 'repertoire-1')).resolves.toEqual([
      expect.objectContaining({ scoreId: 'score-2', measureNumber: 12 }),
    ]);
    expect(fetchMock.mock.calls[0]?.[0]).toContain('/repertoire/repertoire-1/annotations');
  });
});
