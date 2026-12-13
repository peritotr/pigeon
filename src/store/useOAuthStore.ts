import { create } from 'zustand';
import { storage } from '../lib/platform';
import type { OAuth2Token } from '../types/workspace';

const KEY = 'oauth2.tokens';

interface OAuthState {
  /** By `oauth2CacheKey(resolvedConfig)`. Kept in local storage only (never exported). */
  tokens: Record<string, OAuth2Token>;
  load(): Promise<void>;
  setToken(key: string, token: OAuth2Token): Promise<void>;
  clearToken(key: string): Promise<void>;
}

function valid(t: unknown): t is OAuth2Token {
  return !!t && typeof t === 'object' && typeof (t as OAuth2Token).accessToken === 'string' && typeof (t as OAuth2Token).obtainedAt === 'number';
}

export const useOAuthStore = create<OAuthState>((set, get) => {
  const persist = () => storage.setValue(KEY, JSON.stringify(get().tokens));
  return {
    tokens: {},
    async load() {
      try {
        const raw = JSON.parse((await storage.getValue(KEY)) ?? '{}') as Record<string, unknown>;
        set({ tokens: Object.fromEntries(Object.entries(raw).filter((e): e is [string, OAuth2Token] => valid(e[1]))) });
      } catch {
        set({ tokens: {} });
      }
    },
    async setToken(key, token) {
      set({ tokens: { ...get().tokens, [key]: token } });
      await persist();
    },
    async clearToken(key) {
      const { [key]: _removed, ...rest } = get().tokens;
      set({ tokens: rest });
      await persist();
    },
  };
});
