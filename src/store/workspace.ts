/**
 * Cross-store workflows (tabs ⇄ collections ⇄ UI) and session persistence.
 * Stores stay independent of each other; components call these functions.
 */
import { storage } from '../lib/platform';
import { reportFileName, toHtmlReport, toJUnitXml, type RunReport } from '../lib/runReport';
import { resolveInheritedAuth, type InheritedAuth } from '../lib/authInherit';
import { extractCaptures } from '../lib/captures';
import { CurlParseError, parseCurl, toCurl } from '../lib/curlParser';
import { newId } from '../lib/ids';
import { files, http } from '../lib/platform';
import { exportPostmanCollection, type PostmanImport } from '../lib/postmanCompat';
import { moveCollection, moveRequest, type DropTarget } from '../lib/treeMove';
import { prepareRequest } from '../lib/requestBuilder';
import { nameFromUrl, normalizeRequest, toEditableRequest } from '../lib/requestModel';
import { ancestorIds } from '../lib/tree';
import type { CaptureResult } from '../types/assertions';
import type { HttpResponsePayload } from '../types/http';
import { GLOBAL_ENV_ID, type Collection, type HistoryEntry, type RequestDefinition, type ResponseExample, type SavedRequest, type SessionState } from '../types/workspace';
import { useCookieStore } from './useCookieStore';
import { applyPreRequestScript, hasPreRequestScript, type PreRequestContext } from '../lib/preRequest';
import type { ScriptOutput } from '../lib/scriptSandbox';
import { useCollectionStore } from './useCollectionStore';
import { currentScope, ENV_COLORS, makeEnvironment, useEnvStore } from './useEnvStore';
import { useSettingsStore } from './useSettingsStore';
import { isPristine, isTabDirty, toPersistedTab, useTabStore, type TabScript } from './useTabStore';
import type { VariableScope } from '../lib/variableResolver';
import { useUiStore } from './useUiStore';
import { useOAuthStore } from './useOAuthStore';
import { cachedToken, effectiveAuth, tokenForSend } from './oauthFlow';

const SESSION_KEY = 'session';
const SAVE_DELAY_MS = 400;

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Runs an action, reporting failures as a toast instead of throwing. */
async function guard<T>(action: () => Promise<T>): Promise<T | undefined> {
  try {
    return await action();
  } catch (e) {
    useUiStore.getState().toast(errorMessage(e));
    return undefined;
  }
}

// ---------- session ----------

function parseSession(raw: string | null): SessionState | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as SessionState;
    return s && s.version === 1 && Array.isArray(s.tabs) ? s : null;
  } catch {
    return null;
  }
}

function snapshotSession(): string {
  const { tabs, activeTabId } = useTabStore.getState();
  const { sidebarView, expandedIds, sidebarOpen, splitDirection } = useUiStore.getState();
  const session: SessionState = {
    version: 1,
    tabs: tabs.map(toPersistedTab),
    activeTabId,
    sidebar: { view: sidebarView, expandedIds, open: sidebarOpen },
    layout: { splitDirection },
  };
  return JSON.stringify(session);
}

/** Re-normalises a stored baseline so it compares equal to an unchanged request after format changes. */
function renormalize(baseline: string): string {
  try {
    return normalizeRequest(toEditableRequest(JSON.parse(baseline) as Partial<RequestDefinition>));
  } catch {
    return baseline;
  }
}

let lastSaved = '';
let timer: ReturnType<typeof setTimeout> | null = null;

export async function flushSession(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  const snapshot = snapshotSession();
  if (snapshot === lastSaved) return;
  lastSaved = snapshot;
  try {
    await storage.setValue(SESSION_KEY, snapshot);
  } catch (e) {
    lastSaved = '';
    console.error('Could not save session', e);
  }
}

function scheduleSessionSave() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void flushSession(), SAVE_DELAY_MS);
}

let initPromise: Promise<void> | null = null;

