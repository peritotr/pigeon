/**
 * Keeps linked collections and their workspace folders in step (desktop):
 * - app → folder: any change in the collection (or environments) is written, debounced;
 * - folder → app: when files change on disk (git pull, branch switch, an editor) the collection is
 *   reloaded. Our own writes are recognised by content, so they do not bounce back.
 * Links are per device (kv `folderLinks`); the folder itself carries no machine paths.
 */
import { create } from 'zustand';
import { newId } from '../lib/ids';
import { storage, workspaceFolders } from '../lib/platform';
import { normalizeRequest, toEditableRequest } from '../lib/requestModel';
import { folderChanges, fromFolderFiles, mergeEnvironments, toFolderFiles, type FolderFile, type FolderProblem } from '../lib/workspaceFolder';
import type { Environment } from '../types/workspace';
import { useCollectionStore } from './useCollectionStore';
import { useEnvStore } from './useEnvStore';
import { useTabStore } from './useTabStore';
import { useUiStore } from './useUiStore';

const KEY = 'folderLinks';
const WRITE_DEBOUNCE_MS = 400;

interface LinkState {
  /** collection id → absolute folder path */
  links: Record<string, string>;
  /** Problems found the last time a folder was read. */
  problems: Record<string, FolderProblem[]>;
  lastSyncedAt: Record<string, number>;
}

export const useFolderLinkStore = create<LinkState>(() => ({ links: {}, problems: {}, lastSyncedAt: {} }));

/** Folder contents as last written or read, per collection; equal content means "our own change". */
const known = new Map<string, Map<string, string>>();
const watchers = new Map<string, () => void>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** While applying a folder to the store, don't write it back. */
let applying = 0;

const asMap = (files: FolderFile[]) => new Map(files.map((f) => [f.path, f.content]));
const asFiles = (m: Map<string, string> | undefined): FolderFile[] => [...(m ?? new Map<string, string>())].map(([path, content]) => ({ path, content }));
const toast = (m: string) => useUiStore.getState().toast(m);
const info = (m: string) => useUiStore.getState().toast(m, 'info');
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function persistLinks() {
  await storage.setValue(KEY, JSON.stringify(useFolderLinkStore.getState().links));
}

function filesFor(collectionId: string): FolderFile[] {
  const { collections, requests } = useCollectionStore.getState();
  return toFolderFiles(collectionId, collections, requests, useEnvStore.getState().environments);
}

/** Writes what changed since the last sync. */
async function writeOut(collectionId: string): Promise<void> {
  const root = useFolderLinkStore.getState().links[collectionId];
  if (!root || !useCollectionStore.getState().collections.some((c) => c.id === collectionId)) return;
  const next = filesFor(collectionId);
  const { write, remove } = folderChanges(asFiles(known.get(collectionId)), next);
  if (!write.length && !remove.length) return;
  try {
    await workspaceFolders.write(root, write, remove);
    known.set(collectionId, asMap(next));
    useFolderLinkStore.setState((s) => ({ lastSyncedAt: { ...s.lastSyncedAt, [collectionId]: Date.now() } }));
  } catch (e) {
    toast(`Could not write to ${root}: ${errorText(e)}`);
  }
}

function scheduleWrite(collectionId: string) {
  clearTimeout(timers.get(collectionId));
  timers.set(
    collectionId,
    setTimeout(() => {
      timers.delete(collectionId);
      void writeOut(collectionId);
    }, WRITE_DEBOUNCE_MS),
  );
}

