import { effectiveAuth, tokenForSend } from './oauthFlow';
import { runAssertions } from '../lib/assertions';
import { extractCaptures } from '../lib/captures';
import { newId } from '../lib/ids';
import { http } from '../lib/platform';
import { resolveInheritedAuth } from '../lib/authInherit';
import { prepareRequest } from '../lib/requestBuilder';
import { toEditableRequest } from '../lib/requestModel';
import { applyPreRequestScript, hasPreRequestScript } from '../lib/preRequest';
import { withDataRow, type RunData } from '../lib/runData';
import { resolveString } from '../lib/variableResolver';
import { plannedSteps, stepStatus, type RunStep } from '../lib/runner';
import { HttpAdapterError } from '../types/http';
import type { SavedRequest } from '../types/workspace';
import { useCollectionStore } from './useCollectionStore';
import { currentScope } from './useEnvStore';
import { sendPrepared } from './httpSend';
import { useSettingsStore } from './useSettingsStore';
import { persistScriptVariables, scriptContext, storeCaptures } from './workspace';

export interface RunOptions {
  delayMs: number;
  stopOnFailure: boolean;
  /** Passes over the requests (default 1). */
  iterations?: number;
  /** One row per iteration; values override environment variables. */
  data?: RunData | null;
}

export interface RunHandle {
  cancel(): void;
  done: Promise<{ steps: RunStep[]; durationMs: number }>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Sends the requests one after another. Variables are resolved right before each request, so values
 * captured by an earlier step (e.g. a login token) are available to the next ones.
 */
export function runCollection(
  items: Array<{ request: SavedRequest; folder: string }>,
  opts: RunOptions,
  onUpdate: (steps: RunStep[]) => void,
): RunHandle {
  let cancelled = false;
  let currentId: string | null = null;
  const iterations = Math.max(1, opts.iterations ?? 1);
  const planned = plannedSteps(items, iterations);
  const steps: RunStep[] = planned.map(({ item: _item, ...step }) => step);
  const emit = () => onUpdate(steps.map((s) => ({ ...s })));

  const done = (async () => {
    const started = Date.now();
    for (let i = 0; i < steps.length; i++) {
      const item = items[planned[i].item];
      const iteration = (steps[i].iteration ?? 1) - 1;
      if (cancelled) {
        for (let j = i; j < steps.length; j++) steps[j].status = 'cancelled';
        break;
      }
      steps[i].status = 'running';
      emit();
      let def = toEditableRequest(item.request.request);
      let scope = withDataRow(currentScope(), opts.data, iteration);
      if (hasPreRequestScript(def)) {
        const pre = await applyPreRequestScript(def, scriptContext(scope, { requestName: item.request.name, iteration }));
        steps[i].logs = pre.output?.logs.map((l) => (l.level === 'log' ? l.text : `[${l.level}] ${l.text}`));
        if (pre.output?.error) {
          steps[i].status = 'error';
          steps[i].error = `Pre-request script: ${pre.output.error.split('\n')[0]}`;
          emit();
          if (opts.stopOnFailure) {
            for (let j = i + 1; j < steps.length; j++) steps[j].status = 'skipped';
            break;
          }
          continue;
        }
        if (pre.output) await persistScriptVariables(pre.output);
        def = pre.request;
        scope = pre.scope;
      }
      const inherited = resolveInheritedAuth(useCollectionStore.getState().collections, item.request.collectionId);
      const { token: oauth2Token } = await tokenForSend(effectiveAuth(def, inherited?.auth));
      const prepared = prepareRequest(def, scope, useSettingsStore.getState().settings, inherited?.auth, oauth2Token);
      steps[i].url = prepared.url;
      currentId = newId();
      try {
        const res = await sendPrepared(currentId, prepared);
        const run = runAssertions(def.tests, res, (t) => resolveString(t, scope));
        steps[i].httpStatus = res.status;
        steps[i].timeMs = res.timeMs;
        steps[i].assertions = run?.results ?? [];
        steps[i].captured = await storeCaptures(extractCaptures(def.captures ?? [], res));
        steps[i].status = stepStatus(true, steps[i].assertions);
      } catch (e) {
        const err = e instanceof HttpAdapterError ? e : new HttpAdapterError(String(e), 'internal');
        steps[i].status = err.kind === 'cancelled' ? 'cancelled' : 'error';
        steps[i].error = `${err.code}: ${err.message}`;
      }
      currentId = null;
      emit();
      if (opts.stopOnFailure && steps[i].status !== 'passed') {
        for (let j = i + 1; j < steps.length; j++) steps[j].status = 'skipped';
        break;
      }
      if (opts.delayMs > 0 && i < steps.length - 1 && !cancelled) await sleep(opts.delayMs);
    }
    emit();
    return { steps, durationMs: Date.now() - started };
  })();

  return {
    cancel() {
      cancelled = true;
      if (currentId) void http.cancel(currentId).catch(() => undefined);
    },
    done,
  };
}