/** Loads collections/history, restores open tabs and starts autosaving the session. Idempotent. */
export function initWorkspace(): Promise<void> {
  initPromise ??= (async () => {
    const [, rawSession] = await Promise.all([
      useCollectionStore.getState().load(),
      storage.getValue(SESSION_KEY).catch(() => null),
      useEnvStore.getState().load(),
      useSettingsStore.getState().load(),
      useOAuthStore.getState().load(),
      useCookieStore.getState().load(),
    ]);
    const session = parseSession(rawSession);
    if (session) {
      const saved = new Map(useCollectionStore.getState().requests.map((r) => [r.id, r]));
      const tabs = session.tabs.map((t) => {
        const linked = t.savedRequestId ? saved.get(t.savedRequestId) : undefined;
        // Drop links to saved requests that no longer exist.
        if (t.savedRequestId && !linked) return { ...t, savedRequestId: null, baseline: '' };
        // Recompute the dirty baseline in the current format (older sessions lack newer fields like auth).
        return { ...t, baseline: linked ? normalizeRequest(toEditableRequest(linked.request)) : renormalize(t.baseline) };
      });
      useTabStore.getState().hydrate(tabs, session.activeTabId);
      useUiStore.setState((ui) => ({
        sidebarView: session.sidebar?.view ?? 'collections',
        expandedIds: session.sidebar?.expandedIds ?? [],
        sidebarOpen: session.sidebar?.open ?? true,
        splitDirection: session.layout?.splitDirection ?? ui.splitDirection,
      }));
    }
    lastSaved = snapshotSession();
    useTabStore.subscribe(scheduleSessionSave);
    useUiStore.subscribe((s, prev) => {
      if (
        s.expandedIds !== prev.expandedIds ||
        s.sidebarView !== prev.sidebarView ||
        s.sidebarOpen !== prev.sidebarOpen ||
        s.splitDirection !== prev.splitDirection
      ) {
        scheduleSessionSave();
      }
    });
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => void flushSession());
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') void flushSession();
      });
    }
  })();
  return initPromise;
}

// ---------- requests ----------

/** Auth a saved request inherits from its collection chain (null for unsaved tabs / no parent auth). */
export function inheritedAuthFor(savedRequestId: string | null | undefined): InheritedAuth | null {
  if (!savedRequestId) return null;
  const { collections, requests } = useCollectionStore.getState();
  const saved = requests.find((r) => r.id === savedRequestId);
  return saved ? resolveInheritedAuth(collections, saved.collectionId) : null;
}

/** OAuth 2.0 token for a tab's request (refreshing / fetching when possible); toasts when the user must act. */
async function oauthTokenFor(tab: { request: RequestDefinition; savedRequestId: string | null } | undefined) {
  if (!tab) return null;
  const { token, note } = await tokenForSend(effectiveAuth(tab.request, inheritedAuthFor(tab.savedRequestId)?.auth));
  if (note) useUiStore.getState().toast(note);
  return token;
}

/** Variables a pre-request script can read: the merged scope plus the active environment and Global. */
export function scriptContext(scope: VariableScope, info: { requestName: string; iteration: number }): PreRequestContext {
  const { environments, activeId } = useEnvStore.getState();
  const values = (id: string | null) =>
    Object.fromEntries((environments.find((e) => e.id === id)?.variables ?? []).filter((v) => v.enabled && v.key.trim()).map((v) => [v.key.trim(), v.value]));
  const active = activeId && activeId !== GLOBAL_ENV_ID ? environments.find((e) => e.id === activeId) : undefined;
  return { scope, environment: { name: active?.name ?? null, values: active ? values(active.id) : {} }, globals: values(GLOBAL_ENV_ID), info };
}

