import { invoke } from '@tauri-apps/api/core';

export interface UpdateInfo {
  configured: boolean;
  currentVersion: string;
  available: boolean;
  version?: string | null;
  notes?: string | null;
}

function message(e: unknown): string {
  return e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e);
}

/** Desktop auto-update (Rust commands; see src-tauri/src/commands/update_commands.rs). */
export const tauriUpdates = {
  async check(): Promise<UpdateInfo> {
    try {
      return await invoke<UpdateInfo>('check_for_update');
    } catch (e) {
      throw new Error(message(e));
    }
  },
  async install(): Promise<void> {
    try {
      await invoke('install_update');
    } catch (e) {
      throw new Error(message(e));
    }
  },
};
