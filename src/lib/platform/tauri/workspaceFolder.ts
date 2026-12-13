import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { WorkspaceFolderAdapter } from '../types';

function message(e: unknown): string {
  return e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e);
}

const call = async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw new Error(message(e));
  }
};

export const tauriWorkspaceFolderAdapter: WorkspaceFolderAdapter = {
  supported: true,
  pickFolder: () => call<string | null>('workspace_pick_folder'),
  read: (root) => call('workspace_read', { root }),
  write: (root, write, remove) => call('workspace_write', { root, write, remove }),
  async watch(root, onChange) {
    const stop = await listen<string>('workspace://changed', (e) => {
      if (e.payload === root) onChange();
    });
    await call('workspace_watch', { root });
    return stop;
  },
  unlink: (root) => call('workspace_unlink', { root }),
};
