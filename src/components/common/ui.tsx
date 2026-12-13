import { Check } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { modKey } from './shortcuts';

/** Shortcut badge. `onAccent` is the borderless variant used on filled blue buttons. */
export function Kbd({ children, onAccent = false }: { children: ReactNode; onAccent?: boolean }) {
  if (onAccent) {
    return <span className="rounded-xs bg-white/18 px-1 font-mono text-[10px] font-medium leading-4">{children}</span>;
  }
  return <span className="kbd">{children}</span>;
}

/** "⌘S" on macOS, "Ctrl+S" elsewhere. */
export function mod(key: string): string {
  return modKey === '⌘' ? `⌘${key}` : `Ctrl+${key}`;
}

export function Checkbox({ checked, onChange, label }: { checked: boolean; onChange(v: boolean): void; label: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`flex size-[13px] shrink-0 items-center justify-center rounded-xs text-white ${
        checked ? 'bg-accent' : 'border border-muted bg-transparent'
      }`}
    >
      {checked && <Check size={9} strokeWidth={3.5} />}
    </button>
  );
}

interface SegmentedProps<T extends string> {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange(v: T): void;
  /** Container background: canvas (default) or surface. */
  surface?: boolean;
  mono?: boolean;
  itemClassName?: string;
  className?: string;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  surface = false,
  mono = false,
  itemClassName = 'h-[18px] px-2',
  className = '',
}: SegmentedProps<T>) {
  return (
    <div
      role="radiogroup"
      className={`flex gap-0.5 rounded-md border border-border p-0.5 ${surface ? 'bg-surface' : 'bg-canvas'} ${className}`}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`rounded-sm text-[11px] font-medium ${mono ? 'font-mono' : ''} ${itemClassName} ${
            value === o.value ? 'bg-elevated text-fg' : 'text-secondary hover:text-fg'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export interface StripTab<T extends string> {
  id: T;
  label: string;
  badge?: ReactNode;
  badgeAccent?: boolean;
}

/** 34px sub-tab strip used by the request and response panels. */
export function StripTabs<T extends string>({
  tabs,
  active,
  onChange,
  right,
}: {
  tabs: StripTab<T>[];
  active: T;
  onChange(id: T): void;
  right?: ReactNode;
}) {
  return (
    <div role="tablist" className="flex h-[34px] shrink-0 items-stretch gap-0.5 overflow-hidden border-b border-border bg-surface px-1.5">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={active === t.id}
          onClick={() => onChange(t.id)}
          className={`flex items-center gap-[5px] whitespace-nowrap border-b-2 px-2 text-[12px] font-medium ${
            active === t.id ? 'border-accent text-fg' : 'border-transparent text-secondary hover:text-fg'
          }`}
        >
          <span>{t.label}</span>
          {t.badge !== undefined && t.badge !== null && (
            <span className={`font-mono text-[11px] ${t.badgeAccent ? 'text-accent' : 'text-muted'}`}>{t.badge}</span>
          )}
        </button>
      ))}
      <div className="flex-1" />
      {right && <div className="flex items-center gap-1.5">{right}</div>}
    </div>
  );
}

export function IconButton({
  children,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { children: ReactNode }) {
  return (
    <button
      type="button"
      {...props}
      className={`flex size-[26px] shrink-0 items-center justify-center rounded-sm text-secondary hover:bg-elevated hover:text-fg ${className}`}
    >
      {children}
    </button>
  );
}

export function Button({
  children,
  variant = 'secondary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger'; children: ReactNode }) {
  const styles = {
    primary: 'bg-accent text-white hover:bg-accent-hover',
    danger: 'bg-danger-strong text-white hover:bg-[#DC2626]',
    secondary: 'border border-border text-fg hover:bg-elevated',
  }[variant];
  return (
    <button
      type="button"
      {...props}
      className={`flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-3 text-[12px] font-medium disabled:pointer-events-none disabled:opacity-45 ${styles} ${className}`}
    >
      {children}
    </button>
  );
}

export const inputClass =
  'h-8 w-full rounded-md border border-border bg-elevated px-2.5 text-[12px] text-fg outline-none hover:border-border-hover focus:border-accent';
