import { createHash, randomBytes, randomInt } from 'node:crypto';
import { z } from 'zod';
import { profile } from './shared-auth.js';
import { AuthError, hashPassword } from '@senche/database/auth';
import { databaseFailure, sharedRpc } from '@senche/database/shared-rpc';
import type { Runtime } from './runtime.js';

const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const config = z
  .object({
    roles: z
      .array(z.enum(['external_buyer', 'internal_buyer', 'warehouse_manager', 'super_admin']))
      .length(1),
    remark: z.string().trim().max(200).default(''),
    maxUses: z.number().int().min(1).max(10).default(1),
    sampleExport: z.boolean().default(false),
    minutes: z.number().int().min(1).max(1440).default(10),
  })
  .strict();

async function memberRpc(
  rt: Runtime,
  name: 'senche_member_admin_v1' | 'senche_member_join_v1',
  params: Record<string, unknown>,
) {
  if (rt.shared) {
    const reply = await sharedRpc(
      name,
      { workspace: rt.workspace, ...params },
      rt.shared.apiKey,
      rt.shared.request,
    );
    if (!reply.ok) throw new AuthError(reply.code, reply.message, reply.status);
    return reply.body;
  }
  const admin = name === 'senche_member_admin_v1';
  try {
    const result = await rt.pool.query<{ body: unknown }>(
      admin
        ? 'SELECT public.senche_member_admin_v1($1,$2,$3,$4) AS body'
        : 'SELECT public.senche_member_join_v1($1,$2) AS body',
      admin
        ? [rt.workspace, params.access_hash, params.operation, params.input]
        : [rt.workspace, params.input],
    );
    return result.rows[0].body;
  } catch (error) {
    const e = error as { code: string; message: string };
    const f = databaseFailure(e.code ?? '', e.message);
    throw new AuthError(f.code, f.message, f.status);
  }
}

export async function manageInvite(
  rt: Runtime,
  token: string,
  operation: 'list' | 'create' | 'revoke',
  input: unknown,
) {
  let code: string | undefined;
  if (operation === 'create') {
    const parsed = config.safeParse(input);
    if (!parsed.success)
      throw new AuthError(
        'INVALID_INPUT',
        '请选择一个角色，人数 1–10，有效期 1–1440 分钟，备注最多 200 字',
        400,
      );
    code = Array.from({ length: 12 }, () => alphabet[randomInt(alphabet.length)]).join('');
    input = { ...parsed.data, digest: digest(code) };
  }
  const body = await memberRpc(rt, 'senche_member_admin_v1', {
    access_hash: digest(token),
    operation,
    input,
  });
  if (!body || typeof body !== 'object')
    throw new AuthError('UNAVAILABLE', '邀请服务暂不可用', 503);
  return { ok: true, data: code ? { ...body, code } : body };
}

export async function joinWithInvite(rt: Runtime, input: unknown, source: string) {
  const parsed = z
    .object({
      code: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[2-9A-HJ-NP-Z]{12}$/),
      account: z
        .string()
        .trim()
        .regex(/^[a-zA-Z][a-zA-Z0-9_.-]{2,63}$/),
      password: z.string().min(10).max(128),
    })
    .strict()
    .safeParse(input);
  if (!parsed.success)
    throw new AuthError(
      'INVALID_INPUT',
      '请输入 12 位邀请码、字母开头的 3–64 位账号和 10–128 位密码',
      400,
    );
  const access = randomBytes(32).toString('hex'),
    refresh = randomBytes(32).toString('hex');
  const data = await memberRpc(rt, 'senche_member_join_v1', {
    input: {
      client: 'web',
      source: digest(source),
      digest: digest(parsed.data.code),
      username: parsed.data.account,
      hash: await hashPassword(parsed.data.password),
      access: digest(access),
      refresh: digest(refresh),
    },
  });
  const denial = z.object({ denied: z.string() }).safeParse(data);
  if (denial.success) {
    const err = databaseFailure('P0001', denial.data.denied);
    throw new AuthError(err.code, err.message, err.status);
  }
  const p = profile(data, 'web');
  return {
    access_token: access,
    refresh_token: refresh,
    expires_in: p.expiresIn,
    refresh_expires_in: p.refreshExpiresIn,
    user: p.user,
    permissions: p.permissions,
    menus: p.menus,
    roleIds: p.roleIds,
  };
}
