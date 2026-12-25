type Values = Record<string, string>;

export function dossierFields<T extends { group: string; when?: string; equals?: string }>(
  fields: T[], group: string, values: Values,
) {
  return fields.filter(f => f.group === group && (!f.when || values[f.when] === f.equals));
}

export function dossierVersion(row: { version: number; revision: number; template: number }) {
  return { version: row.version, revision: row.revision, template: row.template };
}

export function reviewSummary(key: string, values: Values) {
  if (key === 'qa') {
    const risk = values.supplier_risk_free;
    const credentials = values.credentials_complete;
    return (risk === 'yes' ? '无风险' : risk === 'no' ? '有风险' : '风险待填') +
      ' · ' + (credentials === 'yes' ? '资质齐全' : credentials === 'no' ? '资质不齐全' : '资质待填');
  }
  const price = values.buyer_quoted_price;
  return (price == null || price === '' ? '报价待填' : price + ' 元') +
    ' · BOM ' + (values.buyer_bom_file || values.other_bom_file ? '已上传' : '待上传');
}

export function dossierChanges(fields: { key: string }[], draft: Values, saved: Values) {
  return Object.fromEntries(fields
    .filter(f => draft[f.key] !== saved[f.key])
    .map(f => [f.key, draft[f.key] ?? null]));
}

export function showRejoin(row: { decisions: Values; round: string | null; done: boolean }) {
  return row.decisions.decision === '留样' && (!row.round || row.done);
}
