import { useEffect, useState, type ReactNode } from 'react';
import { platformName, secretStorageLabel, updates, type UpdateInfo } from '../../lib/platform';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useUiStore } from '../../store/useUiStore';
import { Button, Checkbox, Segmented } from '../common/ui';
import { CookiesSettings } from './CookiesSettings';
import { CertificatesSettings } from './CertificatesSettings';
import { Modal } from './Modal';

export function SettingsModal() {
  const open = useUiStore((s) => s.modal === 'settings');
  if (!open) return null;
  return <SettingsForm />;
}

function Row({ label, hint, children, onClick }: { label: string; hint?: string; children: ReactNode; onClick?(): void }) {
  return (
    <div
      onClick={onClick}
      className={`flex min-h-12 items-center gap-3 border-b border-border px-4 py-2 ${onClick ? 'cursor-pointer hover:bg-row-hover' : ''}`}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{label}</span>
        {hint && <span className="text-[11px] text-muted">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

function SecretsRow() {
  const [label, setLabel] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void secretStorageLabel().then((l) => live && setLabel(l));
    return () => {
      live = false;
    };
  }, []);
  const web = platformName === 'web';
  const text = label === undefined ? '…' : label ?? (web ? 'This browser (IndexedDB)' : 'App database');
  const hint = web
    ? 'The browser has no OS keychain; use the desktop app for keychain storage'
    : label
      ? 'Values of variables marked Secret are kept here, not in the app database'
      : 'No OS credential store is available, so secret values stay in the app database';
  return (
    <Row label="Secret values" hint={hint}>
      <span className="whitespace-nowrap font-mono text-[11px] text-secondary" aria-label="Secret storage">
        {text}
      </span>
    </Row>
  );
}

function UpdatesRow() {
  const [state, setState] = useState<{ busy: boolean; info?: UpdateInfo; error?: string }>({ busy: false });
  const check = async () => {
    setState({ busy: true });
    try {
      setState({ busy: false, info: await updates!.check() });
    } catch (e) {
      setState({ busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  };
  const install = async () => {
    setState((s) => ({ ...s, busy: true }));
    try {
      await updates!.install(); // restarts the app on success
    } catch (e) {
      setState((s) => ({ ...s, busy: false, error: e instanceof Error ? e.message : String(e) }));
    }
  };
  const info = state.info;
  const hint = state.error
    ? state.error
    : !info
      ? 'Check whether a newer version is available'
      : !info.configured
        ? `Version ${info.currentVersion} — updates are not configured for this build`
        : info.available
          ? `Version ${info.version} is available (installed: ${info.currentVersion})`
          : `Version ${info.currentVersion} is up to date`;
  return (
    <Row label="Updates" hint={hint}>
      {info?.available ? (
        <Button variant="primary" onClick={() => void install()} disabled={state.busy}>
          {state.busy ? 'Installing…' : 'Install & Restart'}
        </Button>
      ) : (
        <Button onClick={() => void check()} disabled={state.busy}>
          {state.busy ? 'Checking…' : 'Check for Updates'}
        </Button>
      )}
    </Row>
  );
}

/** Request Settings (design § 8). Changes apply immediately. */
function SettingsForm() {
  const close = useUiStore((s) => s.closeModal);
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const [timeout, setTimeoutText] = useState(String(settings.timeoutMs));
  const [proxy, setProxy] = useState(settings.proxyUrl);
  const [token, setToken] = useState(settings.proxyToken);
  const web = platformName === 'web';
  const save = (patch: Parameters<typeof update>[0]) =>
    void update(patch).catch((e: unknown) => useUiStore.getState().toast(e instanceof Error ? e.message : String(e)));

  const commitTimeout = () => {
    const n = Number(timeout);
    if (Number.isFinite(n) && n > 0) save({ timeoutMs: Math.round(n) });
    else setTimeoutText(String(settings.timeoutMs));
  };

  return (
    <Modal
      title="Request Settings"
      onClose={close}
      width={640}
      padded={false}
      footerLeft={<span className="text-[11px] text-muted">Changes apply immediately</span>}
      footer={
        <Button variant="primary" onClick={close}>
          Done
        </Button>
      }
    >
      <div className="flex min-w-0 flex-1 flex-col overflow-auto">
        {updates && <UpdatesRow />}
        <SecretsRow />
        <Row label="Theme" hint="System follows your OS appearance">
          <Segmented
            value={settings.theme}
            onChange={(theme) => save({ theme })}
            itemClassName="h-6 px-3"
            options={[
              { value: 'dark', label: 'Dark' },
              { value: 'light', label: 'Light' },
              { value: 'system', label: 'System' },
            ]}
          />
        </Row>
        <Row label="Request timeout" hint="Abort when no response arrives in time">
          <input
            value={timeout}
            inputMode="numeric"
            aria-label="Request timeout in milliseconds"
            onChange={(e) => setTimeoutText(e.target.value.replace(/[^0-9]/g, ''))}
            onBlur={commitTimeout}
            onKeyDown={(e) => e.key === 'Enter' && commitTimeout()}
            className="h-8 w-24 rounded-md border border-border bg-elevated px-2 text-right font-code text-[12px] outline-none hover:border-border-hover focus:border-accent"
          />
          <span className="font-mono text-[11px] text-muted">ms</span>
        </Row>
        <Row label="Follow redirects" hint="Follow 3xx responses up to 10 hops" onClick={() => save({ followRedirects: !settings.followRedirects })}>
          <span onClick={(e) => e.stopPropagation()}>
            <Checkbox checked={settings.followRedirects} onChange={(v) => save({ followRedirects: v })} label="Follow redirects" />
          </span>
        </Row>
        <Row
          label="Verify SSL certificates"
          hint="Turn off only for local or self-signed development servers"
          onClick={() => save({ verifySsl: !settings.verifySsl })}
        >
          <span onClick={(e) => e.stopPropagation()}>
            <Checkbox checked={settings.verifySsl} onChange={(v) => save({ verifySsl: v })} label="Verify SSL certificates" />
          </span>
        </Row>
        <CookiesSettings />
        <CertificatesSettings />
        <div className="flex flex-col gap-1.5 px-4 py-3">
          <div className="flex items-center justify-between">
            <span className="font-medium">Web proxy URL</span>
            <span className="text-[11px] text-muted">{web ? 'Web mode only' : 'Not used on desktop'}</span>
          </div>
          <input
            value={proxy}
            disabled={!web}
            spellCheck={false}
            aria-label="Web proxy URL"
            onChange={(e) => setProxy(e.target.value)}
            onBlur={() => save({ proxyUrl: proxy })}
            onKeyDown={(e) => e.key === 'Enter' && save({ proxyUrl: proxy })}
            className="h-8 w-full rounded-md border border-border bg-elevated px-2.5 font-code text-[12px] outline-none hover:border-border-hover focus:border-accent disabled:opacity-45"
          />
          {web && (
            <>
              <div className="mt-2 flex items-center justify-between">
                <span className="font-medium">Web proxy token</span>
                <span className="text-[11px] text-muted">Only if the server sets PROXY_TOKEN</span>
              </div>
              <input
                type="password"
                value={token}
                spellCheck={false}
                autoComplete="off"
                aria-label="Web proxy token"
                onChange={(e) => setToken(e.target.value)}
                onBlur={() => save({ proxyToken: token })}
                onKeyDown={(e) => e.key === 'Enter' && save({ proxyToken: token })}
                className="h-8 w-full rounded-md border border-border bg-elevated px-2.5 font-code text-[12px] outline-none hover:border-border-hover focus:border-accent"
              />
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
