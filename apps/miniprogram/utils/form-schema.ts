export const fieldLabels = {
  text: '单行文本', textarea: '多行文本', number: '数字', date: '日期', select: '下拉选择',
  radio: '单选', checkbox: '多选', file: '附件', repeat: '明细表',
} as const;

export type FieldType = keyof typeof fieldLabels;
export type ScalarType = Exclude<FieldType, 'repeat'>;
type Option = { label: string; value: string };
type BaseField = { id: string; key: string; label: string; required: boolean; width: 'full' | 'half' };
export type ScalarField = BaseField & {
  type: ScalarType; placeholder?: string; options?: Option[]; min?: number; max?: number;
};
export type DetailField = BaseField & { type: 'repeat'; columns: ScalarField[] };
export type DesignerField = ScalarField | DetailField;
export type FormSchema = { schemaVersion: 1; id: string; title: string; description: string; fields: DesignerField[] };

export const maxSchemaBytes = 512_000;
export const maxFields = 60;
export const maxColumns = 12;
export const maxRows = 20;
export const maxChoices = 24;
const idPattern = /^[\w-]{1,64}$/;
const keyPattern = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
const reservedKeys = ['constructor', 'prototype'];
const schemaTypes = new Set<string>(Object.keys(fieldLabels));

export const hasOptions = (type: FieldType) => type === 'select' || type === 'radio' || type === 'checkbox';
export const hasPlaceholder = (type: FieldType) => type === 'select' || type === 'text' || type === 'textarea' || type === 'number';

function requireThat(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function record(value: unknown, error: string): Record<string, unknown> {
  requireThat(value && typeof value === 'object' && !Array.isArray(value), error);
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, limit: number, required = false) {
  requireThat(typeof value === 'string', `${label}必须是文本。`);
  const parsed = value.trim();
  requireThat(!required || parsed, `请填写${label}。`);
  requireThat(parsed.length <= limit, `${label}不能超过 ${limit} 个字符。`);
  return parsed;
}

function uuid(value: unknown, label: string) {
  requireThat(typeof value === 'string' && idPattern.test(value) && !Object.prototype.hasOwnProperty.call(Object.prototype, value), `${label}格式无效。`);
  return value;
}

function unique(values: string[], label: string) {
  requireThat(new Set(values).size === values.length, `${label}重复。`);
}

function parseFields(value: unknown, nested: boolean): DesignerField[] {
  const limit = nested ? maxColumns : maxFields;
  requireThat(Array.isArray(value) && value.length <= limit, `最多配置 ${limit} 个${nested ? '明细列' : '字段'}。`);
  requireThat(!nested || value.length > 0, '明细表至少需要一列。');
  const fields = value.map((input, index): DesignerField => {
    const field = record(input, `第 ${index + 1} 项字段格式无效。`);
    const id = uuid(field.id, '字段 ID');
    const label = text(field.label, '字段标题', 80, true);
    const key = text(field.key, `「${label}」的字段键`, 64, true);
    requireThat(keyPattern.test(key) && !reservedKeys.includes(key), `「${label}」的字段键须以英文字母开头，并且只包含字母、数字或下划线。`);
    requireThat(typeof field.required === 'boolean', `「${label}」的必填配置无效。`);
    requireThat(field.width === 'full' || field.width === 'half', `「${label}」的行宽无效。`);
    requireThat(typeof field.type === 'string' && schemaTypes.has(field.type), `「${label}」的字段类型未知。`);
    const type = field.type as FieldType;
    const base: BaseField = { id, key, label, required: field.required, width: field.width };
    if (type === 'repeat') {
      requireThat(!nested, '明细表只支持一层。');
      const columns = parseFields(field.columns, true);
      requireThat(columns.every((column): column is ScalarField => column.type !== 'repeat'), '明细列类型无效。');
      return { ...base, type, columns };
    }

    const parsed: ScalarField = { ...base, type };
    if (hasPlaceholder(type) && field.placeholder !== undefined) {
      const placeholder = text(field.placeholder, `「${label}」的占位提示`, 160);
      if (placeholder) parsed.placeholder = placeholder;
    }
    if (hasOptions(type)) {
      requireThat(Array.isArray(field.options) && field.options.length > 0 && field.options.length <= maxChoices,
        `「${label}」需要 1 至 ${maxChoices} 个选项。`);
      parsed.options = field.options.map((input) => {
        const option = record(input, `「${label}」的选项格式无效。`);
        return { label: text(option.label, '选项名称', 80, true), value: text(option.value, '选项值', 80, true) };
      });
      const names = parsed.options.map((entry) => entry.value);
      unique(names, `「${label}」的选项值`);
    }
    if (type === 'number') {
      const min = field.min;
      const max = field.max;
      requireThat(min === undefined || typeof min === 'number' && Number.isFinite(min), `「${label}」的最小值无效。`);
      requireThat(max === undefined || typeof max === 'number' && Number.isFinite(max), `「${label}」的最大值无效。`);
      requireThat(min === undefined || max === undefined || min <= max, `「${label}」的最大值必须大于或等于最小值。`);
      if (min !== undefined) parsed.min = min;
      if (max !== undefined) parsed.max = max;
    }
    return parsed;
  });
  unique(fields.map((field) => field.id), '字段 ID');
  unique(fields.map((field) => field.key), nested ? '同一明细表的字段键' : '表单字段键');
  return fields;
}

export function parseSchema(value: unknown): FormSchema {
  const form = record(value, '请选择有效的 JSON 表单模板。');
  requireThat(form.schemaVersion === 1, '仅支持版本 1 的表单模板。');
  return {
    schemaVersion: 1, id: uuid(form.id, '模板 ID'),
    title: text(form.title, '表单名称', 80, true),
    description: text(form.description, '表单说明', 360),
    fields: parseFields(form.fields, false),
  };
}

export function fieldError(field: ScalarField, values: (string | { name: string })[]): string | undefined {
  const entries = values.filter((value) => typeof value === 'string' ? value.trim() !== '' : value.name !== '');
  if (field.required && !entries.length) return `请填写或选择${field.label}。`;
  if (!entries.length) return;
  if (field.type === 'file') return entries.every((entry) => typeof entry !== 'string') ? undefined : '请选择有效附件。';
  if (field.type === 'date') {
    const day = String(entries[0]);
    const parsed = new Date(day + 'T00:00:00Z');
    if (!/^\d{4,}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(+parsed) || parsed.toISOString().split('T')[0] !== day) return '请选择有效日期。';
  }
  if (field.type === 'number') {
    const input = String(entries[0]).trim();
    const value = Number(input);
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(input) || !Number.isFinite(value)) return '请输入有效数字。';
    if (field.min !== undefined && value < field.min) return `不能小于 ${field.min}。`;
    if (field.max !== undefined && value > field.max) return `不能大于 ${field.max}。`;
  }
  if (hasOptions(field.type) && entries.some((entry) => !field.options?.some((option) => option.value === entry))) {
    return '请选择有效选项。';
  }
}

