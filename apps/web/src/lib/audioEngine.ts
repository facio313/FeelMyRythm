import { WebAudioEngine, type CancellableAudioEngine, type ClickKind } from '@feelmyrythm/audio';
import { nativeBridge } from '@feelmyrythm/mobile';

export interface ManagedAudioEngine extends CancellableAudioEngine {
  onStopped?: (() => void) | null;
  onInterrupted?: ((reason?: string) => void) | null;
  setVolume(volume: number): void;
  dispose(): Promise<void>;
  scheduleClick(atAudioTime: number, kind: ClickKind): void;
}

export function createPlatformAudioEngine(
  volume = 0.8,
  pitched = false,
  latencyHint: AudioContextLatencyCategory = 'interactive',
): ManagedAudioEngine {
  // Foreground score accompaniment needs clicks and tones on one Web Audio clock.
  if (pitched) return new WebAudioEngine({ volume });
  const nativeEngine = nativeBridge.createAudioEngine?.({ volume });
  return nativeEngine ?? new WebAudioEngine({ volume, latencyHint });
}
