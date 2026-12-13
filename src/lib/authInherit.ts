import type { AuthConfig, Collection } from '../types/workspace';

export interface InheritedAuth {
  auth: AuthConfig;
  /** Collection/folder that defines it. */
  from: Collection;
}

/** Nearest collection/folder auth (walking up from `collectionId`) that isn't "inherit". */
export function resolveInheritedAuth(collections: Collection[], collectionId: string | null | undefined): InheritedAuth | null {
  const byId = new Map(collections.map((c) => [c.id, c]));
  const seen = new Set<string>();
  let current = collectionId ? byId.get(collectionId) : undefined;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.auth && current.auth.type !== 'inherit') return { auth: current.auth, from: current };
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return null;
}
