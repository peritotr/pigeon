import { create } from 'zustand';
import { removeExpired, sanitizeCookies, type StoredCookie } from '../lib/cookieJar';
import type { CookieJarAccess } from '../lib/cookieSend';
import { storage } from '../lib/platform';

const KEY = 'cookies';

interface CookieState {
  cookies: StoredCookie[];
  load(): Promise<void>;
  /** Replaces the jar and persists it. */
  replace(cookies: StoredCookie[]): void;
  remove(cookie: Pick<StoredCookie, 'name' | 'domain' | 'path'>): void;
  clearDomain(domain: string): void;
  clearAll(): void;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

/** Debounced so a run with many responses writes once. */
function persist(cookies: StoredCookie[]) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void storage.setValue(KEY, JSON.stringify(cookies)).catch(() => undefined);
  }, 250);
}

export const useCookieStore = create<CookieState>((set, get) => ({
  cookies: [],

  async load() {
    try {
      set({ cookies: sanitizeCookies(JSON.parse((await storage.getValue(KEY)) ?? '[]')) });
    } catch {
      set({ cookies: [] });
    }
  },

  replace(cookies) {
    set({ cookies });
    persist(cookies);
  },

  remove(c) {
    get().replace(get().cookies.filter((x) => !(x.name === c.name && x.domain === c.domain && x.path === c.path)));
  },

  clearDomain(domain) {
    get().replace(get().cookies.filter((x) => x.domain !== domain));
  },

  clearAll() {
    get().replace([]);
  },
}));

/** Jar access for sendWithCookies; expired cookies are dropped on read. */
export const appCookieJar: CookieJarAccess = {
  get: () => removeExpired(useCookieStore.getState().cookies),
  set: (cookies) => useCookieStore.getState().replace(cookies),
};
