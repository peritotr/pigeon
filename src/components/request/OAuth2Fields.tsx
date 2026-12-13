import { KeyRound, Loader2, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { defaultOAuth2, isTokenExpired } from '../../lib/oauth2';
import { platformName } from '../../lib/platform';
import { getNewAccessToken, tokenKey } from '../../store/oauthFlow';
import { useVariableScope } from '../../store/useEnvStore';
import { useOAuthStore } from '../../store/useOAuthStore';
import type { OAuth2Config, OAuth2Grant } from '../../types/workspace';
import { inputClass } from '../common/ui';
import { VariableInput } from '../common/VariableInput';

const FIELD = 'h-8 rounded-md border border-border bg-elevated font-code text-[12px] hover:border-border-hover focus-within:border-accent';

function relative(ms: number): string {
  const s = Math.round(Math.abs(ms) / 1000);
  const v = s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : s < 172800 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
  return ms >= 0 ? `in ${v}` : `${v} ago`;
}

function mask(token: string): string {
  return token.length <= 12 ? '••••••' : `${token.slice(0, 6)}…${token.slice(-4)}`;
}

/** OAuth 2.0 settings + token status / "Get New Access Token" (rows of AuthFields' grid). */
export function OAuth2Fields({ config, onChange, idPrefix }: { config: OAuth2Config | undefined; onChange(c: OAuth2Config): void; idPrefix: string }) {
  const c = config ?? defaultOAuth2();
  const set = (patch: Partial<OAuth2Config>) => onChange({ ...c, ...patch });
  useVariableScope(); // re-render when variables change (the token key depends on them)
  const key = tokenKey(c);
  const token = useOAuthStore((s) => s.tokens[key]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 15_000);
    return () => {
      clearInterval(t);
      abort.current?.abort();
    };
  }, []);

  const getToken = async () => {
    abort.current = new AbortController();
    setBusy(true);
    setError(null);
    try {
      await getNewAccessToken(c, abort.current.signal);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      abort.current = null;
    }
  };

  const code = c.grantType === 'authorization_code';
  const redirect = platformName === 'desktop' ? 'http://127.0.0.1:<random port>/callback' : `${window.location.origin}${import.meta.env.BASE_URL}oauth-callback.html`;
  const expired = token ? isTokenExpired(token, Date.now(), 0) : false;

  return (
    <>
      <label htmlFor={`${idPrefix}-grant`} className="text-secondary">
        Grant
      </label>
      <select id={`${idPrefix}-grant`} value={c.grantType} onChange={(e) => set({ grantType: e.target.value as OAuth2Grant })} className={inputClass}>
        <option value="authorization_code">Authorization Code</option>
        <option value="client_credentials">Client Credentials</option>
      </select>
      {code && (
        <>
          <span className="text-secondary">Auth URL</span>
          <VariableInput aria-label="Auth URL" value={c.authUrl} onChange={(authUrl) => set({ authUrl })} placeholder="https://id.example.com/authorize" className={FIELD} />
        </>
      )}
      <span className="text-secondary">Token URL</span>
      <VariableInput aria-label="Access Token URL" value={c.tokenUrl} onChange={(tokenUrl) => set({ tokenUrl })} placeholder="https://id.example.com/oauth/token" className={FIELD} />
      <span className="text-secondary">Client ID</span>
      <VariableInput aria-label="Client ID" value={c.clientId} onChange={(clientId) => set({ clientId })} className={FIELD} />
      <span className="text-secondary">Secret</span>
      <VariableInput aria-label="Client Secret" value={c.clientSecret} onChange={(clientSecret) => set({ clientSecret })} placeholder={code ? 'optional with PKCE' : '{{client_secret}}'} className={FIELD} />
      <span className="text-secondary">Scope</span>
      <VariableInput aria-label="Scope" value={c.scope} onChange={(scope) => set({ scope })} placeholder="read write" className={FIELD} />
      <span className="text-secondary">Audience</span>
      <VariableInput aria-label="Audience" value={c.audience} onChange={(audience) => set({ audience })} placeholder="optional" className={FIELD} />
      <label htmlFor={`${idPrefix}-client-auth`} className="text-secondary">
        Send as
      </label>
      <select id={`${idPrefix}-client-auth`} value={c.clientAuth} onChange={(e) => set({ clientAuth: e.target.value as 'header' | 'body' })} className={inputClass}>
        <option value="body">Client credentials in body</option>
        <option value="header">Basic Auth header</option>
      </select>
      {code && (
        <>
          <span />
          <label className="flex items-center gap-2 text-secondary">
            <input type="checkbox" checked={c.usePkce} onChange={(e) => set({ usePkce: e.target.checked })} className="accent-[var(--color-accent)]" />
            Use PKCE (S256)
          </label>
          <span />
          <div className="text-[11px] leading-normal text-muted">
            Redirect URI to register: <span className="select-all font-mono text-secondary">{redirect}</span>
            {platformName === 'desktop' && ' (loopback; any port — RFC 8252)'}
          </div>
        </>
      )}

      <span className="text-secondary">Token</span>
      <div className="flex min-w-0 items-center gap-2">
        {token ? (
          <span className="min-w-0 flex-1 break-words font-mono text-[12px] leading-[18px]" title={token.scope ? `scope: ${token.scope}` : undefined}>
            <span className={expired ? 'text-danger' : 'text-success'}>●</span> <span className="text-secondary">{mask(token.accessToken)}</span>{' '}
            <span className="text-muted">
              {token.expiresAt ? `${expired ? 'expired' : 'expires'} ${relative(token.expiresAt - Date.now())}` : 'no expiry'}
              {token.refreshToken ? ' · refreshable' : ''}
            </span>
          </span>
        ) : (
          <span className="flex-1 text-muted">No token yet</span>
        )}
        {token && (
          <button
            type="button"
            aria-label="Clear token"
            title="Clear token"
            onClick={() => void useOAuthStore.getState().clearToken(key)}
            className="grid size-7 shrink-0 place-items-center rounded-sm text-muted hover:bg-elevated hover:text-fg"
          >
            <Trash2 size={13} />
          </button>
        )}
        {busy && code ? (
          <button type="button" onClick={() => abort.current?.abort()} className="flex h-7 shrink-0 items-center gap-1.5 rounded-sm border border-border px-2.5 text-[12px] font-medium text-secondary hover:bg-elevated">
            <Loader2 size={12} className="animate-spin" /> Waiting for sign-in… Cancel
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void getToken()}
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-sm bg-accent px-2.5 text-[12px] font-medium text-white hover:bg-accent-hover disabled:opacity-60"
          >
            {busy ? <Loader2 size={12} className="animate-spin" /> : <KeyRound size={12} />} Get New Access Token
          </button>
        )}
      </div>
      {error && (
        <>
          <span />
          <div role="alert" className="text-[11px] leading-normal text-danger">
            {error}
          </div>
        </>
      )}
      <span />
      <div className="text-[11px] leading-normal text-muted">
        Sent as <span className="font-mono text-secondary">Authorization: Bearer &lt;token&gt;</span>. Tokens are kept on this device and shared by requests with the
        same client and scope; expired tokens are refreshed automatically{c.grantType === 'client_credentials' ? ' or fetched again on send' : ''}.
      </div>
    </>
  );
}
