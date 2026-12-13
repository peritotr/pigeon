import { create } from 'zustand';
import { grpc, http } from '../lib/platform';
import { GrpcMessageError, grpcPayload, grpcResponse } from '../lib/grpcModel';
import { newId } from '../lib/ids';
import { blankRequest, DEFAULT_REQUEST_NAME, normalizeRequest, toEditableRequest } from '../lib/requestModel';
import { runAssertions } from '../lib/assertions';
import { SseParser } from '../lib/sse';
import { resolveString } from '../lib/variableResolver';
import { prepareRequest } from '../lib/requestBuilder';
import { sendPrepared } from './httpSend';
import { callGrpc } from './grpcCall';
import { reorder } from '../lib/treeMove';
import { buildUrlWithParams, emptyRow, parseParamsFromUrl } from '../lib/urlParams';
import type { VariableScope } from '../lib/variableResolver';
import type { ScriptLog } from '../lib/scriptSandbox';
import {
  HttpAdapterError,
  type BodyMode,
  type HttpErrorCode,
  type HttpMethod,
  type HttpResponsePayload,
  type KeyValueRow,
} from '../types/http';
import type { Assertion, Capture, CaptureResult, TestRun } from '../types/assertions';
import type { AppSettings, AuthConfig, FormField, GrpcConfig, PersistedTab, RequestDefinition, RequestProtocol, OAuth2Token } from '../types/workspace';

export type RequestStatus = 'idle' | 'loading' | 'success' | 'error' | 'cancelled';

export interface TabError {
  code: HttpErrorCode;
  message: string;
  method: HttpMethod;
  url: string;
  elapsedMs: number;
  timeoutMs: number;
}

export interface SendContext {
  scope: VariableScope;
  settings: AppSettings;
  /** Collection/folder auth for requests set to "Inherit from parent". */
  inheritedAuth?: AuthConfig | null;
  /** OAuth 2.0 access token, obtained before sending. */
  oauth2Token?: OAuth2Token | null;
  /** The request as changed by its pre-request script (defaults to the tab's request). */
  request?: RequestDefinition;
  script?: TabScript | null;
}

export interface StreamItem {
  id: number;
  at: number;
  /** event: SSE event · in/out: WebSocket message · info/error: connection notes */
  kind: 'event' | 'in' | 'out' | 'info' | 'error';
  event?: string;
  data: string;
}

/** Live state of an SSE stream or WebSocket session in a tab. */
export interface StreamState {
  protocol: 'sse' | 'ws' | 'grpc';
  state: 'connecting' | 'open' | 'closed';
  url: string;
  head?: { status: number; statusText: string; headers: Array<{ key: string; value: string }>; contentType: string };
  items: StreamItem[];
  startedAt: number;
  endedAt?: number;
  bytes: number;
}

const MAX_STREAM_ITEMS = 2000;
/** Open WebSocket per tab (kept outside the store: not serialisable). */
const sockets = new Map<string, WebSocket>();
let streamSeq = 0;

export interface Tab extends PersistedTab {
  status: RequestStatus;
  response: HttpResponsePayload | null;
  error: TabError | null;
  activeRequestId: string | null;
  /** Date.now() when the in-flight request started (drives the live timer). */
  startedAt: number | null;
  /** Resolved URL / SSL mode of the last request sent from this tab. */
  sent: { url: string; verifySsl: boolean } | null;
  /** Assertion results for the current response (null when the request has no enabled tests). */
  testRun: TestRun | null;
  /** Variables captured from the current response. */
  captured: CaptureResult[];
  stream: StreamState | null;
  /** Console output / error of the pre-request script of the last send (null when it had none). */
  script: TabScript | null;
}

export interface TabScript {
  logs: ScriptLog[];
  error?: string;
  durationMs: number;
}

export interface SendResult {
  request: RequestDefinition;
  response: HttpResponsePayload | null;
  error: string | null;
  cancelled: boolean;
}

