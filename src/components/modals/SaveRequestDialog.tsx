import { useMemo, useState } from 'react';
import { DEFAULT_REQUEST_NAME, nameFromUrl } from '../../lib/requestModel';
import { buildTree, collectionOptions } from '../../lib/tree';
import { useCollectionStore } from '../../store/useCollectionStore';
import { useTabStore } from '../../store/useTabStore';
import { useUiStore } from '../../store/useUiStore';
import { saveTabAs } from '../../store/workspace';
import { Button, inputClass, Kbd } from '../common/ui';
import { METHOD_TEXT } from '../common/methodColors';
import { Modal } from './Modal';

const NEW = '__new__';

export function SaveRequestDialog() {
  const tabId = useUiStore((s) => s.saveDialogTabId);
  if (!tabId) return null;
  return <SaveRequestForm key={tabId} tabId={tabId} />;
}

function SaveRequestForm({ tabId }: { tabId: string }) {
  const close = useUiStore((s) => s.closeSaveDialog);
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === tabId));
  const collections = useCollectionStore((s) => s.collections);
  const requests = useCollectionStore((s) => s.requests);
  const options = useMemo(() => collectionOptions(buildTree(collections, requests)), [collections, requests]);

  const [name, setName] = useState(() =>
    tab && tab.name !== DEFAULT_REQUEST_NAME ? tab.name : nameFromUrl(tab?.request.url ?? ''),
  );
  const [target, setTarget] = useState(options[0]?.id ?? NEW);
  const [newCollection, setNewCollection] = useState('My Collection');
  const [busy, setBusy] = useState(false);

  if (!tab) return null;

  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    let collectionId = target;
    if (target === NEW) {
      const c = await useCollectionStore
        .getState()
        .createCollection(null, newCollection.trim() || 'My Collection')
        .catch((e: unknown) => {
          useUiStore.getState().toast(e instanceof Error ? e.message : String(e));
          return null;
        });
      if (!c) return setBusy(false);
      collectionId = c.id;
    }
    const ok = await saveTabAs(tabId, collectionId, name.trim());
    setBusy(false);
    if (ok) close();
  };

  return (
    <Modal
      title={
        <span className="flex items-center gap-2">
          Save Request
          <span className={`font-mono text-[11px] font-semibold ${METHOD_TEXT[tab.request.method]}`}>{tab.request.method}</span>
        </span>
      }
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!name.trim() || busy}>
            Save <Kbd onAccent>↵</Kbd>
          </Button>
        </>
      }
    >
      <form
        className="grid grid-cols-[84px_minmax(0,1fr)] items-center gap-x-3 gap-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label htmlFor="save-name" className="text-secondary">
          Name
        </label>
        <input id="save-name" autoFocus value={name} spellCheck={false} onChange={(e) => setName(e.target.value)} className={inputClass} />
        <label htmlFor="save-target" className="text-secondary">
          Location
        </label>
        <select id="save-target" value={target} onChange={(e) => setTarget(e.target.value)} className={inputClass}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
          <option value={NEW}>+ New collection…</option>
        </select>
        {target === NEW && (
          <>
            <label htmlFor="save-new" className="text-secondary">
              Collection
            </label>
            <input
              id="save-new"
              value={newCollection}
              spellCheck={false}
              onChange={(e) => setNewCollection(e.target.value)}
              className={inputClass}
            />
          </>
        )}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