/** Saves pm.environment / pm.globals writes of a script. */
export async function persistScriptVariables(output: ScriptOutput): Promise<void> {
  const env = useEnvStore.getState();
  const activeId = env.activeId && env.activeId !== GLOBAL_ENV_ID ? env.activeId : null;
  await guard(async () => {
    if (activeId) {
      await env.upsertVariables(activeId, Object.entries(output.environmentSet).map(([key, value]) => ({ key, value })));
      await useEnvStore.getState().unsetVariables(activeId, output.environmentUnset);
    }
    await useEnvStore.getState().upsertVariables(GLOBAL_ENV_ID, Object.entries(output.globalsSet).map(([key, value]) => ({ key, value })));
    await useEnvStore.getState().unsetVariables(GLOBAL_ENV_ID, output.globalsUnset);
    return true;
  });
}

const scriptState = (o: ScriptOutput) => ({ logs: o.logs, durationMs: o.durationMs, ...(o.error ? { error: o.error } : {}) });

export async function sendTab(tabId: string): Promise<void> {
  const tab = useTabStore.getState().tabs.find((t) => t.id === tabId);
  if (!tab || tab.status === 'loading') return;
  let scope = currentScope();
  let request: RequestDefinition | undefined;
  let script: TabScript | null = null;
  if ((tab.request.protocol ?? 'http') === 'http' && hasPreRequestScript(tab.request)) {
    const pre = await applyPreRequestScript(tab.request, scriptContext(scope, { requestName: tab.name, iteration: 0 }));
    if (pre.output) {
      script = scriptState(pre.output);
      if (pre.output.error) {
        useTabStore.getState().failScript(tabId, script);
        return;
      }
      await persistScriptVariables(pre.output);
    }
    scope = pre.scope;
    request = pre.request;
  }
  const oauth2Token = await oauthTokenFor(request ? { ...tab, request } : tab);
  const result = await useTabStore.getState().send(tabId, {
    scope,
    settings: useSettingsStore.getState().settings,
    inheritedAuth: inheritedAuthFor(tab?.savedRequestId)?.auth,
    oauth2Token,
    request,
    script,
  });
  if (!result || result.cancelled) return;
  if (result.response) await applyCaptures(tabId, result.request, result.response);
  await guard(() =>
    useCollectionStore.getState().addHistory({
      request: result.request,
      status: result.response?.status ?? null,
      timeMs: result.response?.timeMs ?? null,
      sizeBytes: result.response?.sizeBytes ?? null,
      error: result.error,
      response: result.response,
    }),
  );
}

/** Opens an interactive gRPC client/bidi stream for the tab (the editor's message is sent with Send Message). */
export async function openGrpcStreamTab(tabId: string): Promise<void> {
  const tab = useTabStore.getState().tabs.find((t) => t.id === tabId);
  if (!tab) return;
  const oauth2Token = await oauthTokenFor(tab);
  await useTabStore.getState().grpcStreamOpen(tabId, {
    scope: currentScope(),
    settings: useSettingsStore.getState().settings,
    inheritedAuth: inheritedAuthFor(tab.savedRequestId)?.auth,
    oauth2Token,
  });
}

export function sendGrpcStreamMessage(tabId: string): void {
  void useTabStore.getState().grpcStreamSend(tabId, currentScope());
}

function sendContext(savedRequestId: string | null) {
  return { scope: currentScope(), settings: useSettingsStore.getState().settings, inheritedAuth: inheritedAuthFor(savedRequestId)?.auth };
}

/** ⌘↵ / Send button: send or cancel (HTTP, SSE); connect, send message or reconnect (WebSocket). */
export function sendOrCancelActive(): void {
  const store = useTabStore.getState();
  const tab = store.tabs.find((t) => t.id === store.activeTabId);
  if (!tab) return;
  if (tab.request.protocol === 'ws') {
    if (tab.stream?.state === 'open') store.wsSend(tab.id, sendContext(tab.savedRequestId));
    else if (tab.stream?.state !== 'connecting') store.wsConnect(tab.id, sendContext(tab.savedRequestId));
    return;
  }
  if (tab.status === 'loading') void store.cancel(tab.id);
  else void sendTab(tab.id);
}

