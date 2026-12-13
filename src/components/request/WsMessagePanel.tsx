import { Send } from 'lucide-react';
import { useActiveTab, useTabStore } from '../../store/useTabStore';
import { useVariableScope } from '../../store/useEnvStore';
import { sendWsMessage } from '../../store/workspace';
import { CodeEditor } from '../common/CodeEditor';
import { Kbd, mod } from '../common/ui';

/** WebSocket message composer (the request body is the draft message). */
export function WsMessagePanel() {
  const tab = useActiveTab();
  const setBody = useTabStore((s) => s.setBody);
  const scope = useVariableScope();
  const open = tab.stream?.protocol === 'ws' && tab.stream.state === 'open';
  const isJson = /^\s*[[{]/.test(tab.request.body);
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-[34px] shrink-0 items-center gap-2 border-b border-border px-2.5">
        <span className="text-[11px] text-muted">
          {open ? 'Connected — messages are sent as text frames' : 'Connect to send messages'}
        </span>
        <div className="flex-1" />
        <button
          type="button"
          disabled={!open}
          onClick={() => sendWsMessage(tab.id)}
          className="flex h-6 items-center gap-1.5 rounded-sm bg-accent px-2 text-[12px] font-medium text-white hover:bg-accent-hover disabled:opacity-45"
        >
          <Send size={12} /> Send <Kbd onAccent>{mod('↵')}</Kbd>
        </button>
      </div>
      <div className="min-h-0 flex-1">
        <CodeEditor
          value={tab.request.body}
          onChange={(v) => setBody(tab.id, v)}
          language={isJson ? 'json' : 'text'}
          variables={scope}
          placeholder={'{"type":"subscribe","channel":"orders"}'}
        />
      </div>
      <div className="border-t border-border px-3 py-1.5 text-[11px] text-muted">
        Browsers can't set custom headers on WebSocket handshakes — pass tokens as query parameters.
      </div>
    </div>
  );
}
