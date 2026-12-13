import { create } from 'zustand';
import { useMemo } from 'react';
import { storage } from '../lib/platform';
import { newId } from '../lib/ids';
import { buildScope, type VariableScope } from '../lib/variableResolver';
import { GLOBAL_ENV_ID, type Environment } from '../types/workspace';

const ACTIVE_KEY = 'activeEnvironmentId';
const SEEDED_KEY = 'environmentsSeeded';

export const ENV_COLORS = ['#3B82F6', '#F59E0B', '#22C55E', '#A855F7', '#EF4444', '#14B8A6', '#EC4899'];

export function makeEnvironment(name: string, color: string, sortOrder: number, id: string = newId()): Environment {
  const now = Date.now();
  return { id, name, color, sortOrder, variables: [], createdAt: now, updatedAt: now };
}

interface EnvState {
  environments: Environment[];
  activeId: string | null;
  load(): Promise<void>;
  setActive(id: string | null): Promise<void>;
  /** Persists an edited list (from the Manage Environments draft): saves changed, deletes removed. */
  saveAll(next: Environment[]): Promise<void>;
  /** Inserts or updates variables in one environment (existing secret flags are kept). */
  upsertVariables(envId: string, values: Array<{ key: string; value: string }>): Promise<void>;
  /** Removes variables by name (scripts' pm.environment.unset). */
  unsetVariables(envId: string, keys: string[]): Promise<void>;
}

export const useEnvStore = create<EnvState>((set, get) => ({
  environments: [],
  activeId: null,

  async load() {
    let environments = await storage.listEnvironments();
    const seeded = (await storage.getValue(SEEDED_KEY)) === '1';
    const toCreate: Environment[] = [];
    if (!environments.some((e) => e.id === GLOBAL_ENV_ID)) toCreate.push(makeEnvironment('Global', '#8B949E', 0, GLOBAL_ENV_ID));
    if (!seeded && environments.length === 0) {
      // First run: the plan's default selector entries, with no variables.
      toCreate.push(
        makeEnvironment('Development', ENV_COLORS[0], 1),
        makeEnvironment('Staging', ENV_COLORS[1], 2),
        makeEnvironment('Production', ENV_COLORS[2], 3),
      );
    }
    for (const e of toCreate) await storage.saveEnvironment(e);
    if (!seeded) await storage.setValue(SEEDED_KEY, '1');
    if (toCreate.length) environments = await storage.listEnvironments();

    const storedActive = await storage.getValue(ACTIVE_KEY);
    const activeId = environments.some((e) => e.id === storedActive && e.id !== GLOBAL_ENV_ID) ? storedActive : null;
    set({ environments, activeId });
  },

  async setActive(id) {
    set({ activeId: id });
    await storage.setValue(ACTIVE_KEY, id ?? '');
  },

  async upsertVariables(envId, values) {
    const env = get().environments.find((e) => e.id === envId);
    if (!env || !values.length) return;
    const variables = [...env.variables];
    for (const { key, value } of values) {
      const i = variables.findIndex((v) => v.key.trim() === key);
      if (i >= 0) variables[i] = { ...variables[i], value, enabled: true };
      else variables.push({ id: newId(), key, value, enabled: true, isSecret: false });
    }
    const next = { ...env, variables, updatedAt: Date.now() };
    await storage.saveEnvironment(next);
    set((s) => ({ environments: s.environments.map((e) => (e.id === envId ? next : e)) }));
  },

  async unsetVariables(envId, keys) {
    const env = get().environments.find((e) => e.id === envId);
    if (!env || !keys.length) return;
    const variables = env.variables.filter((v) => !keys.includes(v.key.trim()));
    if (variables.length === env.variables.length) return;
    const next = { ...env, variables, updatedAt: Date.now() };
    await storage.saveEnvironment(next);
    set((s) => ({ environments: s.environments.map((e) => (e.id === envId ? next : e)) }));
  },

  async saveAll(next) {
    const prev = new Map(get().environments.map((e) => [e.id, e]));
    const now = Date.now();
    const out: Environment[] = [];
    for (const e of next) {
      const before = prev.get(e.id);
      const changed = !before || JSON.stringify(before) !== JSON.stringify(e);
      const saved = changed ? { ...e, updatedAt: now } : e;
      if (changed) await storage.saveEnvironment(saved);
      out.push(saved);
    }
    for (const id of prev.keys()) {
      if (id !== GLOBAL_ENV_ID && !next.some((e) => e.id === id)) await storage.deleteEnvironment(id);
    }
    const { activeId } = get();
    const stillActive = activeId && out.some((e) => e.id === activeId) ? activeId : null;
    set({ environments: out, activeId: stillActive });
    if (stillActive !== activeId) await storage.setValue(ACTIVE_KEY, '');
  },
}));

/** Variables visible to requests right now (active environment → Global). */
export function useVariableScope(): VariableScope {
  const environments = useEnvStore((s) => s.environments);
  const activeId = useEnvStore((s) => s.activeId);
  return useMemo(() => buildScope(environments, activeId), [environments, activeId]);
}

export function currentScope(): VariableScope {
  const { environments, activeId } = useEnvStore.getState();
  return buildScope(environments, activeId);
}
