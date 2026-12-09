import { randomBytes } from 'node:crypto';
import { memberKey } from './warehouse-target.ts';
import { errorResult } from './error-result.ts';
import type { DocumentWrite } from './document-write.ts';

type WebAccess = { webAccess?: Record<string, { kind: string; identity: string; expires: number }> };
type AllowlistChange = { changed: boolean; entry: unknown };
type Allowlist<D, M> = {
  listPhoneAllowlist(data: D): unknown;
  grantPhoneAccess(data: D, phone: unknown, secret: string, member: M, name: unknown, role: unknown): AllowlistChange;
  revokePhoneAccess(data: D, phone: unknown, member: M): AllowlistChange;
};

export async function updateWebSession(action: string, data: WebAccess, identity: string, { commit, revision, warehousePayloadLimit }: DocumentWrite) {
  const kind = action === 'issueWebLogin' ? 'code' : 'session';
  const token = randomBytes(kind === 'code' ? 16 : 32).toString('hex');
  const expires = Date.now() + (kind === 'code' ? 300000 : 3600000);
  data.webAccess ||= {};
  for (const [key, value] of Object.entries(data.webAccess)) {
    if (value.identity === identity || value.expires <= Date.now()) delete data.webAccess[key];
  }
  if (action !== 'webLogout') data.webAccess[memberKey(token)] = { kind, identity, expires };
  const payload = JSON.stringify(data);
  if (Buffer.byteLength(payload) > warehousePayloadLimit) return { ok: false, code: 'CAPACITY', message: '仓库容量不足' };
  if (!await commit(revision, payload)) return null;
  return { ok: true, data: action === 'webLogout' ? {} : { token, expires } };
}

export async function updateAllowlist<D, M>(action: string, args: unknown[], service: Allowlist<D,M>, data: D, member: M, phoneSecret: string,
  { commit, revision, warehousePayloadLimit }: DocumentWrite) {
  if (action === 'listPhoneAllowlist') return { ok: true, data: service.listPhoneAllowlist(data) };
  let change;
  try {
    if (action === 'grantPhoneAccess' && (args.length >= 1 && args.length <= 3)) {
      change = service.grantPhoneAccess(data, args[0], phoneSecret, member, args[1], args[2]);
    } else if (action === 'revokePhoneAccess' && args.length === 1) {
      change = service.revokePhoneAccess(data, args[0], member);
    } else return { ok: false, code: 'ACTION', message: '请核对白名单操作参数' };
  } catch (error) { return errorResult(error); }
  if (change.changed) {
    const payload = JSON.stringify(data);
    if (action === 'grantPhoneAccess' && Buffer.byteLength(payload) > warehousePayloadLimit) {
      return { ok: false, code: 'CAPACITY', message: '仓库容量不足，请联系管理员' };
    }
    if (!await commit(revision, payload)) return null;
  }
  return { ok: true, data: change.entry };
}
