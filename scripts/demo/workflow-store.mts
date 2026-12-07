import type { Document, WorkflowStore } from '../../cloudfunctions/sencheWarehouse/workflow/service.ts';

export function memoryStore(): WorkflowStore {
  const rows = new Map<string, Document>();
  return {
    async read(key) { return structuredClone(rows.get(key) ?? null); },
    async insert(key, value) {
      if (rows.has(key)) return false;
      rows.set(key, structuredClone(value));
      return true;
    },
    async update(key, revision, value) {
      if (rows.get(key)?.revision !== revision) return false;
      rows.set(key, structuredClone(value));
      return true;
    },
  };
}
