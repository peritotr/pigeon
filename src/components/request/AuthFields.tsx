import type { InheritedAuth } from '../../lib/authInherit';
import type { AuthConfig, AuthType } from '../../types/workspace';
import { inputClass } from '../common/ui';
import { VariableInput } from '../common/VariableInput';
import { OAuth2Fields } from './OAuth2Fields';
import { defaultAws } from '../../lib/requestModel';
import type { AwsAuthConfig } from '../../types/workspace';

function AwsFields({ aws, onChange }: { aws: AwsAuthConfig; onChange(aws: AwsAuthConfig): void }) {
  const field = (key: keyof AwsAuthConfig, label: string, placeholder?: string) => (
    <>
      <span className="text-secondary">{label}</span>
      <VariableInput aria-label={label} value={aws[key]} onChange={(v) => onChange({ ...aws, [key]: v })} placeholder={placeholder} className={FIELD} />
    </>
  );
  return (
    <>
      {field('accessKey', 'Access Key', '{{aws_access_key_id}}')}
      {field('secretKey', 'Secret Key', '{{aws_secret_access_key}}')}
      {field('region', 'Region', 'us-east-1')}
      {field('service', 'Service', 'execute-api, s3, sqs…')}
      {field('sessionToken', 'Session Token', 'optional, for temporary credentials')}
      <Hint>
        Signed with Signature Version 4 when sent ({code('Authorization')}, {code('X-Amz-Date')}). Keep the keys in secret environment variables.
      </Hint>
    </>
  );
}

const LABELS: Record<AuthType, string> = {
  inherit: 'Inherit from parent',
  none: 'No Auth',
  bearer: 'Bearer Token',
  basic: 'Basic Auth',
  digest: 'Digest Auth',
  apikey: 'API Key',
  oauth2: 'OAuth 2.0',
  awsv4: 'AWS Signature',
};

const FIELD = 'h-8 rounded-md border border-border bg-elevated font-code text-[12px] hover:border-border-hover focus-within:border-accent';

function Hint({ children }: { children: React.ReactNode }) {
  return (
    <>
      <span />
      <div className="text-[11px] leading-normal text-muted">{children}</div>
    </>
  );
}

const code = (s: string) => <span className="font-mono text-secondary">{s}</span>;

/** Auth editor shared by requests and collections/folders. */
export function AuthFields({
  auth: a,
  onChange: set,
  inheritable,
  inherited,
  idPrefix = 'auth',
}: {
  auth: AuthConfig;
  onChange(patch: Partial<AuthConfig>): void;
  inheritable: boolean;
  /** What "Inherit from parent" resolves to (shown as a hint). */
  inherited?: InheritedAuth | null;
  idPrefix?: string;
}) {
  const types = (Object.keys(LABELS) as AuthType[]).filter((t) => inheritable || t !== 'inherit');
  return (
    <div className="grid max-w-[520px] grid-cols-[72px_minmax(0,1fr)] items-center gap-x-3 gap-y-2 p-3">
      <label htmlFor={`${idPrefix}-type`} className="text-secondary">
        Type
      </label>
      <select id={`${idPrefix}-type`} value={a.type} onChange={(e) => set({ type: e.target.value as AuthType })} className={inputClass}>
        {types.map((t) => (
          <option key={t} value={t}>
            {LABELS[t]}
          </option>
        ))}
      </select>

      {a.type === 'inherit' && (
        <Hint>
          {inherited ? (
            <>
              Using <span className="text-secondary">{LABELS[inherited.auth.type]}</span> from{' '}
              <span className="text-secondary">{inherited.from.name}</span>. Edit it from the collection's menu → Edit Auth….
            </>
          ) : (
            'No parent collection or folder defines auth, so none is sent.'
          )}
        </Hint>
      )}

      {a.type === 'none' && <Hint>No authorization is sent.</Hint>}

      {a.type === 'bearer' && (
        <>
          <span className="text-secondary">Token</span>
          <VariableInput aria-label="Token" value={a.token} onChange={(token) => set({ token })} placeholder="{{token}}" className={FIELD} />
          <Hint>Sent as {code('Authorization: Bearer <token>')}. Variables resolve from the active environment.</Hint>
        </>
      )}

      {a.type === 'digest' && (
        <>
          <span className="text-secondary">Username</span>
          <VariableInput aria-label="Username" value={a.username} onChange={(username) => set({ username })} className={FIELD} />
          <span className="text-secondary">Password</span>
          <VariableInput aria-label="Password" value={a.password} onChange={(password) => set({ password })} className={FIELD} />
          <Hint>Sent without credentials first; a {code('401')} with a Digest challenge is answered once (MD5 / SHA-256, qop=auth).</Hint>
        </>
      )}

      {a.type === 'awsv4' && <AwsFields aws={a.aws ?? defaultAws()} onChange={(aws) => set({ aws })} />}

      {a.type === 'basic' && (
        <>
          <span className="text-secondary">Username</span>
          <VariableInput aria-label="Username" value={a.username} onChange={(username) => set({ username })} className={FIELD} />
          <span className="text-secondary">Password</span>
          <VariableInput aria-label="Password" value={a.password} onChange={(password) => set({ password })} className={FIELD} />
          <Hint>Sent as {code('Authorization: Basic base64(username:password)')}.</Hint>
        </>
      )}

      {a.type === 'apikey' && (
        <>
          <span className="text-secondary">Key</span>
          <VariableInput aria-label="Key" value={a.apiKeyName} onChange={(apiKeyName) => set({ apiKeyName })} placeholder="X-API-Key" className={FIELD} />
          <span className="text-secondary">Value</span>
          <VariableInput aria-label="Value" value={a.apiKeyValue} onChange={(apiKeyValue) => set({ apiKeyValue })} placeholder="{{api_key}}" className={FIELD} />
          <label htmlFor={`${idPrefix}-in`} className="text-secondary">
            Add to
          </label>
          <select id={`${idPrefix}-in`} value={a.apiKeyIn} onChange={(e) => set({ apiKeyIn: e.target.value as 'header' | 'query' })} className={inputClass}>
            <option value="header">Header</option>
            <option value="query">Query Params</option>
          </select>
          <Hint>{a.apiKeyIn === 'header' ? 'Sent as a request header.' : 'Appended to the URL query string when the request is sent.'}</Hint>
        </>
      )}

      {a.type === 'oauth2' && <OAuth2Fields config={a.oauth2} onChange={(oauth2) => set({ oauth2 })} idPrefix={idPrefix} />}
    </div>
  );
}
