import { createHash } from 'node:crypto';
import { z } from 'zod';
import { fail, versionKey, type ActionType, type Values } from './flow-fields.ts';

export type ExcelFiles = {
  secret: string;
  workspaceId: string;
  upload: (path: string, bytes: Buffer) => Promise<string>;
  url: (id: string) => Promise<string>;
};
export const limit = 2000;
export const modeSchema = z.enum(['batch_create', 'batch_supplement', 'batch_update']);
export const colSchema = z.object({
  col_index: z.number().int().min(1).max(256),
  column_key: versionKey,
  field_key: versionKey,
  header_label: z.string().trim().min(1).max(128),
  is_editable: z.boolean(),
  is_key_column: z.boolean().default(false),
  is_required: z.boolean().default(false),
  data_validation: z.record(z.string(), z.unknown()).optional(),
});
type Column = z.infer<typeof colSchema>;
export type Template = {
  id: string;
  template_code: string;
  name: string;
  workflow_version_id: string;
  target_node_key: string;
  mode: z.infer<typeof modeSchema>;
  columns_json: Column[];
  layout: 'list_table' | 'structured_form';
  source_sheet?: string | null;
  tamper_policy: 'reject_row' | 'ignore_readonly';
  version: number;
  enabled: boolean;
  fields: { node_keys?: string[] };
};
export type Detail = {
  rowNumber: number;
  sampleId: string | null;
  sampleCode: string | null;
  expectedVersion: number | null;
  payload: Values;
  field_diffs: unknown[];
  sourceValues?: Values;
  errors: string[];
  warnings: string[];
  status: string;
};
export function parse<T>(schema: z.ZodType<T>, value: unknown) {
  const r = schema.safeParse(value);
  if (!r.success) fail('INVALID_ARGUMENT', 'Excel 参数无效', 400);
  return r.data;
}
export const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export const grant = (mode: Template['mode']) =>
  mode === 'batch_create'
    ? 'sample:record:create'
    : mode === 'batch_supplement'
      ? 'sample:record:supplement'
      : 'sample:record:update';
export const actionFor = (mode: Template['mode']): ActionType =>
  mode === 'batch_create' ? 'submit' : mode === 'batch_update' ? 'update' : 'supplement';
export function summarize(rows: Detail[]) {
  return {
    total: rows.length,
    passed: rows.filter((r) => !r.errors.length).length,
    failed: rows.filter((r) => r.errors.length).length,
  };
}
export const display = (d: Detail) => ({
  rowNumber: d.rowNumber,
  status: d.status,
  field_diffs: d.field_diffs,
  errors: d.errors,
  warnings: d.warnings,
});
