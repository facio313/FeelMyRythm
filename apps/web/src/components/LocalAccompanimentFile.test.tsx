import { fireEvent, render, screen, cleanup } from '@testing-library/react';
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import type { TempoMap } from '@feelmyrythm/core';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LocalScore } from '../lib/localDb';
import { LocalAccompanimentFile } from './LocalAccompanimentFile';

const storage = vi.hoisted(() => ({ getTempoMap: vi.fn(), setLocalScoreAccompaniment: vi.fn() }));
vi.mock('../lib/localDb', () => ({ localDb: storage }));

function sampleXml(part: string) {
  return `<score-partwise><part-list><score-part id="p"><part-name>${part}</part-name></score-part></part-list>
    <part id="p"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
    <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>`;
}

function mount(existing = false) {
  const edit = vi.fn();
  const base: LocalScore = {
    id: 'piece',
    kind: 'full',
    mimeType: 'application/pdf',
    blob: new Blob(['pdf']),
    name: '곡.pdf',
    repertoireItemId: 'item',
    updatedAt: '2026-12-30',
    ...(existing
      ? {
          tempoMapId: 'map',
          accompanimentRevision: 'first',
          accompaniment: { name: '기존.xml', xml: new Blob([sampleXml('Bass')]) },
        }
      : {}),
  };
  let revision = 1;
  storage.setLocalScoreAccompaniment.mockImplementation(
    async (
      _id: string,
      source: LocalScore['accompaniment'],
      map: TempoMap | undefined,
      expected: LocalScore,
    ) => ({
      ...expected,
      accompaniment: source,
      tempoMapId: map?.id ?? expected.tempoMapId,
      accompanimentRevision: 'r' + ++revision,
    }),
  );
  storage.getTempoMap.mockResolvedValue({
    ...createDefaultTempoMap(),
    id: 'map',
    totalMeasures: 8,
  });
  function Viewer() {
    const [score, setScore] = useState(base);
    return <LocalAccompanimentFile score={score} playing={false} onSave={setScore} onEdit={edit} />;
  }
  render(<Viewer />);
  fireEvent.click(screen.getByText(/^반주 파일 (연결|· 기존)/));
  const select = () =>
    fireEvent.change(screen.getByLabelText('연결할 반주 파일'), {
      target: { files: [new File([sampleXml('Piano')], '새 반주.xml')] },
    });
  return { select, edit };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('File', NodeFile);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('surfaces first-time map defaults and gives direct access to the linked map', async () => {
  const { select, edit } = mount();
  select();
  expect(await screen.findByText(/템포 표시가 없어 4분음표 기준 100 BPM/)).toBeVisible();
  expect(screen.getByText('새 템포맵 · 1마디 · 시작 100 BPM · 4/4')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '연결한 템포맵 검토·수정' }));
  expect(edit).toHaveBeenCalledOnce();
  expect(storage.setLocalScoreAccompaniment).toHaveBeenCalledOnce();
});

it('keeps the previous file during comparison, supports cancellation and restores it after replacement', async () => {
  const { select } = mount(true);
  select();
  await screen.findByRole('heading', { name: '새 반주.xml으로 교체할까요?' });
  expect(screen.getByText(/이전 반주 · Bass 1마디/)).toBeVisible();
  expect(screen.getByText(/기존 맵과 반주의 마디 수가 다릅니다/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '교체 취소' }));
  expect(storage.setLocalScoreAccompaniment).not.toHaveBeenCalled();
  expect(screen.getByText('반주 파일 · 기존.xml')).toBeVisible();
  select();
  fireEvent.click(await screen.findByRole('button', { name: '이 파일로 교체' }));
  await screen.findByText('반주 파일 · 새 반주.xml');
  fireEvent.click(screen.getByRole('button', { name: '이전 반주로 되돌리기' }));
  await screen.findByText('반주 파일 · 기존.xml');
  expect(storage.setLocalScoreAccompaniment).toHaveBeenLastCalledWith(
    'piece',
    expect.objectContaining({ name: '기존.xml' }),
    undefined,
    expect.objectContaining({ tempoMapId: 'map', accompanimentRevision: 'r2' }),
  );
});
