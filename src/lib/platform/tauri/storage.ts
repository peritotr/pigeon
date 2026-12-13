import { invoke } from '@tauri-apps/api/core';
import type { StorageAdapter } from '../types';
import { StorageError } from '../types';
import type { Collection, Environment, HistoryEntry, SavedRequest } from '../../../types/workspace';

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    const message = e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e);
    throw new StorageError(message);
  }
}

export const tauriStorageAdapter: StorageAdapter = {
  listCollections: () => call<Collection[]>('db_list_collections'),
  saveCollection: (collection) => call('db_save_collection', { collection }),
  deleteCollection: (id) => call('db_delete_collection', { id }),

  listRequests: () => call<SavedRequest[]>('db_list_requests'),
  saveRequest: (request) => call('db_save_request', { request }),
  deleteRequest: (id) => call('db_delete_request', { id }),

  listHistory: (limit) => call<HistoryEntry[]>('db_list_history', { limit }),
  addHistory: (entry, maxEntries) => call('db_add_history', { entry, maxEntries }),
  deleteHistory: (id) => call('db_delete_history', { id }),
  clearHistory: () => call('db_clear_history'),

  listEnvironments: () => call<Environment[]>('db_list_environments'),
  saveEnvironment: (environment) => call('db_save_environment', { environment }),
  deleteEnvironment: (id) => call('db_delete_environment', { id }),

  getValue: (key) => call<string | null>('db_get_value', { key }),
  setValue: (key, value) => call('db_set_value', { key, value }),
};