/** WebSocket connect / disconnect toggle. */
export function toggleWsConnection(tabId: string): void {
  const store = useTabStore.getState();
  const tab = store.tabs.find((t) => t.id === tabId);
  if (!tab) return;
  if (tab.stream?.state === 'open' || tab.stream?.state === 'connecting') store.wsDisconnect(tabId);
  else store.wsConnect(tabId, sendContext(tab.savedRequestId));
}

export function sendWsMessage(tabId: string): void {
  const tab = useTabStore.getState().tabs.find((t) => t.id === tabId);
  if (tab) useTabStore.getState().wsSend(tabId, sendContext(tab.savedRequestId));
}

/** Saves in place when the tab is linked to a saved request, otherwise opens "Save as". */
export async function saveTab(tabId: string): Promise<void> {
  const tab = useTabStore.getState().tabs.find((t) => t.id === tabId);
  if (!tab) return;
  const linked = tab.savedRequestId
    ? useCollectionStore.getState().requests.find((r) => r.id === tab.savedRequestId)
    : undefined;
  if (!linked) {
    useUiStore.getState().openSaveDialog(tabId);
    return;
  }
  // Examples are edited on the saved request itself; the tab's copy may be older.
  const saved = await guard(() => useCollectionStore.getState().updateRequest(linked.id, { ...tab.request, examples: linked.request.examples }));
  if (saved) useTabStore.getState().markSaved(tabId, saved.id, saved.name);
}

export async function saveTabAs(tabId: string, collectionId: string, name: string): Promise<boolean> {
  const tab = useTabStore.getState().tabs.find((t) => t.id === tabId);
  if (!tab) return false;
  const saved = await guard(() => useCollectionStore.getState().createRequest(collectionId, name, tab.request));
  if (!saved) return false;
  useTabStore.getState().markSaved(tabId, saved.id, saved.name);
  revealInTree(collectionId);
  return true;
}

export async function closeTabWithConfirm(tabId: string): Promise<void> {
  const tab = useTabStore.getState().tabs.find((t) => t.id === tabId);
  if (!tab) return;
  if (isTabDirty(tab)) {
    const ok = await useUiStore.getState().confirm({
      title: 'Unsaved changes',
      message: `"${tab.name}" has unsaved changes. Close it anyway?`,
      confirmLabel: 'Close Without Saving',
      danger: true,
    });
    if (!ok) return;
  }
  useTabStore.getState().closeTab(tabId);
}

export async function closeOtherTabsWithConfirm(tabId: string): Promise<void> {
  const dirty = useTabStore.getState().tabs.filter((t) => t.id !== tabId && isTabDirty(t));
  if (dirty.length) {
    const ok = await useUiStore.getState().confirm({
      title: 'Unsaved changes',
      message: `${dirty.length} ${dirty.length === 1 ? 'tab has' : 'tabs have'} unsaved changes. Close anyway?`,
      confirmLabel: 'Close Without Saving',
      danger: true,
    });
    if (!ok) return;
  }
  useTabStore.getState().closeOtherTabs(tabId);
}

/** Opens a saved request: focuses its tab if already open, reuses a blank tab otherwise. */
export function openSavedRequest(r: SavedRequest): void {
  const tabs = useTabStore.getState();
  const existing = tabs.tabs.find((t) => t.savedRequestId === r.id);
  if (existing) {
    tabs.setActive(existing.id);
    return;
  }
  openInTab({ name: r.name, savedRequestId: r.id, request: toEditableRequest(r.request) });
}

export function openHistoryEntry(h: HistoryEntry): void {
  openInTab({ name: nameFromUrl(h.request.url), savedRequestId: null, request: toEditableRequest(h.request) });
  // Show the stored response with it (read-only snapshot until re-sent).
  if (h.response) useTabStore.getState().showResponse(useTabStore.getState().activeTabId, h.response);
}

