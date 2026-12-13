import { useCallback, useMemo, useState } from 'react';
import { CODE_LANGUAGES, generateCode, type CodeLanguageId } from '../../lib/codegen';
import { prepareRequest } from '../../lib/requestBuilder';
import { EMPTY_SCOPE } from '../../lib/variableResolver';
import { useEnvStore, useVariableScope } from '../../store/useEnvStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useActiveTab } from '../../store/useTabStore';
import { useUiStore } from '../../store/useUiStore';
import { cachedToken, effectiveAuth } from '../../store/oauthFlow';
import { inheritedAuthFor } from '../../store/workspace';
import { GLOBAL_ENV_ID } from '../../types/workspace';
import { CodeEditor } from '../common/CodeEditor';
import { languageFor } from '../common/codeModes';
import { METHOD_TEXT } from '../common/methodColors';
import { Button, Checkbox } from '../common/ui';
import { Modal } from './Modal';

const LANG_KEY = 'api-client:codegen-language';

/** Generate Code (design § 3): language list + live snippet for the active request. Lazy-loaded. */
export default function CodeGenerator() {
  const close = useUiStore((s) => s.closeModal);
  const tab = useActiveTab();
  const scope = useVariableScope();
  const settings = useSettingsStore((s) => s.settings);
  const activeEnv = useEnvStore((s) => s.environments.find((e) => e.id === s.activeId && e.id !== GLOBAL_ENV_ID));
  const [lang, setLang] = useState<CodeLanguageId>(() => {
    const saved = localStorage.getItem(LANG_KEY);
    return CODE_LANGUAGES.some((l) => l.id === saved) ? (saved as CodeLanguageId) : 'curl';
  });
  const [resolve, setResolve] = useState(true);
  const [copied, setCopied] = useState(false);

  const code = useMemo(() => {
    const inherited = inheritedAuthFor(tab.savedRequestId)?.auth;
    const p = prepareRequest(tab.request, resolve ? scope : EMPTY_SCOPE, settings, inherited, resolve ? cachedToken(effectiveAuth(tab.request, inherited)) : null);
    return generateCode(lang, p);
  }, [tab.request, resolve, scope, settings, lang]);
  const language = CODE_LANGUAGES.find((l) => l.id === lang) ?? CODE_LANGUAGES[0];
  const extension = useMemo(() => languageFor(language.mode), [language.mode]);

  const pick = (id: CodeLanguageId) => {
    setLang(id);
    setCopied(false);
    localStorage.setItem(LANG_KEY, id);
  };
  const copy = useCallback(() => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    });
  }, [code]);

  return (
    <Modal
      title={
        <>
          Generate Code
          <span className={`font-mono text-[11px] font-semibold ${METHOD_TEXT[tab.request.method]}`}>{tab.request.method}</span>
          <span className="truncate font-normal text-secondary">{tab.name}</span>
        </>
      }
      onClose={close}
      width={880}
      height={640}
      padded={false}
      footerLeft={
        <div className="flex items-center gap-2 text-secondary">
          <Checkbox checked={resolve} onChange={setResolve} label="Resolve variables" />
          <span className="cursor-pointer" onClick={() => setResolve((v) => !v)}>
            Resolve variables · <span className="text-fg">{activeEnv?.name ?? 'Global only'}</span>
          </span>
        </div>
      }
      footer={
        <>
          <Button onClick={close}>Close</Button>
          <Button variant="primary" onClick={copy}>
            {copied ? 'Copied' : 'Copy Code'}
          </Button>
        </>
      }
    >
      <nav className="w-[176px] shrink-0 overflow-auto border-r border-border p-1">
        {CODE_LANGUAGES.map((l) => (
          <button
            key={l.id}
            type="button"
            onClick={() => pick(l.id)}
            className={`flex h-7 w-full items-center gap-1.5 rounded-sm px-2 text-left ${
              l.id === lang ? 'bg-elevated text-fg' : 'text-secondary hover:bg-elevated hover:text-fg'
            }`}
          >
            <span className="font-medium">{l.label}</span>
            <span className="truncate text-[11px] text-muted">{l.sub}</span>
          </button>
        ))}
      </nav>
      <div className="min-h-0 min-w-0 flex-1 overflow-auto bg-canvas">
        <CodeEditor value={code} readOnly languageExtension={extension} />
      </div>
    </Modal>
  );
}
