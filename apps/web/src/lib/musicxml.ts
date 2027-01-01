import { parseScoreDocument } from './musicxml-elements';
import { alignPartwiseMeasures } from './musicxml-measure-alignment';
import { renderedMusicXmlRegions, type ScoreRegion } from './musicxml-layout';
export { musicXmlToTempoMap } from './musicxml-tempo';
import { unzip, unzipSync, type UnzipFileInfo } from 'fflate';

const MAX_MUSIC_XML_BYTES = 50 * 1024 * 1024;
const MAX_CONTAINER_BYTES = 64 * 1024;
const MAX_ARCHIVE_ENTRIES = 2048;
export const MUSIC_XML_FILES = '.musicxml,.xml,.mxl,.musicmxl';
export const isMusicXmlName = (name: string): boolean =>
  /\.(?:musicxml|xml|mxl|musicmxl)$/i.test(name);

export async function isCompressedMusicXml(file: File): Promise<boolean> {
  const filename = file.name.toLowerCase();
  if (!filename.endsWith('.musicmxl')) return filename.endsWith('.mxl');
  const signature = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return signature[0] === 0x50 && signature[1] === 0x4b && signature[2] === 3 && signature[3] === 4;
}

function readUtf8(bytes: Uint8Array): string {
  const guidance =
    'MusicXML을 UTF-8로 다시 내보내 주세요. 한글 제목과 파트명을 그대로 유지할 수 있습니다.';
  let xml: string;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(guidance);
  }
  const declared = /^\s*<\?xml\s+[^?]*\bencoding\s*=\s*['"]([^'"]+)['"]/iu.exec(xml)?.[1];
  if (xml.includes('\0') || xml.includes('\uFFFD') || (declared && !/^utf-?8$/iu.test(declared)))
    throw new Error(guidance);
  return xml;
}