/** History entries for the same method + URL, newest first. */
export function previousResponseOf(h: HistoryEntry): HistoryEntry | undefined {
  const { history } = useCollectionStore.getState();
  const idx = history.findIndex((x) => x.id === h.id);
  return history.slice(idx + 1).find((x) => x.response && x.request.method === h.request.method && x.request.url === h.request.url);
}

function openInTab(init: { name: string; savedRequestId: string | null; request: RequestDefinition }) {
  const tabs = useTabStore.getState();
  const active = tabs.tabs.find((t) => t.id === tabs.activeTabId);
  // newTab() derives the dirty baseline from `request`, so the opened tab starts clean.
  tabs.newTab(init);
  if (active && isPristine(active)) tabs.closeTab(active.id);
}

// ---------- collections ----------

export function revealInTree(collectionId: string): void {
  const path = ancestorIds(useCollectionStore.getState().collections, collectionId);
  const ui = useUiStore.getState();
  ui.setExpanded([...new Set([...ui.expandedIds, ...path])]);
}

/** Ignores repeated triggers (double click, Enter on a still-focused button) while a create is in flight. */
let creating = false;
async function exclusive<T>(action: () => Promise<T>): Promise<T | undefined> {
  if (creating) return undefined;
  creating = true;
  try {
    return await guard(action);
  } finally {
    creating = false;
  }
}

export async function createCollection(parentId: string | null): Promise<void> {
  const c = await exclusive(() =>
    useCollectionStore.getState().createCollection(parentId, parentId ? 'New Folder' : 'New Collection'),
  );
  if (!c) return;
  if (parentId) revealInTree(parentId);
  useUiStore.getState().setRenaming({ kind: 'collection', id: c.id });
}

export async function createRequestIn(collectionId: string): Promise<void> {
  const r = await exclusive(() =>
    useCollectionStore.getState().createRequest(collectionId, 'New Request', toEditableRequest(null)),
  );
  if (!r) return;
  revealInTree(collectionId);
  openSavedRequest(r);
  useUiStore.getState().setRenaming({ kind: 'request', id: r.id });
}

export async function renameCollection(id: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (trimmed) await guard(() => useCollectionStore.getState().renameCollection(id, trimmed));
}

export async function renameRequest(id: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) return;
  await guard(() => useCollectionStore.getState().renameRequest(id, trimmed));
  useTabStore.getState().renameLinked(id, trimmed);
}

export async function duplicateCollection(id: string): Promise<void> {
  const copy = await guard(() => useCollectionStore.getState().duplicateCollection(id));
  if (copy?.parentId) revealInTree(copy.parentId);
}

export async function duplicateRequest(id: string): Promise<void> {
  const copy = await guard(() => useCollectionStore.getState().duplicateRequest(id));
  if (copy) openSavedRequest(copy);
}

