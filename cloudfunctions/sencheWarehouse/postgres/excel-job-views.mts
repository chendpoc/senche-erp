import type { ParsedRow } from './excel-workbook.mts';

export type StoredExcelRow = Pick<
  ParsedRow,
  | 'rowNumber'
  | 'sampleId'
  | 'sampleCode'
  | 'expectedVersion'
  | 'payload'
  | 'sourceValues'
  | 'errors'
  | 'warnings'
> & {
  field_diffs: unknown[];
  status: string;
};
export function visibleDiffs(diffs: unknown[], fields: Set<string>) {
  return diffs.filter(
    (diff): diff is { field_key: string } =>
      !!diff &&
      typeof diff === 'object' &&
      'field_key' in diff &&
      typeof diff.field_key === 'string' &&
      fields.has(diff.field_key),
  );
}
export function scopedReceiptRow(
  row: StoredExcelRow,
  visible: string[] | undefined,
  visibleBom?: string,
  columnFields?: Map<string, string>,
) {
  const fields = new Set(visible);
  const allowed = (key: string) =>
    fields.has(key) || (/^bom_[A-Z]{1,3}[1-9]\d{0,3}$/.test(key) && !!visibleBom && fields.has(visibleBom));
  const messages = (list: string[]) =>
    list.filter((value) => {
      const [, field] = value.split(':');
      return (
        !field ||
        allowed(columnFields?.get(field) ?? field) ||
        Boolean(visibleBom && fields.has(visibleBom) && /^[A-Z]{1,3}\d+$/.test(field))
      );
    });
  return {
    rowNumber: row.rowNumber,
    sampleId: visible ? row.sampleId : null,
    sampleCode: visible && fields.has('sample_code') ? row.sampleCode : null,
    expectedVersion: row.expectedVersion,
    sourceValues: Object.fromEntries(
      Object.entries(visible ? (row.sourceValues ?? {}) : {}).filter(([k]) => allowed(k)),
    ),
    payload: {},
    readonlyValues: {},
    cachedResults: {},
    field_diffs: visibleDiffs(row.field_diffs, fields),
    status: visible ? row.status : 'restricted',
    errors: visible ? messages(row.errors) : ['SCOPE_OR_NODE_MISMATCH'],
    warnings: visible ? messages(row.warnings) : [],
  };
}
