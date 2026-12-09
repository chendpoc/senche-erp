interface ActorSnapshot { permissions?: unknown }
interface WarehouseAccess<S> {
  usesRbac?(): boolean;
  hasPerm(code: string, snapshot: S): boolean;
}

export function withAuthGuard<S extends ActorSnapshot>(api: WarehouseAccess<S>, snapshot: S) {
  return (code: string, legacyAllowed: boolean | (() => boolean)): boolean =>
    Array.isArray(snapshot.permissions) || api.usesRbac?.()
      ? api.hasPerm(code, snapshot) : typeof legacyAllowed === 'function' ? legacyAllowed() : legacyAllowed;
}

interface BusyPage {
  data: { busy: boolean };
  setData(patch: Record<string, unknown>): void;
}

export async function withSubmitLock(
  page: BusyPage, submit: () => Promise<void>,
  opening: Record<string, unknown> = {}, current: () => boolean = () => true,
): Promise<void> {
  if (page.data.busy) return;
  page.setData({ ...opening, busy: true });
  try { await submit(); }
  finally { if (current()) page.setData({ busy: false }); }
}

const activeReads = new WeakMap<object, object>();

export function beginPageRead(page: object): () => boolean {
  const token = {};
  activeReads.set(page, token);
  return () => activeReads.get(page) === token;
}

export function cancelPageRead(page: object): void {
  activeReads.delete(page);
}
