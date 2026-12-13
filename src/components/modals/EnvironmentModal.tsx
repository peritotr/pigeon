import { Download, Eye, EyeOff, Lock, Plus, Trash2, X } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { toPostmanEnvironment } from '../../lib/environmentFile';
import { newId } from '../../lib/ids';
import { files } from '../../lib/platform';
import { maskSecret } from '../../lib/variableResolver';
import { ENV_COLORS, makeEnvironment, useEnvStore } from '../../store/useEnvStore';
import { useUiStore } from '../../store/useUiStore';
import { GLOBAL_ENV_ID, type Environment, type EnvVariable } from '../../types/workspace';
import { Button, Checkbox, Kbd, mod } from '../common/ui';
import { Modal } from './Modal';

const GRID = 'grid grid-cols-[36px_minmax(0,1fr)_minmax(0,1.5fr)_52px_30px] items-center';
const CELL =
  'h-[26px] w-full min-w-0 rounded-xs border border-transparent bg-transparent px-1.5 font-code text-[12px] outline-none placeholder:text-muted focus:border-accent focus:bg-elevated';

const blankVar = (): EnvVariable => ({ id: newId(), key: '', value: '', enabled: true, isSecret: false });

export function EnvironmentModal() {
  const open = useUiStore((s) => s.modal === 'environments');
  if (!open) return null;
  return <EnvironmentEditor />;
}

