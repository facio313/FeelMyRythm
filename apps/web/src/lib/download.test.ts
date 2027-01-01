import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadBlob } from './download';

const saveFile = vi.hoisted(() => vi.fn<() => Promise<'saved' | 'cancelled'>>());
vi.mock('@feelmyrythm/mobile', () => ({ nativeBridge: { native: true, saveFile } }));

describe('device file download', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    saveFile.mockReset();
  });
  it.each(['악보.pdf', '악장.zip', '원본.musicxml', '템포맵.json'])(
    'uses the system picker for %s',
    async (name) => {
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
      const file = new Blob(['file']);
      saveFile.mockResolvedValueOnce('saved');
      await expect(downloadBlob(file, name)).resolves.toBe('saved');
      expect(saveFile).toHaveBeenCalledWith(file, name, undefined);
      expect(click).not.toHaveBeenCalled();
    },
  );
  it('does not fall back to an unobservable WebView download on cancellation or failure', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
    const file = new Blob(['file']);
    saveFile.mockResolvedValueOnce('cancelled').mockRejectedValueOnce(new Error('device full'));
    await expect(downloadBlob(file, '악장.zip')).resolves.toBe('cancelled');
    await expect(downloadBlob(file, '악장.zip')).rejects.toThrow('device full');
    expect(click).not.toHaveBeenCalled();
  });
});
