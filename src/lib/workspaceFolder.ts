/**
 * Git-friendly folder format for a collection: one readable JSON file per request, one folder per
 * sub-collection, environments next to them with secrets left empty.
 *
 *   collection.json               name, auth, order of children, format version
 *   orders/_folder.json           folder name, auth, order
 *   orders/create-order.request.json
 *   environments/staging.env.json Postman environment format (works with `pigeon run -e`)
 *
 * Output is deterministic (sorted keys, no row ids, stable file names) so saving without changes
 * produces no diff. Every entity keeps its id, so a rename is a file rename, not a new item.
 */
import { toPostmanEnvironment } from './environmentFile';
import { toEditableRequest, toStoredRequest } from './requestModel';
import type { Collection, Environment, EnvVariable, RequestDefinition, SavedRequest } from '../types/workspace';

export const FORMAT = 'pigeon/workspace@1';
/** Format written before the project was named Pigeon; read the same way. */
const LEGACY_FORMATS = ['api-client/workspace@1'];

export interface FolderFile {
  /** Relative, forward slashes. */
  path: string;
  content: string;
}

export interface FolderProblem {
  path: string;
  message: string;
}

export interface FolderWorkspace {
  root: Collection;
  collections: Collection[];
  requests: SavedRequest[];
  environments: Environment[];
}

/** Files this format owns; anything else in the folder (README, .git, …) is never touched. */
export function isManagedPath(path: string): boolean {
  return path === 'collection.json' || /(^|\/)_folder\.json$/.test(path) || /\.request\.json$/.test(path) || /^environments\/[^/]+\.env\.json$/.test(path);
}

/** JSON with sorted keys, two-space indent and a trailing newline. */
export function stableJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])]).filter(([, x]) => x !== undefined));
    return v;
  };
  return `${JSON.stringify(sort(value), null, 2)}\n`;
}

/** "Create Order!" → "create-order"; never empty, never a reserved name. */
export function slugify(name: string): string {
  const s = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return !s || s === 'environments' || s.startsWith('_') ? `item-${s || 'untitled'}` : s;
}

/** Unique slug within one directory (`name`, `name-2`, …). */
function uniqueSlug(name: string, taken: Set<string>): string {
  const base = slugify(name);
  let slug = base;
  for (let i = 2; taken.has(slug); i++) slug = `${base}-${i}`;
  taken.add(slug);
  return slug;
}

const noIds = <T extends object>(rows: T[] | undefined) => (rows ?? []).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'id')));

/** Request as stored in a file: no row ids, no blank rows, no inline file data. */
export function fileRequest(def: RequestDefinition): Record<string, unknown> {
  const r = toStoredRequest(def);
  return {
    ...r,
    params: noIds(r.params),
    headers: noIds(r.headers),
    formFields: noIds((r.formFields ?? []).map(({ fileData: _fileData, ...f }) => f)),
    tests: noIds(r.tests),
    captures: noIds(r.captures),
  };
}

function envFile(env: Environment) {
  // Postman environment format + the stable id so variables merge back by environment.
  return { ...toPostmanEnvironment(env, false), id: env.id, color: env.color };
}

