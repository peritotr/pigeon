import { create } from 'zustand';
import { buildMockRoutes, handleMock } from '../lib/mock';
import { mockServer } from '../lib/platform';
import { useCollectionStore } from './useCollectionStore';

export interface MockLogEntry {
  id: number;
  at: number;
  method: string;
  path: string;
  status: number;
  matched?: string;
}

const LOG_LIMIT = 100;
let seq = 0;

interface MockState {
  /** Port while running. */
  port: number | null;
  /** Collection/folder being served. */
  rootId: string | null;
  busy: boolean;
  log: MockLogEntry[];
  start(rootId: string, port: number): Promise<void>;
  stop(): Promise<void>;
  clearLog(): void;
}

/**
 * Desktop mock server. Routes are rebuilt from the collection store for every request, so edits to
 * requests and examples apply immediately.
 */
export const useMockStore = create<MockState>((set, get) => ({
  port: null,
  rootId: null,
  busy: false,
  log: [],
  async start(rootId, port) {
    if (get().busy) return;
    set({ busy: true });
    try {
      if (get().port !== null) await mockServer.stop();
      const bound = await mockServer.start(port, (req) => {
        const { collections, requests } = useCollectionStore.getState();
        const res = handleMock(buildMockRoutes(collections, requests, rootId), req);
        const entry: MockLogEntry = { id: ++seq, at: Date.now(), method: req.method, path: req.path, status: res.status, matched: res.matched };
        set((s) => ({ log: [entry, ...s.log].slice(0, LOG_LIMIT) }));
        return res;
      });
      set({ port: bound, rootId, log: [] });
    } finally {
      set({ busy: false });
    }
  },
  async stop() {
    set({ busy: true });
    try {
      await mockServer.stop();
      set({ port: null, rootId: null });
    } finally {
      set({ busy: false });
    }
  },
  clearLog: () => set({ log: [] }),
}));
