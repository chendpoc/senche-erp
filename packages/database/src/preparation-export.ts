import type { VisibleForm } from './sample-template-workbook.ts';

interface Revision {
  kind: string;
  revision: number;
  content?: string;
  formVersionId?: string | null;
  fields?: VisibleForm['fields'];
  result: string;
  actorId: string;
}

// The preparation list already applies sample scope and supplier-risk visibility.
export function preparationExportForms(visible: Revision[]): VisibleForm[] {
  const latest = new Map<string, Revision>();
  for (const row of visible) {
    if ((latest.get(row.kind)?.revision ?? 0) < row.revision) latest.set(row.kind, row);
  }
  return [...latest.values()].map(row => ({
    nodeKey: 'preparation',
    formVersionId: row.formVersionId ?? row.kind + '/1',
    fields: row.formVersionId
      ? (row.fields ?? []).filter(field => field.type !== 'file' && field.type !== 'image')
      : ['revision','content','result','actorId'].map(key => ({
      field_key: key,
      type: key === 'revision' ? 'integer' : 'short_text',
      value: row[key as keyof Revision],
    })),
  }));
}
