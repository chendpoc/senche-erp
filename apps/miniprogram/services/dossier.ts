const api = require('./warehouse-api');
const names = {
  basic: '样品基础信息',
  qualification: '工厂信息',
  pricing: '核价与 BOM',
  quality: '品控',
  factory: '验厂',
  product: '设计',
  logistics: '仓配',
  order: '下单',
};
const labels = {
  intakeCheck: '收样核验',
  qa: '资质审核',
  bid: '报价审核',
  decision: '产品会',
  note: '保存意见',
  add: '加入名单',
  remove: '移出名单',
  rejoin: '重新上会',
  save: '更新资料',
  category: '切换品类',
};
function read(sampleId, op = 'detail', options = {}, attachmentKey) {
  const input = { sampleId, dossier: { op, ...options } };
  if (attachmentKey) input.attachmentKey = attachmentKey;
  return api.callAction('workflow.currentNode', [input]);
}
function write(r, op, values = {}, key) {
  const dossier = {
    op,
    version: r.version,
    revision: r.revision,
    template: r.template,
    ...values,
  };
  return api.callAction('workflow.executeAction', [
    { sampleId: r.id, dossier },
    key || 'record-' + Date.now() + '-' + Math.random().toString(36).slice(2),
  ]);
}
function fields(r, group, values) {
  return r.fields
    .filter((f) => f.group === group && (!f.when || values[f.when] === f.equals))
    .map((f) => {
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
  if (r.files[key]?.mime.startsWith('image/')) wx.previewImage({ urls: [url] });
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
module.exports = { openAttachment, names, labels, fields, read, write };
