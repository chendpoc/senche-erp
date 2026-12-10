import { errorCode } from '@senche/constants';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { hashPassword } from '@senche/warehouse/postgres/auth';
import {
  departmentFields,
  menuFields,
  roleFields,
  userFields,
  type Resource,
} from '@senche/warehouse/postgres/rbac-admin';
import { id, paging, revision } from '@senche/warehouse/postgres/rbac-store';
import { failure, sharedRpc } from '@senche/warehouse/postgres/shared-rpc';
import { writeFingerprint } from './store.js';

const fields = {
  departments: departmentFields,
  roles: roleFields,
  menus: menuFields,
  users: userFields,
};

export async function sharedRbac(
  resource: Resource,
  operation: string,
  input: unknown,
  access: string,
  workspace: string,
  pepper: string,
  apiKey: string,
  key?: string,
  request: typeof fetch = fetch,
) {
  if (!Object.hasOwn(fields, resource) || !/^[0-9a-f]{64}$/.test(access))
    return failure('UNAUTHORIZED');
  const read = operation === 'list' || operation === 'options';
  if (!read && (!key || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)))
    return failure('INVALID_IDEMPOTENCY_KEY');
  const shape = fields[resource];
  const schema =
    operation === 'list'
      ? z.strictObject(paging)
      : operation === 'options' && resource === 'roles'
        ? z.strictObject({ roleId: id.optional() })
        : operation === 'create'
          ? z.strictObject({ ...shape, id: id.optional() })
          : operation === 'update'
            ? z.strictObject(shape).partial().extend(revision)
            : operation === 'delete'
              ? z.strictObject(revision)
              : operation === 'resetPassword' && resource === 'users'
                ? z.strictObject({ ...revision, password: z.string().min(10).max(128) })
                : undefined;
  const parsed = schema?.safeParse(input);
  if (!parsed?.success) return failure(errorCode.invalidArgument);
  const payload: Record<string, unknown> = { ...parsed.data };
  if (typeof payload.password === 'string') {
    if (operation === 'update') return failure(errorCode.invalidArgument);
    payload.password_hash = await hashPassword(payload.password);
    delete payload.password;
  }
  const reply = await sharedRpc(
    'senche_stage_rbac_v1',
    {
      workspace,
      resource,
      operation,
      input: payload,
      access_hash: createHash('sha256').update(access).digest('hex'),
      request_key: read ? null : key,
      fingerprint: read ? null : writeFingerprint(input, pepper),
    },
    apiKey,
    request,
  );
  return reply.ok ? { ok: true as const, data: reply.body } : reply;
}
