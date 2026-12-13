import { X } from 'lucide-react';
import { useUiStore } from '../../store/useUiStore';

export function Toaster() {
  const toasts = useUiStore((s) => s.toasts);
  const dismiss = useUiStore((s) => s.dismissToast);
  return (
    <div className="pointer-events-none fixed bottom-3 right-3 z-50 flex w-96 flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="alert"
          className="pointer-events-auto flex items-start gap-2.5 rounded-lg border border-border bg-surface px-3 py-2.5 shadow-menu"
        >
          <span
            className={`mt-px h-5 shrink-0 rounded-sm px-[7px] font-mono text-[11px] font-semibold leading-5 ${
              t.kind === 'error' ? 'bg-danger-bg text-danger' : 'bg-accent/15 text-variable'
            }`}
          >
            {t.kind === 'error' ? 'ERROR' : 'INFO'}
          </span>
          <span className="min-w-0 flex-1 break-words leading-5 text-fg">{t.message}</span>
          <button type="button" aria-label="Dismiss" onClick={() => dismiss(t.id)} className="mt-0.5 text-muted hover:text-fg">
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
