import { describe, expect, it } from 'vitest';
import { resolveInheritedAuth } from './authInherit';
import { defaultAuth } from './requestModel';
import type { Collection } from '../types/workspace';

const bearer = { ...defaultAuth(), type: 'bearer' as const, token: 't' };
const basic = { ...defaultAuth(), type: 'basic' as const, username: 'u' };
const c = (id: string, parentId: string | null, auth?: Collection['auth']): Collection => ({ id, parentId, name: id, sortOrder: 0, createdAt: 0, updatedAt: 0, ...(auth ? { auth } : {}) });

describe('resolveInheritedAuth', () => {
  const cols = [c('root', null, bearer), c('mid', 'root', defaultAuth()), c('leaf', 'mid'), c('own', 'root', basic), c('loopA', 'loopB'), c('loopB', 'loopA')];
  it('walks up to the nearest non-inherit auth', () => {
    expect(resolveInheritedAuth(cols, 'leaf')).toEqual({ auth: bearer, from: cols[0] });
    expect(resolveInheritedAuth(cols, 'own')?.auth).toBe(basic);
  });
  it('returns null without a defining parent or on cycles', () => {
    expect(resolveInheritedAuth(cols, null)).toBeNull();
    expect(resolveInheritedAuth([c('x', null)], 'x')).toBeNull();
    expect(resolveInheritedAuth(cols, 'loopA')).toBeNull();
  });
  it('treats an explicit "none" on a parent as the answer', () => {
    const none = { ...defaultAuth(), type: 'none' as const };
    expect(resolveInheritedAuth([c('r', null, bearer), c('f', 'r', none)], 'f')?.auth.type).toBe('none');
  });
});
