import { useState } from 'react';
import { getProxyEndpoint } from '../../lib/platform';
import { useSettingsStore } from '../../store/useSettingsStore';
import type { TabError } from '../../store/useTabStore';
import { disableSslAndRetry, increaseTimeout, sendOrCancelActive } from '../../store/workspace';
import { TONE_BADGE } from '../common/methodColors';
import { Kbd, mod } from '../common/ui';
import { presentError } from './errorStates';

export function ErrorState({ error, tabId }: { error: TabError; tabId: string }) {
  const p = presentError(error.code, error.timeoutMs);
  const proxy = error.code === 'PROXY_UNREACHABLE';
  const cert = error.code === 'SELF_SIGNED_CERT' || error.code === 'CERT_INVALID';
  const timeout = error.code === 'TIMEOUT';
  const target = proxy
    ? `POST ${new URL(getProxyEndpoint(), window.location.href).toString()}`
    : error.url
      ? `${error.method} ${error.url}`
      : '—';
  const detail = proxy
    ? `In web mode every request is routed through the local proxy server. Start it, then retry. (${error.message})`
    : error.message;

  return (
    <div className="flex max-w-[640px] flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className={`inline-flex h-5 items-center rounded-sm px-[7px] font-mono text-[11px] font-semibold ${TONE_BADGE[p.tone]}`}>
          {p.label}
        </span>
        <span className="text-[13px] font-semibold">{p.title}</span>
      </div>
      <div className="grid grid-cols-[52px_minmax(0,1fr)] gap-x-3 gap-y-1 font-code text-[12px] leading-[18px]">
        <span className="text-muted">target</span>
        <span className="break-all">{target}</span>
        <span className="text-muted">detail</span>
        <span className="break-words text-secondary">{detail}</span>
      </div>
      {p.causes && (
        <div className="flex flex-col gap-1">
          <span className="label-caps">Possible causes</span>
          {p.causes.map((c) => (
            <div key={c} className="flex gap-2 text-secondary">
              <span className="font-mono text-muted">–</span>
              <span>{c}</span>
            </div>
          ))}
        </div>
      )}
      {proxy && <CommandBox command="npm run dev:web" />}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={sendOrCancelActive}
          className="flex h-8 items-center gap-2 whitespace-nowrap rounded-md border border-border px-3 text-[12px] font-medium text-fg hover:bg-elevated"
        >
          Retry <Kbd>{mod('↵')}</Kbd>
        </button>
        {cert && (
          <button
            type="button"
            onClick={() => disableSslAndRetry(tabId)}
            className="flex h-8 items-center whitespace-nowrap rounded-md border border-[rgba(245,158,11,.45)] px-3 text-[12px] font-medium text-warning hover:bg-[rgba(245,158,11,.1)]"
          >
            Disable SSL Verification for This Request
          </button>
        )}
        {timeout && <IncreaseTimeout />}
      </div>
    </div>
  );
}

function IncreaseTimeout() {
  const current = useSettingsStore((s) => s.settings.timeoutMs);
  const [changed, setChanged] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" onClick={() => void increaseTimeout().then(() => setChanged(true))} className="font-medium text-accent hover:text-accent-hover">
        Increase Timeout
      </button>
      {changed && (
        <span className="font-mono text-[11px] text-success">Timeout set to {current.toLocaleString('en-US')} ms — retry to apply</span>
      )}
    </div>
  );
}

function CommandBox({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex h-9 items-center gap-2 rounded-md border border-border bg-surface pl-3 pr-1 font-mono text-[12px]">
      <span className="text-muted">$</span>
      <span className="flex-1">{command}</span>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard.writeText(command).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          });
        }}
        className={`h-[26px] rounded-sm px-2 font-sans text-[12px] font-medium hover:bg-elevated ${copied ? 'text-success' : 'text-secondary'}`}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}
