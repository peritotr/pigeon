import { useEffect, useState } from 'react';
import { ContextMenu } from './components/common/ContextMenu';
import { Toaster } from './components/common/Toaster';
import { Sidebar } from './components/layout/Sidebar';
import { TopBar } from './components/layout/TopBar';
import { Workbench } from './components/layout/Workbench';
import { ConfirmDialog } from './components/modals/ConfirmDialog';
import { CodeModal } from './components/modals/CodeModal';
import { CollectionAuthModal } from './components/modals/CollectionAuthModal';
import { CommandPalette } from './components/modals/CommandPalette';
import { DiffModal } from './components/modals/DiffModal';
import { EnvironmentModal } from './components/modals/EnvironmentModal';
import { ImportModal } from './components/modals/ImportModal';
import { RunnerModal } from './components/modals/RunnerModal';
import { LoadTestModal } from './components/modals/LoadTestModal';
import { MockServerModal } from './components/modals/MockServerModal';
import { SaveRequestDialog } from './components/modals/SaveRequestDialog';
import { SettingsModal } from './components/modals/SettingsModal';
import { useShortcuts } from './hooks/useShortcuts';
import { useUiStore } from './store/useUiStore';
import { initWorkspace } from './store/workspace';
import { initFolderSync } from './store/folderSync';

export default function App() {
  const [state, setState] = useState<'loading' | 'ready' | { error: string }>('loading');

  useEffect(() => {
    initWorkspace().then(
      () => {
        setState('ready');
        void initFolderSync();
      },
      (e: unknown) => setState({ error: e instanceof Error ? e.message : String(e) }),
    );
  }, []);

  if (state === 'loading') return <div className="h-full bg-canvas" />;
  if (typeof state === 'object') {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="flex max-w-[640px] flex-col gap-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-5 items-center rounded-sm bg-danger-bg px-[7px] font-mono text-[11px] font-semibold text-danger">
              STORAGE_ERROR
            </span>
            <span className="text-[13px] font-semibold">Workspace could not be loaded</span>
          </div>
          <span className="font-code text-secondary">{state.error}</span>
        </div>
      </div>
    );
  }
  return <Workspace />;
}

function Workspace() {
  useShortcuts();
  const sidebarOpen = useUiStore((s) => s.sidebarOpen);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-canvas text-fg">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        {sidebarOpen && <Sidebar />}
        <Workbench />
      </div>
      <ContextMenu />
      <ConfirmDialog />
      <SaveRequestDialog />
      <EnvironmentModal />
      <ImportModal />
      <SettingsModal />
      <CommandPalette />
      <CodeModal />
      <RunnerModal />
      <MockServerModal />
      <LoadTestModal />
      <DiffModal />
      <CollectionAuthModal />
      <Toaster />
    </div>
  );
}
