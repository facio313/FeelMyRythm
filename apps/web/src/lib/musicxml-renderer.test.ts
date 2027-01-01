import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderMusicXml } from './musicxml';

const osmd = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('opensheetmusicdisplay', () => ({
  OpenSheetMusicDisplay: class {
    constructor(...args: unknown[]) {
      return osmd.create(...args) as object;
    }
  },
}));

let resize: () => void;
let width: number;
let frames: Map<number, FrameRequestCallback>;
const disconnect = vi.fn();

beforeEach(() => {
  osmd.create.mockReset();
  disconnect.mockClear();
  width = 800;
  frames = new Map();
  let frameId = 0;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function makeRenderer(load: (xml: Document) => Promise<void> = async () => undefined) {
  return { load: vi.fn(load), render: vi.fn(), clear: vi.fn() };
}

describe('MusicXML rendering lifetime', () => {
  it('owns width-only resize work and releases the observer, frame and sheet on abort', async () => {
    const renderer = makeRenderer();
    osmd.create.mockReturnValue(renderer);
    const container = document.createElement('div');
    const controller = new AbortController();
    await renderMusicXml(container, '<score-partwise/>', controller.signal, vi.fn());
    expect(osmd.create).toHaveBeenCalledWith(
      container.firstElementChild,
      expect.objectContaining({ autoResize: false }),
    );
    expect(renderer.load.mock.calls[0]?.[0]).toBeInstanceOf(Document);
    expect(renderer.load.mock.calls[0]?.[0].documentElement.localName).toBe('score-partwise');
    expect(renderer.render).toHaveBeenCalledTimes(1);
    resize();
    expect(frames.size).toBe(0);
    width = 400;
    resize();
    width = 500;
    resize();
    expect(frames.size).toBe(1);
    const [id, callback] = [...frames][0]!;
    frames.delete(id);
    callback(0);
    expect(renderer.render).toHaveBeenCalledTimes(2);
    width = 300;
    resize();
    controller.abort();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(0);
    expect(renderer.clear).toHaveBeenCalledTimes(1);
    expect(container.childElementCount).toBe(0);
  });

  it('keeps an annotated layout on identical systems while zooming and rotating', async () => {
    const renderer = makeRenderer();
    osmd.create.mockReturnValue(renderer);
    const container = document.createElement('div');
    const controller = new AbortController();
    await renderMusicXml(
      container,
      '<score-partwise/>',
      controller.signal,
      vi.fn(),
      undefined,
      'fixed-960',
    );
    const surface = container.firstElementChild as HTMLElement;
    expect(surface.style.width).toBe('960px');
    for (const target of [320, 960, 1440]) {
      width = target;
      resize();
      const [id, callback] = [...frames][0]!;
      frames.delete(id);
      callback(0);
      expect(surface.style.transform).toBe(`scale(${target / 960})`);
    }
    expect(renderer.render).toHaveBeenCalledTimes(1);
    controller.abort();
    expect(container.style.height).toBe('');
    expect(container.childElementCount).toBe(0);
  });

  it('cannot overwrite a new score when an aborted load completes late', async () => {
    let finish!: () => void;
    const old = makeRenderer(
      vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      ),
    );
    const current = makeRenderer();
    osmd.create.mockReturnValueOnce(old).mockReturnValueOnce(current);
    const container = document.createElement('div');
    const first = new AbortController();
    const oldLoad = renderMusicXml(container, '<score-partwise id="old"/>', first.signal, vi.fn());
    await vi.waitFor(() => expect(old.load).toHaveBeenCalled());
    first.abort();
    const second = new AbortController();
    await renderMusicXml(container, '<score-partwise id="new"/>', second.signal, vi.fn());
    const surface = container.firstElementChild;
    finish();
    await oldLoad;
    expect(old.render).not.toHaveBeenCalled();
    expect(current.render).toHaveBeenCalledTimes(1);
    expect(container.firstElementChild).toBe(surface);
    expect(old.clear).toHaveBeenCalledTimes(2);
    second.abort();
  });

  it('does not construct a renderer for an already cancelled request', async () => {
    const controller = new AbortController();
    controller.abort();
    await renderMusicXml(
      document.createElement('div'),
      '<score-partwise id="old"/>',
      controller.signal,
      vi.fn(),
    );
    expect(osmd.create).not.toHaveBeenCalled();
  });

  it('releases a failed load and reports resize rendering failures', async () => {
    const failed = makeRenderer(
      vi.fn(async () => {
        throw new Error('invalid XML');
      }),
    );
    osmd.create.mockReturnValueOnce(failed);
    const controller = new AbortController();
    const container = document.createElement('div');
    await expect(
      renderMusicXml(container, '<score-partwise id="invalid"/>', controller.signal, vi.fn()),
    ).rejects.toThrow('invalid XML');
    expect(failed.clear).toHaveBeenCalledTimes(1);
    expect(container.childElementCount).toBe(0);
    const renderer = makeRenderer();
    osmd.create.mockReturnValueOnce(renderer);
    const onError = vi.fn();
    await renderMusicXml(container, '<score-partwise id="valid"/>', controller.signal, onError);
    renderer.render.mockImplementationOnce(() => {
      throw new Error('resize failed');
    });
    width = 400;
    resize();
    [...frames.values()][0]!(0);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'resize failed' }));
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(container.childElementCount).toBe(0);
  });
});
