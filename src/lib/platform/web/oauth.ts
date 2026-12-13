import type { OAuthAdapter } from '../types';

/** Must match public/oauth-callback.html. */
export const OAUTH_CHANNEL = 'api-client-oauth2';
const TIMEOUT_MS = 5 * 60_000;

/**
 * Popup sign-in. The provider redirects to /oauth-callback.html (same origin), which posts its URL
 * on a BroadcastChannel — this survives providers whose COOP header severs `window.opener`.
 */
export const webOAuthAdapter: OAuthAdapter = {
  authorize(buildUrl, signal) {
    const redirectUri = new URL(`${import.meta.env.BASE_URL}oauth-callback.html`, window.location.origin).toString();
    let url: string;
    try {
      url = buildUrl(redirectUri);
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    const popup = window.open(url, 'api-client-oauth2', 'popup,width=520,height=700');
    if (!popup) return Promise.reject(new Error('The sign-in popup was blocked. Allow popups for this site and try again.'));
    return new Promise<string>((resolve, reject) => {
      const channel = new BroadcastChannel(OAUTH_CHANNEL);
      const finish = () => {
        channel.close();
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        finish();
        popup.close();
        reject(new Error('Sign-in cancelled'));
      };
      const timer = setTimeout(() => {
        finish();
        reject(new Error('Sign-in timed out after 5 minutes'));
      }, TIMEOUT_MS);
      channel.onmessage = (e: MessageEvent) => {
        if (typeof e.data !== 'string') return;
        finish();
        resolve(e.data);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  },
};
