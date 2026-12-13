import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { guessContentType, SAVE_FORMATS, withExtension, type FileAdapter } from '../types';

function message(e: unknown): string {
  return e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e);
}

/** Native open/save dialogs; the Rust side reads/writes the chosen path. */
export const tauriFileAdapter: FileAdapter = {
  async openTextFile(extensions) {
    const path = await open({ multiple: false, directory: false, filters: [{ name: extensions.map((e) => e.toUpperCase()).join(' / '), extensions }] });
    if (typeof path !== 'string') return null;
    try {
      return await invoke<string>('read_text_file', { path });
    } catch (e) {
      throw new Error(message(e));
    }
  },
  async openTextFiles(extensions) {
    const picked = await open({ multiple: true, directory: false, filters: [{ name: extensions.map((e) => e.toUpperCase()).join(' / '), extensions }] });
    if (!picked) return null;
    const paths = (Array.isArray(picked) ? picked : [picked]).filter((p): p is string => typeof p === 'string');
    try {
      return await Promise.all(paths.map(async (path) => ({ name: path.split(/[\\/]/).pop() || path, content: await invoke<string>('read_text_file', { path }) })));
    } catch (e) {
      throw new Error(message(e));
    }
  },
  async pickPaths(extensions) {
    const picked = await open({ multiple: true, directory: false, filters: [{ name: extensions.map((e) => e.toUpperCase()).join(' / '), extensions }] });
    if (!picked) return null;
    return (Array.isArray(picked) ? picked : [picked]).filter((p): p is string => typeof p === 'string');
  },
  async pickFile() {
    const path = await open({ multiple: false, directory: false });
    if (typeof path !== 'string') return null;
    const name = path.split(/[\\/]/).pop() || 'file';
    return { name, path, contentType: guessContentType(name) };
  },
  async saveFile(defaultName, content, format) {
    const chosen = await save({ defaultPath: withExtension(defaultName, format), filters: [{ name: SAVE_FORMATS[format].label, extensions: [format] }] });
    if (!chosen) return false;
    const path = withExtension(chosen, format);
    try {
      await invoke('write_export_file', { path, content });
      return true;
    } catch (e) {
      throw new Error(message(e));
    }
  },
};
