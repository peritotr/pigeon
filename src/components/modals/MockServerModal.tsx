import { Copy } from 'lucide-react';
import { useMemo, useState } from 'react';
import { buildMockRoutes } from '../../lib/mock';
import { mockServer } from '../../lib/platform';
import { useCollectionStore } from '../../store/useCollectionStore';
import { useMockStore } from '../../store/useMockStore';
import { useUiStore } from '../../store/useUiStore';
import { METHOD_TEXT, shortMethod, statusTone, TONE_TEXT } from '../common/methodColors';
import { Button } from '../common/ui';
import { formatClock } from '../../lib/historyGroups';
import { Modal } from './Modal';

const DEFAULT_PORT = '4000';

export function MockServerModal() {
  const open = useUiStore((s) => s.modal === 'mock');
  const id = useUiStore((s) => s.runnerTargetId);
  if (!open || !id) return null;
  return <MockServer key={id} targetId={id} />;
}

/** Serves the target collection's example responses on 127.0.0.1 (desktop). */
function MockServer({ targetId }: { targetId: string }) {
  const close = useUiStore((s) => s.closeModal);
  const collections = useCollectionStore((s) => s.collections);
  const requests = useCollectionStore((s) => s.requests);
  const { port, rootId, busy, log, start, stop } = useMockStore();
  const [portText, setPortText] = useState(port !== null ? String(port) : DEFAULT_PORT);
  const [copied, setCopied] = useState(false);
  const target = collections.find((c) => c.id === targetId);
  const routes = useMemo(() => buildMockRoutes(collections, requests, targetId), [collections, requests, targetId]);
  const runningHere = port !== null && rootId === targetId;
  const runningElsewhere = port !== null && rootId !== targetId ? collections.find((c) => c.id === rootId) : undefined;
  const url = port !== null ? `http://127.0.0.1:${port}` : '';
  const withExamples = routes.filter((r) => r.examples.length).length;

  const onStart = async () => {
    try {
      await start(targetId, Math.min(65535, Number(portText) || 0));
    } catch (e) {
      useUiStore.getState().toast(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Modal
      title={
        <>
          Mock Server
          <span className="truncate font-normal text-secondary">{target?.name ?? 'Collection'}</span>
        </>
      }
      onClose={close}
      width={760}
      height={560}
      padded={false}
      footerLeft={
        <span className="text-[11px] text-muted">
          Pick an example with the <span className="font-mono">x-mock-response-name</span> or <span className="font-mono">x-mock-response-code</span> header
        </span>
      }
      footer={
        <>
          <Button onClick={close}>Close</Button>
          {mockServer.supported &&
            (runningHere ? (
              <Button variant="danger" onClick={() => void stop()} disabled={busy}>
                Stop Server
              </Button>
            ) : (
              <Button variant="primary" onClick={() => void onStart()} disabled={busy}>
                {runningElsewhere ? 'Serve This Instead' : 'Start Server'}
              </Button>
            ))}
        </>
      }
    >
      <div className="flex min-w-0 flex-1 flex-col">
        {!mockServer.supported ? (
          <div className="flex flex-col gap-2 border-b border-border px-4 py-3">
            <span className="font-medium text-secondary">The mock server runs in the desktop app or with the CLI</span>
            <span className="text-muted">Export the collection (right-click → Export as Postman v2.1…) and run:</span>
            <code className="rounded-sm bg-elevated px-2 py-1.5 font-code text-[12px]">node cli/dist/pigeon.mjs mock collection.json --port 4000</code>
          </div>
        ) : (
          <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-3">
            <label className="flex items-center gap-2 text-secondary">
              Port
              <input
                value={portText}
                disabled={runningHere || busy}
                inputMode="numeric"
                aria-label="Mock server port"
                onChange={(e) => setPortText(e.target.value.replace(/\D/g, '').slice(0, 5))}
                className="h-7 w-20 rounded-sm border border-border bg-elevated px-2 text-right font-code text-[12px] outline-none focus:border-accent disabled:opacity-60"
              />
            </label>
            {runningHere ? (
              <>
                <span className="inline-flex h-5 items-center gap-1.5 rounded-sm bg-success-bg px-[7px] font-mono text-[11px] font-semibold text-success">
                  <span className="size-1.5 rounded-full bg-success" /> Running
                </span>
                <span className="min-w-0 truncate font-code text-[12px]" aria-label="Mock server URL">
                  {url}
                </span>
                <button
                  type="button"
                  title={copied ? 'Copied' : 'Copy URL'}
                  aria-label="Copy mock server URL"
                  onClick={() =>
                    void navigator.clipboard.writeText(url).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1200);
                    })
                  }
                  className={`flex size-7 items-center justify-center rounded-sm hover:bg-elevated ${copied ? 'text-success' : 'text-secondary'}`}
                >
                  <Copy size={13} strokeWidth={1.5} />
                </button>
                <span className="ml-auto text-[11px] text-muted">Set {'{{baseUrl}}'} to this URL to use it</span>
              </>
            ) : runningElsewhere ? (
              <span className="text-[12px] text-muted">
                Serving <span className="text-secondary">{runningElsewhere.name}</span> on port {port}
              </span>
            ) : (
              <span className="text-[12px] text-muted">Listens on 127.0.0.1 only</span>
            )}
          </div>
        )}

        <div className="flex min-h-0 flex-1">
          <section aria-label="Mock routes" className="flex w-1/2 min-w-0 flex-col border-r border-border">
            <h3 className="label-caps flex h-[26px] shrink-0 items-center border-b border-border px-3">
              Routes · {withExamples}/{routes.length} with examples
            </h3>
            <ul className="min-h-0 flex-1 overflow-auto">
              {routes.length === 0 && <li className="px-3 py-2 text-muted">No requests in this collection.</li>}
              {routes.map((r) => (
                <li key={r.requestId} className="flex h-7 items-center gap-2 border-b border-border px-3" title={r.name}>
                  <span className={`w-9 shrink-0 font-mono text-[10px] font-semibold ${METHOD_TEXT[r.method]}`}>{shortMethod(r.method)}</span>
                  <span className="min-w-0 flex-1 truncate font-code text-[12px]">{r.path}</span>
                  <span className={`shrink-0 font-mono text-[11px] ${r.examples.length ? 'text-muted' : 'text-warning'}`}>
                    {r.examples.length ? `${r.examples.length} ex.` : 'no examples'}
                  </span>
                </li>
              ))}
            </ul>
          </section>
          <section aria-label="Mock requests" className="flex w-1/2 min-w-0 flex-col">
            <h3 className="label-caps flex h-[26px] shrink-0 items-center border-b border-border px-3">Requests</h3>
            <ul className="min-h-0 flex-1 overflow-auto font-code text-[11px]">
              {(!runningHere || log.length === 0) && (
                <li className="px-3 py-2 font-sans text-[12px] text-muted">{runningHere ? 'Waiting for requests…' : 'Start the server to see requests here.'}</li>
              )}
              {runningHere &&
                log.map((l) => (
                  <li key={l.id} className="flex h-7 items-center gap-2 border-b border-border px-3" title={l.matched ?? ''}>
                    <span className="shrink-0 text-muted">{formatClock(l.at)}</span>
                    <span className={`w-9 shrink-0 text-[10px] font-semibold ${METHOD_TEXT[l.method as keyof typeof METHOD_TEXT] ?? 'text-secondary'}`}>{l.method}</span>
                    <span className="min-w-0 flex-1 truncate">{l.path}</span>
                    <span className={`shrink-0 ${TONE_TEXT[statusTone(l.status)]}`}>{l.status}</span>
                  </li>
                ))}
            </ul>
          </section>
        </div>
      </div>
    </Modal>
  );
}