/** All files for `rootId` and its descendants (plus environments). */
export function toFolderFiles(rootId: string, collections: Collection[], requests: SavedRequest[], environments: Environment[] = []): FolderFile[] {
  const root = collections.find((c) => c.id === rootId);
  if (!root) return [];
  const files: FolderFile[] = [];
  const bySort = <T extends { sortOrder: number; name: string }>(a: T, b: T) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name);

  const writeDir = (c: Collection, dir: string) => {
    const taken = new Set<string>();
    const folders = collections.filter((x) => x.parentId === c.id).sort(bySort);
    const reqs = requests.filter((r) => r.collectionId === c.id).sort(bySort);
    const order: string[] = [];
    for (const f of folders) {
      const slug = uniqueSlug(f.name, taken);
      order.push(`${slug}/`);
      writeDir(f, `${dir}${slug}/`);
    }
    for (const r of reqs) {
      const slug = uniqueSlug(r.name, taken);
      order.push(`${slug}.request.json`);
      files.push({ path: `${dir}${slug}.request.json`, content: stableJson({ id: r.id, name: r.name, request: fileRequest(r.request) }) });
    }
    const meta = { id: c.id, name: c.name, ...(c.auth && c.auth.type !== 'inherit' ? { auth: c.auth } : {}), order };
    files.push(dir ? { path: `${dir}_folder.json`, content: stableJson(meta) } : { path: 'collection.json', content: stableJson({ format: FORMAT, ...meta }) });
  };
  writeDir(root, '');

  const envTaken = new Set<string>();
  for (const env of [...environments].filter((e) => e.id !== 'global').sort(bySort)) {
    files.push({ path: `environments/${uniqueSlug(env.name, envTaken)}.env.json`, content: stableJson(envFile(env)) });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

const MERGE_MARKER = /^(<{7}|={7}|>{7})( |$)/m;

function parse(file: FolderFile, problems: FolderProblem[]): Record<string, unknown> | null {
  if (MERGE_MARKER.test(file.content)) {
    problems.push({ path: file.path, message: 'contains Git merge conflict markers' });
    return null;
  }
  try {
    const v = JSON.parse(file.content) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not a JSON object');
    return v as Record<string, unknown>;
  } catch (e) {
    problems.push({ path: file.path, message: `invalid JSON (${e instanceof Error ? e.message : String(e)})` });
    return null;
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * Rebuilds the collection from folder files. Problems (bad JSON, conflict markers, missing
 * collection.json) are reported per file; `workspace` is null only when collection.json is unusable.
 * `makeId` supplies ids for items whose file has none (hand-written files).
 */
export function fromFolderFiles(files: FolderFile[], makeId: () => string, now = Date.now()): { workspace: FolderWorkspace | null; problems: FolderProblem[] } {
  const problems: FolderProblem[] = [];
  const byPath = new Map(files.filter((f) => isManagedPath(f.path)).map((f) => [f.path, f]));
  const rootFile = byPath.get('collection.json');
  if (!rootFile) return { workspace: null, problems: [{ path: 'collection.json', message: 'missing: this folder is not an Pigeon workspace' }] };
  const rootMeta = parse(rootFile, problems);
  if (!rootMeta) return { workspace: null, problems };
  if (rootMeta.format !== undefined && rootMeta.format !== FORMAT && !LEGACY_FORMATS.includes(String(rootMeta.format))) problems.push({ path: 'collection.json', message: `unknown format ${String(rootMeta.format)}; reading it as ${FORMAT}` });

  const collections: Collection[] = [];
  const requests: SavedRequest[] = [];
  const seenIds = new Set<string>();
  const idFor = (raw: unknown, path: string) => {
    let id = str(raw);
    if (!id || seenIds.has(id)) {
      if (id) problems.push({ path, message: `duplicate id ${id}; a new id was assigned` });
      id = makeId();
    }
    seenIds.add(id);
    return id;
  };
  const sanitizeAuth = (a: unknown) => (a && typeof a === 'object' ? toEditableRequest({ auth: a as RequestDefinition['auth'] }).auth : undefined);

  const readDir = (dir: string, meta: Record<string, unknown>, parentId: string | null, sortOrder: number, path: string) => {
    const id = idFor(meta.id, path);
    const auth = sanitizeAuth(meta.auth);
    const c: Collection = { id, parentId, name: str(meta.name) || (dir ? dir.split('/').at(-2) ?? 'Folder' : 'Collection'), sortOrder, createdAt: now, updatedAt: now, ...(auth && auth.type !== 'inherit' ? { auth } : {}) };
    collections.push(c);

    // Children: the listed order first, then anything new in the directory (alphabetically).
    const listed = Array.isArray(meta.order) ? meta.order.filter((x): x is string => typeof x === 'string') : [];
    const present = new Set<string>();
    for (const p of byPath.keys()) {
      if (!p.startsWith(dir)) continue;
      const rest = p.slice(dir.length);
      if (/^[^/]+\.request\.json$/.test(rest)) present.add(rest);
      else if (/^[^/]+\/_folder\.json$/.test(rest)) present.add(rest.replace(/_folder\.json$/, ''));
    }
    const ordered = [...listed.filter((x) => present.has(x)), ...[...present].filter((x) => !listed.includes(x)).sort()];
    ordered.forEach((entry, i) => {
      if (entry.endsWith('/')) {
        const fpath = `${dir}${entry}_folder.json`;
        const fmeta = parse(byPath.get(fpath) as FolderFile, problems);
        if (fmeta) readDir(`${dir}${entry}`, fmeta, id, i, fpath);
        return;
      }
      const rpath = `${dir}${entry}`;
      const rmeta = parse(byPath.get(rpath) as FolderFile, problems);
      if (!rmeta) return;
      requests.push({
        id: idFor(rmeta.id, rpath),
        collectionId: id,
        name: str(rmeta.name) || entry.replace(/\.request\.json$/, ''),
        sortOrder: i,
        request: toStoredRequest(toEditableRequest(rmeta.request as Partial<RequestDefinition>)),
        createdAt: now,
        updatedAt: now,
      });
    });
  };
  readDir('', rootMeta, null, 0, 'collection.json');

  const environments: Environment[] = [];
  [...byPath.keys()]
    .filter((p) => p.startsWith('environments/'))
    .sort()
    .forEach((path, i) => {
      const e = parse(byPath.get(path) as FolderFile, problems);
      if (!e) return;
      const values = Array.isArray(e.values) ? e.values : [];
      const variables: EnvVariable[] = values
        .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object' && typeof (v as Record<string, unknown>).key === 'string')
        .map((v) => ({ id: makeId(), key: String(v.key), value: v.value === undefined || v.value === null ? '' : String(v.value), enabled: v.enabled !== false, isSecret: v.type === 'secret' }));
      environments.push({ id: idFor(e.id, path), name: str(e.name) || path.slice(13, -9), color: str(e.color) || '#8b949e', sortOrder: i + 1, variables, createdAt: now, updatedAt: now });
    });

  return { workspace: { root: collections[0], collections, requests, environments }, problems };
}

/** What to write and delete so the folder matches `next` (only managed files are deleted). */
export function folderChanges(current: FolderFile[], next: FolderFile[]): { write: FolderFile[]; remove: string[] } {
  const have = new Map(current.map((f) => [f.path, f.content]));
  const want = new Set(next.map((f) => f.path));
  return {
    write: next.filter((f) => have.get(f.path) !== f.content),
    remove: current.filter((f) => isManagedPath(f.path) && !want.has(f.path)).map((f) => f.path),
  };
}

/**
 * Environments read from a folder merged into the local ones: matched by id (then by name), file
 * values win for normal variables, local values are kept for secrets (files never carry them).
 */
export function mergeEnvironments(local: Environment[], incoming: Environment[]): Environment[] {
  const out: Environment[] = [];
  for (const inc of incoming) {
    const mine = local.find((l) => l.id === inc.id) ?? local.find((l) => l.name === inc.name && l.id !== 'global');
    const variables = inc.variables.map((v) => {
      const old = mine?.variables.find((x) => x.key === v.key);
      return v.isSecret ? { ...v, id: old?.id ?? v.id, value: old?.value ?? '' } : { ...v, id: old?.id ?? v.id };
    });
    // Secrets that exist only locally stay (the file may just not list them yet).
    for (const old of mine?.variables ?? []) if (old.isSecret && !variables.some((v) => v.key === old.key)) variables.push(old);
    out.push({ ...(mine ?? inc), name: inc.name, color: inc.color, variables, id: mine?.id ?? inc.id, updatedAt: inc.updatedAt });
  }
  return out;
}
