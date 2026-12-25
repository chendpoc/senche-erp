import { canWriteWorkflowField, emptyWorkflowValue as isEmpty } from '@senche/utils/workflow-stage';
import { flowNodeKind } from '@senche/constants';
import { assertNever } from '@senche/utils';
import { nonnegativeNumber as number, sumMeasuredValues } from '@senche/utils/numbers';
import { isCalendarDate } from '@senche/utils/calendar';
import { addUtcDays } from '@senche/utils/date-time';
import { fieldDiff, type FieldDiff } from './audit/index.ts';
import { isBlindReviewNode } from './projection/blind-review.ts';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { TransactionContext } from './database.ts';

export class FlowError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(code: string, message: string, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
export function fail(code: string, message: string, status = 422): never {
  throw new FlowError(code, message, status);
}
const reserved = new Set(['__proto__', 'prototype', 'constructor']);
export const key = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,95}$/)
  .refine((v) => !reserved.has(v));
export const versionKey = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]*$/);
const mode = z.enum(['hidden', 'readonly', 'fill_once', 'supplement_only', 'editable']);
const action = z.enum(['supplement', 'submit', 'update', 'approve', 'reject']);
export type ActionType = z.infer<typeof action>;
export type FieldMode = z.infer<typeof mode>;
const scalar = z.union([z.string().max(2048), z.number(), z.boolean(), z.null()]);
const condition = z
  .strictObject({
    field: key,
    op: z.enum(['equals', 'notEquals', 'in', 'empty', 'gt', 'lt']),
    value: z.union([scalar, z.array(scalar).max(128)]).optional(),
  })
  .superRefine((c, ctx) => {
    if (
      c.op === 'in'
        ? !Array.isArray(c.value) || !c.value.length
        : c.op === 'empty'
          ? c.value !== undefined
          : c.value === undefined ||
            Array.isArray(c.value) ||
            (['gt', 'lt'].includes(c.op) && typeof c.value !== 'number')
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid condition operand' });
  });
export type Condition = z.infer<typeof condition>;
const formulas = [
  'product_volume_m3',
  'product_total_weight_kg',
  'gross_weight_kg',
  'total_schedule_days',
  'estimated_delivery_date',
] as const;
const field = z.strictObject({
  field_key: key,
  label: z.string().trim().min(1).max(128),
  type: z.enum([
    'short_text',
    'long_text',
    'number',
    'decimal',
    'date',
    'select',
    'multi_select',
    'image',
    'file',
    'reference',
  ]),
  storage_target: z
    .string()
    .regex(
      /^(?:column:(?:code|name|status|owner_id|category_id|supplier|brand|delivery_mode)|extra:[A-Za-z][A-Za-z0-9_]{0,95})$/,
    )
    .refine((v) => !reserved.has(v.split(':')[1])),
  excel_column_key: key,
  validation: z
    .strictObject({
      required: z.boolean().optional(),
      pattern: z.string().min(1).max(256).optional(),
      min: z.number().optional(),
      max: z.number().optional(),
      options: z.array(z.string().min(1).max(128)).min(1).max(256).optional(),
      placeholder: z.string().max(256).optional(),
    })
    .optional(),
  reference: z.enum(['biz_category', 'biz_shelf', 'biz_supplier', 'sys_user']).optional(),
  conditional_rules: z
    .array(
      z
        .strictObject({ when: condition, visible: z.boolean().optional(), required: z.boolean().optional() })
        .refine((v) => v.visible !== undefined || v.required !== undefined),
    )
    .max(32)
    .optional(),
  computed: z.enum(formulas).optional(),
});
export const formObject = z.strictObject({ fields: z.array(field).min(1).max(256) });
export type FormSchema = z.infer<typeof formObject>;
export type Field = FormSchema['fields'][number];
export type Values = Record<string, unknown>;
export const nodeObject = z.strictObject({
  node_key: key,
  title: z.string().trim().min(1).max(128),
  kind: z.enum([
    flowNodeKind.start,
    flowNodeKind.task,
    flowNodeKind.approval,
    flowNodeKind.decision,
    flowNodeKind.parallelFork,
    flowNodeKind.parallelJoin,
    flowNodeKind.end,
  ]),
  stage_code: key,
  information_tab: z.enum(['basic','receipt','qualification','pricing','product','logistics','schedule','order','factory','quality']).optional(),
  assignee_policy: z.strictObject({
    kind: z.enum(['owner', 'role', 'department_head', 'user', 'category_role']),
    id: versionKey.optional(),
    routes: z.record(versionKey, versionKey).optional(),
  }),
  form_version_id: versionKey.nullish(),
  receipt_form_version_id: versionKey.optional(),
  inspection_form_version_id: versionKey.optional(),
  category_forms: z.record(versionKey,versionKey).optional(),
  form_bindings: z.array(z.strictObject({
    form_version_id: versionKey,
    title: z.string().trim().min(1).max(128),
    scope: z.literal('sample'),
    role_id: versionKey,
    required: z.boolean(),
  })).max(32).optional(),
  allowed_actions: z.array(action).max(5),
  field_permissions: z.record(key, mode),
  role_permissions: z.record(versionKey, z.record(key, mode)).optional(),
  layout: z.strictObject({ x: z.number(), y: z.number() }).optional(),
  auto_advance_when_complete: z.boolean().optional(),
});
export const graphObject = z.strictObject({
  nodes: z.array(nodeObject).min(1).max(128),
  transitions: z
    .array(
      z.strictObject({
        from: key,
        to: key,
        label: z.string().trim().max(128).optional(),
        when: condition.optional(),
        fallback: z.boolean().optional(),
        rework: z.boolean().optional(),
      }),
    )
    .max(512),
});
export function formVersionIds(n: NodeConfig) {
  const batch = [n.receipt_form_version_id, n.inspection_form_version_id];
  const main = new Set(Object.values(n.category_forms ?? {}));
  if (n.form_version_id) main.add(n.form_version_id);
  return [
    ...main,
    ...batch.filter((id): id is string => !!id),
    ...(n.form_bindings ?? []).map(b => b.form_version_id),
  ];
}
export type NodeConfig = z.infer<typeof nodeObject>;
export type FlowDefinition = z.infer<typeof graphObject>;
export type { FieldDiff } from './audit/index.ts';
const require = createRequire(import.meta.url);
type Pattern = { matcher: (value: string) => { find: () => boolean } };
type Engine = { compile: (pattern: string) => Pattern };
let engine: Engine | undefined;
function pattern(source: string) {
  if (!engine) {
    try {
      engine = require('./export/re2.cjs').RE2JS as Engine;
    } catch (error) {
      if ((error as { code?: string }).code !== 'MODULE_NOT_FOUND') throw error;
      engine = createRequire(new URL('../../../tools/package.json', import.meta.url))('re2js').RE2JS as Engine;
    }
  }
  try {
    return engine.compile(source);
  } catch {
    return fail('FIELD_PATTERN_INVALID', '字段正则表达式无效');
  }
}

export function parseForm(input: unknown): FormSchema {
  const parsed = formObject.safeParse(input);
  if (!parsed.success) return fail('FORM_INVALID', '表单字段结构无效');
  const form = parsed.data;
  for (const property of ['field_key', 'storage_target', 'excel_column_key'] as const)
    if (new Set(form.fields.map((f) => f[property])).size !== form.fields.length)
      fail('DUPLICATE_FIELD', '字段标识、存储位置和 Excel 列须唯一');
  for (const f of form.fields) {
    const v = f.validation ?? {};
    if (v.min !== undefined && v.max !== undefined && v.min > v.max)
      fail('FORM_INVALID', '字段最小值超过最大值');
    if (v.pattern) {
      if (!['short_text', 'long_text'].includes(f.type)) fail('FORM_INVALID', '正则校验仅限文本');
      pattern(v.pattern);
    }
    if ((v.min !== undefined || v.max !== undefined) && !['number', 'decimal'].includes(f.type))
      fail('FORM_INVALID', '范围校验仅限数值');
    if (
      ['select', 'multi_select'].includes(f.type) !== Boolean(v.options) ||
      (v.options && new Set(v.options).size !== v.options.length)
    )
      fail('FORM_INVALID', '选项配置无效');
    if ((f.type === 'reference') !== Boolean(f.reference)) fail('FORM_INVALID', '关联目标无效');
    if (
      f.computed &&
      (f.computed === 'estimated_delivery_date' ? f.type !== 'date' : !['number', 'decimal'].includes(f.type))
    )
      fail('FORM_INVALID', '计算字段类型无效');
    if (f.storage_target === 'column:category_id' && f.reference !== 'biz_category')
      fail('FORM_INVALID', '分类列须使用分类引用');
    if (
      f.storage_target.startsWith('column:') &&
      !['short_text', 'long_text', 'select', 'reference'].includes(f.type)
    )
      fail('FORM_INVALID', '固定列字段类型无效');
  }
  return form;
}
export function evaluateCondition(c: Condition, values: Values) {
  const actual = values[c.field];
  switch (c.op) {
    case 'empty':
      return isEmpty(actual);
    case 'equals':
      return isDeepStrictEqual(actual, c.value);
    case 'notEquals':
      return !isEmpty(actual) && !isDeepStrictEqual(actual, c.value);
    case 'in':
      return (
        Array.isArray(c.value) &&
        c.value.some((v) => (Array.isArray(actual) ? actual.includes(v) : isDeepStrictEqual(actual, v)))
      );
    case 'gt':
      return typeof actual === 'number' && typeof c.value === 'number' && actual > c.value;
    case 'lt':
      return typeof actual === 'number' && typeof c.value === 'number' && actual < c.value;
  }
}
const protectedExtra = new Set([
  'id',
  'status',
  'ownerid',
  'submitterid',
  'deleted',
  'deletedat',
  'deletedby',
  'settled',
  'typeid',
  'parcelid',
  'onsiteworkflow',
  'receipt',
  'receivedby',
  'quantity',
  'version',
  'prototype',
  'constructor',
  'images',
  'imagekinds',
  'sheet',
  'sensitiveview',
  'sampleexport',
]);
export function systemField(f: Field) {
  const [kind, target] = f.storage_target.split(':');
  return kind === 'column'
    ? ['code', 'status', 'owner_id'].includes(target)
    : protectedExtra.has(target.replaceAll('_', '').toLowerCase());
}
const blindNames = new Set([
  'ownerid',
  'ownername',
  'buyerid',
  'buyername',
  'buyerphone',
  'buyercontact',
  'submitterid',
  'submittername',
  'submitterphone',
]);
export function buyerIdentityField(f: Field) {
  return [f.field_key, f.storage_target.split(':')[1]].some((v) =>
    blindNames.has(v.replaceAll('_', '').toLowerCase()),
  );
}
export function blindField(nodeKey: string, f: Field) {
  return isBlindReviewNode(nodeKey) && buyerIdentityField(f);
}
const scheduleOwners: Record<string, string> = {
  schedule_start_date: 'N5_PRODUCT_MEETING',
  design_days: 'N6D_DESIGN',
  sample_days: 'N6D_DESIGN',
  inspection_days: 'N6C_QC_AUDIT',
  packaging_days: 'N6A_BUYER_DETAIL',
  production_days: 'N6A_BUYER_DETAIL',
  transport_days: 'N6E_LOGISTICS',
  oa_contract_payment_days: 'N7_EXEC_OFFICE',
  bulk_sample_days: 'N7_EXEC_OFFICE',
  testing_days: 'N7_EXEC_OFFICE',
  schedule_buffer_days: 'N7_EXEC_OFFICE',
};

function policy(n: NodeConfig, f: Field, values: Values, roles: string[]) {
  let permission = n.field_permissions[f.field_key] ?? 'hidden';
  const overrides = new Set(
    roles.map((r) => n.role_permissions?.[r]?.[f.field_key]).filter((v) => v !== undefined),
  );
  if (overrides.size) {
    if (overrides.has('hidden')) permission = 'hidden';
    else if (overrides.has('readonly') || (overrides.has('fill_once') && overrides.has('supplement_only')))
      permission = 'readonly';
    else if (overrides.has('fill_once')) permission = 'fill_once';
    else if (overrides.has('supplement_only')) permission = 'supplement_only';
    else permission = 'editable';
  }
  let required = f.validation?.required === true;
  const rules = f.conditional_rules ?? [];
  if (blindField(n.node_key, f)) permission = 'hidden';
  if (permission !== 'hidden' && (systemField(f) || f.computed)) permission = 'readonly';
  if (
    rules.some((r) => r.visible === true) &&
    !rules.some((r) => r.visible === true && evaluateCondition(r.when, values))
  )
    permission = 'hidden';
  for (const r of rules.filter((r) => evaluateCondition(r.when, values))) {
    if (r.visible === false) permission = 'hidden';
    if (r.required !== undefined) required = r.required;
  }
  // The workbook allows the buyer to leave the pre-meeting BOM blank.
  if (n.node_key === 'N1_SUBMIT' && f.field_key.startsWith('buyer_bom_')) required = false;
  // Parallel participants share the schedule; only the owning specialty and
  // final scheduling node require its inputs before advancing.
  if (n.node_key === 'N7_EXEC_OFFICE' && f.field_key === 'schedule_start_date' &&
      Object.hasOwn(n.field_permissions, 'oa_contract_payment_days')) required = true;
  const owner = scheduleOwners[f.field_key];
  if (owner && n.node_key.startsWith('N6') && n.node_key !== owner &&
      Object.hasOwn(n.field_permissions, 'oa_contract_payment_days')) required = false;
  return { permission, required: required && permission !== 'hidden' && permission !== 'readonly' };
}
function validate(f: Field, v: unknown) {
  if (v === undefined || v === null || v === '') return;
  const bad = () => fail('FIELD_INVALID', '字段值无效：' + f.label);
  const rules = f.validation ?? {};
  switch (f.type) {
    case 'short_text':
    case 'long_text':
      if (
        typeof v !== 'string' ||
        v.length > (f.type === 'short_text' ? 512 : 16000) ||
        (rules.pattern && !pattern(rules.pattern).matcher(v).find())
      )
        bad();
      break;
    case 'number':
    case 'decimal':
      if (
        typeof v !== 'number' ||
        !Number.isFinite(v) ||
        (f.type === 'number' && !Number.isSafeInteger(v)) ||
        (rules.min !== undefined && v < rules.min) ||
        (rules.max !== undefined && v > rules.max)
      )
        bad();
      break;
    case 'date':
      if (typeof v !== 'string' || !isCalendarDate(v)) bad();
      break;
    case 'select':
      if (typeof v !== 'string' || !rules.options?.includes(v)) bad();
      break;
    case 'multi_select':
      if (
        !Array.isArray(v) ||
        v.length > 256 ||
        new Set(v).size !== v.length ||
        v.some((x) => !rules.options?.includes(x))
      )
        bad();
      break;
    case 'reference':
      if (!versionKey.safeParse(v).success) bad();
      break;
    case 'image':
    case 'file': {
      const files = Array.isArray(v) ? v : [v];
      if (
        files.length > 12 ||
        files.some(
          (x) =>
            typeof x !== 'string' ||
            x.length > 1024 ||
            !/^cloud:\/\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.%/-]+$/.test(x) ||
            x.split('/').includes('..'),
        )
      )
        bad();
      break;
    }
  }
}
function sum(v: Values, keys: string[]) {
  return sumMeasuredValues(keys.map((key) => number(v[key])));
}
const variableDays = ['packaging_days', 'bulk_sample_days', 'production_days', 'testing_days'];
const defaultDays = ['design_days', 'sample_days', 'inspection_days'];
const fixedDays: Record<string,number> = { oa_contract_payment_days:5, transport_days:1, schedule_buffer_days:2 };
const dependencies: Record<(typeof formulas)[number], string[]> = {
  product_volume_m3: ['length_mm', 'width_mm', 'height_mm'],
  product_total_weight_kg: ['content_weight_kg', 'packaging_weight_kg'],
  gross_weight_kg: ['product_total_weight_kg', 'courier_material_weight_kg'],
  total_schedule_days: [...variableDays, ...defaultDays, ...Object.keys(fixedDays)],
  estimated_delivery_date: ['schedule_start_date','total_schedule_days'],
};
function computed(formula: (typeof formulas)[number], v: Values): unknown {
  switch (formula) {
    case 'product_volume_m3': {
      const dims = dependencies[formula].map((k) => number(v[k]));
      return dims.some((n) => n === null) ? null : dims.reduce<number>((p, n) => p * n!, 1) / 1e9;
    }
    case 'product_total_weight_kg':
    case 'gross_weight_kg':
      return sum(v, dependencies[formula]);
    case 'total_schedule_days': {
      const variable = sum(v, variableDays);
      const defaults = defaultDays.map((k) => number(v[k] ?? 5));
      const fixed = Object.entries(fixedDays).map(([k, days]) => number(v[k] ?? days));
      if (variable === null || defaults.some((n) => n === null) || fixed.some((n) => n === null)) return null;
      return Math.ceil(defaults[0]! + Math.max(defaults[1]!, defaults[2]!) + variable +
        fixed.reduce<number>((sum, n) => sum + n!, 0));
    }
    case 'estimated_delivery_date': {
      if (
        typeof v.schedule_start_date !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(v.schedule_start_date) ||
        number(v.total_schedule_days) === null
      )
        return null;
      return addUtcDays(v.schedule_start_date, Number(v.total_schedule_days));
    }
  }
  return assertNever(formula);
}
export function readFieldValues(forms: FormSchema[], sample: Values): Values {
  const extra = z.record(z.string(), z.unknown()).parse(sample.extra_data ?? {});
  const values: Values = Object.create(null);
  for (const f of forms.flatMap((s) => s.fields)) {
    const [kind, key] = f.storage_target.split(':');
    values[f.field_key] = (kind === 'column' ? sample : extra)[key] ?? null;
  }
  return values;
}
function patches() {
  return { sampleColumnUpdates: {} as Values, extraDataPatch: {} as Values, field_diffs: [] as FieldDiff[] };
}
function addPatch(out: ReturnType<typeof patches>, f: Field, old: unknown, next: unknown) {
  const diff = fieldDiff(f.field_key, old, next);
  if (!diff) return;
  const [kind, key] = f.storage_target.split(':');
  (kind === 'column' ? out.sampleColumnUpdates : out.extraDataPatch)[key] = next ?? null;
  out.field_diffs.push(diff);
}
export function computeFieldPatches(forms: FormSchema[], current: Values) {
  const values = { ...current },
    out = patches();
  for (const formula of formulas)
    for (const f of forms.flatMap((s) => s.fields).filter((f) => f.computed === formula)) {
      const next = computed(formula, values);
      if (typeof next === 'number' && !Number.isFinite(next)) fail('FIELD_INVALID', '计算结果超出范围');
      addPatch(out, f, values[f.field_key], next);
      values[f.field_key] = next;
    }
  return { ...out, values };
}
export function projectFields(n: NodeConfig, form: FormSchema, values: Values, roles: string[] = []) {
  const current = computeFieldPatches([form], values).values;
  const triggers = new Set(form.fields.flatMap(f => [
    ...(f.conditional_rules?.map(r => r.when.field) ?? []),
    ...(f.computed ? dependencies[f.computed] : []),
  ]));
  return form.fields.flatMap((f) => {
    const p = policy(n, f, current, roles);
    return p.permission === 'hidden'
      ? []
      : [
          {
            field_key: f.field_key,
            label: f.label,
            type: f.type,
            ...p,
            ...(triggers.has(f.field_key) ? { affectsFields: true } : {}),
            value: current[f.field_key] ?? null,
            validation: f.validation,
            reference: f.reference,
            excel_column_key: f.excel_column_key,
          },
        ];
  });
}
export function evaluateFieldPermissions(
  n: NodeConfig,
  form: FormSchema,
  current: Values,
  incoming: Values,
  act: ActionType,
  roles: string[] = [],
  options: { partial?: boolean; excelSupplement?: boolean } = {},
) {
  if (!n.allowed_actions.includes(act)) fail('ACTION_NOT_ALLOWED', '节点不支持此操作', 403);
  const safe = z.record(key, z.unknown()).safeParse(incoming);
  if (!safe.success || Object.keys(incoming).length > 256) fail('FIELD_INVALID', '表单输入无效');
  const values = { ...current, ...incoming },
    out = patches();
  const fields = new Map(form.fields.map((f) => [f.field_key, f]));
  for (const [key, next] of Object.entries(incoming)) {
    const f = fields.get(key);
    if (!f) return fail('FIELD_UNKNOWN', '字段不存在', 403);
    const permission = policy(n, f, values, roles).permission;
    const p = options.excelSupplement && act === 'supplement' && permission === 'editable' ? 'supplement_only' : permission;
    const old = current[key];
    if (p === 'hidden') fail('FIELD_HIDDEN', '字段不可访问', 403);
    if (isDeepStrictEqual(old ?? null, next ?? null)) continue;
    if (p === 'readonly') fail('FIELD_READONLY', '字段只读', 403);
    if (p === 'fill_once' && !isEmpty(old)) fail('FIELD_LOCKED_AFTER_FILL', '已填字段不可更改', 403);
    if (p === 'supplement_only' && !isEmpty(old)) fail('FIELD_SUPPLEMENT_ONLY', '仅可补录空值', 403);
    if (!canWriteWorkflowField({permission:p,value:old},act) || (p === 'supplement_only' && isEmpty(next)))
      fail('FIELD_ACTION_FORBIDDEN', '字段不允许此操作', 403);
    validate(f, next);
    addPatch(out, f, old, next);
  }
  let complete = true;
  const missing: string[] = [];
  for (const f of form.fields) {
    const p = policy(n, f, values, roles);
    if (p.permission === 'hidden') continue;
    if (p.required && isEmpty(values[f.field_key])) {
      complete = false;
      missing.push(f.label);
    }
    if (p.permission !== 'readonly') {
      try {
        validate(f, values[f.field_key]);
      } catch (error) {
        if (act === 'submit' || act === 'approve' || !(error instanceof FlowError)) throw error;
        complete = false;
      }
    }
  }
  if ((act === 'submit' || act === 'approve') && !complete && !options.partial)
    fail('FIELD_REQUIRED', '请填写' + missing.join('、'));
  return { ...out, values, complete };
}
export async function validateFlowReferences(tx: TransactionContext, form: FormSchema, changed: Values) {
  for (const f of form.fields.filter(
    (f) =>
      f.type === 'reference' &&
      f.reference &&
      Object.hasOwn(changed, f.field_key) &&
      !isEmpty(changed[f.field_key]),
  )) {
    const table = z.enum(['sys_user', 'biz_category', 'biz_shelf', 'biz_supplier']).parse(f.reference);
    const result = await tx.query(
      'SELECT id FROM ' +
        table +
        ' WHERE id=$1 AND deleted_at IS NULL' +
        (f.reference === 'sys_user' ? " AND status='active'" : '') +
        ' FOR SHARE',
      [changed[f.field_key]],
    );
    if (!result.rowCount) fail('REFERENCE_INVALID', '关联记录不存在或已停用');
  }
}
