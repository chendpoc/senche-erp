import { applyDecorators } from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
type BodySchema = Extract<Parameters<typeof ApiBody>[0], { schema: unknown }>['schema'];
type SchemaObject = Exclude<BodySchema, { $ref: string }>;

const text: SchemaObject = { type: 'string' };
const nullableText: SchemaObject = { ...text, nullable: true };
const ids: SchemaObject = { type: 'array', items: text, maxItems: 200, uniqueItems: true };
const version: SchemaObject = {
  type: 'integer',
  minimum: 1,
  description: 'Last observed version of this record',
};
const password: SchemaObject = { type: 'string', minLength: 10, maxLength: 128, writeOnly: true };
const datetime: SchemaObject = { type: 'string', format: 'date-time', nullable: true };
const phone: SchemaObject = { type: 'string', minLength: 1, maxLength: 32, writeOnly: true };
type Fields = Record<string, SchemaObject>;
const object = (properties: Fields, required: string[] = []): SchemaObject => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
});
const entities: Record<string, [Fields, string[]]> = {
  departments: [
    { name: text, parent_id: nullableText, head_user_id: nullableText },
    ['name', 'parent_id'],
  ],
  users: [
    {
      name: text,
      dept_id: nullableText,
      status: { type: 'string', enum: ['active', 'disabled'] },
      role_ids: ids,
      inbound_confirm: { type: 'boolean' },
      username: nullableText,
      password,
    },
    ['name', 'dept_id', 'status', 'role_ids'],
  ],
  roles: [
    {
      name: text,
      data_scope: { type: 'string', enum: ['ALL', 'SELF', 'DEPT', 'DEPT_AND_CHILD', 'CUSTOM'] },
      menu_ids: ids,
      dept_ids: ids,
      shelf_ids: ids,
      category_ids: ids,
      workspace_ids: ids,
    },
    ['name', 'data_scope', 'menu_ids'],
  ],
  menus: [
    {
      name: text,
      parent_id: nullableText,
      type: { type: 'string', enum: ['M', 'C', 'F'] },
      client_scope: { type: 'string', enum: ['web', 'miniprogram', 'both'] },
    },
    ['name', 'parent_id', 'type', 'client_scope'],
  ],
};
export const EntityBody = (mode: 'create' | 'update') =>
  ApiBody({
    schema: {
      anyOf: Object.entries(entities).map(([resource, [properties, required]]) => {
        const fields = { ...properties };
        if (mode === 'update') delete fields.password;
        return {
          ...object(
            mode === 'create' ? { id: text, ...fields } : { version, ...fields },
            mode === 'create' ? required : ['version'],
          ),
          title: resource,
        };
      }),
    },
  });
const preset: Fields = {
  name: nullableText,
  dept_id: nullableText,
  preset_role_ids: { ...ids, minItems: 1 },
  valid_from: datetime,
  expires_at: datetime,
};
const bodies = {
  create: object({ ...preset, phone }, ['phone', 'dept_id', 'preset_role_ids']),
  update: object(
    { ...preset, version, active: { type: 'boolean' }, sync_user: { type: 'boolean' } },
    ['version'],
  ),
  import: object(
    {
      ...preset,
      format: { type: 'string', enum: ['csv', 'xlsx'] },
      content: {
        type: 'string',
        maxLength: 1400000,
        description: 'CSV text or base64-encoded XLSX workbook',
      },
    },
    ['format', 'content', 'dept_id', 'preset_role_ids'],
  ),
  version: object({ version }, ['version']),
  password: object({ version, password }, ['version', 'password']),
  rebind: object({ version, phone }, ['version', 'phone']),
};
export const GovernanceBody = (name: keyof typeof bodies) => ApiBody({ schema: bodies[name] });
export const ListQuery = () =>
  applyDecorators(
    ApiQuery({
      name: 'page',
      required: false,
      schema: { type: 'integer', minimum: 1, maximum: 100000, default: 1 },
    }),
    ApiQuery({
      name: 'pageSize',
      required: false,
      schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
    }),
  );
