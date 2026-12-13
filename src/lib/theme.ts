import type { ThemePreference } from '../types/workspace';

const BOOT_KEY = 'api-client.theme';
let media: MediaQueryList | null = null;
let current: ThemePreference = 'dark';

export function resolveTheme(pref: ThemePreference, prefersLight: boolean): 'dark' | 'light' {
  return pref === 'system' ? (prefersLight ? 'light' : 'dark') : pref;
}

function paint() {
  const prefersLight = media?.matches ?? false;
  document.documentElement.dataset.theme = resolveTheme(current, prefersLight);
}

/** Applies the preference (and follows the OS while it is "system"). */
export function applyTheme(pref: ThemePreference): void {
  if (typeof document === 'undefined') return;
  current = pref;
  if (!media && typeof window.matchMedia === 'function') {
    media = window.matchMedia('(prefers-color-scheme: light)');
    media.addEventListener('change', () => current === 'system' && paint());
  }
  paint();
  try {
    localStorage.setItem(BOOT_KEY, pref);
  } catch {
    /* storage unavailable: the theme is still applied for this session */
  }
}

/** Before the first render: the last applied preference (settings load asynchronously). */
export function applyBootTheme(): void {
  let pref: string | null = null;
  try {
    pref = localStorage.getItem(BOOT_KEY);
  } catch {
    pref = null;
  }
  applyTheme(pref === 'light' || pref === 'system' ? pref : 'dark');
}
