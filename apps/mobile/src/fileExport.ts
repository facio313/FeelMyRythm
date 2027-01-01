import { Capacitor, registerPlugin } from '@capacitor/core';

interface FileExportPlugin {
  begin(options: { name: string; size: number }): Promise<{ id: string }>;
  append(options: { id: string; data: string }): Promise<void>;
  save(options: { id: string }): Promise<{ saved: boolean }>;
  discard(options: { id: string }): Promise<void>;
}

const FileExport = registerPlugin<FileExportPlugin>('FileExport');

// Limit the wire representation to 256 KiB per bridge message.
const chunkBytes = 192 * 1024;

function exportName(name: string): string {
  const extension = /\.(pdf|musicxml|json|zip)$/i.exec(name)?.[0];
  if (!extension) throw new Error('내보내기 파일 형식을 확인할 수 없습니다.');
  const stem = name
    .slice(0, -extension.length)
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, '_')
    .replace(/^[.\s]+|[.\s]+$/gu, '');
  return (Array.from(stem).slice(0, 60).join('') || 'FeelMyRythm') + extension.toLowerCase();
}

async function encode(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

export async function saveFile(
  blob: Blob,
  name: string,
  signal?: AbortSignal,
): Promise<'saved' | 'cancelled'> {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('FileExport'))
    throw new Error('기기 파일 저장을 지원하는 앱으로 업데이트해 주세요.');
  if (blob.size === 0) throw new Error('저장할 파일이 비어 있습니다.');
  if (signal?.aborted) return 'cancelled';
  const { id } = await FileExport.begin({ name: exportName(name), size: blob.size });
  let finished = false;
  try {
    for (let offset = 0; offset < blob.size; offset += chunkBytes) {
      if (signal?.aborted) return 'cancelled';
      const data = await encode(blob.slice(offset, offset + chunkBytes));
      if (signal?.aborted) return 'cancelled';
      await FileExport.append({ id, data });
    }
    if (signal?.aborted) return 'cancelled';
    const { saved } = await FileExport.save({ id });
    finished = true;
    return saved ? 'saved' : 'cancelled';
  } finally {
    if (!finished) await FileExport.discard({ id });
  }
}
