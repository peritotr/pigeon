import { ChevronDown } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { useDismiss } from '../../hooks/useDismiss';
import { isTabDirty, useActiveTab, useTabStore } from '../../store/useTabStore';
import { useUiStore } from '../../store/useUiStore';
import { importCurlIntoTab, saveTab, sendOrCancelActive, toggleWsConnection } from '../../store/workspace';
import { HTTP_METHODS, type HttpMethod } from '../../types/http';
import { MENU_ITEM, MENU_PANEL } from '../common/menuStyles';
import { METHOD_TEXT, requestTag } from '../common/methodColors';
import type { RequestProtocol } from '../../types/workspace';
import { Kbd, mod } from '../common/ui';
import { modKey } from '../common/shortcuts';
import { VariableInput } from '../common/VariableInput';

export function UrlRow() {
  const tab = useActiveTab();
  const dirty = isTabDirty(tab);
  const loading = tab.status === 'loading';

  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
      <div className="relative flex h-9 min-w-0 flex-1 items-center rounded-md border border-border bg-elevated focus-within:border-accent">
        <MethodPicker tabId={tab.id} method={tab.request.method} protocol={tab.request.protocol ?? 'http'} />
        <UrlInput tabId={tab.id} url={tab.request.url} />
        {tab.request.protocol === 'ws' ? (
          <WsButton tabId={tab.id} state={tab.stream?.state} />
        ) : loading ? (
          <button
            type="button"
            onClick={sendOrCancelActive}
            title={`Cancel (${mod('↵')})`}
            className="mx-[3px] flex h-7 shrink-0 items-center gap-2 rounded-sm border border-border bg-surface px-2.5 text-[12px] font-semibold text-danger hover:border-danger-strong"
          >
            <span className="size-2.5 animate-spin-fast rounded-full border-[1.5px] border-danger/30 border-t-danger" />
            {tab.request.protocol === 'sse' && tab.stream?.state === 'open' ? 'Stop' : 'Cancel'}
          </button>
        ) : (
          <button
            type="button"
            onClick={sendOrCancelActive}
            className="mx-[3px] flex h-7 shrink-0 items-center gap-2 rounded-sm bg-accent pl-3 pr-1.5 text-[12px] font-semibold text-white hover:bg-accent-hover"
          >
            {tab.request.protocol === 'sse' ? 'Stream' : tab.request.protocol === 'grpc' ? 'Invoke' : 'Send'} <Kbd onAccent>{modKey === '⌘' ? '⌘↵' : 'Ctrl↵'}</Kbd>
          </button>
        )}
      </div>
      <button
        type="button"
        title="Generate code snippet"
        onClick={() => useUiStore.getState().openModal('code')}
        className="flex h-9 shrink-0 items-center gap-[7px] rounded-md border border-border px-2.5 text-[12px] font-medium text-secondary hover:bg-elevated hover:text-fg"
      >
        <span className="font-mono text-[11px] font-semibold">&lt;/&gt;</span>
        Code
      </button>
      <button
        type="button"
        title="Save request"
        onClick={() => void saveTab(tab.id)}
        className={`flex h-9 shrink-0 items-center gap-2 rounded-md border border-border px-2.5 text-[12px] font-medium hover:bg-elevated ${
          dirty || !tab.savedRequestId ? 'text-fg' : 'text-muted'
        }`}
      >
        Save <Kbd>{mod('S')}</Kbd>
      </button>
    </div>
  );
}

function WsButton({ tabId, state }: { tabId: string; state?: 'connecting' | 'open' | 'closed' }) {
  const live = state === 'open' || state === 'connecting';
  return (
    <button
      type="button"
      onClick={() => toggleWsConnection(tabId)}
      className={`mx-[3px] flex h-7 shrink-0 items-center gap-2 rounded-sm px-3 text-[12px] font-semibold ${
        live ? 'border border-border bg-surface text-danger hover:border-danger-strong' : 'bg-accent text-white hover:bg-accent-hover'
      }`}
    >
      {state === 'connecting' && <span className="size-2.5 animate-spin-fast rounded-full border-[1.5px] border-danger/30 border-t-danger" />}
      {live ? 'Disconnect' : 'Connect'}
    </button>
  );
}

function MethodPicker({ tabId, method, protocol }: { tabId: string; method: HttpMethod; protocol: RequestProtocol }) {
  const setMethod = useTabStore((s) => s.setMethod);
  const setProtocol = useTabStore((s) => s.setProtocol);
  const tag = requestTag({ method, protocol });
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);

  return (
    <div ref={ref} className="relative h-full shrink-0">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="HTTP method"
        onClick={() => setOpen((o) => !o)}
        className={`flex h-full w-[88px] items-center justify-between border-r border-border pl-3 pr-2.5 font-mono text-[12px] font-semibold ${protocol === 'http' ? METHOD_TEXT[method] : tag.cls}`}
      >
        <span>{protocol === 'http' ? method : tag.label}</span>
        <ChevronDown size={11} className="text-muted" />
      </button>
      {open && (
        <div role="listbox" className={`absolute -left-px top-[calc(100%+4px)] z-50 w-[120px] ${MENU_PANEL}`}>
          {HTTP_METHODS.map((m) => (
            <button
              key={m}
              type="button"
              role="option"
              aria-selected={m === method}
              onClick={() => {
                if (protocol !== 'http') setProtocol(tabId, 'http');
                setMethod(tabId, m);
                close();
              }}
              className={`${MENU_ITEM} font-mono text-[12px] font-semibold ${METHOD_TEXT[m]} ${protocol === 'http' && m === method ? 'bg-elevated' : ''}`}
            >
              {m}
            </button>
          ))}
          <div className="my-1 h-px bg-border" />
          {(['ws', 'sse', 'grpc'] as const).map((p) => (
            <button
              key={p}
              type="button"
              role="option"
              aria-selected={protocol === p}
              title={p === 'ws' ? 'WebSocket' : p === 'sse' ? 'Server-Sent Events' : 'gRPC (HTTP/2, protobuf)'}
              onClick={() => {
                setProtocol(tabId, p);
                close();
              }}
              className={`${MENU_ITEM} justify-between font-mono text-[12px] font-semibold ${p === 'ws' ? 'text-proto-ws' : p === 'sse' ? 'text-proto-sse' : 'text-proto-grpc'} ${protocol === p ? 'bg-elevated' : ''}`}
            >
              {p === 'grpc' ? 'gRPC' : p.toUpperCase()}
              <span className="font-sans text-[10px] font-normal text-muted">{p === 'ws' ? 'WebSocket' : p === 'sse' ? 'Events' : 'Protobuf'}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** URL field: `?…` in the secondary colour, `{{variables}}` highlighted; pasting a curl command imports it. */
function UrlInput({ tabId, url }: { tabId: string; url: string }) {
  const setUrl = useTabStore((s) => s.setUrl);
  const q = url.indexOf('?');
  return (
    <VariableInput
      aria-label="URL"
      value={url}
      placeholder="Enter request URL"
      onChange={(v) => setUrl(tabId, v)}
      dimFrom={q >= 0 ? q : undefined}
      className="h-full flex-1 font-code text-[13px]"
      onPasteText={(text, e) => {
        if (/^\s*curl\s/i.test(text) && importCurlIntoTab(tabId, text)) e.preventDefault();
      }}
    />
  );
}
