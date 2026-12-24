"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dossierFields = dossierFields;
exports.dossierVersion = dossierVersion;
exports.reviewSummary = reviewSummary;
exports.dossierChanges = dossierChanges;
exports.showRejoin = showRejoin;
function dossierFields(fields, group, values) {
    return fields.filter(f => f.group === group && (!f.when || values[f.when] === f.equals));
}
function dossierVersion(row) {
    return { version: row.version, revision: row.revision, template: row.template };
}
function reviewSummary(key, values) {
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
function dossierChanges(fields, draft, saved) {
    return Object.fromEntries(fields
        .filter(f => draft[f.key] !== saved[f.key])
        .map(f => [f.key, draft[f.key] ?? null]));
}
function showRejoin(row) {
    return row.decisions.decision === '留样' && (!row.round || row.done);
}
