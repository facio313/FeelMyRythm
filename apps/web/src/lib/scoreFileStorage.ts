import { requireConcertAHz } from '@feelmyrythm/audio';
import type { LocalScore, PracticeVersion } from './localDb';

type StoredFile = Blob | { fileBytes: ArrayBuffer; type: string };
type StoredCompanion = { name: string; xml: StoredFile };
export type StoredPracticeVersion = Omit<PracticeVersion, 'accompaniment'> & {
  accompaniment?: StoredCompanion;
};
export type StoredScore = Omit<LocalScore, 'blob' | 'accompaniment'> & {
  blob: StoredFile;
  accompaniment?: StoredCompanion;
};

// Some WebKit profiles can persist ArrayBuffers but reject Blob/File values in IndexedDB.
let bytesRequired = false;
export async function writeScoreFiles<T>(write: (bytes: boolean) => Promise<T>): Promise<T> {
  if (bytesRequired) return write(true);
  try {
    return await write(false);
  } catch (error) {
    if (!(
      error instanceof DOMException &&
      error.name === 'UnknownError' &&
      /preparing Blob\/File data/i.test(error.message)
    ))
      throw error;
    const result = await write(true);
    bytesRequired = true;
    return result;
  }
}

function readFile(file: StoredFile): Blob {
  return 'fileBytes' in file ? new Blob([file.fileBytes], { type: file.type }) : file;
}
async function storeFile(file: Blob, bytes: boolean): Promise<StoredFile> {
  return bytes ? { fileBytes: await file.arrayBuffer(), type: file.type } : file;
}
export async function storeCompanion(
  source: NonNullable<LocalScore['accompaniment']>,
  bytes: boolean,
): Promise<StoredCompanion> {
  return { name: source.name, xml: await storeFile(source.xml, bytes) };
}
function restoreCompanion(source: StoredCompanion): NonNullable<LocalScore['accompaniment']> {
  return { name: source.name, xml: readFile(source.xml) };
}
export async function storeScore(score: LocalScore, bytes: boolean): Promise<StoredScore> {
  if (!bytes) return score;
  const { blob, accompaniment, ...metadata } = score;
  return {
    ...metadata,
    blob: await storeFile(blob, true),
    ...(accompaniment ? { accompaniment: await storeCompanion(accompaniment, true) } : {}),
  };
}
export function restoreScore(score: StoredScore): LocalScore {
  const { blob, accompaniment, ...metadata } = score;
  return {
    ...metadata,
    blob: readFile(blob),
    ...(accompaniment ? { accompaniment: restoreCompanion(accompaniment) } : {}),
  };
}
export function restoreVersion(version: StoredPracticeVersion): PracticeVersion {
  const { accompaniment, ...metadata } = version;
  return {
    ...metadata,
    concertAHz: requireConcertAHz(version.concertAHz),
    ...(accompaniment ? { accompaniment: restoreCompanion(accompaniment) } : {}),
  };
}
