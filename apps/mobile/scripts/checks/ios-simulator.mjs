import { readFileSync } from 'node:fs';
import { argv, stdout } from 'node:process';
import { pathToFileURL } from 'node:url';

const iosRuntime = /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-(\d+)(?:-\d+){0,2}$/;
const deviceType = /^com\.apple\.CoreSimulator\.SimDeviceType\.(iPhone|iPad)(?:-[A-Za-z0-9-]+)?$/;

export function selectSimulator(catalog, family, supportedFamilies) {
  if (family !== 'iPhone' && family !== 'iPad') throw new Error('Select either iPhone or iPad');
  if (!Array.isArray(supportedFamilies) || !supportedFamilies.includes(family === 'iPhone' ? 1 : 2))
    throw new Error('The built app does not support ' + family);

  let choice;
  for (const [runtime, devices] of Object.entries(catalog?.devices ?? {})) {
    const match = iosRuntime.exec(runtime);
    if (!match || Number(match[1]) < 15 || !Array.isArray(devices)) continue;
    for (const device of devices) {
      // Display names can be edited. Never use an existing simulator's name or UDID.
      const model = device?.deviceTypeIdentifier;
      if (
        device?.isAvailable !== true ||
        typeof model !== 'string' ||
        deviceType.exec(model)?.[1] !== family
      )
        continue;
      if (!choice || runtime.localeCompare(choice.runtime, 'en', { numeric: true }) > 0)
        choice = { runtime, model };
    }
  }
  if (!choice) throw new Error('An available iOS 15 or newer ' + family + ' simulator is required');
  return choice;
}

if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) {
  const { runtime, model } = selectSimulator(
    JSON.parse(readFileSync(0, 'utf8')),
    argv[2],
    JSON.parse(argv[3]),
  );
  stdout.write(runtime + ' ' + model + '\n');
}
