import { expect, it, vi } from 'vitest';
import { createWakeControl } from './wakeControl';

it('releases a late wake request after leaving the playing page', async () => {
  let acquired!: () => void;
  const keepAwake = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        acquired = resolve;
      }),
  );
  const allowSleep = vi.fn(async () => undefined);
  const wake = createWakeControl({ keepAwake, allowSleep });
  const start = wake.request(true);
  await Promise.resolve();
  const stop = wake.request(false);
  expect(allowSleep).not.toHaveBeenCalled();
  acquired();
  await Promise.all([start, stop]);
  expect(allowSleep).toHaveBeenCalledOnce();
});

it('retries a failed native release on resume and preserves a newer playback request', async () => {
  const keepAwake = vi.fn(async () => undefined);
  const allowSleep = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('busy'));
  const wake = createWakeControl({ keepAwake, allowSleep });
  await wake.request(true);
  await expect(wake.request(false)).rejects.toThrow('busy');
  await wake.resume();
  expect(allowSleep).toHaveBeenCalledTimes(2);
  await wake.request(true);
  const stop = wake.request(false);
  const resume = wake.request(true);
  await Promise.all([stop, resume]);
  expect(allowSleep).toHaveBeenCalledTimes(2);
  expect(keepAwake).toHaveBeenCalledTimes(2);
});
