import { Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useElapsed } from '../../hooks/useElapsed';
import { useTabStore, type StreamItem, type Tab } from '../../store/useTabStore';
import { formatBytes, formatMs, statusTone, TONE_BADGE } from '../common/methodColors';
import { StripTabs } from '../common/ui';

const KIND: Record<StreamItem['kind'], { label: string; cls: string }> = {
  event: { label: 'EVT', cls: 'text-proto-sse' },
  in: { label: '↓ IN', cls: 'text-success' },
  out: { label: '↑ OUT', cls: 'text-variable' },
  info: { label: 'INFO', cls: 'text-muted' },
  error: { label: 'ERR', cls: 'text-danger' },
};

function clock(ts: number) {
  const d = new Date(ts);
  return `${d.toLocaleTimeString('en-GB', { hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

function pretty(data: string): string {
  try {
    return JSON.stringify(JSON.parse(data), null, 2);
  } catch {
    return data;
  }
}

/** Live log for SSE streams and WebSocket sessions. */
export function StreamView({ tab }: { tab: Tab }) {
  const s = tab.stream!;
  const clear = useTabStore((st) => st.clearStream);
  const [tabId, setTabId] = useState<'log' | 'headers'>('log');
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<Set<number>>(new Set());
  const live = s.state !== 'closed';
  const elapsed = useElapsed(live ? s.startedAt : null);
  const duration = live ? elapsed : (s.endedAt ?? s.startedAt) - s.startedAt;
  const messages = s.items.filter((i) => i.kind === 'event' || i.kind === 'in' || i.kind === 'out').length;
  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? s.items.filter((i) => i.data.toLowerCase().includes(q) || i.event?.toLowerCase().includes(q)) : s.items;
  }, [s.items, filter]);

  const stateBadge =
    s.state === 'open'
      ? 'bg-success-bg text-success'
      : s.state === 'connecting'
        ? 'bg-accent/15 text-variable'
        : 'bg-elevated text-secondary';

  return (
    <section aria-label="Response" className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex h-[34px] shrink-0 items-center gap-3 overflow-hidden whitespace-nowrap border-b border-border bg-surface px-3 font-code text-[12px]">
        {s.head && (
          <span className={`inline-flex h-5 items-center rounded-sm px-[7px] font-semibold ${TONE_BADGE[statusTone(s.head.status)]}`}>
            {s.head.status} {s.head.statusText}
          </span>
        )}
        <span className={`inline-flex h-5 items-center rounded-sm px-[7px] font-semibold ${stateBadge}`}>
          {s.state === 'open' ? (s.protocol !== 'sse' ? 'CONNECTED' : 'STREAMING') : s.state === 'connecting' ? 'CONNECTING' : 'CLOSED'}
        </span>
        <span>{formatMs(duration)}</span>
        <span className="text-secondary">
          {messages} {s.protocol !== 'sse' ? 'messages' : 'events'}
        </span>
        {s.bytes > 0 && <span className="text-muted">{formatBytes(s.bytes)}</span>}
      </div>
      <StripTabs<'log' | 'headers'>
        tabs={[
          { id: 'log', label: s.protocol !== 'sse' ? 'Messages' : 'Events' },
          ...(s.head ? [{ id: 'headers' as const, label: 'Headers', badge: `(${s.head.headers.length})` }] : []),
        ]}
        active={tabId}
        onChange={setTabId}
        right={
          tabId === 'log' && (
            <>
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter"
                aria-label="Filter messages"
                spellCheck={false}
                className="h-6 w-36 rounded-sm border border-border bg-elevated px-1.5 font-code text-[11px] outline-none focus:border-accent"
              />
              <button
                type="button"
                title="Clear"
                aria-label="Clear log"
                onClick={() => clear(tab.id)}
                className="flex size-[26px] items-center justify-center rounded-sm text-secondary hover:bg-elevated hover:text-fg"
              >
                <Trash2 size={13} strokeWidth={1.5} />
              </button>
            </>
          )
        }
      />
      <div className="min-h-0 flex-1 overflow-auto">
        {tabId === 'headers' && s.head ? (
          s.head.headers.map((h, i) => (
            <div key={`${h.key}-${i}`} className="grid min-h-[30px] grid-cols-[minmax(0,220px)_minmax(0,1fr)] items-center gap-3 border-b border-border px-3 py-1 font-code text-[12px]">
              <span className="truncate text-syn-key">{h.key}</span>
              <span className="break-all">{h.value}</span>
            </div>
          ))
        ) : rows.length === 0 ? (
          <div className="px-3 py-2.5 text-muted">{live ? 'Waiting for messages…' : 'No messages.'}</div>
        ) : (
          rows.map((i) => {
            const expanded = open.has(i.id);
            return (
              <div key={i.id} className="border-b border-border font-code text-[12px]">
                <button
                  type="button"
                  onClick={() =>
                    setOpen((o) => {
                      const n = new Set(o);
                      if (n.has(i.id)) n.delete(i.id);
                      else n.add(i.id);
                      return n;
                    })
                  }
                  className="flex min-h-[28px] w-full items-center gap-2.5 px-3 text-left hover:bg-surface"
                >
                  <span className="w-[86px] shrink-0 text-[11px] text-muted">{clock(i.at)}</span>
                  <span className={`w-11 shrink-0 text-[10px] font-semibold ${KIND[i.kind].cls}`}>{KIND[i.kind].label}</span>
                  {i.event && i.event !== 'message' && <span className="shrink-0 text-proto-sse">{i.event}</span>}
                  <span className={`min-w-0 flex-1 truncate ${i.kind === 'info' ? 'font-sans text-muted' : i.kind === 'error' ? 'text-danger' : ''}`}>{i.data}</span>
                </button>
                {expanded && <pre className="whitespace-pre-wrap break-all px-3 pb-2 pl-[148px] text-secondary">{pretty(i.data)}</pre>}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
