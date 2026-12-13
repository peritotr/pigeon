import { graphql as graphqlLanguage } from 'cm6-graphql';
import { buildClientSchema, getIntrospectionQuery, parse, print, type GraphQLSchema, type IntrospectionQuery } from 'graphql';
import { RefreshCw, Wand2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { useVariableScope } from '../../store/useEnvStore';
import { useActiveTab, useTabStore } from '../../store/useTabStore';
import { runGraphqlQuery } from '../../store/workspace';
import { resolveString } from '../../lib/variableResolver';
import { CodeEditor } from '../common/CodeEditor';

/** Schemas fetched this session, by resolved endpoint URL. */
const schemas = new Map<string, GraphQLSchema>();

/** GraphQL body editor: query (schema-aware completion + lint) and variables. Lazy-loaded. */
export default function GraphqlEditor() {
  const tab = useActiveTab();
  const setGraphql = useTabStore((s) => s.setGraphql);
  const scope = useVariableScope();
  const gql = tab.request.graphql ?? { query: '', variables: '' };
  const endpoint = resolveString(tab.request.url, scope).trim();
  const [schema, setSchema] = useState<GraphQLSchema | undefined>(() => schemas.get(endpoint));
  const [status, setStatus] = useState<{ busy: boolean; msg?: string; error?: boolean }>({ busy: false });
  const queryLang = useMemo(() => graphqlLanguage(schema), [schema]);

  const fetchSchema = async () => {
    setStatus({ busy: true, msg: 'Fetching schema…' });
    try {
      const data = (await runGraphqlQuery(tab.id, getIntrospectionQuery())) as IntrospectionQuery;
      const s = buildClientSchema(data);
      schemas.set(endpoint, s);
      setSchema(s);
      setStatus({ busy: false, msg: `Schema: ${Object.keys(s.getTypeMap()).filter((n) => !n.startsWith('__')).length} types` });
    } catch (e) {
      setStatus({ busy: false, msg: e instanceof Error ? e.message : String(e), error: true });
    }
  };

  const prettify = () => {
    try {
      setGraphql(tab.id, { query: print(parse(gql.query)) });
      if (gql.variables.trim()) setGraphql(tab.id, { variables: JSON.stringify(JSON.parse(gql.variables), null, 2) });
      setStatus((s) => ({ ...s, msg: s.msg && !s.error ? s.msg : 'Formatted', error: false }));
    } catch (e) {
      setStatus({ busy: false, msg: e instanceof Error ? e.message.split('\n')[0] : String(e), error: true });
    }
  };

  const msg = status.msg ?? (schema ? `Schema: ${Object.keys(schema.getTypeMap()).filter((n) => !n.startsWith('__')).length} types` : 'No schema — completion is syntax-only');

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-[30px] shrink-0 items-center gap-2 border-b border-border px-2.5">
        <span className={`min-w-0 flex-1 truncate font-mono text-[11px] ${status.error ? 'text-danger' : 'text-muted'}`}>{msg}</span>
        <button
          type="button"
          onClick={prettify}
          className="flex h-6 items-center gap-1.5 rounded-sm border border-border px-2 text-[12px] font-medium text-secondary hover:bg-elevated hover:text-fg"
        >
          <Wand2 size={12} /> Prettify
        </button>
        <button
          type="button"
          disabled={status.busy || !endpoint}
          onClick={() => void fetchSchema()}
          className="flex h-6 items-center gap-1.5 rounded-sm border border-border px-2 text-[12px] font-medium text-secondary hover:bg-elevated hover:text-fg disabled:opacity-45"
        >
          <RefreshCw size={12} className={status.busy ? 'animate-spin' : ''} /> {schema ? 'Refresh Schema' : 'Fetch Schema'}
        </button>
      </div>
      <Group orientation="vertical" className="min-h-0 flex-1">
        <Panel defaultSize="65" minSize="20" className="min-h-0">
          <CodeEditor value={gql.query} onChange={(query) => setGraphql(tab.id, { query })} languageExtension={queryLang} autocomplete placeholder="query { … }" />
        </Panel>
        <Separator className="relative h-px shrink-0 bg-border after:absolute after:inset-x-0 after:-inset-y-[3px] after:z-10 hover:after:bg-accent/45" />
        <Panel defaultSize="35" minSize="15" className="flex min-h-0 flex-col">
          <div className="label-caps flex h-[26px] shrink-0 items-center border-b border-border px-3">Variables</div>
          <div className="min-h-0 flex-1">
            <CodeEditor value={gql.variables} onChange={(variables) => setGraphql(tab.id, { variables })} language="json" variables={scope} placeholder='{ "id": 1 }' />
          </div>
        </Panel>
      </Group>
    </div>
  );
}