export async function deleteCollectionWithConfirm(id: string): Promise<void> {
  const c = useCollectionStore.getState().collections.find((x) => x.id === id);
  if (!c) return;
  const ok = await useUiStore.getState().confirm({
    title: c.parentId ? 'Delete folder' : 'Delete collection',
    message: `"${c.name}" and all folders and requests inside it will be permanently deleted.`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  const removed = await guard(() => useCollectionStore.getState().deleteCollection(id));
  if (removed) useTabStore.getState().unlinkSaved(removed);
}

export async function deleteRequestWithConfirm(id: string): Promise<void> {
  const r = useCollectionStore.getState().requests.find((x) => x.id === id);
  if (!r) return;
  const ok = await useUiStore.getState().confirm({
    title: 'Delete request',
    message: `"${r.name}" will be permanently deleted.`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  const done = await guard(async () => {
    await useCollectionStore.getState().deleteRequest(id);
    return true;
  });
  if (done) useTabStore.getState().unlinkSaved([id]);
}

export async function clearHistoryWithConfirm(): Promise<void> {
  const ok = await useUiStore.getState().confirm({
    title: 'Clear history',
    message: 'All request history will be deleted.',
    confirmLabel: 'Clear History',
    danger: true,
  });
  if (ok) await guard(() => useCollectionStore.getState().clearHistory());
}

export async function deleteHistoryEntry(id: string): Promise<void> {
  await guard(() => useCollectionStore.getState().deleteHistory(id));
}

// ---------- cURL ----------

/** Pasting a curl command into the URL field replaces the tab's request. Returns false if it isn't valid curl. */
export function importCurlIntoTab(tabId: string, text: string): boolean {
  try {
    const { request } = parseCurl(text);
    useTabStore.getState().replaceRequest(tabId, request);
    useUiStore.getState().toast('Imported cURL command', 'info');
    return true;
  } catch (e) {
    if (e instanceof CurlParseError) useUiStore.getState().toast(`Not imported: ${e.message}`);
    return false;
  }
}

/** Import modal: opens in a new tab or replaces the active one. */
export function importCurl(text: string, openInNewTab: boolean): void {
  const { request } = parseCurl(text);
  const tabs = useTabStore.getState();
  if (openInNewTab) {
    const active = tabs.tabs.find((t) => t.id === tabs.activeTabId);
    tabs.newTab({ name: nameFromUrl(request.url), request });
    if (active && isPristine(active)) tabs.closeTab(active.id);
  } else {
    tabs.replaceRequest(tabs.activeTabId, request);
  }
}

/** Copies the request with variables and auth applied (what is actually sent). */
export async function copyAsCurl(tabId: string): Promise<void> {
  const tab = useTabStore.getState().tabs.find((t) => t.id === tabId);
  if (!tab) return;
  const inherited = inheritedAuthFor(tab.savedRequestId)?.auth;
  const prepared = prepareRequest(tab.request, currentScope(), useSettingsStore.getState().settings, inherited, cachedToken(effectiveAuth(tab.request, inherited)));
  try {
    await navigator.clipboard.writeText(toCurl(prepared));
    useUiStore.getState().toast('Copied as cURL', 'info');
  } catch (e) {
    useUiStore.getState().toast(`Could not copy: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// ---------- error-state actions ----------

export async function increaseTimeout(): Promise<number> {
  const next = Math.max(useSettingsStore.getState().settings.timeoutMs * 2, 60_000);
  await guard(() => useSettingsStore.getState().update({ timeoutMs: next }));
  return next;
}

/** "Disable SSL Verification for This Request": per-request override, then resend. */
export function disableSslAndRetry(tabId: string): void {
  useTabStore.getState().setVerifySsl(tabId, false);
  void sendTab(tabId);
}

// ---------- Postman ----------

export interface PostmanImportSummary {
  requests: number;
  folders: number;
  variables: number;
  warnings: string[];
}

/** Materialises a parsed Postman collection; collection variables become a new environment. */
export async function importPostman(parsed: PostmanImport): Promise<PostmanImportSummary | undefined> {
  const now = Date.now();
  const ids = new Map(parsed.folders.map((f) => [f.key, newId()]));
  const collections: Collection[] = parsed.folders.map((f, i) => ({
    id: ids.get(f.key) as string,
    parentId: f.parentKey ? (ids.get(f.parentKey) as string) : null,
    name: f.name,
    sortOrder: now + i,
    createdAt: now,
    updatedAt: now,
    ...(f.auth ? { auth: f.auth } : {}),
  }));
  const requests: SavedRequest[] = parsed.requests.map((r, i) => ({
    id: newId(),
    collectionId: ids.get(r.parentKey) as string,
    name: r.name,
    sortOrder: now + i,
    request: r.request,
    createdAt: now,
    updatedAt: now,
  }));
  const ok = await guard(async () => {
    await useCollectionStore.getState().importTree(collections, requests);
    if (parsed.variables.length) {
      const envs = useEnvStore.getState().environments;
      const env = makeEnvironment(parsed.name, ENV_COLORS[envs.length % ENV_COLORS.length], now);
      env.variables = parsed.variables.map((v) => ({ id: newId(), key: v.key, value: v.value, enabled: true, isSecret: false }));
      await useEnvStore.getState().saveAll([...envs, env]);
    }
    return true;
  });
  if (!ok) return undefined;
  const root = collections[0];
  const ui = useUiStore.getState();
  ui.setSidebarView('collections');
  ui.setExpanded([...new Set([...ui.expandedIds, root.id])]);
  return { requests: requests.length, folders: collections.length - 1, variables: parsed.variables.length, warnings: parsed.warnings };
}

export async function exportCollectionToPostman(collectionId: string): Promise<void> {
  const { collections, requests } = useCollectionStore.getState();
  const root = collections.find((c) => c.id === collectionId);
  if (!root) return;
  const doc = exportPostmanCollection(collectionId, collections, requests, newId());
  const fileName = `${root.name.replace(/[\\/:*?"<>|]+/g, '_')}.postman_collection.json`;
  const saved = await guard(() => files.saveFile(fileName, JSON.stringify(doc, null, 2), 'json'));
  if (saved) useUiStore.getState().toast(`Exported "${root.name}" as Postman v2.1`, 'info');
}

/** Saves a finished Collection Runner run as JUnit XML or a self-contained HTML page. */
export async function exportRunReport(report: RunReport, format: 'xml' | 'html'): Promise<void> {
  const content = format === 'xml' ? toJUnitXml(report) : toHtmlReport(report);
  const saved = await guard(() => files.saveFile(reportFileName(report), content, format));
  if (saved) useUiStore.getState().toast(`Saved ${format === 'xml' ? 'JUnit XML' : 'HTML'} report for "${report.name}"`, 'info');
}

// ---------- example responses (mock server) ----------

/** Headers that describe the original transfer, not the example. */
const TRANSFER_HEADERS = new Set(['content-length', 'content-encoding', 'transfer-encoding', 'connection', 'keep-alive', 'date', 'set-cookie']);

/** Replaces the examples of a saved request (the source of truth; tabs only carry a copy for "Save as"). */
export async function setRequestExamples(savedRequestId: string, examples: ResponseExample[]): Promise<boolean> {
  const saved = useCollectionStore.getState().requests.find((r) => r.id === savedRequestId);
  if (!saved) return false;
  const ok = await guard(() => useCollectionStore.getState().updateRequest(savedRequestId, { ...saved.request, examples: examples.length ? examples : undefined }));
  return !!ok;
}

/** Stores the tab's current response as an example of its saved request. */
export async function saveResponseAsExample(tabId: string): Promise<ResponseExample | undefined> {
  const tab = useTabStore.getState().tabs.find((t) => t.id === tabId);
  const ui = useUiStore.getState();
  if (!tab?.response) return undefined;
  if (!tab.savedRequestId || !useCollectionStore.getState().requests.some((r) => r.id === tab.savedRequestId)) {
    ui.toast('Save the request to a collection first — examples belong to saved requests');
    return undefined;
  }
  const res = tab.response;
  if (res.isBase64) {
    ui.toast('Binary responses cannot be saved as examples');
    return undefined;
  }
  const saved = useCollectionStore.getState().requests.find((r) => r.id === tab.savedRequestId);
  const existing = saved?.request.examples ?? [];
  const base = `${res.status}${res.statusText ? ` ${res.statusText}` : ''}`;
  let name = base;
  for (let i = 2; existing.some((e) => e.name === name); i++) name = `${base} (${i})`;
  const example: ResponseExample = {
    id: newId(),
    name,
    status: res.status,
    headers: res.headers.filter((h) => !TRANSFER_HEADERS.has(h.key.toLowerCase())).map((h) => ({ key: h.key, value: h.value })),
    body: res.body,
  };
  if (!(await setRequestExamples(tab.savedRequestId, [...existing, example]))) return undefined;
  ui.toast(`Saved example "${name}" to "${saved?.name ?? tab.name}"`, 'info');
  return example;
}

// ---------- variable capture ----------

/** Writes successful captures into the active environment (or Global); returns results annotated with the target. */
export async function storeCaptures(results: CaptureResult[]): Promise<CaptureResult[]> {
  if (!results.length) return results;
  const env = useEnvStore.getState();
  const targetId = env.activeId ?? GLOBAL_ENV_ID;
  const targetName = env.environments.find((e) => e.id === targetId)?.name ?? 'Global';
  const ok = results.filter((r) => r.ok);
  const saved = await guard(async () => {
    await env.upsertVariables(targetId, ok.map((r) => ({ key: r.variable, value: r.value })));
    return true;
  });
  return results.map((r) => (r.ok && saved ? { ...r, environment: targetName } : r.ok ? { ...r, ok: false, error: 'Could not save' } : r));
}

/** Copies captured response values into the active environment (or Global when none is active). */
async function applyCaptures(tabId: string, request: RequestDefinition, response: HttpResponsePayload): Promise<void> {
  const results = extractCaptures(request.captures ?? [], response);
  if (!results.length) return;
  useTabStore.getState().setCaptured(tabId, await storeCaptures(results));
}

// ---------- drag & drop ----------

export type DragItem = { kind: 'request' | 'collection'; id: string };

/** Whether `item` may be dropped at `target` (used for drag-over feedback). */
export function canDrop(item: DragItem, target: DropTarget): boolean {
  const { collections, requests } = useCollectionStore.getState();
  if (item.kind === 'request') return moveRequest(collections, requests, item.id, target).length > 0;
  if ('requestId' in target) return false;
  return moveCollection(collections, item.id, target).length > 0;
}

export async function dropItem(item: DragItem, target: DropTarget): Promise<void> {
  const { collections, requests, applyMoves } = useCollectionStore.getState();
  if (item.kind === 'request') {
    const changed = moveRequest(collections, requests, item.id, target);
    if (changed.length) await guard(() => applyMoves([], changed));
    const parent = changed.find((r) => r.id === item.id)?.collectionId;
    if (parent) revealInTree(parent);
  } else if (!('requestId' in target)) {
    const changed = moveCollection(collections, item.id, target);
    if (changed.length) await guard(() => applyMoves(changed, []));
    if (target.kind === 'into') revealInTree(target.collectionId);
  }
}

// ---------- GraphQL ----------

/** Runs `query` (e.g. the introspection query) against the tab's endpoint with its headers, auth and environment. */
export async function runGraphqlQuery(tabId: string, query: string): Promise<unknown> {
  const tab = useTabStore.getState().tabs.find((t) => t.id === tabId);
  if (!tab) throw new Error('Tab not found');
  const def = { ...tab.request, method: 'POST' as const, bodyMode: 'graphql' as const, graphql: { query, variables: '' } };
  const oauth2Token = await oauthTokenFor(tab);
  const p = prepareRequest(def, currentScope(), useSettingsStore.getState().settings, inheritedAuthFor(tab.savedRequestId)?.auth, oauth2Token);
  const res = await http.send({
    requestId: newId(),
    method: 'POST',
    url: p.url,
    headers: Object.fromEntries(p.headers),
    body: p.body,
    timeoutMs: p.timeoutMs,
    followRedirects: p.followRedirects,
    verifySsl: p.verifySsl,
    tls: p.tls,
  });
  let json: { data?: unknown; errors?: Array<{ message?: string }> };
  try {
    json = JSON.parse(res.body) as typeof json;
  } catch {
    throw new Error(`HTTP ${res.status}: the endpoint did not return JSON`);
  }
  if (!json.data) throw new Error(json.errors?.map((e) => e.message).join('; ') || `HTTP ${res.status}: no data`);
  return json.data;
}
