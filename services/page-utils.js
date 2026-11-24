function toast(title) { wx.showToast({ title, icon: 'none' }); }
function confirm(title, content, confirmText = '确认') {
  return new Promise((resolve) => wx.showModal({ title, content, confirmText, success: (res) => resolve(res.confirm), fail: () => resolve(false) }));
}
function eventValue(event) { return event.detail.value; }
function sampleThumbnail(sample) {
  const first = sample.images?.[0] || '';
  return sample.thumbnailUrl ?? (first.startsWith('cloud://') ? '' : first);
}
function detail(id) { wx.navigateTo({ url: `/pages/sample-detail/index?id=${encodeURIComponent(id)}` }); }
function backToList() {
  const pages = getCurrentPages();
  if (pages.length > 1) wx.navigateBack();
  else wx.reLaunch({ url: '/pages/samples/index' });
}
function cameraAttempt(memberId) {
  return { memberId, id: 'scan-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12) };
}
function recordResolvedScan(api, attempt, result) {
  const field = { sample: 'sampleId', unit: 'unitId', type: 'typeId', shelf: 'shelfId' }[result.kind];
  return api.recordCameraScan(result.kind, result[field], attempt.memberId, attempt.id);
}
module.exports = { toast, confirm, eventValue, detail, backToList, sampleThumbnail, cameraAttempt, recordResolvedScan };

// Native input prompts keep cancelled actions free of business writes.
function prompt(title, placeholder = '', value = '') {
  return new Promise((resolve) => wx.showModal({ title, editable: true, placeholderText: placeholder, content: value, success: (r) => resolve(r.confirm ? String(r.content || '').trim() : null), fail: () => resolve(null) }));
}
async function choose(title, items) {
  if (!items.length) { toast('没有可选项'); return null; }
  let page = 0;
  while (true) {
    const start = page * 4;
    const choices = items.slice(start,start + 4).map((item) => ({item,label:item.label}));
    if (page > 0) choices.push({page:page - 1,label:'上一页'});
    if (start + 4 < items.length) choices.push({page:page + 1,label:'下一页'});
    const index = await new Promise((resolve) => wx.showActionSheet({alertText:title,itemList:choices.map((i) => i.label),success:(r) => resolve(r.tapIndex),fail:() => resolve(null)}));
    if (index === null) return null;
    const selected = choices[index];
    if (selected.item) return selected.item;
    page = selected.page;
  }
}
function guardPage(definition) {
  Object.keys(definition).forEach((key) => {
    const fn = definition[key];
    if (typeof fn !== 'function') return;
    definition[key] = function (...args) {
      const fail = (error) => {
        // 页面已退出：不再写入已被替换的页面，也不在别的页面上弹提示
        if (this.unloaded) return;
        const message = error.message || '操作未完成';
        this.setData({ error: message, loading: false, busy: false, saving: false });
        toast(message);
      };
      try { const result = fn.apply(this, args); return result && typeof result.catch === 'function' ? result.catch(fail) : result; } catch (error) { fail(error); }
    };
  });
  return definition;
}
Object.assign(module.exports, { prompt, choose, guardPage });

// Older snapshots expose only the two-level picker. Matching the seed IDs also preserves a
// selection when the client sees the first snapshot from an upgraded warehouse.
function catalogOptions(snapshot) {
  const nodes = snapshot.categoryNodes || (snapshot.categories || []).flatMap((group, i) => {
    const root = { id: 'initial-category-' + i, parentId: '', name: group.name, path: [group.name] };
    return [root, ...group.children.map((name, j) => ({
      id: root.id + '-' + j, parentId: root.id, name, path: [group.name, name],
    }))];
  });
  return nodes.map(node => ({ ...node, label: node.path.join(' / ') }));
}
module.exports.catalogOptions = catalogOptions;
