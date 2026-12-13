import { useCollectionStore } from '../../store/useCollectionStore';
import { useActiveTab, useTabStore } from '../../store/useTabStore';
import { inheritedAuthFor } from '../../store/workspace';
import { AuthFields } from './AuthFields';

export function AuthPanel() {
  const tab = useActiveTab();
  const setAuth = useTabStore((s) => s.setAuth);
  // Re-render when collection auth changes.
  useCollectionStore((s) => s.collections);
  return (
    <AuthFields
      auth={tab.request.auth}
      onChange={(patch) => setAuth(tab.id, patch)}
      inheritable
      inherited={inheritedAuthFor(tab.savedRequestId)}
    />
  );
}
