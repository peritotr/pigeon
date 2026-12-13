import { useState } from 'react';
import { resolveInheritedAuth } from '../../lib/authInherit';
import { defaultAuth, noAuth, sanitizeAuth } from '../../lib/requestModel';
import { useCollectionStore } from '../../store/useCollectionStore';
import { useUiStore } from '../../store/useUiStore';
import type { AuthConfig } from '../../types/workspace';
import { AuthFields } from '../request/AuthFields';
import { Button } from '../common/ui';
import { Modal } from './Modal';

export function CollectionAuthModal() {
  const open = useUiStore((s) => s.modal === 'collectionAuth');
  const id = useUiStore((s) => s.runnerTargetId);
  if (!open || !id) return null;
  return <Editor key={id} collectionId={id} />;
}

/** Edits the auth a collection/folder passes down to requests set to "Inherit from parent". */
function Editor({ collectionId }: { collectionId: string }) {
  const close = useUiStore((s) => s.closeModal);
  const collections = useCollectionStore((s) => s.collections);
  const c = collections.find((x) => x.id === collectionId);
  const isFolder = !!c?.parentId;
  const [auth, setAuth] = useState<AuthConfig>(() => (c?.auth ? sanitizeAuth(c.auth) : isFolder ? defaultAuth() : noAuth()));
  if (!c) return null;

  const save = async () => {
    try {
      await useCollectionStore.getState().setCollectionAuth(c.id, auth.type === 'inherit' ? undefined : auth);
      close();
    } catch (e) {
      useUiStore.getState().toast(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Modal
      title={
        <>
          Auth
          <span className="truncate font-normal text-secondary">{c.name}</span>
        </>
      }
      onClose={close}
      width={560}
      padded={false}
      footerLeft={<span className="text-[11px] text-muted">Requests set to "Inherit from parent" use this</span>}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <div className="min-w-0 flex-1">
        <AuthFields
          idPrefix="collection-auth"
          auth={auth}
          onChange={(patch) => setAuth((a) => ({ ...a, ...patch }))}
          inheritable={isFolder}
          inherited={isFolder ? resolveInheritedAuth(collections, c.parentId) : null}
        />
      </div>
    </Modal>
  );
}
