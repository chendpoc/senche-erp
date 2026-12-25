function inviteAuthorizationMessage() {
  return '请使用管理员提供的一次性邀请码完成准入。';
}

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
module.exports = { inviteAuthorizationMessage, toast, confirm, eventValue, detail, backToList, sampleThumbnail, cameraAttempt, recordResolvedScan };

const { errorCode } = require('../miniprogram_npm/@senche/constants/error-codes');
function listReadError(error, subject) {
  if (error.status === 403 || error.code === errorCode.forbidden) return `暂无权限查看${subject}，请联系管理员`;
  if (error.status === 401 || error.code === errorCode.sessionRevoked) return '登录已失效，请重新登录';
  return `${subject}暂时无法加载，请重试`;
}
module.exports.listReadError = listReadError;
module.exports.accessLost = error => [401, 403].includes(error.status) ||
  [errorCode.forbidden, errorCode.sessionRevoked, errorCode.accountDisabled, errorCode.unauthorized].includes(error.code);

function isAdmissionDenied(code) {
  return ['INVITE_REQUIRED', errorCode.accountDisabled, errorCode.membership, errorCode.identity].includes(code);
}

function activePage() {
  return typeof getCurrentPages === 'function' ? getCurrentPages().slice(-1)[0] : null;
}

function detailQuery(id, unitId) {
  if (typeof id !== 'string' || !id || id.length > 128) return '';
  const unit = typeof unitId === 'string' && unitId.length <= 128 ? unitId : '';
  return 'id=' + encodeURIComponent(id) + (unit ? '&unitId=' + encodeURIComponent(unit) : '');
}

// Only an interrupted in-app sample scan can supply a return intent. Keep it in
// memory and bind it to the member who started the lookup.
let redirectedScan;
function takeRedirectedScan(key) {
  const scan = redirectedScan;
  redirectedScan = null;
  return scan && scan.key === key ? scan : null;
}
function withScanIntent(page, code, attempt, memberId, current, run) {
  page.scanIntent = { code, attempt, memberId, current };
  try { return run(); }
  finally { page.scanIntent = null; }
}
function resumableScan(code, memberId, attempt) {
  if (!memberId || typeof code !== 'string' || !/^SENCHE:SQ1:[0-9a-f]{32}$/.test(code)) return null;
  return { code, memberId, attempt };
}
function showAdmission(page, action, error, lookup) {
  if (!page || activePage() !== page || !isAdmissionDenied(error.code) || action === 'redeemInvite') return;
  let resume = ['resolveCode', 'recordCameraScan'].includes(action) && error.code === 'INVITE_REQUIRED' && lookup?.current()
    ? resumableScan(lookup.code, lookup.memberId, lookup.attempt) : null;
  if (page.route === 'pages/samples/index') {
    if (resume) page.returnScan = resume;
    // Home orders its own snapshot responses by revision. Other actions can lose access mid-session.
    if (action !== 'getSnapshot') page.clearWarehouse(error);
    return;
  }
  if (action === 'getSnapshot' && error.code === 'INVITE_REQUIRED') resume = page.interruptedCamera?.();
  if (page.admissionRedirecting) return;
  page.admissionRedirecting = true;
  page.onAdmissionLost?.(error);
  let query = page.route === 'pages/sample-detail/index' ? detailQuery(page.options?.id, page.options?.unitId) : '';
  if (resume) {
    const key = cameraAttempt(resume.memberId).id;
    redirectedScan = { ...resume, key };
    query = 'resumeScan=' + encodeURIComponent(key);
  }
  wx.disableAlertBeforeUnload?.();
  wx.reLaunch({ url: '/pages/samples/index' + (query ? '?' + query : ''), fail() { if (resume) redirectedScan = null; page.admissionRedirecting = false; } });
}
Object.assign(module.exports, { isAdmissionDenied, activePage, detailQuery, resumableScan, withScanIntent, takeRedirectedScan, showAdmission });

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

const { samplePhotoKinds: PHOTO_KINDS } = require('../miniprogram_npm/@senche/constants/upload');
function photoSections(images, imageKinds, previews) {
  const groups = PHOTO_KINDS.map((name) => ({ name, rows: [] }));
  const older = { name: '未分类图片', rows: [] };
  images.forEach((path, index) => {
    const group = groups.find((item) => item.name === imageKinds?.[index]) || older;
    group.rows.push({ index, src: previews ? previews[index] : path });
  });
  if (older.rows.length) groups.push(older);
  return groups;
}
function previewPhotoGroup(sections, index) {
  const group = sections?.find((item) => item.rows.some((row) => row.index === index));
  const current = group?.rows.find((row) => row.index === index)?.src;
  if (current) wx.previewImage({ current, urls: group.rows.map((row) => row.src).filter(Boolean) });
}
const fileExtensions = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf', 'application/msword': 'doc',
  'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};

function evidenceFile(fileId, mime, index) {
  const type = fileExtensions[mime] || (!mime && /\.(jpe?g|png|webp)$/i.exec(fileId)?.[1]);
  return { fileId, name: '附件 ' + (index + 1) + (type ? '.' + type : '') };
}

