import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveFile } from './fileExport';

const state = vi.hoisted(() => ({
  available: vi.fn(() => true),
  begin: vi.fn(async () => ({ id: 'transaction' })),
  append: vi.fn(async (_options: { id: string; data: string }) => undefined),
  save: vi.fn(async () => ({ saved: true })),
  discard: vi.fn(async () => undefined),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: state.available },
  registerPlugin: () => state,
}));

describe('native file export', () => {
  beforeEach(() => vi.clearAllMocks());

  it('transfers bounded chunks without changing the bytes or exposing a path', async () => {
    const bytes = Uint8Array.from({ length: 390_001 }, (_, i) => i % 256);
    await expect(saveFile(new Blob([bytes]), '../내 기록.PDF')).resolves.toBe('saved');
    expect(state.begin).toHaveBeenCalledWith({ name: '_내 기록.pdf', size: bytes.length });
    expect(state.append).toHaveBeenCalledTimes(2);
    const data = state.append.mock.calls
      .map(([part]) => {
        expect(part.data.length).toBeLessThanOrEqual(256 * 1024);
        return atob(part.data);
      })
      .join('');
    expect(data.length).toBe(bytes.length);
    expect(bytes.every((value, index) => data.charCodeAt(index) === value)).toBe(true);
    expect(state.save).toHaveBeenCalledWith({ id: 'transaction' });
    expect(state.discard).not.toHaveBeenCalled();
  });

  it('never opens a picker after an owner change and discards a partial copy', async () => {
    const controller = new AbortController();
    state.append.mockImplementationOnce(async () => {
      controller.abort();
    });
    await expect(saveFile(new Blob(['a']), '악보.musicxml', controller.signal)).resolves.toBe(
      'cancelled',
    );
    expect(state.save).not.toHaveBeenCalled();
    expect(state.discard).toHaveBeenCalledWith({ id: 'transaction' });
  });

  it('reports picker cancellation separately from a write failure', async () => {
    state.save.mockResolvedValueOnce({ saved: false });
    await expect(saveFile(new Blob(['{}']), '지도.json')).resolves.toBe('cancelled');
    state.append.mockRejectedValueOnce(new Error('no space'));
    await expect(saveFile(new Blob(['abc']), '악장.zip')).rejects.toThrow('no space');
    expect(state.discard).toHaveBeenCalledOnce();
    expect(state.save).toHaveBeenCalledOnce();
  });

  it('discards a failed picker transfer and allows a new attempt with the same Unicode name', async () => {
    const name = '악장'.repeat(40) + '.MUSICXML';
    const file = new Blob(['<?xml version="1.0"?><score-partwise/>']);
    state.save.mockRejectedValueOnce(new Error('provider unavailable'));
    await expect(saveFile(file, name)).rejects.toThrow('provider unavailable');
    expect(state.discard).toHaveBeenCalledWith({ id: 'transaction' });
    state.begin.mockResolvedValueOnce({ id: 'new-transfer' });
    await expect(saveFile(file, name)).resolves.toBe('saved');
    expect(state.begin).toHaveBeenLastCalledWith({
      name: '악장'.repeat(30) + '.musicxml',
      size: file.size,
    });
    expect(state.save).toHaveBeenLastCalledWith({ id: 'new-transfer' });
    expect(state.discard).toHaveBeenCalledOnce();
  });

  it('rejects unsupported files before starting a transfer', async () => {
    await expect(saveFile(new Blob(['abc']), '악장.apk')).rejects.toThrow(/형식/);
    await expect(saveFile(new Blob([]), '악장.zip')).rejects.toThrow(/비어/);
    state.available.mockReturnValueOnce(false);
    await expect(saveFile(new Blob(['abc']), '악장.zip')).rejects.toThrow(/업데이트/);
    expect(state.begin).not.toHaveBeenCalled();
  });
});
