import type { DeviceCalibration } from './localDb';

const INSTALL_KEY = 'fmr.outputInstallation.v1';
const ROUTE_KEY = 'fmr.outputRoute.v1';
const activeKey = (ownerId?: string) =>
  'fmr.activeCalibration.v2.' + JSON.stringify(ownerId ?? null);

export interface ActiveCalibration {
  outputLabel: string;
  offsetMs: number;
  outputLatencySec?: number;
  serverCalibrationId?: string;
}

export function outputInstallation(): string {
  const previous = localStorage.getItem(INSTALL_KEY);
  if (previous) return previous;
  const id = crypto.randomUUID();
  localStorage.setItem(INSTALL_KEY, id);
  return id;
}

export function validCalibration(item: unknown): item is ActiveCalibration {
  if (!item || typeof item !== 'object') return false;
  return (
    'outputLabel' in item &&
    'offsetMs' in item &&
    typeof item.offsetMs === 'number' &&
    typeof item.outputLabel === 'string' &&
    !!item.outputLabel.trim() &&
    Number.isFinite(item.offsetMs) &&
    Math.abs(item.offsetMs) <= 1000 &&
    (!('outputLatencySec' in item) ||
      item.outputLatencySec === undefined ||
      (typeof item.outputLatencySec === 'number' &&
        Number.isFinite(item.outputLatencySec) &&
        item.outputLatencySec >= 0 &&
        item.outputLatencySec <= 1)) &&
    (!('serverCalibrationId' in item) ||
      item.serverCalibrationId === undefined ||
      (typeof item.serverCalibrationId === 'string' && !!item.serverCalibrationId.trim()))
  );
}

export const outputKey = (device: string, label: string, ownerId?: string) =>
  JSON.stringify([ownerId ?? null, device, label.trim().toLowerCase()]);

/** Pre-account server snapshots used a server UUID. Only known local records
 * had deterministic device:label ids, and they belong to guest storage. */
export function belongsToOutputOwner(item: DeviceCalibration, ownerId?: string): boolean {
  if (!validCalibration(item)) return false;
  if (item.ownerId !== undefined) return item.ownerId === (ownerId ?? null);
  return (
    !ownerId && item.id === item.deviceFingerprint + ':' + item.outputLabel.trim().toLowerCase()
  );
}

let monitored: MediaDevices | undefined;
function observeOutputChanges() {
  if (!navigator.mediaDevices?.addEventListener || monitored === navigator.mediaDevices) return;
  monitored = navigator.mediaDevices;
  monitored.addEventListener('devicechange', () => {
    try {
      localStorage.setItem(ROUTE_KEY, crypto.randomUUID());
      localStorage.setItem('fmr.bluetoothManualWireless', 'false');
      localStorage.setItem('fmr.bluetoothDetected', 'false');
      localStorage.setItem('fmr.bluetoothDetectionStatus', 'unknown');
    } catch {
      // Storage access can be disabled after the page has mounted.
    }
  });
}

/** Unscoped v1 offsets are not proof of a valid measurement for this output. */
export function readActiveCalibration(ownerId?: string): ActiveCalibration | null {
  try {
    observeOutputChanges();
    const raw = localStorage.getItem(activeKey(ownerId));
    if (!raw) return null;
    const item: unknown = JSON.parse(raw);
    return validCalibration(item) &&
      'route' in item &&
      'installation' in item &&
      typeof item.installation === 'string' &&
      item.route === localStorage.getItem(ROUTE_KEY) &&
      item.installation === localStorage.getItem(INSTALL_KEY) &&
      item.installation.length > 0
      ? item
      : null;
  } catch {
    return null;
  }
}

export function selectCalibration(item: ActiveCalibration | null, ownerId?: string) {
  observeOutputChanges();
  if (!item) {
    localStorage.removeItem(activeKey(ownerId));
    return;
  }
  if (!validCalibration(item)) throw new Error('보정값을 확인한 뒤 다시 측정하세요.');
  const { outputLabel, offsetMs, outputLatencySec, serverCalibrationId } = item;
  localStorage.setItem(
    activeKey(ownerId),
    JSON.stringify({
      outputLabel,
      offsetMs,
      outputLatencySec,
      serverCalibrationId,
      installation: outputInstallation(),
      route: localStorage.getItem(ROUTE_KEY),
    }),
  );
}
