import { pageWindow, paginate } from './db/query.ts';
import { z } from 'zod';
import type { TransactionContext } from './database.ts';

const identifier = z.string().min(1).max(512);
const name = z.string().min(1);
const optionalText = z.string().nullable().default(null);
const optionalId = identifier.nullable().default(null);
const hmac = z.string().regex(/^[a-f0-9]{64}$/);
const masked = z.string().regex(/^[0-9]{3}[*]{4}[0-9]{4}$/);
const date = z.date().nullable().default(null);
const positive = z.number().int().min(1).max(2147483647);
const metadata = z.record(z.string(), z.json()).default({});
const draft = { name, draft: metadata };
const scope = z.enum(['ALL', 'DEPT_AND_CHILD', 'DEPT', 'SELF', 'CUSTOM']);

type Shape = Record<string, z.ZodType>;
type Attributes<S extends Shape> = { [K in keyof S]: z.output<S[K]> };
type CreateInput<S extends Shape> = z.input<z.ZodObject<S>> & { id: string };
type Patch<S extends Shape> = Partial<Attributes<S>>;
type Field<S extends Shape> = Extract<keyof S, string> | 'id' | 'version' | 'created_at' | 'updated_at';
type Entity<S extends Shape> = Attributes<S> & {
  id: string;
  version: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
};

export interface PageQuery<S extends Shape> {
  page?: number;
  pageSize?: number;
  filters?: Patch<S> & { id?: string };
  sort?: { field: Field<S>; direction: 'asc' | 'desc' };
}

export interface Page<T> {
  rows: T[];
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export class RepositoryError extends Error {
  readonly code: 'CONFLICT_VERSION_MISMATCH' | 'CONFLICT_UNIQUE' | 'REFERENCE_CONSTRAINT' | 'INVALID_REPOSITORY_INPUT';
  constructor(code: RepositoryError['code']) {
    super(code);
    this.code = code;
  }
}

function invalid(): never {
  throw new RepositoryError('INVALID_REPOSITORY_INPUT');
}

function checked<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) invalid();
  return result.data;
}

function constraintError(error: unknown): never {
  if (error && typeof error === 'object' && 'code' in error) {
    // pg's detail field on unique violations can contain identity and token digests.
    if (error.code === '23505') throw new RepositoryError('CONFLICT_UNIQUE');
    if (error.code === '23503') throw new RepositoryError('REFERENCE_CONSTRAINT');
    if (error.code === '23514' || error.code === '23502') invalid();
  }
  throw error;
}

const paging = z.strictObject({
  page: z.number().int().min(1).max(2147483647).default(1),
  pageSize: z.number().int().min(1).max(200).default(50),
  filters: z.record(z.string(), z.unknown()).optional(),
  sort: z.strictObject({ field: z.string(), direction: z.enum(['asc', 'desc']) }).optional(),
});

