import { useCallback, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { CurlParseError, parseCurl } from '../../lib/curlParser';
import { files } from '../../lib/platform';
import { convertOpenApi, looksLikeOpenApi, parseSpecText } from '../../lib/openapiCompat';
import { parsePostmanCollection, PostmanImportError, type PostmanImport } from '../../lib/postmanCompat';
import { useUiStore } from '../../store/useUiStore';
import { importCurl, importPostman } from '../../store/workspace';
import { METHOD_TEXT } from '../common/methodColors';
import { Button, Checkbox, StripTabs } from '../common/ui';
import { Modal } from './Modal';

type ImportTab = 'curl' | 'postman' | 'openapi';
type LoadedFile = (NonNullable<Parsed<PostmanImport>> & { fileName?: string }) | null;
type Parsed<T> = { ok: true; value: T } | { ok: false; error: string } | null;

export function ImportModal() {
  const open = useUiStore((s) => s.modal === 'import');
  if (!open) return null;
  return <ImportForm />;
}

const chip = 'inline-flex h-5 shrink-0 items-center rounded-sm bg-surface px-1.5 font-mono text-[11px] text-secondary';

/** Import (design § 5): Paste cURL / Postman v2.1 JSON / OpenAPI, each with a live parse strip. */
function ImportForm() {
  const close = useUiStore((s) => s.closeModal);
  const [tab, setTab] = useState<ImportTab>('curl');
  const [text, setText] = useState('');
  const [newTab, setNewTab] = useState(true);
  const [pm, setPm] = useState<LoadedFile>(null);
  const [spec, setSpec] = useState<LoadedFile>(null);
  const [busy, setBusy] = useState(false);

  const curl: Parsed<ReturnType<typeof parseCurl>> = useMemo(() => {
    if (!text.trim()) return null;
    try {
      return { ok: true, value: parseCurl(text) };
    } catch (e) {
      return { ok: false, error: e instanceof CurlParseError ? e.message : String(e) };
    }
  }, [text]);

  const loadOpenApi = async (content: string, fileName?: string) => {
    setTab('openapi');
    try {
      setSpec({ ok: true, value: convertOpenApi(await parseSpecText(content)), fileName });
    } catch (e) {
      setSpec({ ok: false, error: e instanceof Error ? e.message : String(e), fileName });
    }
  };

  const loadPostman = (content: string, fileName?: string) => {
    // An OpenAPI document dropped on the Postman tab is routed to the OpenAPI tab.
    try {
      if (looksLikeOpenApi(JSON.parse(content))) return void loadOpenApi(content, fileName);
    } catch {
      /* not JSON: reported by the Postman parser below */
    }
    try {
      setPm({ ok: true, value: parsePostmanCollection(content), fileName });
    } catch (e) {
      setPm({ ok: false, error: e instanceof PostmanImportError ? e.message : String(e), fileName });
    }
  };

  const loaded = tab === 'postman' ? pm : tab === 'openapi' ? spec : null;
  const valid = tab === 'curl' ? !!curl?.ok : !!loaded?.ok;

  const submit = useCallback(async () => {
    if (busy) return;
    if (tab === 'curl' && curl?.ok) {
      importCurl(text, newTab);
      close();
    } else if (tab !== 'curl' && loaded?.ok) {
      setBusy(true);
      const summary = await importPostman(loaded.value);
      setBusy(false);
      if (!summary) return;
      const parts = [`${summary.requests} requests`, `${summary.folders} folders`];
      if (summary.variables) parts.push(`${summary.variables} variables → "${loaded.value.name}" environment`);
      useUiStore.getState().toast(`Imported "${loaded.value.name}": ${parts.join(', ')}`, 'info');
      for (const w of summary.warnings.slice(0, 3)) useUiStore.getState().toast(w);
      close();
    }
  }, [busy, tab, curl, text, newTab, loaded, close]);

  return (
    <Modal
      title="Import"
      onClose={close}
      width={680}
      padded={false}
      onKey={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          void submit();
          return true;
        }
        return false;
      }}
      footerLeft={
        tab === 'curl' ? (
          <div className="flex items-center gap-2 text-secondary">
            <Checkbox checked={newTab} onChange={setNewTab} label="Open in new tab" />
            <span className="cursor-pointer" onClick={() => setNewTab((v) => !v)}>
              Open in new tab
            </span>
          </div>
        ) : (
          <span className="text-[11px] text-muted">
            {tab === 'postman' ? 'Collection variables become a new environment' : 'Base URL, path parameters and credentials become a new environment'}
          </span>
        )
      }
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!valid || busy}>
            {tab === 'curl' ? 'Import Request' : 'Import Collection'}
          </Button>
        </>
      }
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <StripTabs<ImportTab>
          tabs={[
            { id: 'curl', label: 'Paste cURL' },
            { id: 'postman', label: 'Postman v2.1 JSON' },
            { id: 'openapi', label: 'OpenAPI / Swagger' },
          ]}
          active={tab}
          onChange={setTab}
        />
        <div className="flex flex-col gap-2 p-4">
          {tab === 'curl' ? (
            <>
              <textarea
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                spellCheck={false}
                aria-label="cURL command"
                placeholder={"curl -X POST https://api.example.com/v1/orders \\\n  -H 'Content-Type: application/json' \\\n  -d '{\"currency\":\"TRY\"}'"}
                className="h-[150px] w-full resize-none rounded-md border border-border bg-canvas px-3 py-2 font-code text-[12px] leading-5 text-fg outline-none placeholder:text-muted focus:border-accent"
              />
              <CurlStrip parsed={curl} />
            </>
          ) : tab === 'postman' ? (
            <>
              <DropZone
                title="Drop a Postman collection here"
                hint={
                  <>
                    or click to choose a <span className="font-mono">.json</span> file (Collection v2.0 / v2.1)
                  </>
                }
                onPick={() =>
                  void files.openTextFile(['json']).then(
                    (content) => content !== null && loadPostman(content),
                    (e: unknown) => setPm({ ok: false, error: e instanceof Error ? e.message : String(e) }),
                  )
                }
                onFile={(file) => void file.text().then((c) => loadPostman(c, file.name))}
                fileName={pm?.fileName}
              />
              <PostmanStrip parsed={pm} label="Collection" />
            </>
          ) : (
            <>
              <DropZone
                title="Drop an OpenAPI or Swagger file here"
                hint={
                  <>
                    or click to choose a <span className="font-mono">.json</span> / <span className="font-mono">.yaml</span> file (OpenAPI 3.0, 3.1, Swagger 2.0)
                  </>
                }
                onPick={() =>
                  void files.openTextFile(['json', 'yaml', 'yml']).then(
                    (content) => {
                      if (content !== null) void loadOpenApi(content);
                    },
                    (e: unknown) => setSpec({ ok: false, error: e instanceof Error ? e.message : String(e) }),
                  )
                }
                onFile={(file) => void file.text().then((c) => loadOpenApi(c, file.name))}
                fileName={spec?.fileName}
              />
              <PostmanStrip parsed={spec} label="API" />
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

function DropZone({ title, hint, onPick, onFile, fileName }: { title: string; hint: ReactNode; onPick(): void; onFile(f: File): void; fileName?: string }) {
  const [over, setOver] = useState(false);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const file = e.dataTransfer.files[0];
    if (file) onFile(file);
  };
  return (
    <button
      type="button"
      onClick={onPick}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
      className={`flex h-[150px] w-full flex-col items-center justify-center gap-1.5 rounded-md border border-dashed bg-canvas ${
        over ? 'border-accent text-fg' : 'border-border-hover text-secondary hover:text-fg'
      }`}
    >
      <span className="font-medium">{fileName ?? title}</span>
      <span className="text-muted">{hint}</span>
    </button>
  );
}

function ErrorStrip({ label, message }: { label: string; message: string }) {
  return (
    <div className="flex h-9 items-center gap-2.5 rounded-md border border-danger-strong/40 bg-danger-bg px-3">
      <span className="label-caps !text-danger">{label}</span>
      <span className="truncate font-mono text-[12px] text-danger">{message}</span>
    </div>
  );
}

function CurlStrip({ parsed }: { parsed: Parsed<ReturnType<typeof parseCurl>> }) {
  if (!parsed) {
    return <div className="flex h-9 items-center rounded-md bg-elevated px-3 text-muted">Paste a command copied from DevTools, a terminal or API docs.</div>;
  }
  if (!parsed.ok) return <ErrorStrip label="Parse error" message={parsed.error} />;
  const s = parsed.value.summary;
  return (
    <div className="flex h-9 items-center gap-2.5 rounded-md bg-elevated px-3">
      <span className="label-caps">Parsed</span>
      <span className={`font-mono text-[12px] font-semibold ${METHOD_TEXT[s.method]}`}>{s.method}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{s.url}</span>
      <span className={chip}>
        {s.headerCount} {s.headerCount === 1 ? 'Header' : 'Headers'}
      </span>
      {s.bodyType && <span className={chip}>{s.bodyType}</span>}
    </div>
  );
}

function PostmanStrip({ parsed, label }: { parsed: Parsed<PostmanImport>; label: string }) {
  if (!parsed) return <div className="flex h-9 items-center rounded-md bg-elevated px-3 text-muted">No file selected.</div>;
  if (!parsed.ok) return <ErrorStrip label="Invalid file" message={parsed.error} />;
  const v = parsed.value;
  const folders = v.folders.length - 1;
  return (
    <div className="flex h-9 items-center gap-2.5 rounded-md bg-elevated px-3">
      <span className="label-caps">{label}</span>
      <span className="min-w-0 flex-1 truncate font-medium">{v.name}</span>
      <span className={chip}>
        {v.requests.length} {v.requests.length === 1 ? 'Request' : 'Requests'}
      </span>
      <span className={chip}>
        {folders} {folders === 1 ? 'Folder' : 'Folders'}
      </span>
      {v.variables.length > 0 && (
        <span className={chip}>
          {v.variables.length} {v.variables.length === 1 ? 'Variable' : 'Variables'}
        </span>
      )}
      {v.warnings.length > 0 && (
        <span className={`${chip} !text-warning`} title={v.warnings.join('\n')}>
          {v.warnings.length} {label === 'API' ? (v.warnings.length === 1 ? 'warning' : 'warnings') : 'skipped'}
        </span>
      )}
    </div>
  );
}
