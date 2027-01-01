import type { PracticeDefaults } from './practiceDefaults';

interface SettingsDraft {
  userId: string;
  entry: string;
  tapMode: PracticeDefaults['tapMode'];
  countIn: 1 | 2;
  volume: number;
  beatHaptics: boolean;
  visualOffsetInput: string;
}

// Only the five device controls can outlive a blocked session recheck. Never
// copy account fields, deletion confirmations, or password inputs into this object.
let editing: SettingsDraft | undefined;
let interrupted: SettingsDraft | undefined;

export function trackSettingsDraft(draft: SettingsDraft) {
  editing = draft;
  return () => {
    if (editing === draft) editing = undefined;
  };
}

export function suspendSettings(userId: string | undefined) {
  interrupted = editing?.userId === userId ? editing : undefined;
}

export function readInterruptedSettings(userId: string | undefined, entry: string) {
  if (interrupted && interrupted.userId === userId && interrupted.entry === entry)
    return interrupted;
}

export function discardInterruptedSettings() {
  interrupted = undefined;
}