function table<S extends Shape>(tx: TransactionContext, name: string, fields: S, jsonColumns: readonly (keyof S)[] = []) {
  const input = z.strictObject({ ...fields, id: identifier });
  const columns = ['id', ...Object.keys(fields), 'version', 'created_at', 'updated_at', 'deleted_at'].join(', ');
  // Identifiers in SQL come exclusively from this module's static table and field definitions.
  const encode = (key: string, value: unknown) => jsonColumns.includes(key) ? JSON.stringify(value) : value;
  const parseField = (key: string, value: unknown) => {
    if (!Object.hasOwn(fields, key) || value === undefined) invalid();
    return encode(key, checked(fields[key], value));
  };
  async function get(id: string): Promise<Entity<S> | null> {
    const result = await tx.query<Entity<S>>(
      'SELECT ' + columns + ' FROM ' + name + ' WHERE id=$1 AND deleted_at IS NULL', [checked(identifier, id)]);
    return result.rows[0] ?? null;
  }

  async function list(query: PageQuery<S> = {}): Promise<Page<Entity<S>>> {
    const { page, pageSize, filters, sort } = checked(paging, query);
    const values: unknown[] = [];
    const where = ['deleted_at IS NULL'];
    for (const [key, value] of Object.entries(filters ?? {})) {
      values.push(key === 'id' ? checked(identifier, value) : parseField(key, value));
      where.push(key + ' IS NOT DISTINCT FROM $' + values.length);
    }
    const field = sort?.field ?? 'created_at';
    if (!Object.hasOwn(fields, field) && !['id', 'version', 'created_at', 'updated_at'].includes(field)) invalid();
    const direction = sort?.direction === 'asc' ? 'ASC' : 'DESC';
    const order = field + ' ' + direction + (field === 'id' ? '' : ', id ASC');
    values.push(...pageWindow(page, pageSize));
    const result = await tx.query<Entity<S>>('SELECT ' + columns + ' FROM ' + name + ' WHERE ' +
      where.join(' AND ') + ' ORDER BY ' + order + ' LIMIT $' + (values.length - 1) + ' OFFSET $' + values.length, values);
    const resultPage = paginate(result.rows, pageSize);
    return { rows: resultPage.rows, page, pageSize, hasMore: resultPage.hasMore };
  }

  async function create(data: CreateInput<S>): Promise<Entity<S>> {
    const entries = Object.entries(checked(input, data));
    const keys = entries.map(([key]) => key);
    const values = entries.map(([key, value]) => encode(key, value));
    const placeholders = values.map((_, i) => '$' + (i + 1));
    const result = await tx.query<Entity<S>>('INSERT INTO ' + name + ' (' + keys.join(', ') + ') VALUES (' +
      placeholders.join(', ') + ') RETURNING ' + columns, values).catch(constraintError);
    return result.rows[0];
  }

  async function change(id: string, expectedVersion: number, assignments: string[], values: unknown[]) {
    values.push(checked(identifier, id), checked(positive, expectedVersion));
    assignments.push('version=version+1', 'updated_at=statement_timestamp()');
    const result = await tx.query<Entity<S>>('UPDATE ' + name + ' SET ' + assignments.join(', ') +
      ' WHERE id=$' + (values.length - 1) + ' AND version=$' + values.length + ' AND deleted_at IS NULL RETURNING ' +
      columns, values).catch(constraintError);
    if (!result.rows.length) throw new RepositoryError('CONFLICT_VERSION_MISMATCH');
    return result.rows[0];
  }

  async function update(id: string, expectedVersion: number, patch: Patch<S>) {
    const entries = Object.entries(checked(z.record(z.string(), z.unknown()), patch));
    if (!entries.length) invalid();
    const values = entries.map(([key, value]) => parseField(key, value));
    return change(id, expectedVersion, entries.map(([key], i) => key + '=$' + (i + 1)), values);
  }

  return { get, list, create, update, archive: (id: string, version: number) => change(id, version, ['deleted_at=statement_timestamp()'], []) };
}

function appendOnly<S extends Shape>(tx: TransactionContext, name: string, fields: S, jsonColumns: readonly (keyof S)[] = []) {
  const { get, list, create } = table(tx, name, fields, jsonColumns);
  return { get, list, create };
}

function users(tx: TransactionContext) {
  return {
    departments: table(tx, 'sys_dept', { name, parent_id: optionalId }),
    users: table(tx, 'sys_user', {
      name, dept_id: optionalId, status: z.enum(['active', 'disabled']), token_version: positive.default(1),
      phone_hmac: hmac.nullable().default(null), phone_masked: masked.nullable().default(null), password_hash: optionalText,
    }),
    identities: table(tx, 'sys_user_identity', { user_id: identifier, provider: name, openid: identifier }),
    tokens: table(tx, 'sys_user_access_token', {
      user_id: identifier, token_digest: hmac, refresh_digest: hmac.nullable().default(null),
      expires_at: z.date(), revoked_at: date, client_scope: z.enum(['web', 'miniprogram']),
    }),
    audit: appendOnly(tx, 'sys_audit_log', { actor_id: optionalId, action: name, object_id: optionalId, detail: metadata }, ['detail']),
  };
}

