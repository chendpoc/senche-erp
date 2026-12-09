import { createHash } from 'node:crypto';
import { z } from 'zod';
import { phoneNumberFields, type AuthContext } from './auth.mts';
import { importRows } from './rbac-import.mts';
import { id, ids, label, paging, revision } from './rbac-store.mts';
import { failure, sharedRpc, targetEnvironment } from './shared-rpc.mts';

const operations = new Set(['allowlist.list', 'allowlist.options', 'allowlist.create', 'allowlist.revoke',
  'allowlist.batchImport', 'allowlist.update', 'allowlist.rebindPhone', 'allowlist.unbindWechat']);
export const supportsSharedWebAllowlist = (env: string, action: string) =>
  env === targetEnvironment && operations.has(action);

const list = z.strictObject({ ...paging, search: z.string().max(64).optional(), active: z.boolean().optional() });
const time = z.iso.datetime({ offset: true }).nullable().optional();
const phoneField = z.string().min(1).max(32);
const presets = z.strictObject({ name: label.nullable().optional(), dept_id: id.nullable(),
  preset_role_ids: ids.refine(values => values.length > 0), valid_from: time, expires_at: time,
});
const create = presets.extend({phone:phoneField});
const update = presets.partial().extend({...revision, active:z.boolean().optional(),sync_user:z.boolean().optional()});
const batch = presets.extend({format:z.enum(['csv','xlsx']),content:z.string().min(1).max(1400000)});
export async function sharedWebAllowlist(action: string, args: unknown, ctx: AuthContext,
  workspace: string, apiKey: string | undefined, request: typeof fetch = fetch,
  stage?: {requestKey: string | null; fingerprint: string | null}) {
  if (!operations.has(action) || !Array.isArray(args) || args.length > 1) return failure('INVALID_INPUT');
  if (ctx.client !== 'web' || !ctx.accessToken || !/^[a-f0-9]{64}$/.test(ctx.accessToken)) return failure('UNAUTHORIZED');
  if (!apiKey) return failure('AUTH_SETUP');
  const input = args.length ? args[0] : {};
  const invoke = (operation: string, fields: Record<string,unknown>) => {
    const parameters = {workspace,access_hash:createHash('sha256').update(ctx.accessToken!).digest('hex'),operation,input:fields};
    return stage ? sharedRpc('senche_allowlist_command_v1',{
      ...parameters,request_key:stage.requestKey,fingerprint:stage.fingerprint,
    },apiKey,request) : sharedRpc('senche_web_allowlist_v1',parameters,apiKey,request);
  };
  let fields: Record<string, unknown>;
  if (action === 'allowlist.batchImport') {
    const parsed = batch.safeParse(input);
    if (!parsed.success) return failure('INVALID_ARGUMENT');
    if (!ctx.phoneSecret || ctx.phoneSecret.length < 32) return failure('AUTH_SETUP');
    // Confirm the management grant before decoding a potentially expensive workbook.
    const authorized = await invoke('options',{});
    if (!authorized.ok) return authorized;
    const { format, content, ...preset } = parsed.data;
    const rows = [];
    const errors = [];
    try {
      for (const row of await importRows(format, content)) {
        const person = label.nullable().safeParse(row.name);
        try {
          if (!person.success || typeof row.phone !== 'string') throw new Error();
          const number = phoneNumberFields(row.phone, ctx.phoneSecret);
          rows.push({phone_hash:number.phoneHmac,phone_masked:number.phoneMasked,name:person.data});
        } catch {
          errors.push({row:row.row,message:'手机号或姓名格式无效'});
        }
      }
    } catch { return failure('INVALID_ARGUMENT'); }
    fields = {...preset,rows,errors};
  } else if (action === 'allowlist.create' || action === 'allowlist.rebindPhone') {
    const schema = action === 'allowlist.create' ? create : z.strictObject({...revision,phone:phoneField});
    const parsed = schema.safeParse(input);
    if (!parsed.success) return failure('INVALID_ARGUMENT');
    if (!ctx.phoneSecret || ctx.phoneSecret.length < 32) return failure('AUTH_SETUP');
    const { phone, ...rest } = parsed.data;
    try {
      const { phoneHmac, phoneMasked } = phoneNumberFields(phone, ctx.phoneSecret);
      fields = { ...rest, phone_hash: phoneHmac, phone_masked: phoneMasked };
    } catch { return failure('INVALID_ARGUMENT'); }
  } else if (action === 'allowlist.list') {
    const parsed = list.safeParse(input);
    if (!parsed.success) return failure('INVALID_ARGUMENT');
    fields = { ...parsed.data };
    if (parsed.data.search) {
      if (!ctx.phoneSecret || ctx.phoneSecret.length < 32) return failure('AUTH_SETUP');
      try {
        fields.phone_hash = phoneNumberFields(parsed.data.search, ctx.phoneSecret).phoneHmac;
        delete fields.search;
      } catch { /* Search by name or a partial masked phone. */ }
    }
  } else {
    const schema = action === 'allowlist.options' ? z.strictObject({}) :
      action === 'allowlist.update' ? update : z.strictObject(revision);
    const parsed = schema.safeParse(input);
    if (!parsed.success) return failure('INVALID_ARGUMENT');
    fields = parsed.data;
  }
  const reply = await invoke(action.slice('allowlist.'.length),fields);
  if (!reply.ok) return reply;
  return { ok: true as const, data: reply.body };
}
