import { useEffect } from 'react';
import { isTauri } from '../lib/platform';
import { useTabStore } from '../store/useTabStore';
import { useUiStore } from '../store/useUiStore';
import { closeTabWithConfirm, saveTab, sendOrCancelActive } from '../store/workspace';

/**
 * Global shortcuts. Browsers reserve Cmd/Ctrl+T and Cmd/Ctrl+W, so the web build also accepts
 * Alt+T / Alt+W (matched by physical key so macOS Option characters don't interfere).
 */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ui = useUiStore.getState();
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.code === 'KeyK') {
        e.preventDefault();
        if (ui.modal === 'palette') ui.closeModal();
        else if (!ui.confirmRequest && !ui.saveDialogTabId) ui.openModal('palette');
        return;
      }
      if (ui.confirmRequest || ui.saveDialogTabId || ui.modal) return; // modals handle their own keys
      const mod = e.metaKey || e.ctrlKey;
      const webAlt = !isTauri() && e.altKey && !mod && !e.shiftKey;
      const tabs = useTabStore.getState();

      if (mod && e.key === 'Enter') {
        e.preventDefault();
        sendOrCancelActive();
      } else if (mod && !e.altKey && e.code === 'KeyS') {
        e.preventDefault();
        void saveTab(tabs.activeTabId);
      } else if ((mod && !e.altKey && e.code === 'KeyT') || (webAlt && e.code === 'KeyT')) {
        e.preventDefault();
        tabs.newTab();
      } else if ((mod && !e.altKey && e.code === 'KeyW') || (webAlt && e.code === 'KeyW')) {
        e.preventDefault();
        void closeTabWithConfirm(tabs.activeTabId);
      } else if (mod && !e.altKey && e.code === 'KeyB') {
        e.preventDefault();
        ui.toggleSidebar();
      } else if (e.ctrlKey && e.key === 'Tab') {
        e.preventDefault();
        tabs.activateNext(e.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
