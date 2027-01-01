import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScoreRecord } from '../lib/scoreApi';
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { strToU8, zipSync } from 'fflate';
import {
  localScoreFromRemote,
  mergeRemoteScoreMetadata,
  omrDraftCreationEnabled,
} from './ScoresPage';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('remote score normalization', () => {
  it('opens truncated server XML and MXL while retaining the stored display name', async () => {
    vi.stubGlobal('Blob', NodeBlob);
    vi.stubGlobal('File', NodeFile);
    const xml = '<score-partwise><part id="P1"><measure number="1"/></part></score-partwise>';
    const packed = zipSync({ 'score.xml': strToU8(xml) });
    for (const length of [179, 180, 181, 255]) {
      for (const [suffix, contentType, payload] of [
        ['.xml', 'text/xml', xml],
        ['.mxl', 'application/zip', new Uint8Array(packed)],
      ] as const) {
        for (const name of ['악'.repeat(180), 'A'.repeat(length - 4) + suffix]) {
          const score = await localScoreFromRemote(
            {
              id: 'stored',
              repertoireId: 'piece',
              filename: name,
              kind: 'full',
              instrument: '',
              contentType,
              sizeBytes: payload.length,
              uploadStatus: 'ready',
              createdAt: '2026-12-30',
              updatedAt: '2026-12-30',
            },
            new Blob([payload]),
          );
          expect(score.name).toBe(name);
          expect(score.mimeType).toBe('application/vnd.recordare.musicxml+xml');
          expect(await score.blob.text()).toBe(xml);
        }
      }
    }
  });

  it('does not treat unrelated XML as a legacy score', async () => {
    vi.stubGlobal('Blob', NodeBlob);
    vi.stubGlobal('File', NodeFile);
    await expect(
      localScoreFromRemote(
        {
          id: 'stored',
          repertoireId: 'piece',
          filename: 'A'.repeat(180),
          kind: 'full',
          instrument: '',
          contentType: 'text/xml',
          sizeBytes: 8,
          uploadStatus: 'ready',
          createdAt: '2026-12-30',
          updatedAt: '2026-12-30',
        },
        new Blob(['<data/>']),
      ),
    ).rejects.toThrow('MusicXML');
  });

  it('does not try to unzip an already-normalized MXL snapshot after metadata changes', async () => {
    const record: ScoreRecord = {
      id: 'score-mxl',
      repertoireId: 'repertoire-mxl',
      kind: 'part',
      instrument: 'Violin',
      filename: 'part.mxl',
      contentType: 'application/zip',
      sizeBytes: 42,
      uploadStatus: 'ready',
      createdAt: '2026-08-14T00:00:00.000Z',
      updatedAt: '2026-08-14T01:00:00.000Z',
    };
    const normalized = new Blob(['<score-partwise />'], {
      type: 'application/vnd.recordare.musicxml+xml',
    });

    const score = mergeRemoteScoreMetadata(record, {
      id: record.id,
      repertoireItemId: record.repertoireId,
      name: record.filename,
      kind: 'full',
      mimeType: normalized.type,
      blob: normalized,
      updatedAt: record.createdAt,
    });

    expect(score.blob).toBe(normalized);
    expect(score.mimeType).toBe('application/vnd.recordare.musicxml+xml');
    expect(score.name).toBe('part.mxl');
  });
});

describe('OMR runtime availability', () => {
  it.each(['true', 'false'])('honors the selected server under managed-local=%s', (managed) => {
    vi.stubEnv('VITE_FMR_MANAGED_LOCAL_SSO', managed);
    expect(omrDraftCreationEnabled({ omrEnabled: true })).toBe(true);
    expect(omrDraftCreationEnabled({ omrEnabled: false })).toBe(false);
    expect(omrDraftCreationEnabled({})).toBe(false);
  });
});