function allowlist(tx: TransactionContext) {
  return {
    entries: table(tx, 'sys_mp_allowlist', {
      phone_hmac: hmac, phone_masked: masked, dept_id: optionalId, bound_user_id: optionalId,
      active: z.boolean().default(true), expires_at: date,
    }),
    presetRoles: table(tx, 'sys_mp_allowlist_role', { allowlist_id: identifier, role_id: identifier }),
  };
}

function rbac(tx: TransactionContext) {
  return {
    roles: table(tx, 'sys_role', { name, data_scope: scope }),
    menus: table(tx, 'sys_menu', {
      parent_id: optionalId, name, type: z.enum(['directory', 'menu', 'action']),
      client_scope: z.enum(['both', 'miniprogram', 'web']),
    }),
    userRoles: table(tx, 'sys_user_role', { user_id: identifier, role_id: identifier }),
    roleMenus: table(tx, 'sys_role_menu', { role_id: identifier, menu_id: identifier }),
    dataScopes: table(tx, 'sys_role_data_scope', { role_id: identifier, dept_id: optionalId, shelf_id: optionalId }),
  };
}

function samples(tx: TransactionContext) {
  return {
    categories: table(tx, 'biz_category', { name, parent_id: optionalId }),
    shelves: table(tx, 'biz_shelf', { code: identifier, name, area: optionalText }),
    samples: table(tx, 'biz_sample', {
      code: identifier, name, status: name, owner_id: optionalId, category_id: optionalId,
      supplier: optionalText, brand: optionalText, delivery_mode: optionalText, extra_data: metadata,
    }, ['extra_data']),
    units: table(tx, 'biz_sample_unit', { sample_id: identifier, shelf_id: optionalId, status: name }),
    attachments: table(tx, 'biz_sample_attachment', { sample_id: identifier, file_id: identifier, metadata }, ['metadata']),
    exceptions: table(tx, 'biz_sample_exception', { sample_id: optionalId, assignee_id: optionalId, status: name, note: optionalText }),
  };
}

function workflow(tx: TransactionContext) {
  return {
    definitions: table(tx, 'wf_definition', draft, ['draft']),
    forms: table(tx, 'wf_form_schema', draft, ['draft']),
    definitionVersions: appendOnly(tx, 'wf_definition_version', { definition_id: identifier, number: positive, snapshot: z.json() }, ['snapshot']),
    formVersions: appendOnly(tx, 'wf_form_version', { schema_id: identifier, number: positive, snapshot: z.json() }, ['snapshot']),
    instances: table(tx, 'wf_instance', {
      sample_id: identifier, definition_version_id: identifier, status: name, state: z.json(),
    }, ['state']),
    tasks: table(tx, 'wf_task', { instance_id: identifier, node_id: identifier, assignee_user_id: optionalId, status: name }),
    submissions: appendOnly(tx, 'wf_form_submission', {
      task_id: identifier, form_version_id: identifier, actor_id: identifier, values_json: z.json(), field_diffs: z.json(),
    }, ['values_json', 'field_diffs']),
  };
}

function excel(tx: TransactionContext) {
  return {
    templates: table(tx, 'biz_excel_template', { name, fields: z.json(), file_id: optionalId }, ['fields']),
    jobs: table(tx, 'biz_excel_import_job', { template_id: identifier, actor_id: identifier, file_id: identifier, status: name }),
    rowLogs: appendOnly(tx, 'biz_excel_import_row_log', { job_id: identifier, row_number: positive, status: name, detail: z.json() }, ['detail']),
  };
}

export type IUserRepository = ReturnType<typeof users>;
export type IAllowlistRepository = ReturnType<typeof allowlist>;
export type IRbacRepository = ReturnType<typeof rbac>;
export type ISampleRepository = ReturnType<typeof samples>;
export type IWorkflowRepository = ReturnType<typeof workflow>;
export type IExcelRepository = ReturnType<typeof excel>;

export function createRepositories(tx: TransactionContext) {
  return { users: users(tx), allowlist: allowlist(tx), rbac: rbac(tx), samples: samples(tx), workflow: workflow(tx), excel: excel(tx) };
}