/** Manage Environments (design § 4): edits a draft; nothing is applied until Save Changes. */
function EnvironmentEditor() {
  const close = useUiStore((s) => s.closeModal);
  const stored = useEnvStore((s) => s.environments);
  const storedActive = useEnvStore((s) => s.activeId);
  const [draft, setDraft] = useState<Environment[]>(() => structuredClone(stored));
  const [active, setActive] = useState<string | null>(storedActive);
  const [selected, setSelected] = useState<string>(storedActive ?? GLOBAL_ENV_ID);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const env = draft.find((e) => e.id === selected) ?? draft[0];
  const isGlobal = env?.id === GLOBAL_ENV_ID;
  const others = draft.filter((e) => e.id !== GLOBAL_ENV_ID);
  const dirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(stored) || active !== storedActive,
    [draft, stored, active, storedActive],
  );

  const patchEnv = (id: string, fn: (e: Environment) => Environment) =>
    setDraft((d) => d.map((e) => (e.id === id ? fn(e) : e)));
  const patchVar = (varId: string, patch: Partial<EnvVariable>) =>
    env && patchEnv(env.id, (e) => ({ ...e, variables: e.variables.map((v) => (v.id === varId ? { ...v, ...patch } : v)) }));

  const save = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      // Blank rows are dropped on save.
      const cleaned = draft.map((e) => ({ ...e, name: e.name.trim() || 'Untitled', variables: e.variables.filter((v) => v.key.trim() || v.value) }));
      await useEnvStore.getState().saveAll(cleaned);
      await useEnvStore.getState().setActive(active && cleaned.some((e) => e.id === active) ? active : null);
      close();
    } catch (e) {
      useUiStore.getState().toast(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [busy, draft, active, close]);

  const onKey = useCallback(
    (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.code === 'KeyS') {
        void save();
        return true;
      }
      return false;
    },
    [save],
  );

  const addEnvironment = () => {
    const e = makeEnvironment('New Environment', ENV_COLORS[others.length % ENV_COLORS.length], Date.now());
    e.variables = [blankVar()];
    setDraft((d) => [...d, e]);
    setSelected(e.id);
  };

  const exportEnvironment = async (e: Environment) => {
    const name = (e.name.trim() || 'environment').replace(/[\\/:*?"<>|]+/g, '_');
    try {
      const saved = await files.saveFile(`${name}.postman_environment.json`, JSON.stringify(toPostmanEnvironment(e), null, 2), 'json');
      if (!saved) return;
      const secrets = e.variables.filter((v) => v.isSecret && v.value).length;
      useUiStore.getState().toast(`Exported "${e.name}"${secrets ? ` — ${secrets} secret value${secrets === 1 ? '' : 's'} left empty` : ''}`, 'info');
    } catch (err) {
      useUiStore.getState().toast(err instanceof Error ? err.message : String(err));
    }
  };

  const removeEnvironment = (id: string) => {
    setDraft((d) => d.filter((e) => e.id !== id));
    if (active === id) setActive(null);
    setSelected(GLOBAL_ENV_ID);
  };

  return (
    <Modal
      title="Manage Environments"
      onClose={close}
      onKey={onKey}
      width={800}
      height={520}
      padded={false}
      footerLeft={<span className="font-mono text-[11px] text-muted">Priority: Active Environment → Global</span>}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={() => void save()} disabled={!dirty || busy}>
            Save Changes <Kbd onAccent>{mod('S')}</Kbd>
          </Button>
        </>
      }
    >
      <nav className="flex w-[190px] shrink-0 flex-col border-r border-border p-1">
        <EnvListItem
          name="Global"
          dotClass="rounded-[1px] bg-secondary"
          tag="pinned"
          selected={selected === GLOBAL_ENV_ID}
          onClick={() => setSelected(GLOBAL_ENV_ID)}
        />
        <div className="my-1 h-px bg-border" />
        <div className="min-h-0 flex-1 overflow-auto">
          {others.map((e) => (
            <EnvListItem
              key={e.id}
              name={e.name || 'Untitled'}
              color={e.color}
              tag={e.id === active ? 'active' : undefined}
              selected={selected === e.id}
              onClick={() => setSelected(e.id)}
            />
          ))}
        </div>
        <button
          type="button"
          onClick={addEnvironment}
          className="flex h-[30px] items-center gap-1.5 rounded-sm px-2 text-left text-secondary hover:bg-elevated hover:text-fg"
        >
          <Plus size={13} /> New Environment
        </button>
      </nav>

      {env && (
        <section className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-3">
            <input
              value={env.name}
              disabled={isGlobal}
              aria-label="Environment name"
              spellCheck={false}
              onChange={(e) => patchEnv(env.id, (x) => ({ ...x, name: e.target.value }))}
              className="h-8 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 text-[13px] font-semibold outline-none hover:border-border focus:border-accent disabled:hover:border-transparent"
            />
            {isGlobal ? (
              <span className="text-[11px] text-muted">Always applied</span>
            ) : active === env.id ? (
              <span className="inline-flex h-5 items-center rounded-sm bg-success-bg px-[7px] font-mono text-[11px] font-semibold text-success">
                Active
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setActive(env.id)}
                className="h-7 rounded-md border border-border px-2.5 text-[12px] font-medium text-fg hover:bg-elevated"
              >
                Set as Active
              </button>
            )}
            <button
              type="button"
              title="Export as Postman environment (secret values are left empty)"
              aria-label="Export environment"
              onClick={() => void exportEnvironment(env)}
              className="flex size-7 items-center justify-center rounded-sm text-muted hover:bg-elevated hover:text-fg"
            >
              <Download size={14} strokeWidth={1.5} />
            </button>
            {!isGlobal && (
              <button
                type="button"
                title="Delete environment"
                aria-label="Delete environment"
                onClick={() => removeEnvironment(env.id)}
                className="flex size-7 items-center justify-center rounded-sm text-muted hover:bg-elevated hover:text-danger"
              >
                <Trash2 size={14} strokeWidth={1.5} />
              </button>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            <div className={`${GRID} label-caps h-[26px] border-b border-border`}>
              <span />
              <span>Variable</span>
              <span>Value</span>
              <span className="text-center">Secret</span>
              <span />
            </div>
            {env.variables.map((v) => {
              const show = !v.isSecret || revealed.has(v.id);
              return (
                <div key={v.id} className={`${GRID} group h-[34px] border-b border-border hover:bg-row-hover ${v.enabled ? '' : 'opacity-50'}`}>
                  <span className="flex justify-center">
                    <Checkbox checked={v.enabled} onChange={(enabled) => patchVar(v.id, { enabled })} label="Enabled" />
                  </span>
                  <input
                    value={v.key}
                    placeholder="name"
                    aria-label="Variable"
                    spellCheck={false}
                    onChange={(e) => patchVar(v.id, { key: e.target.value })}
                    className={`${CELL} -ml-1.5 text-syn-key`}
                  />
                  <span className="relative flex min-w-0 items-center">
                    {show ? (
                      <input
                        value={v.value}
                        placeholder="value"
                        aria-label="Value"
                        spellCheck={false}
                        onChange={(e) => patchVar(v.id, { value: e.target.value })}
                        className={`${CELL} -ml-1.5 ${v.isSecret ? 'pr-7' : ''}`}
                      />
                    ) : (
                      <button
                        type="button"
                        title="Click to reveal"
                        onClick={() => setRevealed((r) => new Set(r).add(v.id))}
                        className="-ml-1.5 h-[26px] min-w-0 flex-1 truncate px-1.5 pr-7 text-left font-code text-[12px] text-secondary"
                      >
                        {maskSecret(v.value)}
                      </button>
                    )}
                    {v.isSecret && (
                      <button
                        type="button"
                        aria-label={show ? 'Hide value' : 'Show value'}
                        onClick={() =>
                          setRevealed((r) => {
                            const n = new Set(r);
                            if (n.has(v.id)) n.delete(v.id);
                            else n.add(v.id);
                            return n;
                          })
                        }
                        className="absolute right-1 flex size-5 items-center justify-center rounded-sm text-muted hover:text-fg"
                      >
                        {show ? <EyeOff size={13} /> : <Eye size={13} />}
                      </button>
                    )}
                  </span>
                  <span className="flex justify-center">
                    <button
                      type="button"
                      aria-pressed={v.isSecret}
                      aria-label="Secret"
                      title={v.isSecret ? 'Secret — masked in the UI' : 'Mark as secret'}
                      onClick={() => patchVar(v.id, { isSecret: !v.isSecret })}
                      className={`flex size-6 items-center justify-center rounded-sm hover:bg-elevated ${v.isSecret ? 'text-accent' : 'text-muted hover:text-fg'}`}
                    >
                      <Lock size={13} strokeWidth={1.75} />
                    </button>
                  </span>
                  <span className="flex justify-center">
                    <button
                      type="button"
                      aria-label="Remove variable"
                      onClick={() => env && patchEnv(env.id, (e) => ({ ...e, variables: e.variables.filter((x) => x.id !== v.id) }))}
                      className="flex size-[26px] items-center justify-center rounded-sm text-muted hover:bg-elevated hover:text-danger"
                    >
                      <X size={13} />
                    </button>
                  </span>
                </div>
              );
            })}
            <button
              type="button"
              onClick={() => patchEnv(env.id, (e) => ({ ...e, variables: [...e.variables, blankVar()] }))}
              className="flex h-8 items-center px-3 text-[12px] font-medium text-secondary hover:text-fg"
            >
              + Add Variable
            </button>
          </div>
        </section>
      )}
    </Modal>
  );
}

function EnvListItem({
  name,
  color,
  dotClass = 'rounded-full',
  tag,
  selected,
  onClick,
}: {
  name: string;
  color?: string;
  dotClass?: string;
  tag?: 'active' | 'pinned';
  selected: boolean;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex h-[30px] w-full items-center gap-2 rounded-sm px-2 text-left ${
        selected ? 'bg-elevated text-fg' : 'text-secondary hover:bg-elevated hover:text-fg'
      }`}
    >
      <span className={`size-[7px] shrink-0 ${dotClass}`} style={color ? { background: color } : undefined} />
      <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
      {tag && <span className={`font-mono text-[10px] ${tag === 'active' ? 'text-success' : 'text-muted'}`}>{tag}</span>}
    </button>
  );
}
