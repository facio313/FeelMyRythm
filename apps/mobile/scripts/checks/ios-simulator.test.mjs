import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { execPath } from 'node:process';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { selectSimulator } from './ios-simulator.mjs';

const runtime = 'com.apple.CoreSimulator.SimRuntime.';
const model = 'com.apple.CoreSimulator.SimDeviceType.';
const phone = {
  name: 'Personal device',
  deviceTypeIdentifier: model + 'iPhone-16-Pro',
  isAvailable: true,
};
const tablet = {
  name: 'iPhone test case',
  deviceTypeIdentifier: model + 'iPad--10th-generation-',
  isAvailable: true,
};
const catalog = {
  devices: {
    [runtime + 'iOS-18-9']: [phone, tablet],
    [runtime + 'iOS-18-10']: [tablet],
    [runtime + 'iOS-26-1']: [{ ...tablet, isAvailable: false }, phone],
    [runtime + 'tvOS-26-2']: [phone, tablet],
  },
};

describe('iOS simulator selection', () => {
  it('waits for the complete simctl catalog when the pipe pauses between writes', async () => {
    const script = resolve(import.meta.dirname, 'ios-simulator.mjs');
    const run = promisify(execFile)(execPath, [script, 'iPhone', '[1,2]']);
    const input = JSON.stringify(catalog);
    run.child.stdin.write(input.slice(0, -1));
    const [{ stdout }] = await Promise.all([
      run,
      setTimeout(150).then(() => run.child.stdin.end(input.slice(-1))),
    ]);
    expect(stdout).toBe(runtime + 'iOS-26-1 ' + phone.deviceTypeIdentifier + '\n');
  });

  it('chooses an available iPhone by device type rather than its mutable name', () => {
    expect(selectSimulator(catalog, 'iPhone', [1, 2])).toEqual({
      runtime: runtime + 'iOS-26-1',
      model: phone.deviceTypeIdentifier,
    });
  });

  it('selects the newest usable iPad runtime numerically for the same build', () => {
    expect(selectSimulator(catalog, 'iPad', [1, 2])).toEqual({
      runtime: runtime + 'iOS-18-10',
      model: tablet.deviceTypeIdentifier,
    });
  });

  it.each(['', 'ipad', 'iPhone iPad', 'iPhone\n', 'all', '--help'])(
    'rejects an unlisted selection %j',
    (family) => {
      expect(() => selectSimulator(catalog, family, [1, 2])).toThrow(/Select either/);
    },
  );

  it('does not use phone compatibility mode for a tablet check', () => {
    expect(() => selectSimulator(catalog, 'iPad', [1])).toThrow(/does not support iPad/);
    expect(() => selectSimulator(catalog, 'iPhone', [2])).toThrow(/does not support iPhone/);
  });

  it('fails rather than falling back to a phone or unusable tablet', () => {
    const devices = {
      [runtime + 'iOS-14-8']: [tablet],
      [runtime + 'iOS-26-1']: [
        phone,
        { ...tablet, isAvailable: false },
        { ...tablet, deviceTypeIdentifier: model + 'iPad-Pro unexpected' },
        { name: 'iPad Pro', isAvailable: true },
      ],
    };
    expect(() => selectSimulator({ devices }, 'iPad', [1, 2])).toThrow(/iPad simulator/);
  });
});
