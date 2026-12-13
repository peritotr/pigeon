import { invoke } from '@tauri-apps/api/core';
import type { OAuthAdapter } from '../types';

function message(e: unknown): string {
  return e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e);
}

/** System browser + one-shot loopback listener in Rust (RFC 8252). */
export const tauriOAuthAdapter: OAuthAdapter = {
  async authorize(buildUrl, signal) {
    const id = crypto.randomUUID();
    const redirectUri = await invoke<string>('oauth_listen', { id });
    const onAbort = () => void invoke('oauth_cancel', { id });
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await invoke<string>('oauth_wait', { id, authorizeUrl: buildUrl(redirectUri) });
    } catch (e) {
      throw new Error(message(e));
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  },
};
