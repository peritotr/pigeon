import { Group, Panel, Separator, useGroupRef } from 'react-resizable-panels';
import { useActiveTab } from '../../store/useTabStore';
import { useUiStore } from '../../store/useUiStore';
import { RequestPanel } from '../request/RequestPanel';
import { UrlRow } from '../request/UrlRow';
import { ResponsePanel } from '../response/ResponsePanel';

/** URL row + request/response split (20–80%, double-click the handle to reset to 50%). */
export function Workbench() {
  const tab = useActiveTab();
  const direction = useUiStore((s) => s.splitDirection);
  const groupRef = useGroupRef();
  const row = direction === 'row';

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      <UrlRow />
      <Group key={direction} groupRef={groupRef} orientation={row ? 'horizontal' : 'vertical'} className="min-h-0 flex-1">
        {/* Keyed by tab so editors (undo history, local view state) never leak between tabs. */}
        <Panel id="request" defaultSize="50" minSize="20" maxSize="80" className="min-h-0 min-w-0">
          <RequestPanel key={tab.id} />
        </Panel>
        <Separator
          title="Drag to resize · double-click to reset"
          onDoubleClick={() => groupRef.current?.setLayout({ request: 50, response: 50 })}
          className={`relative shrink-0 bg-border outline-none after:absolute after:z-10 hover:after:bg-accent/45 focus-visible:after:bg-accent/45 ${
            row ? 'w-px after:inset-y-0 after:-inset-x-[3px]' : 'h-px after:inset-x-0 after:-inset-y-[3px]'
          }`}
        />
        <Panel id="response" defaultSize="50" minSize="20" maxSize="80" className="min-h-0 min-w-0">
          <ResponsePanel key={tab.id} />
        </Panel>
      </Group>
    </main>
  );
}
