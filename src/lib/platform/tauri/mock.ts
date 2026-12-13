import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { MockServerAdapter, MockServerReply, MockServerRequest } from '../types';

interface MockEvent {
  id: number;
  method: string;
  path: string;
  headers: Array<[string, string]>;
}

function message(e: unknown): string {
  return e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e);
}

let unlisten: UnlistenFn | null = null;

/** Rust accepts connections and emits each request; the answer comes back through `mock_respond`. */
export const tauriMockAdapter: MockServerAdapter = {
  supported: true,
  async start(port, handle) {
    unlisten?.();
    unlisten = await listen<MockEvent>('mock://request', (event) => {
      const { id, method, path, headers } = event.payload;
      let reply: MockServerReply;
      try {
        const req: MockServerRequest = { method, path, headers: Object.fromEntries(headers.map(([k, v]) => [k.toLowerCase(), v])) };
        reply = handle(req);
      } catch (e) {
        reply = { status: 500, headers: [{ key: 'Content-Type', value: 'text/plain' }], body: `Mock error: ${message(e)}\n` };
      }
      void invoke('mock_respond', { id, reply: { status: reply.status, headers: reply.headers.map((h) => [h.key, h.value]), body: reply.body } });
    });
    try {
      return await invoke<number>('mock_start', { port });
    } catch (e) {
      unlisten();
      unlisten = null;
      throw new Error(message(e));
    }
  },
  async stop() {
    await invoke('mock_stop');
    unlisten?.();
    unlisten = null;
  },
  status: () => invoke<number | null>('mock_status'),
};
