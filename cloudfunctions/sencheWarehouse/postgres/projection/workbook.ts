import { projectFields, type FormSchema, type NodeConfig, type Values } from '../flow-fields.ts';
import type { WorkbookSpec } from '../excel-workbook.ts';

type Mode = WorkbookSpec['mode'];
interface FieldSource {
  node: NodeConfig;
  form: FormSchema;
}

export function isEmptyWorkbookValue(value: unknown): boolean {
  return value == null || value === '' || (Array.isArray(value) && value.length === 0);
}

export function canWriteWorkbookField(mode: Mode, permission: string): boolean {
  if (mode === 'batch_update') return permission === 'editable';
  return permission === 'editable' || permission === 'supplement_only' ||
    (mode === 'batch_create' && permission === 'fill_once');
}

export function visibleFieldKeys(source: FieldSource, values: Values, roleIds: string[]): Set<string> {
  const fields = projectFields(source.node, source.form, values, roleIds);
  return new Set(fields.map(field => field.field_key));
}

export function projectWorkbookFields(
  template: FieldSource, mode: Mode, candidate: Values, roleIds: string[],
  sampleCode: unknown, currentTask?: FieldSource,
) {
  const fields = projectFields(template.node, template.form, candidate, roleIds);
  // Historical templates may expose fields the actor's current task hides.
  const currentKeys = currentTask && visibleFieldKeys(currentTask, candidate, roleIds);
  const values: Values = {};
  const editableKeys: string[] = [];
  const visibleKeys: string[] = [];
  for (const field of fields) {
    if (currentKeys && !currentKeys.has(field.field_key)) continue;
    values[field.field_key] = field.value;
    visibleKeys.push(field.field_key);
    if (!canWriteWorkbookField(mode, field.permission)) continue;
    const emptyOnly = mode === 'batch_supplement' || field.permission !== 'editable';
    if (!emptyOnly || isEmptyWorkbookValue(field.value)) {
      editableKeys.push(field.field_key);
    }
  }
  if (mode !== 'batch_create' && (!currentKeys || currentKeys.has('sample_code'))) {
    values.sample_code = sampleCode;
    visibleKeys.push('sample_code');
  }
  return { values, editableKeys, visibleKeys };
}
