import { create } from 'zustand';
import { sanitizeCertificates } from '../lib/certificates';
import { configureHttp, storage } from '../lib/platform';
import { applyTheme } from '../lib/theme';
import { DEFAULT_SETTINGS, type AppSettings } from '../types/workspace';

const KEY = 'settings';

interface SettingsState {
  settings: AppSettings;
  load(): Promise<void>;
  /** Applies immediately and persists (design: "Changes apply immediately"). */
  update(patch: Partial<AppSettings>): Promise<void>;
}

function sanitize(raw: Partial<AppSettings> | null): AppSettings {
  const s = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
  return {
    timeoutMs: Number.isFinite(s.timeoutMs) && s.timeoutMs > 0 ? Math.round(s.timeoutMs) : DEFAULT_SETTINGS.timeoutMs,
    followRedirects: s.followRedirects !== false,
    verifySsl: s.verifySsl !== false,
    useCookieJar: s.useCookieJar !== false,
    proxyUrl: typeof s.proxyUrl === 'string' && s.proxyUrl.trim() ? s.proxyUrl.trim() : DEFAULT_SETTINGS.proxyUrl,
    proxyToken: typeof s.proxyToken === 'string' ? s.proxyToken.trim() : '',
    theme: s.theme === 'light' || s.theme === 'system' ? s.theme : 'dark',
    certificates: sanitizeCertificates(s.certificates),
  };
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: DEFAULT_SETTINGS,

  async load() {
    let raw: Partial<AppSettings> | null = null;
    try {
      raw = JSON.parse((await storage.getValue(KEY)) ?? 'null') as Partial<AppSettings> | null;
    } catch {
      raw = null;
    }
    const settings = sanitize(raw);
    configureHttp({ proxyUrl: settings.proxyUrl, proxyToken: settings.proxyToken });
    applyTheme(settings.theme);
    set({ settings });
  },

  async update(patch) {
    const settings = sanitize({ ...get().settings, ...patch });
    configureHttp({ proxyUrl: settings.proxyUrl, proxyToken: settings.proxyToken });
    applyTheme(settings.theme);
    set({ settings });
    await storage.setValue(KEY, JSON.stringify(settings));
  },
}));
