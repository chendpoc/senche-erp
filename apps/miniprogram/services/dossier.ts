const api = require('./warehouse-api');
const { groups: names, labels } = require('../miniprogram_npm/@senche/constants/dossier');
const { dossierFields, dossierVersion } = require('../miniprogram_npm/@senche/utils/dossier');
function read(sampleId, op = 'detail', options = {}, attachmentKey) {
  const input = { sampleId, dossier: { op, ...options } };
  if (attachmentKey) input.attachmentKey = attachmentKey;
  return api.callAction('workflow.currentNode', [input]);
}
function write(r, op, values = {}, key) {
  const dossier = {
    op,
    returnRecord: true,
    ...dossierVersion(r),
    ...values,
  };
  return api.callAction('workflow.executeAction', [
    { sampleId: r.id, dossier },
    key || 'record-' + Date.now() + '-' + Math.random().toString(36).slice(2),
  ]);
}
function fields(r, group, values) {
  return dossierFields(r.fields, group, values).map((f) => {
    const v = values[f.key],
      file = r.files[v];
    return {
      ...f,
      value: v ?? '',
      labelValue: file?.name || f.options?.[v] || f.previousLabel || String(v ?? '') || '—',
      file: ['excel', 'image', 'file'].includes(f.type),
      optionsList: Object.entries(f.options || {}).map(([key, label]) => ({
        value: key,
        label,
      })),
    };
  });
}
async function openAttachment(r, key, onError) {
  if (!r.files[key]) throw Error('附件不可用');
  const { url } = await read(r.id, 'detail', {}, key);
  if (r.files[key]?.mime?.startsWith('image/')) wx.previewImage({ urls: [url] });
  else
    wx.downloadFile({
      url,
      success: (res) =>
        wx.openDocument({
          filePath: res.tempFilePath,
          showMenu: true,
          fail: () => onError('文件无法打开'),
        }),
      fail: () => onError('下载失败，请重试'),
    });
}
function filterAuditLogs(rows, filter = 'all') {
  if (filter === 'all') return rows;
  const patterns = {
    receive: /收样|入库|签收|质检|receipt|receive|inbound|inspect/i,
    document: /资料|附件|样品|审核|档案|dossier|document|sample|workflow|archive/i,
  };
  const pattern = patterns[filter];
  if (!pattern) return rows;
  return rows.filter((row) => {
    const text = `${row.action || ''} ${row.text || ''} ${row.detail || ''}`;
    return pattern.test(text) && (filter !== 'document' || !patterns.receive.test(text));
  });
}
module.exports = { openAttachment, names, labels, fields, filterAuditLogs, read, write };