interface TabState {
  tabs: Tab[];
  activeTabId: string;

  hydrate(tabs: PersistedTab[], activeTabId: string | null): void;
  newTab(init?: Partial<Pick<PersistedTab, 'name' | 'savedRequestId' | 'request'>>, opts?: { activate?: boolean }): string;
  closeTab(id: string): void;
  closeOtherTabs(id: string): void;
  duplicateTab(id: string): string | null;
  setActive(id: string): void;
  activateNext(delta: 1 | -1): void;
  moveTab(dragId: string, targetId: string, place: 'before' | 'after'): void;

  setMethod(id: string, method: HttpMethod): void;
  setUrl(id: string, url: string): void;
  setParams(id: string, rows: KeyValueRow[]): void;
  setHeaders(id: string, rows: KeyValueRow[]): void;
  setBodyMode(id: string, mode: BodyMode): void;
  setBody(id: string, body: string): void;
  setFormFields(id: string, fields: FormField[]): void;
  setGraphql(id: string, patch: Partial<NonNullable<RequestDefinition['graphql']>>): void;
  setAuth(id: string, patch: Partial<AuthConfig>): void;
  setVerifySsl(id: string, verifySsl: boolean | undefined): void;
  setTests(id: string, tests: Assertion[]): void;
  setProtocol(id: string, protocol: RequestProtocol): void;
  wsConnect(id: string, ctx: SendContext): void;
  wsDisconnect(id: string): void;
  wsSend(id: string, ctx: SendContext): void;
  clearStream(id: string): void;
  setCaptures(id: string, captures: Capture[]): void;
  setPreRequestScript(id: string, script: string): void;
  setGrpc(id: string, grpc: GrpcConfig): void;
  /** Interactive gRPC client/bidi stream: open, send the editor's message, half-close. */
  grpcStreamOpen(id: string, ctx: SendContext): Promise<void>;
  grpcStreamSend(id: string, scope: VariableScope): Promise<void>;
  grpcStreamEnd(id: string): Promise<void>;
  setCaptured(id: string, captured: CaptureResult[]): void;
  /** Shows a pre-request script failure; the request is not sent. */
  failScript(id: string, script: TabScript): void;
  /** Displays a stored response (history) without sending. */
  showResponse(id: string, response: HttpResponsePayload): void;
  /** Replaces the whole request (e.g. cURL import into the current tab). */
  replaceRequest(id: string, request: RequestDefinition): void;

  /** Links the tab to a saved request and resets its dirty baseline. */
  markSaved(id: string, savedRequestId: string, name: string): void;
  renameLinked(savedRequestId: string, name: string): void;
  unlinkSaved(savedRequestIds: string[]): void;

  send(id: string, ctx: SendContext): Promise<SendResult | null>;
  cancel(id: string): Promise<void>;
}

function makeTab(p: Partial<PersistedTab> = {}): Tab {
  const request = p.request ? toEditableRequest(p.request) : blankRequest();
  return {
    id: p.id ?? newId(),
    savedRequestId: p.savedRequestId ?? null,
    name: p.name ?? DEFAULT_REQUEST_NAME,
    request,
    baseline: p.baseline ?? normalizeRequest(request),
    status: 'idle',
    response: null,
    error: null,
    activeRequestId: null,
    startedAt: null,
    sent: null,
    testRun: null,
    captured: [],
    stream: null,
    script: null,
  };
}

export function isTabDirty(tab: Pick<PersistedTab, 'request' | 'baseline'>): boolean {
  return normalizeRequest(tab.request) !== tab.baseline;
}

/** A blank, untouched, unsaved tab — safe to reuse instead of opening another. */
export function isPristine(tab: Tab): boolean {
  return tab.savedRequestId === null && !isTabDirty(tab) && tab.request.url === '' && tab.status === 'idle';
}