/** Puts the folder's content into the app. Returns false when collection.json is unusable. */
async function applyFolder(collectionId: string, files: FolderFile[]): Promise<boolean> {
  const { workspace, problems } = fromFolderFiles(files, newId);
  useFolderLinkStore.setState((s) => ({ problems: { ...s.problems, [collectionId]: problems } }));
  if (problems.length) toast(`${problems.length} file${problems.length === 1 ? '' : 's'} in the workspace folder could not be read: ${problems.map((p) => p.path).join(', ')}`);
  if (!workspace) return false;
  applying++;
  try {
    // The folder's root id may differ from the linked collection (a folder opened as new collection).
    const rootId = collectionId;
    const remap = (id: string) => (id === workspace.root.id ? rootId : id);
    const existingRoot = useCollectionStore.getState().collections.find((c) => c.id === rootId);
    const collections = workspace.collections.map((c) => ({ ...c, id: remap(c.id), parentId: c.parentId === null ? (existingRoot?.parentId ?? null) : remap(c.parentId), sortOrder: c.parentId === null ? (existingRoot?.sortOrder ?? c.sortOrder) : c.sortOrder }));
    const requests = workspace.requests.map((r) => ({ ...r, collectionId: remap(r.collectionId) }));

    // Open tabs: clean ones follow the file, edited ones keep the user's edits.
    const before = new Map(useCollectionStore.getState().requests.map((r) => [r.id, r]));
    await useCollectionStore.getState().replaceSubtree(rootId, collections, requests);
    const tabs = useTabStore.getState();
    let kept = 0;
    for (const t of tabs.tabs) {
      if (!t.savedRequestId) continue;
      const updated = requests.find((r) => r.id === t.savedRequestId);
      const old = before.get(t.savedRequestId);
      if (!updated || !old || normalizeRequest(toEditableRequest(old.request)) === normalizeRequest(toEditableRequest(updated.request))) continue;
      if (normalizeRequest(t.request) === t.baseline) {
        tabs.replaceRequest(t.id, updated.request);
        tabs.markSaved(t.id, updated.id, updated.name);
      } else kept++;
    }
    if (kept) toast(`${kept} open tab${kept === 1 ? ' has' : 's have'} unsaved edits; the version from the folder was not loaded into ${kept === 1 ? 'it' : 'them'}`);

    if (workspace.environments.length) {
      const env = useEnvStore.getState();
      const merged = mergeEnvironments(env.environments, workspace.environments);
      const sameEnv = (a: Environment, b: Environment) => JSON.stringify([a.name, a.color, a.variables]) === JSON.stringify([b.name, b.color, b.variables]);
      const changed = merged.filter((m) => {
        const cur = env.environments.find((e) => e.id === m.id);
        return !cur || !sameEnv(cur, m);
      });
      if (changed.length) {
        const next = [...env.environments.map((e) => changed.find((c) => c.id === e.id) ?? e), ...changed.filter((c) => !env.environments.some((e) => e.id === c.id))];
        await env.saveAll(next);
      }
    }
    known.set(collectionId, asMap(files));
    useFolderLinkStore.setState((s) => ({ lastSyncedAt: { ...s.lastSyncedAt, [collectionId]: Date.now() } }));
    return true;
  } finally {
    applying--;
  }
}

async function onFolderChanged(collectionId: string) {
  const root = useFolderLinkStore.getState().links[collectionId];
  if (!root) return;
  let files: FolderFile[];
  try {
    files = await workspaceFolders.read(root);
  } catch (e) {
    toast(`Could not read ${root}: ${errorText(e)}`);
    return;
  }
  const mine = known.get(collectionId);
  const same = mine && mine.size === files.length && files.every((f) => mine.get(f.path) === f.content);
  if (same) return; // our own write
  await applyFolder(collectionId, files);
}

async function startWatching(collectionId: string, root: string) {
  watchers.get(collectionId)?.();
  try {
    watchers.set(collectionId, await workspaceFolders.watch(root, () => void onFolderChanged(collectionId)));
  } catch (e) {
    toast(`Could not watch ${root}: ${errorText(e)}`);
  }
}

async function link(collectionId: string, root: string) {
  useFolderLinkStore.setState((s) => ({ links: { ...s.links, [collectionId]: root } }));
  await persistLinks();
  await startWatching(collectionId, root);
}

/** Collection menu → "Save to Folder…": writes the collection to a folder and keeps it in sync. */
export async function saveCollectionToFolder(collectionId: string): Promise<void> {
  if (!workspaceFolders.supported) return toast('Workspace folders need the desktop app');
  let root: string | null;
  try {
    root = await workspaceFolders.pickFolder();
  } catch (e) {
    return toast(errorText(e));
  }
  if (!root) return;
  const current = await workspaceFolders.read(root);
  const existing = current.find((f) => f.path === 'collection.json');
  if (existing) {
    const ok = await useUiStore.getState().confirm({
      title: 'Replace the workspace in this folder?',
      message: `${root} already contains an Pigeon workspace. Its request files will be replaced by this collection (other files are kept). To load it instead, use Open Workspace Folder.`,
      confirmLabel: 'Replace',
      danger: true,
    });
    if (!ok) return;
  }
  known.set(collectionId, asMap(current));
  await link(collectionId, root);
  await writeOut(collectionId);
  info(`Saved to ${root}. Changes are written there automatically; commit them with Git.`);
}

