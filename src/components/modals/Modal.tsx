import { useEffect, type ReactNode } from 'react';

interface Props {
  title: ReactNode;
  onClose(): void;
  children: ReactNode;
  footer: ReactNode;
  /** Left side of the footer (hints, checkboxes). */
  footerLeft?: ReactNode;
  width?: number;
  height?: number;
  /** Body padding; panels with their own layout pass false. */
  padded?: boolean;
  /** Extra key handling while open (e.g. ⌘S). Return true when handled. */
  onKey?(e: KeyboardEvent): boolean;
}

/** Design: overlay rgba(5,7,10,.6); surface panel, 8px radius, 44px header, 48px footer. Esc / outside click closes. */
export function Modal({ title, onClose, children, footer, footerLeft, width = 440, height, padded = true, onKey }: Props) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      } else if (onKey?.(e)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [onClose, onKey]);

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-overlay pt-[14vh]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        onMouseDown={(e) => e.stopPropagation()}
        style={{ width, height }}
        className="flex max-h-[80vh] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-menu"
      >
        <h2 className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4 text-[13px] font-semibold">{title}</h2>
        <div className={`min-h-0 flex-1 ${padded ? 'p-4' : 'flex'}`}>{children}</div>
        <div className="flex h-12 shrink-0 items-center gap-2 border-t border-border px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2">{footerLeft}</div>
          {footer}
        </div>
      </div>
    </div>
  );
}
