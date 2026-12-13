import { useMemo } from 'react';
import { useActiveTab, useTabStore } from '../../store/useTabStore';
import { CodeEditor } from '../common/CodeEditor';
import { languageFor } from '../common/codeModes';

const SNIPPETS: Array<{ label: string; code: string }> = [
  { label: 'Set a header', code: "pm.request.headers.upsert({ key: 'X-Request-Id', value: pm.variables.replaceIn('{{$guid}}') });" },
  { label: 'Timestamp variable', code: "pm.variables.set('ts', String(Math.floor(Date.now() / 1000)));" },
  {
    label: 'HMAC signature',
    code: [
      "const ts = String(Math.floor(Date.now() / 1000));",
      "const payload = pm.request.method + '\\n' + pm.request.url + '\\n' + ts;",
      "const signature = CryptoJS.HmacSHA256(payload, pm.environment.get('apiSecret')).toString(CryptoJS.enc.Hex);",
      "pm.request.headers.upsert({ key: 'X-Timestamp', value: ts });",
      "pm.request.headers.upsert({ key: 'X-Signature', value: signature });",
    ].join('\n'),
  },
  { label: 'Save to environment', code: "pm.environment.set('lastRunAt', new Date().toISOString());" },
  { label: 'Log', code: "console.log('Sending', pm.request.method, pm.request.url.toString());" },
];

/** Pre-request tab: JavaScript run in the sandbox before every send of this request. */
export function PreRequestPanel() {
  const active = useActiveTab();
  const setScript = useTabStore((s) => s.setPreRequestScript);
  const script = active.request.preRequestScript ?? '';
  const js = useMemo(() => languageFor('javascript'), []);
  const insert = (code: string) => setScript(active.id, script.trim() ? `${script.replace(/\s+$/, '')}\n${code}\n` : `${code}\n`);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-[34px] shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1 text-[12px]">
        <span className="text-muted">Snippets</span>
        {SNIPPETS.map((s) => (
          <button key={s.label} type="button" onClick={() => insert(s.code)} className="font-medium text-secondary hover:text-fg">
            {s.label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto" aria-label="Pre-request script">
        <CodeEditor
          value={script}
          onChange={(v) => setScript(active.id, v)}
          languageExtension={js}
          placeholder={"// Runs before every send. Postman's pm API: pm.variables, pm.environment, pm.request, CryptoJS, console"}
        />
      </div>
      <div className="shrink-0 border-t border-border px-3 py-1.5 text-[11px] text-muted">
        Runs sandboxed: no network, files or app access; 1 s and 32 MB limit. Output appears in the response Console tab.
      </div>
    </div>
  );
}
