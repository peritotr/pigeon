import type { AssertionResult, CaptureResult } from '../types/assertions';
import type { HttpMethod } from '../types/http';
import type { Collection, SavedRequest } from '../types/workspace';
import { buildTree, type TreeNode } from './tree';

export type RunStatus = 'pending' | 'running' | 'passed' | 'failed' | 'error' | 'skipped' | 'cancelled';

export interface RunStep {
  requestId: string;
  name: string;
  /** "Folder / Sub" path inside the run root. */
  folder: string;
  method: HttpMethod;
  status: RunStatus;
  httpStatus?: number;
  timeMs?: number;
  url?: string;
  error?: string;
  assertions: AssertionResult[];
  captured: CaptureResult[];
  /** 1-based iteration, set when the run has more than one iteration. */
  iteration?: number;
  /** Pre-request script console output. */
  logs?: string[];
}

/** Unique per step even when a request runs in several iterations. */
export function stepKey(step: Pick<RunStep, 'requestId' | 'iteration'>): string {
  return step.iteration ? `${step.iteration}:${step.requestId}` : step.requestId;
}

/**
 * Steps for `iterations` passes over `items` (all pending). Iteration numbers are only set when
 * there is more than one pass, so single runs look exactly as before.
 */
export function plannedSteps(
  items: Array<{ request: SavedRequest; folder: string }>,
  iterations: number,
): Array<RunStep & { item: number }> {
  const out: Array<RunStep & { item: number }> = [];
  for (let it = 0; it < iterations; it++) {
    items.forEach(({ request, folder }, item) =>
      out.push({
        item,
        requestId: request.id,
        name: request.name,
        folder,
        method: request.request.method,
        status: 'pending',
        assertions: [],
        captured: [],
        ...(iterations > 1 ? { iteration: it + 1 } : {}),
      }),
    );
  }
  return out;
}

/** Requests under `rootId` in tree order (folders first, then requests, depth-first). */
export function requestsInRunOrder(
  collections: Collection[],
  requests: SavedRequest[],
  rootId: string,
): Array<{ request: SavedRequest; folder: string }> {
  const out: Array<{ request: SavedRequest; folder: string }> = [];
  const find = (nodes: TreeNode[]): TreeNode | undefined => {
    for (const n of nodes) {
      if (n.type === 'collection') {
        if (n.collection.id === rootId) return n;
        const hit = find(n.children);
        if (hit) return hit;
      }
    }
    return undefined;
  };
  const root = find(buildTree(collections, requests));
  if (!root || root.type !== 'collection') return out;
  const walk = (n: TreeNode, path: string[]) => {
    if (n.type === 'request') out.push({ request: n.request, folder: path.join(' / ') });
    else n.children.forEach((c) => walk(c, n === root ? path : [...path, n.collection.name]));
  };
  walk(root, []);
  return out;
}

/** A step passes when the request succeeded and every assertion passed. */
export function stepStatus(httpOk: boolean, assertions: AssertionResult[]): RunStatus {
  if (!httpOk) return 'error';
  return assertions.every((a) => a.pass) ? 'passed' : 'failed';
}

export interface RunSummary {
  total: number;
  passed: number;
  failed: number;
  errors: number;
  skipped: number;
  assertionsPassed: number;
  assertionsFailed: number;
  durationMs: number;
}

export function summarize(steps: RunStep[], durationMs: number): RunSummary {
  const count = (s: RunStatus) => steps.filter((x) => x.status === s).length;
  const assertions = steps.flatMap((s) => s.assertions);
  return {
    total: steps.length,
    passed: count('passed'),
    failed: count('failed'),
    errors: count('error'),
    skipped: count('skipped') + count('cancelled'),
    assertionsPassed: assertions.filter((a) => a.pass).length,
    assertionsFailed: assertions.filter((a) => !a.pass).length,
    durationMs,
  };
}
