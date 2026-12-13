import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useDismiss } from '../../hooks/useDismiss';
import { useUiStore } from '../../store/useUiStore';
import { MENU_ITEM, MENU_PANEL } from './menuStyles';

/** Single global context menu, opened via useUiStore.openContextMenu(). */
export function ContextMenu() {
  const menu = useUiStore((s) => s.contextMenu);
  const closeMenu = useUiStore((s) => s.closeContextMenu);
  const close = useCallback(() => closeMenu(), [closeMenu]);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    if (!menu || !ref.current) return setPos(null);
    const { width, height } = ref.current.getBoundingClientRect();
    setPos({
      x: Math.min(menu.x, window.innerWidth - width - 4),
      y: Math.min(menu.y, window.innerHeight - height - 4),
    });
  }, [menu]);

  useDismiss(ref, menu !== null, close);

  if (!menu) return null;
  return (
    <div
      ref={ref}
      role="menu"
      style={{ left: pos?.x ?? menu.x, top: pos?.y ?? menu.y, visibility: pos ? 'visible' : 'hidden' }}
      className={`fixed z-50 min-w-44 ${MENU_PANEL}`}
    >
      {menu.items.map((item, i) =>
        item.separator ? (
          <div key={i} className="my-1 h-px bg-border" />
        ) : (
          <button
            key={i}
            type="button"
            role="menuitem"
            onClick={() => {
              close();
              item.onSelect?.();
            }}
            className={`${MENU_ITEM} justify-between gap-6 ${item.danger ? 'text-danger' : 'text-fg'}`}
          >
            {item.label}
            {item.shortcut && <span className="kbd">{item.shortcut}</span>}
          </button>
        ),
      )}
    </div>
  );
}