async function decodeMusicXml(bytes: Uint8Array): Promise<string> {
  const entries = new Map<string, UnzipFileInfo>();
  // Inspect the central directory without inflating images, audio or other scores.
  unzipSync(bytes, {
    filter(entry) {
      if (entries.size >= MAX_ARCHIVE_ENTRIES || entries.has(entry.name)) {
        throw new Error('MXL 항목이 너무 많거나 파일 이름이 중복됩니다.');
      }
      entries.set(entry.name, entry);
      return false;
    },
  });
  const extract = (name: string, limit: number): Promise<string> => {
    const entry = entries.get(name);
    if (!entry) throw new Error('MXL에 지정된 MusicXML 파일이 없습니다.');
    if (entry.originalSize > limit)
      throw new Error(
        `MXL 압축 해제 크기 제한을 초과했습니다. ${entry.originalSize.toLocaleString()}바이트 중 최대 ${limit.toLocaleString()}바이트까지 읽을 수 있습니다. 파트를 나눠 주세요.`,
      );
    if (entry.originalSize > entry.size * 100)
      throw new Error(
        'MXL 압축률이 100배를 넘습니다. 압축하지 않은 표준 MusicXML(.musicxml)로 다시 내보내 주세요.',
      );
    return new Promise((resolve, reject) => {
      unzip(bytes, { filter: (file) => file.name === name }, (error, files) => {
        if (error) reject(error);
        else {
          try {
            resolve(readUtf8(files[name]!));
          } catch (reason) {
            reject(reason instanceof Error ? reason : new Error('MusicXML을 읽을 수 없습니다.'));
          }
        }
      });
    });
  };
  let target = [...entries.keys()].find(
    (name) => !/^META-INF\//i.test(name) && /\.(musicxml|xml)$/i.test(name),
  );
  if (entries.has('META-INF/container.xml')) {
    const containerXml = new DOMParser().parseFromString(
      await extract('META-INF/container.xml', MAX_CONTAINER_BYTES),
      'application/xml',
    );
    if (containerXml.querySelector('parsererror')) {
      throw new Error('MXL container.xml 문법을 확인해 주세요.');
    }
    target =
      containerXml.getElementsByTagNameNS('*', 'rootfile')[0]?.getAttribute('full-path') ??
      undefined;
  }
  if (!target || /^META-INF\//i.test(target)) throw new Error('MXL에 MusicXML 악보가 없습니다.');
  return extract(target, MAX_MUSIC_XML_BYTES);
}

export async function readMusicXml(file: File): Promise<string> {
  if (file.size > MAX_MUSIC_XML_BYTES)
    throw new Error(
      `MusicXML 파일은 50 MiB(${MAX_MUSIC_XML_BYTES.toLocaleString('ko-KR')}바이트) 이하여야 합니다. 현재 ${file.size.toLocaleString('ko-KR')}바이트입니다. 파트를 나눠 주세요.`,
    );
  if (await isCompressedMusicXml(file)) {
    return decodeMusicXml(new Uint8Array(await file.arrayBuffer()));
  }
  return readUtf8(new Uint8Array(await file.arrayBuffer()));
}

export async function renderMusicXml(
  container: HTMLElement,
  xml: string,
  signal: AbortSignal,
  onError: (error: unknown) => void,
  onLayout?: (regions: ScoreRegion[], warnings: string[]) => void,
  layout: 'flow' | 'fixed-960' = 'flow',
): Promise<void> {
  const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay');
  if (signal.aborted) return;
  const surface = document.createElement('div');
  const fixed = layout === 'fixed-960';
  if (fixed) {
    // Engrave once in score space. All normalized overlays then share the same line breaks.
    surface.style.width = '960px';
    surface.style.transformOrigin = 'top left';
    container.dataset.scoreLayout = layout;
  }
  container.replaceChildren(surface);
  const renderer = new OpenSheetMusicDisplay(surface, {
    // OSMD 2.1.2 has no dispose(): its window resize listener cannot be removed.
    autoResize: false,
    backend: 'svg',
    drawingParameters: 'compacttight',
  });
  let frame: number | undefined;
  let observer: ResizeObserver | undefined;
  const cleanup = () => {
    signal.removeEventListener('abort', cleanup);
    observer?.disconnect();
    if (frame !== undefined) cancelAnimationFrame(frame);
    renderer.clear();
    surface.remove();
    if (fixed && !container.firstElementChild) {
      delete container.dataset.scoreLayout;
      container.style.removeProperty('height');
    }
  };
  signal.addEventListener('abort', cleanup, { once: true });
  try {
    const root = parseScoreDocument(xml);
    const warnings = new Set<string>();
    alignPartwiseMeasures(root, (message) => warnings.add(message));
    // OSMD treats a declaration-free string as a URL. A validated Document is always local XML.
    await renderer.load(root.ownerDocument);
    if (signal.aborted) {
      // load() may finish after cleanup and repopulate the instance's sheet.
      renderer.clear();
      return;
    }
    const fit = () => {
      const scale = container.clientWidth / 960;
      const height = surface.offsetHeight * scale;
      surface.style.transform = `scale(${scale})`;
      container.style.height = `${height}px`;
    };
    const render = () => {
      renderer.render();
      const pageSurface = fixed ? surface : container.closest<HTMLElement>('.score-page-surface');
      if (onLayout && pageSurface) {
        const regions = renderedMusicXmlRegions(renderer, surface, pageSurface);
        if (fixed) fit();
        onLayout(regions, [...warnings]);
      } else if (fixed) fit();
    };
    render();
    let width = container.clientWidth;
    observer = new ResizeObserver(() => {
      if (signal.aborted || container.clientWidth === width) return;
      width = container.clientWidth;
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (signal.aborted) return;
        try {
          if (fixed) fit();
          else render();
        } catch (error) {
          cleanup();
          onError(error);
        }
      });
    });
    observer.observe(container);
  } catch (error) {
    cleanup();
    throw error;
  }
}
