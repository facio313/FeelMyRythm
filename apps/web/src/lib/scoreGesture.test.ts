import { afterEach, expect, it, vi } from 'vitest';
import { boundaryAt, ensureDecodableImage, penSamples, ScoreGesture } from './scoreGesture';

const sample = (y: number, ms = 10, pointerId = 1) => ({
  clientX: 100,
  clientY: y,
  timeStamp: ms,
  pointerId,
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('accepts only a short, single contact that did not leave the tap radius', () => {
  const gesture = new ScoreGesture();
  gesture.begin(sample(90), false);
  gesture.move(sample(120));
  expect(gesture.finish(sample(90))).toBe(false);
  gesture.begin(sample(90), false);
  expect(gesture.finish(sample(90, 780))).toBe(false);
  gesture.begin(sample(90), false);
  gesture.begin(sample(90, 11, 2), false);
  expect(gesture.finish(sample(90, 40))).toBe(false);
  expect(gesture.finish(sample(90, 41, 2))).toBe(false);
  gesture.begin(sample(90), false);
  expect(gesture.finish(sample(92, 330))).toBe(true);
});

it('keeps coalesced vertical bends in screen pixels, rejecting a line split outside its row', () => {
  const box = new DOMRect(0, 0, 1000, 6800);
  const points = penSamples([], [sample(100), sample(103), sample(105), sample(101)], box);
  expect(points.map((point) => point.y)).toEqual([100, 103, 105, 101].map((y) => y / box.height));
  const row = { x: 0.1, y: 0.1, w: 0.8, h: 0.2 };
  expect(boundaryAt({ x: 0.5, y: 0.3 + 161 / box.height }, row, box.height)).toBeUndefined();
  expect(boundaryAt({ x: 0.5, y: 0.3 + 4 / box.height }, row, box.height)).toBe(0.5);
  expect(boundaryAt({ x: 0.1, y: 0.2 }, row, box.height)).toBeUndefined();
});

it('rejects undecodable photos before storage, cleans temporary URLs and allows a readable file', async () => {
  const decode = vi
    .fn()
    .mockRejectedValueOnce(new Error('unsupported'))
    .mockResolvedValue(undefined);
  vi.stubGlobal(
    'Image',
    class {
      decode = decode;
      naturalWidth = 200;
      naturalHeight = 100;
      removeAttribute = vi.fn();
    },
  );
  const revoke = vi.spyOn(URL, 'revokeObjectURL');
  const signal = new AbortController().signal;
  await expect(ensureDecodableImage(new Blob(['heic']), signal)).rejects.toThrow('JPEG');
  await expect(ensureDecodableImage(new Blob(['jpeg']), signal)).resolves.toBeUndefined();
  expect(revoke).toHaveBeenCalledTimes(2);
});