export const useTabStore = create<TabState>((set, get) => {
  const first = makeTab();

  const patchTab = (id: string, fn: (t: Tab) => Partial<Tab>) =>
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...fn(t) } : t)) }));
  const patchRequest = (id: string, fn: (r: RequestDefinition) => Partial<RequestDefinition>) =>
    patchTab(id, (t) => ({ request: { ...t.request, ...fn(t.request) } }));

  /** SSE: streams the response, parsing events as they arrive. */
  const streamSse = async (
    id: string,
    requestId: string,
    request: RequestDefinition,
    prepared: ReturnType<typeof prepareRequest>,
    startedAt: number,
  ): Promise<SendResult> => {
    const parser = new SseParser();
    const current = () => get().tabs.find((t) => t.id === id)?.activeRequestId === requestId;
    const update = (fn: (s: StreamState) => Partial<StreamState>) =>
      patchTab(id, (t) => (t.stream && current() ? { stream: { ...t.stream, ...fn(t.stream) } } : {}));
    const add = (items: Array<Omit<StreamItem, 'id' | 'at'>>) =>
      update((s) => ({ items: [...s.items, ...items.map((i) => ({ ...i, id: ++streamSeq, at: Date.now() }))].slice(-MAX_STREAM_ITEMS) }));
    patchTab(id, () => ({ response: null, error: null, stream: { protocol: 'sse', state: 'connecting', url: prepared.url, items: [], startedAt, bytes: 0 } }));
    try {
      await http.stream(
        {
          requestId,
          method: prepared.method,
          url: prepared.url,
          headers: { Accept: 'text/event-stream', ...Object.fromEntries(prepared.headers) },
          body: prepared.body,
          timeoutMs: prepared.timeoutMs,
          followRedirects: prepared.followRedirects,
          verifySsl: prepared.verifySsl,
          tls: prepared.tls,
        },
        (e) => {
          if (e.type === 'head') update(() => ({ head: { status: e.status, statusText: e.statusText, headers: e.headers, contentType: e.contentType }, state: 'open' }));
          else if (e.type === 'chunk') {
            update((s) => ({ bytes: s.bytes + e.text.length }));
            const events = parser.push(e.text);
            if (events.length) add(events.map((ev) => ({ kind: 'event' as const, event: ev.event, data: ev.data })));
          } else {
            const tail = parser.end();
            if (tail.length) add(tail.map((ev) => ({ kind: 'event' as const, event: ev.event, data: ev.data })));
          }
        },
      );
      update(() => ({ state: 'closed', endedAt: Date.now() }));
      add([{ kind: 'info', data: 'Stream ended' }]);
      if (current()) patchTab(id, () => ({ status: 'success', activeRequestId: null, startedAt: null }));
      return { request, response: null, error: null, cancelled: false };
    } catch (e) {
      const err = e instanceof HttpAdapterError ? e : new HttpAdapterError(String(e), 'internal');
      const cancelled = err.kind === 'cancelled';
      const hadHead = !!get().tabs.find((t) => t.id === id)?.stream?.head;
      if (current()) {
        if (hadHead || cancelled) {
          update(() => ({ state: 'closed', endedAt: Date.now() }));
          add([{ kind: cancelled ? 'info' : 'error', data: cancelled ? 'Stopped by client' : `${err.code}: ${err.message}` }]);
          patchTab(id, () => ({ status: hadHead ? 'success' : 'cancelled', activeRequestId: null, startedAt: null, ...(hadHead ? {} : { stream: null, error: { code: err.code, message: err.message, method: request.method, url: prepared.url, elapsedMs: Date.now() - startedAt, timeoutMs: prepared.timeoutMs } }) }));
        } else {
          patchTab(id, () => ({
            status: 'error',
            stream: null,
            activeRequestId: null,
            startedAt: null,
            error: { code: err.code, message: err.message, method: request.method, url: prepared.url, elapsedMs: Date.now() - startedAt, timeoutMs: prepared.timeoutMs },
          }));
        }
      }
      return { request, response: null, error: `${err.code}: ${err.message}`, cancelled: true };
    }
  };

  return {
    tabs: [first],
    activeTabId: first.id,

    hydrate(persisted, activeTabId) {
      const tabs = persisted.map((p) => makeTab(p));
      if (tabs.length === 0) tabs.push(makeTab());
      const active = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
      set({ tabs, activeTabId: active.id });
    },

    newTab(init = {}, { activate = true } = {}) {
      const tab = makeTab({ ...init, name: init.name ?? DEFAULT_REQUEST_NAME });
      set((s) => ({ tabs: [...s.tabs, tab], activeTabId: activate ? tab.id : s.activeTabId }));
      return tab.id;
    },

    closeTab(id) {
      const { tabs, activeTabId } = get();
      const idx = tabs.findIndex((t) => t.id === id);
      if (idx < 0) return;
      const tab = tabs[idx];
      if (tab.activeRequestId) void http.cancel(tab.activeRequestId).catch(() => undefined);
      sockets.get(id)?.close(1000, 'Tab closed');
      const remaining = tabs.filter((t) => t.id !== id);
      if (remaining.length === 0) {
        const fresh = makeTab();
        set({ tabs: [fresh], activeTabId: fresh.id });
        return;
      }
      const nextActive = activeTabId === id ? remaining[Math.min(idx, remaining.length - 1)].id : activeTabId;
      set({ tabs: remaining, activeTabId: nextActive });
    },

    closeOtherTabs(id) {
      const { tabs } = get();
      for (const t of tabs) {
        if (t.id === id) continue;
        if (t.activeRequestId) void http.cancel(t.activeRequestId).catch(() => undefined);
        sockets.get(t.id)?.close(1000, 'Tab closed');
      }
      set({ tabs: tabs.filter((t) => t.id === id), activeTabId: id });
    },

    duplicateTab(id) {
      const src = get().tabs.find((t) => t.id === id);
      if (!src) return null;
      const copy = makeTab({ name: `${src.name} Copy`, request: src.request });
      set((s) => {
        const idx = s.tabs.findIndex((t) => t.id === id);
        const tabs = [...s.tabs];
        tabs.splice(idx + 1, 0, copy);
        return { tabs, activeTabId: copy.id };
      });
      return copy.id;
    },

    setActive(id) {
      if (get().tabs.some((t) => t.id === id)) set({ activeTabId: id });
    },

    activateNext(delta) {
      const { tabs, activeTabId } = get();
      const idx = tabs.findIndex((t) => t.id === activeTabId);
      set({ activeTabId: tabs[(idx + delta + tabs.length) % tabs.length].id });
    },

    moveTab: (dragId, targetId, place) => set((s) => ({ tabs: reorder(s.tabs, dragId, targetId, place) })),

    setMethod: (id, method) => patchRequest(id, () => ({ method })),
    setUrl: (id, url) =>
      patchRequest(id, (r) => {
        const previous = r.params.filter((p) => p.key !== '' || p.value !== '' || !p.enabled);
        return { url, params: [...parseParamsFromUrl(url, previous), emptyRow()] };
      }),
    setParams: (id, rows) => patchRequest(id, (r) => ({ params: rows, url: buildUrlWithParams(r.url, rows) })),
    setHeaders: (id, rows) => patchRequest(id, () => ({ headers: rows })),
    setBodyMode: (id, bodyMode) =>
      patchRequest(id, (r) => {
        const contentType =
          bodyMode === 'json' || bodyMode === 'graphql'
            ? 'application/json'
            : bodyMode === 'text'
              ? 'text/plain'
              : bodyMode === 'urlencoded'
                ? 'application/x-www-form-urlencoded'
                : null;
        const idx = r.headers.findIndex((h) => h.key.toLowerCase() === 'content-type');
        let headers = r.headers;
        // multipart/form-data needs the client-generated boundary: drop a manual Content-Type.
        if (bodyMode === 'form' && idx >= 0) headers = headers.filter((_, i) => i !== idx);
        if (contentType && idx < 0) headers = [{ ...emptyRow(), key: 'Content-Type', value: contentType }, ...headers];
        else if (contentType && idx >= 0) headers = headers.map((h, i) => (i === idx ? { ...h, value: contentType } : h));
        const graphql = bodyMode === 'graphql' && !r.graphql ? { query: '', variables: '' } : r.graphql;
        return { bodyMode, headers, ...(graphql ? { graphql } : {}) };
      }),
    setBody: (id, body) => patchRequest(id, () => ({ body })),
    setFormFields: (id, formFields) => patchRequest(id, () => ({ formFields })),
    setGraphql: (id, patch) => patchRequest(id, (r) => ({ graphql: { query: '', variables: '', ...r.graphql, ...patch } })),
    setAuth: (id, patch) => patchRequest(id, (r) => ({ auth: { ...r.auth, ...patch } })),
    setVerifySsl: (id, verifySsl) =>
      patchTab(id, (t) => {
        const { verifySsl: _drop, ...rest } = t.request;
        void _drop;
        return { request: verifySsl === false ? { ...rest, verifySsl: false } : rest };
      }),
    setTests: (id, tests) => patchRequest(id, () => ({ tests })),
    setProtocol: (id, protocol) => {
      const tab = get().tabs.find((t) => t.id === id);
      if (tab?.request.protocol === 'ws' && protocol !== 'ws') get().wsDisconnect(id);
      patchRequest(id, (r) => ({
        protocol: protocol === 'http' ? undefined : protocol,
        method: protocol === 'http' ? r.method : 'GET',
        ...(protocol === 'grpc' ? { bodyMode: 'json' as const, grpc: r.grpc ?? { service: '', method: '' } } : {}),
      }));
      patchTab(id, () => ({ stream: null, response: null, status: 'idle', error: null }));
    },
    clearStream: (id) => patchTab(id, (t) => (t.stream ? { stream: { ...t.stream, items: [] } } : {})),

    wsConnect(id, ctx) {
      const tab = get().tabs.find((t) => t.id === id);
      if (!tab || sockets.has(id)) return;
      const url = resolveString(tab.request.url, ctx.scope).trim();
      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch (e) {
        patchTab(id, () => ({
          status: 'error',
          stream: null,
          error: { code: 'INVALID_REQUEST', message: e instanceof Error ? e.message : String(e), method: 'GET', url, elapsedMs: 0, timeoutMs: 0 },
        }));
        return;
      }
      sockets.set(id, ws);
      const startedAt = Date.now();
      patchTab(id, () => ({ status: 'idle', error: null, response: null, stream: { protocol: 'ws', state: 'connecting', url, items: [], startedAt, bytes: 0 } }));
      const push = (item: Omit<StreamItem, 'id' | 'at'>, patch: Partial<StreamState> = {}) =>
        patchTab(id, (t) =>
          t.stream && sockets.get(id) === ws
            ? { stream: { ...t.stream, ...patch, items: [...t.stream.items, { ...item, id: ++streamSeq, at: Date.now() }].slice(-MAX_STREAM_ITEMS) } }
            : {},
        );
      ws.onopen = () => push({ kind: 'info', data: `Connected to ${url}` }, { state: 'open' });
      ws.onmessage = (e) => {
        const data = typeof e.data === 'string' ? e.data : '[binary message]';
        patchTab(id, (t) =>
          t.stream
            ? { stream: { ...t.stream, bytes: t.stream.bytes + data.length, items: [...t.stream.items, { id: ++streamSeq, at: Date.now(), kind: 'in' as const, data }].slice(-MAX_STREAM_ITEMS) } }
            : {},
        );
      };
      ws.onerror = () => push({ kind: 'error', data: 'Connection error (the browser does not expose details)' });
      ws.onclose = (e) => {
        push({ kind: 'info', data: `Disconnected${e.code ? ` · code ${e.code}` : ''}${e.reason ? ` · ${e.reason}` : ''}` }, { state: 'closed', endedAt: Date.now() });
        if (sockets.get(id) === ws) sockets.delete(id);
      };
    },
    wsDisconnect(id) {
      const ws = sockets.get(id);
      if (ws && ws.readyState <= WebSocket.OPEN) ws.close(1000, 'Closed by client');
    },
    wsSend(id, ctx) {
      const ws = sockets.get(id);
      const tab = get().tabs.find((t) => t.id === id);
      if (!ws || ws.readyState !== WebSocket.OPEN || !tab) return;
      const data = resolveString(tab.request.body, ctx.scope);
      ws.send(data);
      patchTab(id, (t) =>
        t.stream ? { stream: { ...t.stream, items: [...t.stream.items, { id: ++streamSeq, at: Date.now(), kind: 'out' as const, data }].slice(-MAX_STREAM_ITEMS) } } : {},
      );
    },
    setCaptures: (id, captures) => patchRequest(id, () => ({ captures })),
    setPreRequestScript: (id, preRequestScript) => patchRequest(id, () => ({ preRequestScript })),
    setGrpc: (id, grpc) => patchRequest(id, () => ({ grpc })),

    async grpcStreamOpen(id, ctx) {
      const tab = get().tabs.find((t) => t.id === id);
      if (!tab || tab.stream?.state === 'open' || tab.stream?.state === 'connecting') return;
      const def = ctx.request ?? tab.request;
      const cfg = def.grpc ?? { service: '', method: '' };
      const prepared = prepareRequest({ ...def, method: 'POST', bodyMode: 'json' }, ctx.scope, ctx.settings, ctx.inheritedAuth, ctx.oauth2Token);
      const requestId = newId();
      const startedAt = Date.now();
      let payload;
      try {
        payload = { ...grpcPayload(requestId, prepared, cfg), messages: [] as string[] };
      } catch (e) {
        patchTab(id, () => ({ status: 'error', stream: null, error: { code: 'INVALID_REQUEST', message: e instanceof Error ? e.message : String(e), method: 'POST', url: prepared.url, elapsedMs: 0, timeoutMs: 0 } }));
        return;
      }
      patchTab(id, () => ({ status: 'idle', error: null, response: null, testRun: null, activeRequestId: requestId, stream: { protocol: 'grpc', state: 'connecting', url: prepared.url, items: [], startedAt, bytes: 0 } }));
      const mine = () => get().tabs.find((t) => t.id === id)?.activeRequestId === requestId;
      const push = (item: Omit<StreamItem, 'id' | 'at'>, patch: Partial<StreamState> = {}) =>
        patchTab(id, (t) =>
          t.stream && t.activeRequestId === requestId
            ? { stream: { ...t.stream, ...patch, bytes: t.stream.bytes + (item.kind === 'in' ? item.data.length : 0), items: [...t.stream.items, { ...item, id: ++streamSeq, at: Date.now() }].slice(-MAX_STREAM_ITEMS) } }
            : {},
        );
      try {
        await grpc.openStream(payload, (e) => {
          if (!mine()) return;
          if (e.kind === 'opened') push({ kind: 'info', data: `Stream open: ${cfg.service}/${cfg.method}. Send messages, then End Stream.` }, { state: 'open' });
          else if (e.kind === 'headers') push({ kind: 'info', data: `Response headers: ${e.metadata.map(([k, v]) => `${k}: ${v}`).join(', ') || '(none)'}` });
          else if (e.kind === 'message') push({ kind: 'in', data: e.json });
          else {
            const r = e.result;
            const response = grpcResponse(r, cfg);
            push({ kind: r.code === 0 ? 'info' : 'error', data: `Status ${r.codeName}${r.statusMessage ? `: ${r.statusMessage}` : ''} · ${r.responses.length} message${r.responses.length === 1 ? '' : 's'}` }, { state: 'closed', endedAt: Date.now() });
            patchTab(id, () => ({ response, testRun: runAssertions(def.tests, response, (t) => resolveString(t, ctx.scope)) }));
          }
        });
      } catch (e) {
        const err = e instanceof HttpAdapterError ? e : new HttpAdapterError(String(e), 'internal');
        push({ kind: err.kind === 'cancelled' ? 'info' : 'error', data: err.kind === 'cancelled' ? 'Stream cancelled' : err.message }, { state: 'closed', endedAt: Date.now() });
      } finally {
        if (mine()) patchTab(id, (t) => ({ activeRequestId: null, ...(t.stream && t.stream.state !== 'closed' ? { stream: { ...t.stream, state: 'closed' as const, endedAt: Date.now() } } : {}) }));
      }
    },

    async grpcStreamSend(id, scope) {
      const tab = get().tabs.find((t) => t.id === id);
      const requestId = tab?.activeRequestId;
      if (!tab || !requestId || tab.stream?.protocol !== 'grpc' || tab.stream.state !== 'open') return;
      const message = resolveString(tab.request.body.trim() || '{}', scope);
      const push = (kind: StreamItem['kind'], data: string) =>
        patchTab(id, (t) => (t.stream ? { stream: { ...t.stream, items: [...t.stream.items, { id: ++streamSeq, at: Date.now(), kind, data }].slice(-MAX_STREAM_ITEMS) } } : {}));
      try {
        await grpc.streamSend(requestId, message);
        push('out', message);
      } catch (e) {
        push('error', e instanceof Error ? e.message : String(e));
      }
    },

    async grpcStreamEnd(id) {
      const tab = get().tabs.find((t) => t.id === id);
      if (!tab?.activeRequestId || tab.stream?.protocol !== 'grpc') return;
      await grpc.streamEnd(tab.activeRequestId);
      patchTab(id, (t) => (t.stream ? { stream: { ...t.stream, items: [...t.stream.items, { id: ++streamSeq, at: Date.now(), kind: 'info' as const, data: 'Request stream ended; waiting for the server to finish' }].slice(-MAX_STREAM_ITEMS) } } : {}));
    },
    setCaptured: (id, captured) => patchTab(id, () => ({ captured })),
    failScript: (id, script) =>
      patchTab(id, (t) => ({
        status: 'error',
        response: null,
        testRun: null,
        captured: [],
        script,
        error: {
          code: 'INVALID_REQUEST',
          message: `Pre-request script failed — ${(script.error ?? '').split('\n')[0]}. The request was not sent; see the Console tab.`,
          method: t.request.method,
          url: t.request.url,
          elapsedMs: 0,
          timeoutMs: 0,
        },
      })),
    showResponse: (id, response) =>
      patchTab(id, (t) => ({ status: 'success', response, error: null, testRun: runAssertions(t.request.tests, response), captured: [] })),
    replaceRequest: (id, request) => patchTab(id, () => ({ request: toEditableRequest(request) })),

    markSaved: (id, savedRequestId, name) =>
      patchTab(id, (t) => ({ savedRequestId, name, baseline: normalizeRequest(t.request) })),
    renameLinked: (savedRequestId, name) =>
      set((s) => ({ tabs: s.tabs.map((t) => (t.savedRequestId === savedRequestId ? { ...t, name } : t)) })),
    unlinkSaved: (ids) =>
      set((s) => ({
        // The tab keeps its content but becomes an unsaved (dirty) draft.
        tabs: s.tabs.map((t) => (t.savedRequestId && ids.includes(t.savedRequestId) ? { ...t, savedRequestId: null, baseline: '' } : t)),
      })),

    async send(id, ctx) {
      const tab = get().tabs.find((t) => t.id === id);
      if (!tab || tab.status === 'loading') return null;
      const request = tab.request;
      const def = ctx.request ?? request;
      // gRPC: the body is the message and the headers are the metadata, so prepare it like a POST.
      const forPrepare = def.protocol === 'grpc' ? { ...def, method: 'POST' as const, bodyMode: 'json' as const } : def;
      const prepared = prepareRequest(forPrepare, ctx.scope, ctx.settings, ctx.inheritedAuth, ctx.oauth2Token);
      patchTab(id, () => ({ script: ctx.script ?? null }));
      const url = prepared.url;
      const fail = (code: HttpErrorCode, message: string) =>
        patchTab(id, () => ({
          status: 'error',
          response: null,
          sent: { url, verifySsl: prepared.verifySsl },
          error: { code, message, method: request.method, url, elapsedMs: 0, timeoutMs: prepared.timeoutMs },
        }));
      if (!url) {
        fail('INVALID_REQUEST', 'Enter a request URL first.');
        return null;
      }
      if (prepared.unresolved.length && /^https?:\/\/\{\{/.test(url)) {
        fail('INVALID_REQUEST', `Unresolved variable ${prepared.unresolved.map((v) => `{{${v}}}`).join(', ')} — select an environment that defines it.`);
        return null;
      }
      const requestId = newId();
      const startedAt = Date.now();
      patchTab(id, () => ({ status: 'loading', activeRequestId: requestId, startedAt, sent: { url, verifySsl: prepared.verifySsl } }));

      if (request.protocol === 'sse') return streamSse(id, requestId, request, prepared, startedAt);

      const stillCurrent = () => get().tabs.find((t) => t.id === id)?.activeRequestId === requestId;
      try {
        const response =
          def.protocol === 'grpc'
            ? grpcResponse(await callGrpc(requestId, { ...prepared, url }, def.grpc), def.grpc)
            : await sendPrepared(requestId, { ...prepared, url });
        if (stillCurrent()) {
          // Tests run automatically once the response arrives (design § 6).
          const testRun = runAssertions(request.tests, response, (t) => resolveString(t, ctx.scope));
          patchTab(id, () => ({ status: 'success', response, testRun, captured: [], error: null, activeRequestId: null, startedAt: null }));
        }
        return { request, response, error: null, cancelled: false };
      } catch (e) {
        const adapterError = e instanceof HttpAdapterError ? e : e instanceof GrpcMessageError ? new HttpAdapterError(e.message, 'invalid_request') : new HttpAdapterError(String(e), 'internal');
        const cancelled = adapterError.kind === 'cancelled';
        const error: TabError = {
          code: adapterError.code,
          message: adapterError.message,
          method: request.method,
          url,
          elapsedMs: Date.now() - startedAt,
          timeoutMs: prepared.timeoutMs,
        };
        if (stillCurrent()) {
          patchTab(id, () => ({
            status: cancelled ? 'cancelled' : 'error',
            error,
            response: null,
            testRun: null,
            captured: [],
            activeRequestId: null,
            startedAt: null,
          }));
        }
        return { request, response: null, error: `${error.code}: ${error.message}`, cancelled };
      }
    },

    async cancel(id) {
      const requestId = get().tabs.find((t) => t.id === id)?.activeRequestId;
      if (requestId) {
        await http.cancel(requestId).catch(() => undefined);
        await grpc.cancel(requestId).catch(() => undefined);
      }
    },
  };
});

export function toPersistedTab(t: Tab): PersistedTab {
  return { id: t.id, savedRequestId: t.savedRequestId, name: t.name, request: t.request, baseline: t.baseline };
}

export function useActiveTab(): Tab {
  return useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId) ?? s.tabs[0]);
}
