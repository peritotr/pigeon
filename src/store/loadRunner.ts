import { runAssertions } from '../lib/assertions';
import { sendWithDigest } from '../lib/digestAuth';
import { newId } from '../lib/ids';
import { grpcOutcomeOf, outcomeOf, runLoad, type LoadOptions, type LoadResult, type LoadSnapshot, type Thresholds } from '../lib/loadTest';
import { grpc, http } from '../lib/platform';
import { grpcResponse } from '../lib/grpcModel';
import { callGrpc } from './grpcCall';
import { applyPreRequestScript, hasPreRequestScript } from '../lib/preRequest';
import { prepareRequest } from '../lib/requestBuilder';
import { resolveString } from '../lib/variableResolver';
import { HttpAdapterError } from '../types/http';
import { payload } from './httpSend';
import { effectiveAuth, tokenForSend } from './oauthFlow';
import { currentScope } from './useEnvStore';
import { useSettingsStore } from './useSettingsStore';
import { useTabStore } from './useTabStore';
import { inheritedAuthFor, scriptContext } from './workspace';

export interface LoadHandle {
  cancel(): void;
  done: Promise<LoadResult>;
}

/**
 * Load-tests a tab's request. Variables (dynamic ones too) and the pre-request script are
 * evaluated for every request; script writes to environments are not saved during a load test,
 * and the cookie jar is not used. The OAuth 2.0 token is fetched once up front.
 */
export function startLoadTest(tabId: string, options: LoadOptions, thresholds: Thresholds, onProgress: (s: LoadSnapshot) => void): LoadHandle {
  const signal = { aborted: false };
  const inFlight = new Set<string>();
  const done = (async () => {
    const tab = useTabStore.getState().tabs.find((t) => t.id === tabId);
    if (!tab) throw new Error('The tab is closed');
    const request = tab.request;
    const inherited = inheritedAuthFor(tab.savedRequestId)?.auth;
    const { token } = await tokenForSend(effectiveAuth(request, inherited));
    const settings = useSettingsStore.getState().settings;

    return runLoad(
      options,
      thresholds,
      async (index) => {
        let def = request;
        let scope = currentScope();
        if (hasPreRequestScript(def)) {
          const pre = await applyPreRequestScript(def, scriptContext(scope, { requestName: tab.name, iteration: index }));
          if (pre.output?.error) return { timeMs: 0, status: null, ok: false, error: `Pre-request script: ${pre.output.error.split('\n')[0]}` };
          def = pre.request;
          scope = pre.scope;
        }
        const isGrpc = def.protocol === 'grpc';
        const prepared = prepareRequest(isGrpc ? { ...def, method: 'POST', bodyMode: 'json' } : def, scope, settings, inherited, token);
        const id = newId();
        inFlight.add(id);
        try {
          if (isGrpc) {
            const r = await callGrpc(id, prepared, def.grpc);
            const tests = runAssertions(def.tests, grpcResponse(r, def.grpc), (t) => resolveString(t, scope));
            return grpcOutcomeOf(r.code, r.codeName, r.timeMs, !tests || tests.failed === 0);
          }
          const res = await sendWithDigest(prepared, (p) => http.send(payload(id, p)));
          const tests = runAssertions(def.tests, res, (t) => resolveString(t, scope));
          return outcomeOf(res.status, res.timeMs, !tests || tests.failed === 0);
        } catch (e) {
          const err = e instanceof HttpAdapterError ? e : new HttpAdapterError(String(e), 'internal');
          return { timeMs: 0, status: null, ok: false, error: err.code };
        } finally {
          inFlight.delete(id);
        }
      },
      { onProgress, signal },
    );
  })();
  return {
    cancel() {
      signal.aborted = true;
      for (const id of inFlight) {
        void http.cancel(id).catch(() => undefined);
        void grpc.cancel(id).catch(() => undefined);
      }
    },
    done,
  };
}
