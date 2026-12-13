import { FileKey, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { newId } from '../../lib/ids';
import { files, platformName } from '../../lib/platform';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useUiStore } from '../../store/useUiStore';
import type { CertificateSettings, ClientCertificate } from '../../types/workspace';
import { Checkbox } from '../common/ui';

const baseName = (p: string) => p.split(/[\\/]/).pop() || p;

async function pickPath(): Promise<string | null> {
  try {
    const f = await files.pickFile();
    return f?.path ?? null;
  } catch (e) {
    useUiStore.getState().toast(e instanceof Error ? e.message : String(e));
    return null;
  }
}

function FileButton({ path, label, onPick }: { path: string; label: string; onPick(p: string): void }) {
  return (
    <button
      type="button"
      title={path || `Choose ${label}`}
      aria-label={`Choose ${label}`}
      onClick={() => void pickPath().then((p) => p && onPick(p))}
      className={`flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-sm border border-border bg-elevated px-2 text-left font-code text-[11px] hover:border-border-hover ${path ? 'text-fg' : 'text-muted'}`}
    >
      <FileKey size={12} className="shrink-0 text-muted" />
      <span className="truncate">{path ? baseName(path) : label}</span>
    </button>
  );
}

/** Settings → Certificates: extra CA roots and per-host client certificates (desktop). */
export function CertificatesSettings() {
  const certs = useSettingsStore((s) => s.settings.certificates);
  const update = useSettingsStore((s) => s.update);
  const [hosts, setHosts] = useState<Record<string, string>>({});
  const web = platformName === 'web';
  const save = (next: CertificateSettings) => void update({ certificates: next });
  const patchClient = (id: string, patch: Partial<ClientCertificate>) => save({ ...certs, clients: certs.clients.map((c) => (c.id === id ? { ...c, ...patch } : c)) });

  return (
    <div className="flex flex-col gap-2 border-b border-border px-4 py-3">
      <div className="flex items-center justify-between">
        <span className="font-medium">Certificates</span>
        <span className="text-[11px] text-muted">{web ? 'Desktop app only' : 'PEM files; keys must be unencrypted'}</span>
      </div>
      {web ? (
        <span className="text-[11px] text-muted">
          In the browser, requests go through the proxy. To trust a private CA there, start the proxy with <span className="font-mono">NODE_EXTRA_CA_CERTS=/path/ca.pem</span>.
        </span>
      ) : (
        <>
          <div className="flex flex-col gap-1">
            <span className="label-caps">CA certificates — trusted in addition to the system roots</span>
            {certs.caFiles.map((path) => (
              <div key={path} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-code text-[11px]" title={path}>
                  {path}
                </span>
                <button
                  type="button"
                  aria-label={`Remove CA certificate ${baseName(path)}`}
                  onClick={() => save({ ...certs, caFiles: certs.caFiles.filter((p) => p !== path) })}
                  className="flex size-6 items-center justify-center rounded-sm text-muted hover:bg-elevated hover:text-danger"
                >
                  <Trash2 size={13} strokeWidth={1.5} />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => void pickPath().then((p) => p && !certs.caFiles.includes(p) && save({ ...certs, caFiles: [...certs.caFiles, p] }))}
              className="flex h-7 w-fit items-center gap-1.5 rounded-sm px-1.5 text-[12px] text-secondary hover:bg-elevated hover:text-fg"
            >
              <Plus size={12} /> Add CA Certificate…
            </button>
          </div>

          <div className="flex flex-col gap-1">
            <span className="label-caps">Client certificates — sent to matching HTTPS hosts</span>
            {certs.clients.map((c) => (
              <div key={c.id} className="flex items-center gap-2">
                <Checkbox checked={c.enabled} onChange={(enabled) => patchClient(c.id, { enabled })} label={`Use certificate for ${c.host || 'host'}`} />
                <input
                  value={hosts[c.id] ?? c.host}
                  placeholder="api.example.com or *.example.com"
                  aria-label="Certificate host"
                  spellCheck={false}
                  onChange={(e) => setHosts((h) => ({ ...h, [c.id]: e.target.value }))}
                  onBlur={() => {
                    if (hosts[c.id] !== undefined) patchClient(c.id, { host: hosts[c.id].trim() });
                  }}
                  className="h-7 w-[180px] shrink-0 rounded-sm border border-border bg-elevated px-2 font-code text-[11px] outline-none focus:border-accent"
                />
                <FileButton path={c.certFile} label="certificate" onPick={(p) => patchClient(c.id, { certFile: p, keyFile: c.keyFile || p })} />
                <FileButton path={c.keyFile} label="private key" onPick={(p) => patchClient(c.id, { keyFile: p })} />
                <button
                  type="button"
                  aria-label={`Remove client certificate for ${c.host || 'host'}`}
                  onClick={() => save({ ...certs, clients: certs.clients.filter((x) => x.id !== c.id) })}
                  className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-elevated hover:text-danger"
                >
                  <Trash2 size={13} strokeWidth={1.5} />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => save({ ...certs, clients: [...certs.clients, { id: newId(), host: '', certFile: '', keyFile: '', enabled: true }] })}
              className="flex h-7 w-fit items-center gap-1.5 rounded-sm px-1.5 text-[12px] text-secondary hover:bg-elevated hover:text-fg"
            >
              <Plus size={12} /> Add Client Certificate
            </button>
          </div>
        </>
      )}
    </div>
  );
}
