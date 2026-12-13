import { Check, ChevronDown } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { useDismiss } from '../../hooks/useDismiss';
import { useEnvStore } from '../../store/useEnvStore';
import { useUiStore } from '../../store/useUiStore';
import { GLOBAL_ENV_ID, type Environment } from '../../types/workspace';
import { MENU_PANEL } from '../common/menuStyles';

function host(env: Environment): string {
  const v = env.variables.find((x) => x.enabled && x.key.trim() === 'base_url');
  return v ? v.value.replace(/^https?:\/\//, '') : '';
}

/** Top-bar environment selector (design: 26px trigger, 280px menu). */
export function EnvironmentMenu() {
  const environments = useEnvStore((s) => s.environments);
  const activeId = useEnvStore((s) => s.activeId);
  const setActive = useEnvStore((s) => s.setActive);
  const openModal = useUiStore((s) => s.openModal);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);

  const envs = environments.filter((e) => e.id !== GLOBAL_ENV_ID);
  const active = envs.find((e) => e.id === activeId);

  const Row = ({ env }: { env: Environment | null }) => {
    const on = (env?.id ?? null) === (activeId ?? null);
    return (
      <button
        type="button"
        role="menuitemradio"
        aria-checked={on}
        onClick={() => {
          void setActive(env?.id ?? null);
          close();
        }}
        className={`flex h-[30px] w-full items-center gap-2 rounded-sm px-2 text-left hover:bg-elevated ${on ? 'bg-elevated' : ''}`}
      >
        <span className="size-[7px] shrink-0 rounded-full" style={{ background: env?.color ?? 'transparent', boxShadow: env ? undefined : 'inset 0 0 0 1px var(--color-muted)' }} />
        <span className={`truncate font-medium ${env ? 'w-[84px] shrink-0 text-fg' : 'flex-1 text-secondary'}`}>
          {env?.name ?? 'No Environment'}
        </span>
        {env && <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted">{host(env)}</span>}
        <span className="w-2.5 text-accent">{on && <Check size={11} strokeWidth={2.5} />}</span>
      </button>
    );
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex h-[26px] items-center gap-[7px] rounded-md border border-border bg-elevated px-2 text-[12px] font-medium text-fg hover:border-border-hover"
      >
        <span className="size-[7px] rounded-full" style={{ background: active?.color ?? 'transparent', boxShadow: active ? undefined : 'inset 0 0 0 1px var(--color-muted)' }} />
        <span className={active ? '' : 'text-secondary'}>{active?.name ?? 'No Environment'}</span>
        <ChevronDown size={11} className="text-muted" />
      </button>
      {open && (
        <div role="menu" className={`absolute right-0 top-8 z-50 w-[280px] ${MENU_PANEL}`}>
          <div className="label-caps px-2 pb-1 pt-1.5">Environment</div>
          <Row env={null} />
          {envs.map((e) => (
            <Row key={e.id} env={e} />
          ))}
          <div className="my-1 h-px bg-border" />
          <button
            type="button"
            onClick={() => {
              close();
              openModal('environments');
            }}
            className="flex h-[30px] w-full items-center rounded-sm px-2 text-left text-secondary hover:bg-elevated hover:text-fg"
          >
            Manage Environments…
          </button>
        </div>
      )}
    </div>
  );
}
