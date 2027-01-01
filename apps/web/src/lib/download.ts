import { nativeBridge } from '@feelmyrythm/mobile';

export const usesDevicePicker = nativeBridge.native;
export const fileSaveError =
  '파일을 저장하지 못했습니다. 저장 공간과 폴더 권한을 확인한 뒤 다시 시도하세요.';

interface DownloadOptions {
  signal?: AbortSignal;
  /** A caller retaining a retry link also owns its URL. */
  url?: string;
  onRelease?: (release: () => void) => void;
}

/** The browser can only confirm dispatch. A native picker reports the actual result. */
export async function downloadBlob(
  blob: Blob,
  name: string,
  { signal, url, onRelease }: DownloadOptions = {},
): Promise<'saved' | 'cancelled' | 'requested'> {
  if (signal?.aborted) return 'cancelled';
  if (usesDevicePicker) return nativeBridge.saveFile(blob, name, signal);

  const href = url ?? URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = name;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    if (!url) {
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        window.clearTimeout(timer);
        URL.revokeObjectURL(href);
      };
      const timer = window.setTimeout(release, 30_000);
      onRelease?.(release);
    }
  }
  return 'requested';
}
