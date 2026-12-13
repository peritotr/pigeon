import type { TabScript } from '../../store/useTabStore';

const LEVEL: Record<string, string> = { log: 'text-fg', info: 'text-variable', warn: 'text-warning', error: 'text-danger' };

/** Console tab: output and error of the request's pre-request script. */
export function ScriptConsole({ script }: { script: TabScript | null }) {
  if (!script) {
    return (
      <div className="flex flex-col gap-1.5 p-4">
        <span className="font-medium text-secondary">No script output</span>
        <span className="text-muted">console.log output of the pre-request script appears here.</span>
      </div>
    );
  }
  return (
    <div className="font-code text-[12px]" role="log" aria-label="Script console">
      <div className="flex h-[34px] items-center gap-3 border-b border-border px-3">
        <span className="text-secondary">Pre-request script</span>
        <span className={script.error ? 'text-danger' : 'text-success'}>{script.error ? 'failed' : 'ok'}</span>
        <span className="text-muted">{script.durationMs} ms</span>
      </div>
      {script.logs.map((l, i) => (
        <div key={i} className={`whitespace-pre-wrap break-all border-b border-border px-3 py-1 ${LEVEL[l.level] ?? 'text-fg'}`}>
          {l.text}
        </div>
      ))}
      {script.error && <div className="whitespace-pre-wrap break-all bg-danger-bg px-3 py-2 text-danger">{script.error}</div>}
      {!script.error && script.logs.length === 0 && <div className="px-3 py-2 text-muted">The script ran without output.</div>}
    </div>
  );
}