/** Sidebar → "Open Workspace Folder…": loads a folder as a collection (or updates the one it came from). */
export async function openWorkspaceFolder(): Promise<void> {
  if (!workspaceFolders.supported) return toast('Workspace folders need the desktop app');
  let root: string | null;
  try {
    root = await workspaceFolders.pickFolder();
  } catch (e) {
    return toast(errorText(e));
  }
  if (!root) return;
  let files: FolderFile[];
  try {
    files = await workspaceFolders.read(root);
  } catch (e) {
    return toast(errorText(e));
  }
  const { workspace, problems } = fromFolderFiles(files, newId);
  if (!workspace) return toast(problems.map((p) => `${p.path}: ${p.message}`).join('; '));
  const linkedHere = Object.entries(useFolderLinkStore.getState().links).find(([, path]) => path === root)?.[0];
  const sameRoot = useCollectionStore.getState().collections.find((c) => c.id === workspace.root.id && c.parentId === null);
  // Re-opening a folder updates its collection; otherwise it becomes a new top-level collection.
  const collectionId = linkedHere ?? sameRoot?.id ?? workspace.root.id;
  if (!useCollectionStore.getState().collections.some((c) => c.id === collectionId)) {
    const top = useCollectionStore.getState().collections.filter((c) => c.parentId === null).length;
    await useCollectionStore.getState().importTree([{ ...workspace.root, id: collectionId, parentId: null, sortOrder: top }], []);
  }
  if (await applyFolder(collectionId, files)) {
    await link(collectionId, root);
    info(`Opened ${workspace.root.name} from ${root}`);
  }
}

/** Stops syncing (the files stay where they are). */
export async function unlinkFolder(collectionId: string): Promise<void> {
  const root = useFolderLinkStore.getState().links[collectionId];
  if (!root) return;
  watchers.get(collectionId)?.();
  watchers.delete(collectionId);
  known.delete(collectionId);
  useFolderLinkStore.setState((s) => {
    const links = { ...s.links };
    delete links[collectionId];
    return { links };
  });
  await persistLinks();
  await workspaceFolders.unlink(root).catch(() => undefined);
}

/** Reads the folder now (e.g. after `git pull` when watching is not possible). */
export async function reloadFromFolder(collectionId: string): Promise<void> {
  known.delete(collectionId);
  await onFolderChanged(collectionId);
}

/** The linked top-level collection that contains `collectionId`, if any. */
export function linkedRootOf(collectionId: string): string | null {
  const { links } = useFolderLinkStore.getState();
  const { collections } = useCollectionStore.getState();
  let cur = collections.find((c) => c.id === collectionId);
  while (cur) {
    if (links[cur.id]) return cur.id;
    cur = cur.parentId ? collections.find((c) => c.id === cur?.parentId) : undefined;
  }
  return null;
}

let started = false;

/** Restores links, reconciles each folder with the app and starts both directions of syncing. */
export async function initFolderSync(): Promise<void> {
  if (started || !workspaceFolders.supported) return;
  started = true;
  let links: Record<string, string> = {};
  try {
    links = JSON.parse((await storage.getValue(KEY)) ?? '{}') as Record<string, string>;
  } catch {
    links = {};
  }
  const existing = new Set(useCollectionStore.getState().collections.map((c) => c.id));
  links = Object.fromEntries(Object.entries(links).filter(([id, path]) => existing.has(id) && typeof path === 'string'));
  useFolderLinkStore.setState({ links });

  for (const [collectionId, root] of Object.entries(links)) {
    try {
      // The folder wins at startup: it may have changed (git pull) while the app was closed.
      const files = await workspaceFolders.read(root);
      if (!(await applyFolder(collectionId, files))) continue;
      await startWatching(collectionId, root);
    } catch (e) {
      toast(`Workspace folder ${root} is not available: ${errorText(e)}`);
    }
  }

  // app → folder
  const changedRoots = () => {
    if (applying) return;
    for (const id of Object.keys(useFolderLinkStore.getState().links)) scheduleWrite(id);
  };
  let prevCollections = useCollectionStore.getState().collections;
  let prevRequests = useCollectionStore.getState().requests;
  useCollectionStore.subscribe((s) => {
    if (s.collections === prevCollections && s.requests === prevRequests) return;
    prevCollections = s.collections;
    prevRequests = s.requests;
    if (applying) return;
    const links = useFolderLinkStore.getState().links;
    for (const id of Object.keys(links)) {
      if (!s.collections.some((c) => c.id === id)) {
        void unlinkFolder(id); // the collection was deleted; its files stay in the folder
        continue;
      }
      scheduleWrite(id);
    }
  });
  let prevEnvs = useEnvStore.getState().environments;
  useEnvStore.subscribe((s) => {
    if (s.environments === prevEnvs) return;
    prevEnvs = s.environments;
    changedRoots();
  });
}
