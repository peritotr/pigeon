import { ChevronDown, ChevronRight, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { maskSecret } from '../../lib/variableResolver';
import { useCookieStore } from '../../store/useCookieStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { Checkbox } from '../common/ui';

function expiryText(expires: number | null): string {
  if (expires === null) return 'session';
  const days = Math.round((expires - Date.now()) / 86_400_000);
  if (days >= 2) return `${days} days`;
  const hours = Math.max(1, Math.round((expires - Date.now()) / 3_600_000));
  return `${hours} h`;
}

/** Settings → Cookies: the cookie jar switch and the stored cookies, grouped by domain. */
export function CookiesSettings() {
  const enabled = useSettingsStore((s) => s.settings.useCookieJar);
  const update = useSettingsStore((s) => s.update);
  const cookies = useCookieStore((s) => s.cookies);
  const { remove, clearDomain, clearAll } = useCookieStore.getState();
  const [open, setOpen] = useState<Set<string>>(new Set());

  const byDomain = useMemo(() => {
    const groups = new Map<string, typeof cookies>();
    for (const c of cookies) groups.set(c.domain, [...(groups.get(c.domain) ?? []), c]);
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [cookies]);

  return (
    <div className="flex flex-col gap-2 border-b border-border px-4 py-3">
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5" onClick={() => void update({ useCookieJar: !enabled })}>
          <span className="font-medium">Cookies</span>
          <span className="text-[11px] text-muted">Keep Set-Cookie values (also from redirects) and send them back to the same site</span>
        </div>
        <Checkbox checked={enabled} onChange={(v) => void update({ useCookieJar: v })} label="Use cookie jar" />
      </div>
      {byDomain.length > 0 && (
        <div className="flex flex-col rounded-md border border-border">
          {byDomain.map(([domain, list]) => {
            const isOpen = open.has(domain);
            return (
              <div key={domain} className="border-b border-border last:border-b-0">
                <div className="flex h-8 items-center gap-2 px-2">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() =>
                      setOpen((o) => {
                        const n = new Set(o);
                        if (n.has(domain)) n.delete(domain);
                        else n.add(domain);
                        return n;
                      })
                    }
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    {isOpen ? <ChevronDown size={12} className="shrink-0 text-muted" /> : <ChevronRight size={12} className="shrink-0 text-muted" />}
                    <span className="truncate font-code text-[12px]">{domain}</span>
                    <span className="shrink-0 font-mono text-[11px] text-muted">{list.length}</span>
                  </button>
                  <button type="button" aria-label={`Delete cookies for ${domain}`} title="Delete all cookies for this domain" onClick={() => clearDomain(domain)} className="text-muted hover:text-danger">
                    <Trash2 size={12} />
                  </button>
                </div>
                {isOpen &&
                  list.map((c) => (
                    <div key={`${c.name}|${c.path}`} className="flex h-7 items-center gap-2 border-t border-border bg-surface pl-7 pr-2 font-code text-[11px]">
                      <span className="w-28 shrink-0 truncate text-variable" title={c.name}>
                        {c.name}
                      </span>
                      {/* Values are often session tokens: shown masked like secret variables. */}
                      <span className="min-w-0 flex-1 truncate text-secondary">{maskSecret(c.value)}</span>
                      <span className="shrink-0 text-muted">{c.path}</span>
                      <span className="w-16 shrink-0 text-right text-muted">{expiryText(c.expires)}</span>
                      <span className="w-14 shrink-0 text-muted">{[c.secure && 'Secure', c.httpOnly && 'Http'].filter(Boolean).join(' ')}</span>
                      <button type="button" aria-label={`Delete cookie ${c.name}`} onClick={() => remove(c)} className="text-muted hover:text-danger">
                        <Trash2 size={11} />
                      </button>
                    </div>
                  ))}
              </div>
            );
          })}
        </div>
      )}
      <div className="flex items-center justify-between text-[11px] text-muted">
        <span>
          {cookies.length} {cookies.length === 1 ? 'cookie' : 'cookies'} stored on this device
        </span>
        {cookies.length > 0 && (
          <button type="button" onClick={clearAll} className="font-medium text-secondary hover:text-danger">
            Clear all
          </button>
        )}
      </div>
    </div>
  );
}