export type AttachmentInput = { name: string; size: number; tempFilePath: string };
type BusinessScalar = string | number | string[];
type DetailRow = Record<string, BusinessScalar>;
export type BusinessValues = Record<string, BusinessScalar | DetailRow[]>;
export type FormSubmission = {
  schemaVersion: FormSchema['schemaVersion']; formId: string; values: BusinessValues;
  attachments: { fieldPath: string; file: AttachmentInput }[];
};

export function buildFormSubmission(schema: FormSchema, input: Record<string, unknown>) {
  const errors: Record<string, string> = Object.create(null);
  const values: BusinessValues = Object.create(null);
  const attachments: FormSubmission['attachments'] = [];

  function scalar(field: ScalarField, raw: unknown, path: string) {
    if (field.type === 'file') {
      const file = raw as Partial<AttachmentInput> | undefined;
      const value = file && typeof file.name === 'string' && file.name.trim() && typeof file.size === 'number'
        && Number.isFinite(file.size) && file.size >= 0 && typeof file.tempFilePath === 'string' && file.tempFilePath
        ? { name: file.name, size: file.size, tempFilePath: file.tempFilePath } : undefined;
      const error = fieldError(field, value ? [value] : []);
      if (error) errors[path] = error;
      else if (raw && !value) errors[path] = '请选择有效附件。';
      else if (value) attachments.push({ fieldPath: path, file: value });
      return;
    }

    const candidates = Array.isArray(raw) && field.type === 'checkbox' ? raw : raw === undefined || raw === null ? [] : [raw];
    const texts = candidates.map((item) => typeof item === 'number' && field.type === 'number' ? String(item) : item);
    if (!texts.every((item): item is string => typeof item === 'string')) {
      errors[path] = '字段值格式无效。';
      return;
    }
    const entries = hasOptions(field.type) ? texts.filter(Boolean) : texts.map((text) => text.trim()).filter(Boolean);
    const error = fieldError(field, entries);
    if (error) {
      errors[path] = error;
      return;
    }
    if (!entries.length) return;
    if (field.type === 'checkbox') return [...new Set(entries)];
    if (field.type === 'number') return Number(entries[0]);
    return entries[0];
  }

  function read(source: Record<string, unknown>, key: string) {
    return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
  }

  for (const field of schema.fields) {
    const raw = read(input, field.key);
    if (field.type !== 'repeat') {
      const value = scalar(field, raw, field.key);
      if (value !== undefined) values[field.key] = value;
      continue;
    }
    if (raw !== undefined && (!Array.isArray(raw) || raw.length > maxRows)) {
      errors[field.key] = `明细最多填写 ${maxRows} 行。`;
      continue;
    }
    if (!Array.isArray(raw) || !raw.length) {
      if (field.required) errors[field.key] = '请至少添加一行明细。';
      continue;
    }
    values[field.key] = raw.map((row, index) => {
      const result: DetailRow = Object.create(null);
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        errors[`${field.key}.${index}`] = '明细行格式无效。';
        return result;
      }
      for (const column of field.columns) {
        const value = scalar(column, read(row, column.key), `${field.key}.${index}.${column.key}`);
        if (value !== undefined) result[column.key] = value;
      }
      return result;
    });
  }

  if (Object.keys(errors).length) return { errors };
  const submission: FormSubmission = { schemaVersion: schema.schemaVersion, formId: schema.id, values, attachments };
  return { submission };
}
