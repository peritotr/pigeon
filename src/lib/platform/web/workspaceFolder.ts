import type { WorkspaceFolderAdapter } from '../types';

const unsupported = () => Promise.reject(new Error('Workspace folders need the desktop app (the browser cannot write to a folder)'));

export const webWorkspaceFolderAdapter: WorkspaceFolderAdapter = {
  supported: false,
  pickFolder: unsupported,
  read: unsupported,
  write: unsupported,
  watch: unsupported,
  unlink: unsupported,
};