async function openSheetDocument(file, active) {
  if (file.url && /\.(png|jpe?g|webp)$/i.test(file.name)) {
    if (active()) wx.previewImage({ urls: [file.url] });
    return;
  }
  const filePath = file.url ? await new Promise((resolve, reject) => wx.downloadFile({
    url: file.url, success(r) {
      if (r.statusCode === 200) resolve(r.tempFilePath);
      else reject(new Error('信息表下载失败，请重新打开'));
    }, fail: reject,
  })) : file.fileId;
  if (!active()) return;
  await new Promise((resolve, reject) => wx.openDocument({
    filePath, fileType: file.name.split('.').pop().toLowerCase(), success: resolve, fail: reject,
  }));
}
function choosePhotoFile(success, fail) {
  wx.chooseMedia({
    count: 1, mediaType: ['image'], sourceType: ['album', 'camera'], sizeType: ['compressed'],
    success: ({ tempFiles }) => {
      const file = tempFiles[0];
      if (!file?.tempFilePath) return fail({ errMsg: '未选择图片' });
      const path = file.tempFilePath;
      success({ path, size: file.size, name: /\.png$/i.test(path) ? '图片.png' : '图片.jpg' });
    },
    fail,
  });
}
Object.assign(module.exports, { choosePhotoFile, PHOTO_KINDS, photoSections, previewPhotoGroup, openSheetDocument, evidenceFile });

// Older snapshots expose only the two-level picker. Matching the seed IDs also preserves a
// selection when the client sees the first snapshot from an upgraded warehouse.
/**
 * @typedef {import('./contracts').CategoryNodeInput} CategoryNodeInput
 * @typedef {import('./contracts').CategoryNode} CategoryNode
 */
/**
 * @param {{ categoryNodes?: CategoryNodeInput[], categories?: { name: string, children: string[] }[] }} snapshot
 * @returns {CategoryNode[]}
 */
function catalogOptions(snapshot) {
  const nodes = snapshot.categoryNodes || (snapshot.categories || []).flatMap((group, i) => {
    const root = { id: 'initial-category-' + i, parentId: '', name: group.name, path: [group.name] };
    return [root, ...group.children.map((name, j) => ({
      id: root.id + '-' + j, parentId: root.id, name, path: [group.name, name],
    }))];
  });
  return nodes.map(node => ({ ...node, parentId: node.parentId || '', label: node.path.join(' / ') }));
}
module.exports.catalogOptions = catalogOptions;

const names = { active: '当前节点', done: '已完成', waiting: '未到达', skipped: '未走' };
const style = { active: 'process', done: 'finish', waiting: 'default', skipped: 'default' };
const tone = { active: 'primary', done: 'success', waiting: 'default', skipped: 'default' };

function item(id, title, state, detail = '', at = '', children = [], routes = [], label = names[state]) {
  return { id, title, state, status: style[state], theme: tone[state], label, detail, at, children, routes };
}

function receiptItem(sample) {
  const quantity = sample.receivedQuantity ?? sample.receipt?.quantity ?? 0;
  const received = Number(quantity) > 0;
  if (sample.deleted) return item('receipt', '收样入库', received ? 'done' : 'skipped');
  if (sample.settled || sample.status === 'stored') return received
    ? item('receipt', '收样入库', 'done', `实收 ${quantity} 件 · 核收已结清`, sample.logisticsVisible ? sample.receipt?.receivedAt : '')
    : item('receipt', '核收结清', 'done', '实收 0 件', '', [], [], '未入库');
  if (received) return item('receipt', '收样入库', 'active', `已收 ${quantity} 件`, '', [], [], '部分入库');
  if (sample.status === 'onsite') return item('receipt', '收样入库', 'active', '', '', [], [], '待管理员收样');
  return item('receipt', '收样入库', 'active', '', '', [], [], sample.status === 'transit' ? '待核收' : '待寄出');
}

function orderedNodes(nodes, transitions) {
  const incoming = new Map(nodes.map(node => [node.id, 0]));
  const edges = new Map(nodes.map(node => [node.id, []]));
  for (const route of transitions) {
    if (route.rework || !edges.has(route.from) || !incoming.has(route.to)) continue;
    incoming.set(route.to, incoming.get(route.to) + 1);
    edges.get(route.from).push(route.to);
  }
  const ordered = [];
  const seen = new Set();
  const queue = nodes.filter(node => incoming.get(node.id) === 0);
  const byId = new Map(nodes.map(node => [node.id, node]));
  for (let index = 0; index < queue.length; index += 1) {
    const node = queue[index];
    ordered.push(node);
    seen.add(node.id);
    for (const next of edges.get(node.id)) {
      const degree = incoming.get(next) - 1;
      incoming.set(next, degree);
      if (!degree) queue.push(byId.get(next));
    }
  }
  return ordered.concat(nodes.filter(node => !seen.has(node.id)));
}

function businessItems(progress) {
  if (!progress?.nodes?.length) return [];
  const { nodes, transitions = [] } = progress;
  const byId = new Map(nodes.map(node => [node.id, node]));
  return orderedNodes(nodes.filter(node => !node.parentId), transitions).map(node => {
    const children = nodes.filter(child => child.parentId === node.id)
      .map(child => item(child.id, child.title, child.status, '', child.at));
    const outbound = transitions.filter(route => route.from === node.id && byId.has(route.to));
    const branches = outbound.length > 1 || node.kind === 'decision'
      ? outbound.map((route, index) => ({ id: `${node.id}-${index}`, title: byId.get(route.to).title, taken: route.taken, rework: route.rework })) : [];
    const approval = node.kind === 'approval';
    const detail = approval && node.status === 'done' && node.approverName ? `审核通过 · ${node.approverName}` : '';
    const label = approval && node.status === 'active' ? '待审核' : undefined;
    return item(node.id, node.title, node.status, detail, node.at, children, branches, label);
  });
}

function sampleProgress(sample, progress, availability = 'missing') {
  if (!sample) return null;
  const warehouse = [
    item('submitted', '提交样品', 'done', '', sample.createdAt),
    receiptItem(sample),
  ];
  const business = businessItems(progress);
  const current = warehouse.concat(business).filter(node => node.state === 'active');
  return {
    warehouse, business, current, reference: !progress, availability,
  };
}

module.exports.sampleProgress = sampleProgress;
