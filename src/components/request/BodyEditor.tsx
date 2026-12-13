import { lazy, Suspense, useEffect, useState } from 'react';
import { useActiveTab, useTabStore } from '../../store/useTabStore';
import { useVariableScope } from '../../store/useEnvStore';
import type { BodyMode } from '../../types/http';
import { CodeEditor } from '../common/CodeEditor';
import { Segmented } from '../common/ui';
import { FormFieldsTable } from './FormFieldsTable';

const GraphqlEditor = lazy(() => import('./GraphqlEditor'));

export function BodyEditor() {
  const tab = useActiveTab();
  const setBodyMode = useTabStore((s) => s.setBodyMode);
  const setBody = useTabStore((s) => s.setBody);
  const setFormFields = useTabStore((s) => s.setFormFields);
  const { bodyMode, body } = tab.request;
  const [fmt, setFmt] = useState<'ok' | 'err' | null>(null);
  const scope = useVariableScope();

  useEffect(() => {
    if (!fmt) return;
    const t = setTimeout(() => setFmt(null), 1600);
    return () => clearTimeout(t);
  }, [fmt]);

  const formatJson = () => {
    try {
      setBody(tab.id, JSON.stringify(JSON.parse(body), null, 2));
      setFmt('ok');
    } catch {
      setFmt('err');
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-[34px] shrink-0 items-center gap-2 border-b border-border px-2.5">
        <Segmented<BodyMode>
          surface
          mono
          value={bodyMode}
          onChange={(m) => setBodyMode(tab.id, m)}
          options={[
            { value: 'none', label: 'none' },
            { value: 'json', label: 'json' },
            { value: 'text', label: 'text' },
            { value: 'form', label: 'form-data' },
            { value: 'urlencoded', label: 'urlencoded' },
            { value: 'graphql', label: 'graphql' },
          ]}
        />
        <div className="flex-1" />
        {fmt && (
          <span className={`font-mono text-[11px] ${fmt === 'ok' ? 'text-success' : 'text-danger'}`}>
            {fmt === 'ok' ? 'Formatted' : 'Invalid JSON'}
          </span>
        )}
        {bodyMode === 'json' && (
          <button
            type="button"
            onClick={formatJson}
            className="h-6 whitespace-nowrap rounded-sm border border-border px-2 text-[12px] font-medium text-secondary hover:bg-elevated hover:text-fg"
          >
            Format JSON
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1">
        {bodyMode === 'none' ? (
          <div className="px-3 py-2.5 text-muted">This request does not send a body.</div>
        ) : bodyMode === 'graphql' ? (
          <Suspense fallback={<div className="px-3 py-2.5 text-muted">Loading GraphQL editor…</div>}>
            <GraphqlEditor />
          </Suspense>
        ) : bodyMode === 'form' || bodyMode === 'urlencoded' ? (
          <div className="h-full overflow-auto">
            <FormFieldsTable
              fields={tab.request.formFields ?? []}
              onChange={(f) => setFormFields(tab.id, f)}
              allowFiles={bodyMode === 'form'}
            />
          </div>
        ) : (
          <CodeEditor
            value={body}
            onChange={(v) => setBody(tab.id, v)}
            language={bodyMode === 'json' ? 'json' : 'text'}
            variables={scope}
            placeholder={bodyMode === 'json' ? '{\n  "key": "value"\n}' : 'Request body'}
          />
        )}
      </div>
    </div>
  );
}
