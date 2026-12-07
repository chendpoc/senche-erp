import { fieldError, fieldLabels, hasOptions, maxSchemaBytes, parseSchema,
  type DesignerField, type DetailField, type FieldType, type FormSchema, type ScalarField, type ScalarType } from '../../../../apps/miniprogram/utils/form-schema.ts';
export * from '../../../../apps/miniprogram/utils/form-schema.ts';

type Option = { label: string; value: string };

export function newField(type: FieldType, existing: DesignerField[]): DesignerField {
  let index = existing.length + 1;
  while (existing.some((field) => field.key === `field_${index}`)) index += 1;
  const base: Omit<ScalarField, 'type'> = {
    id: crypto.randomUUID(), key: `field_${index}`, label: fieldLabels[type], required: false, width: 'full',
  };
  if (type === 'repeat') return { ...base, type, columns: [newScalar('text', [])] };
  return {
    ...base, type,
    ...(hasOptions(type) ? { options: [{ value: 'option_1', label: '选项 1' }, { value: 'option_2', label: '选项 2' }] } : {}),
  };
}

export function newScalar(type: ScalarType, existing: DesignerField[]): ScalarField {
  const field = newField(type, existing);
  if (field.type === 'repeat') throw new Error('明细表只支持一层。');
  return field;
}

export function newSchema(): FormSchema {
  return { schemaVersion: 1, id: crypto.randomUUID(), title: '', description: '', fields: [] };
}

export function schemaJson(form: FormSchema, pretty = false) {
  const json = JSON.stringify(parseSchema(form), null, pretty ? 2 : undefined);
  if (new TextEncoder().encode(json).length > maxSchemaBytes) throw new Error('模板大小不能超过 500 KB。');
  return json;
}

export function importSchema(json: string) {
  if (new TextEncoder().encode(json).length > maxSchemaBytes) throw new Error('模板大小不能超过 500 KB。');
  let value: unknown;
  try { value = JSON.parse(json); } catch { throw new Error('JSON 语法无效，请检查模板文件。'); }
  return { ...parseSchema(value), id: crypto.randomUUID() };
}

// The source index is removed before inserting at the original slot index.
export function moveField<T>(fields: T[], from: number, slot: number) {
  if (from < 0 || from >= fields.length || slot < 0 || slot > fields.length || slot === from || slot === from + 1) return fields;
  const next = [...fields];
  const [item] = next.splice(from, 1);
  next.splice(from < slot ? slot - 1 : slot, 0, item);
  return next;
}

export type Rows = Record<string, string[]>;
export const previewName = (field: DesignerField, table?: DetailField, row?: string) =>
  table ? `${table.id}.${row}.${field.id}` : field.id;

export function previewErrors(form: FormSchema, data: FormData, rows: Rows) {
  const errors: Record<string, string> = Object.create(null);
  function inspect(field: ScalarField, name: string) {
    const error = fieldError(field, data.getAll(name));
    if (error) errors[name] = error;
  }
  for (const field of form.fields) {
    if (field.type !== 'repeat') {
      inspect(field, previewName(field));
      continue;
    }
    const details = rows[field.id] ?? [];
    if (field.required && !details.length) errors[field.id] = '请至少添加一行明细。';
    for (const row of details) {
      for (const column of field.columns) inspect(column, previewName(column, field, row));
    }
  }
  return errors;
}

const option = (label: string, value: string): Option => ({ label, value });
const seed = (key: string, label: string, type: ScalarType, settings: Partial<ScalarField> = {}): ScalarField =>
  ({ id: key, key, label, type, required: true, width: 'full', ...settings });

export const exampleForms: FormSchema[] = [
  {
    schemaVersion: 1, id: 'quality-review', title: '样品品控报告',
    description: '记录供应商审核结论、生产能力及资质信息。',
    fields: [
      seed('qualification', '供应商资质审核', 'select', { options: [
        option('未开始', 'not_started'), option('进行中', 'in_progress'), option('已完成', 'complete'),
      ] }),
      seed('capacity', '月产能（件）', 'number', { min: 0, width: 'half', placeholder: '输入月产能' }),
      seed('reviewDate', '审核日期', 'date', { width: 'half', required: false }),
      seed('credentials', '生产资质', 'textarea', { placeholder: '填写已核验的证照和资质' }),
      seed('attachments', '资质附件', 'file', { required: false }),
      seed('notes', '补充说明', 'textarea', { required: false, placeholder: '记录需要跟进的事项' }),
    ],
  },
  {
    schemaVersion: 1, id: 'sample-receipt', title: '样品入库登记', description: '确认实物到仓并记录运单、货架和实收件数。',
    fields: [
      seed('carrier', '物流公司', 'text', { width: 'half' }), seed('tracking', '运单号', 'text', { width: 'half' }),
      seed('shelf', '货架位置', 'text', { width: 'half' }), seed('quantity', '实收数量', 'number', { width: 'half', min: 1 }),
      seed('notes', '收货说明', 'textarea', { required: false }),
    ],
  },
  {
    schemaVersion: 1, id: 'testing-cost', title: '检测项目报价', description: '逐项记录检测范围、检测依据和价格。',
    fields: [
      seed('vendor', '检测机构', 'text'), seed('quotedOn', '报价日期', 'date'),
      { id: 'items', key: 'items', label: '检测明细', type: 'repeat', required: true, width: 'full', columns: [
        seed('scope', '项目范围', 'text'), seed('standard', '检测依据', 'text'), seed('price', '项目价格（¥）', 'number', { min: 0 }),
      ] },
      seed('notes', '补充说明', 'textarea', { required: false }),
    ],
  },
];
