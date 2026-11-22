const api = require('../../services/warehouse-api');
const { toast, confirm, backToList } = require('../../services/page-utils');
const defaults = () => ({ typeId: '', name: '', brand: '', category: [], spec: '', quantity: '1', supplier: '', cost: '', contact: '', description: '', sellingPoints: '', carrier: '顺丰速运', trackingNo: '', images: [] });
const { choose, guardPage } = require('../../services/page-utils');
// 显式新建用独立选项，与「未选」和「选用已有档案」互斥
const NEW_TYPE = '__new__';
const PLACEHOLDER = '请选择已有规格档案或新建';
const OTHER_SCOPE_HINT = '本机存在其他账号或工作区的待核实寄样提交。切换回原账号并联网后才能核对；本次不会代其提交、重试或结束。';
const newRequestId = () => 'create-' + Date.now() + '-' + Math.random().toString(36).slice(2);

// 以下流程写在模块作用域：页面方法只做入口，内部步骤不经过 guardPage，错误按调用链上抛
// 清理只按槽自己记录的固定范围：账号切换后不得用当前范围清掉原账号的槽
function finishPending(page) {
  const pending = page.data.pending;
  page.setData({ pending: null, requestId: '', reviewToken: '' });
  if (!pending) return;
  try {
    if (typeof api.clearPendingCreate === 'function') api.clearPendingCreate(pending.scope, pending.requestId);
  } catch { toast('样品已登记，本机原号未能清理'); }
}

async function openSaved(page, id, wasNew) {
  page.setData({ id });
  if (wasNew) {
    try { await api.clearDraft(); } catch { toast('样品已保存，旧草稿未能清理'); }
  }
  page.dirty = false; wx.disableAlertBeforeUnload();
  wx.redirectTo({ url: `/pages/sample-detail/index?id=${encodeURIComponent(id)}&saved=1` });
}

// 原号只读核实：成功即处理原寄样，未命中才允许重放或由用户确认结束
async function resolvePending(page) {
  const pending = page.data.pending;
  if (!pending) return false;
  if (pending.phase === 'reviewed') {
    // 服务端已确认上一次调用零写入：同一编号可直接用当前表单内容重发，不必换号也不用重放旧内容
    page.setData({ requestId: pending.requestId });
    return false;
  }
  if (!pending.verifiable) {
    // 旧协议或缺原参数的槽无法安全重放：转人工核对，不当成已拒绝直接重建
    await confirm('原提交无法核实', '本机记录的原编号、协议或冻结参数不完整。请保留原编号并联系样品间核对，本次不要重复提交', '知道了');
    return true;
  }
  if (typeof api.getCreateRequestResult !== 'function') return true;
  let result;
  try { result = await api.getCreateRequestResult(pending.requestId); }
  catch { toast('原编号核查未完成，请稍后重试'); return true; }
  if (result.status === 'committed') {
    finishPending(page);
    if (!result.canOpen) { await confirm('原寄样已登记', '原寄样已登记但当前不可见，请联系样品间核对', '知道了'); return true; }
    await openSaved(page, result.id, true);
    return true;
  }
  if (result.status === 'rejectedFinal') { finishPending(page); toast('上次提交已结束，可重新填写'); return false; }
  if (result.reason === 'unverifiable') {
    await confirm('原提交无法核实', '请保留原编号并联系样品间处理，本次不要重复提交', '知道了');
    return true;
  }
  const picked = await choose('上次寄样提交仍待核实', [
    { label: '原内容重新提交', replay: true },
    { label: '结束原提交并改稿', seal: true },
    { label: '稍后处理', later: true },
  ]);
  if (!picked || picked.later) return true;
  return picked.replay ? replayPending(page) : sealPending(page);
}

// 重放只能沿用冻结参数：冻结内容与候选确认都不重新拼装
async function replayPending(page) {
  const pending = page.data.pending;
  if (!pending || typeof api.saveSample !== 'function') return true;
  let frozen = { fields: pending.fields, intent: pending.intent, review: pending.review || '' };
  for (let round = 0; round < 2; round += 1) {
    let saved;
    try {
      saved = await api.saveSample(frozen.fields, '', pending.requestId, { intent: frozen.intent, review: frozen.review });
    } catch (error) {
      toast(error.message || '原内容未提交，请稍后核对');
      return true;
    }
    if (saved && saved.status === 'needsReview') {
      // 服务端已确认这次调用零写入：可重新核对同名档案，但原号不变
      const confirmed = await recheckFrozen(page, pending, saved);
      if (confirmed === null) return true;
      frozen = { ...frozen, review: confirmed };
      continue;
    }
    if (saved && saved.status === 'rejectedFinal') { finishPending(page); toast('原提交已结束，可重新填写'); return true; }
    if (saved && saved.status === 'committed') {
      finishPending(page);
      if (!saved.canOpen) { await confirm('原寄样已登记', '原寄样已登记但当前不可见，请联系样品间核对', '知道了'); return true; }
      await openSaved(page, saved.id, true);
      return true;
    }
    finishPending(page);
    await openSaved(page, saved.id, true);
    return true;
  }
  toast('同名档案核对未完成，请稍后按原编号核对');
  return true;
}

// 冻结内容的重放只允许「确认是不同款或规格后继续新建」：改选档案属于改内容，必须先结束原提交
async function recheckFrozen(page, pending, result) {
  const picked = await reviewCandidates(page, result, { frozen: true });
  if (!picked || picked === 'selected') return null;
  const token = picked.token;
  if (typeof api.markPendingCreate === 'function') api.markPendingCreate(page.data.workspace, pending.requestId, 'reviewed');
  if (typeof api.savePendingCreate === 'function') {
    try {
      const stored = api.savePendingCreate({
        workspace: page.data.workspace, requestId: pending.requestId, intent: pending.intent,
        review: token, fields: pending.fields, phase: 'reviewed',
      });
      page.setData({ pending: stored, reviewToken: token });
    } catch {
      // 槽不可改写时原号仍在，重放继续沿用刚确认的令牌
      page.setData({ reviewToken: token });
    }
  }
  return token;
}

async function sealPending(page) {
  const pending = page.data.pending;
  if (!pending || typeof api.sealCreateRequest !== 'function') return true;
  const sure = await confirm('结束原提交', '仅在确认原寄样尚未登记时使用。结束后可用新编号重新填写。', '结束原提交');
  if (!sure) return true;
  try {
    const result = await api.sealCreateRequest(pending.requestId);
    if (result.status === 'rejectedFinal') { finishPending(page); toast('原提交已结束，可重新填写'); return false; }
    if (result.status === 'committed') {
      // 建档在竞争中先赢下终态：立即按当前权限处理原寄样，不能再提示「仍未结束」
      finishPending(page);
      if (!result.canOpen) { await confirm('原寄样已登记', '原寄样已登记但当前不可见，请联系样品间核对', '知道了'); return true; }
      await openSaved(page, result.id, true);
      return true;
    }
    toast(result.code === 'CAPACITY' ? '暂时无法结束原提交，请稍后重试' : '原提交仍未结束，请稍后核对');
    return true;
  } catch (error) { toast(error.message || '原提交未结束'); return true; }
}

// 候选只作可见范围内的核对提示；确认后才带上服务端签发的快照继续新建
// 返回 'selected'（改选已有档案）、{token}（继续新建）或 null（取消）
async function reviewCandidates(page, result, options = {}) {
  const rows = Array.isArray(result.candidates) ? result.candidates : [];
  // 已归档或无权的同名档案只提示存在，不提供选用；冻结重放时也不允许改选档案
  const usable = options.frozen ? [] : rows.filter((row) => row.selectable);
  const items = usable.map((row) => ({ label: `${row.name} · ${row.spec || '规格未登记'} · ${row.code} · 可用 ${row.availableQuantity} 件`, typeId: row.id }));
  if (usable.length) items.push({ label: '这是不同规格，继续新建', create: true });
  else if (rows.length) items.push({ label: '同名档案已归档或不可选，继续新建', create: true });
  else items.push({ label: '同名档案已变化，重新核对后继续新建', create: true });
  items.push({ label: '取消', cancel: true });
  const title = result.reason === 'candidatesFound' ? '发现同名规格档案，请核对' : '同名档案或申报资料已变化，请重新核对';
  const picked = await choose(title, items);
  if (!picked || picked.cancel) return null;
  if (picked.typeId) {
    const typeIndex = Math.max(0, page.data.types.findIndex((type) => type.id === picked.typeId));
    page.setData({ typeIndex, typeLabel: page.data.types[typeIndex].name, intent: 'useExisting', reviewToken: '', 'form.typeId': picked.typeId });
    return 'selected';
  }
  page.setData({ intent: 'createNew', reviewToken: result.reviewToken || '', 'form.typeId': '' });
  return { token: result.reviewToken || '' };
}

async function send(page, fields) {
  const creating = !page.data.id;
  const intent = creating ? page.data.intent : '';
  const review = creating && intent === 'createNew' ? page.data.reviewToken || '' : '';
  if (creating && !page.data.requestId) page.setData({ requestId: newRequestId() });
  const requestId = page.data.requestId;
  if (creating && typeof api.savePendingCreate === 'function') {
    // 同步持久化原号与冻结参数：写盘失败直接抛出，没有本机原号就不发送
    const stored = api.savePendingCreate({ workspace: page.data.workspace, requestId, intent, review, fields, phase: 'sent' });
    page.setData({ pending: stored });
  }
  let saved;
  try {
    saved = await api.saveSample(fields, page.data.id, creating ? requestId : '', creating ? { intent, review } : undefined);
  } catch (error) {
    // 服务端明确拒绝（带业务码）说明本次调用未写入：同号可改内容重发；网络或未知结果保持冻结
    if (creating && typeof api.markPendingCreate === 'function' && ['REJECTED', 'ACTION', 'IMAGE'].includes(error && error.code)) {
      const reviewed = api.markPendingCreate(page.data.workspace, requestId, 'reviewed');
      page.setData({ pending: reviewed || page.data.pending });
    }
    throw error;
  }
  if (saved && saved.status === 'needsReview') {
    // 这次回包只说明本次调用未写入，不能代替原号终态：解除冻结可改写，再让用户核对
    if (creating && typeof api.markPendingCreate === 'function') {
      const reviewed = api.markPendingCreate(page.data.workspace, requestId, 'reviewed');
      page.setData({ pending: reviewed || page.data.pending });
    }
    return { review: saved };
  }
  if (saved && saved.status === 'rejectedFinal') { finishPending(page); return {}; }
  if (saved && saved.status === 'committed') {
    finishPending(page);
    if (!saved.canOpen) { await confirm('原寄样已登记', '原寄样已登记但当前不可见，请联系样品间核对', '知道了'); return {}; }
    await openSaved(page, saved.id, creating);
    return {};
  }
  finishPending(page);
  await openSaved(page, saved.id, creating);
  return {};
}

Page(guardPage({
  data: { form: defaults(), loading: true, saving: false, user: {}, id: '', categoryRanges: [], categoryIndexes: [0, 0], carriers: ['顺丰速运', '圆通速递', '京东物流', '中通快递', '申通快递', '韵达快递', '邮政EMS', '其他快递'], unavailable: false, error: '', offline: false, types: [], typeIndex: 0, typeLabel: PLACEHOLDER, locked: false, intent: '', reviewToken: '', pending: null, pendingHint: '', requestId: '', workspace: null },
  async onLoad(options) {
    // 先按本机索引判断是否存在未核实提交：离线只报告存在，不读槽内容、不展示原号
    const marker = typeof api.readPendingMarker === 'function' ? api.readPendingMarker() : { exists: false, count: 0 };
    let state;
    try {
      state = await api.getSnapshot();
    } catch (error) {
      this.setData({
        loading: false, offline: true, pending: null,
        pendingHint: marker.exists ? '存在待核实的寄样提交。联网并确认为同一账号后才能核对原编号。' : '',
        error: marker.exists ? '存在待核实的寄样提交，联网确认同一账号后可核对原编号' : error.message,
      });
      return;
    }
    this.categories = state.categories;
    let form = defaults();
    if (options.id) {
      const result = await api.getSample(options.id);
      if (!result || !result.sample.canEdit) { this.setData({ loading: false, unavailable: true }); return; }
      form = { ...form, ...result.sample, quantity: String(result.sample.quantity) };
      wx.setNavigationBarTitle({ title: '编辑样品' });
    } else {
      const draft = await api.getDraft();
      if (draft && await confirm('发现未提交的草稿', '是否继续上次填写的样品资料？', '继续填写')) form = { ...form, ...draft };
    }
    const parent = Math.max(0, state.categories.findIndex((c) => c.name === form.category[0]));
    const child = Math.max(0, state.categories[parent].children.indexOf(form.category[1]));
    // 已归档或无权的档案不出现在可选列表；正在编辑的寄样仍显示它的原档案
    const usable = (state.types || []).filter((type) => type.selectable !== false || type.id === form.typeId);
    const label = (type) => `${type.name} · ${type.spec || '规格未登记'} · ${type.code}${type.archived ? '（已归档）' : ''}`;
    const types = [{ id: '', name: PLACEHOLDER }]
      .concat(usable.map((type) => ({ id: type.id, name: label(type) })), [{ id: NEW_TYPE, name: '＋ 新建规格档案' }]);
    const typeIndex = Math.max(0, types.findIndex((type) => type.id === (form.typeId || '')));
    // 身份与协议已确认：只有匹配本次范围的槽才能展示与操作；其他范围的槽只报告存在
    const slot = typeof api.readPendingCreate === 'function' ? api.readPendingCreate(state.workspace) : null;
    const otherScope = Boolean(marker.exists) && !slot;
    this.setData({
      user: state.user, types, typeIndex, typeLabel: types[typeIndex].name, intent: form.typeId ? 'useExisting' : '',
      locked: Boolean(options.id && form.status !== 'pending'), form, photoPreviews: form.imageUrls || form.images,
      id: options.id || '', loading: false, workspace: state.workspace || null, pending: slot, pendingHint: otherScope ? OTHER_SCOPE_HINT : '',
      categoryRanges: [state.categories.map((c) => c.name), state.categories[parent].children], categoryIndexes: [parent, child],
    });
    if (slot) await resolvePending(this);
  },
  typeChange(e) {
    const typeIndex = Number(e.detail.value);
    const option = this.data.types[typeIndex];
    const intent = option.id === NEW_TYPE ? 'createNew' : (option.id ? 'useExisting' : '');
    this.setData({ typeIndex, typeLabel: option.name, intent, reviewToken: '', 'form.typeId': option.id === NEW_TYPE ? '' : option.id });
    this.markDirty();
  },
  markDirty() { this.dirty = true; wx.enableAlertBeforeUnload({ message: '样品资料尚未保存，确定离开吗？' }); },
  input(e) { const key = e.currentTarget.dataset.field; this.setData({ [`form.${key}`]: e.detail.value, error: '' }); this.markDirty(); },
  categoryColumn(e) {
    if (e.detail.column === 0) this.setData({ 'categoryRanges[1]': this.categories[e.detail.value].children, categoryIndexes: [e.detail.value, 0] });
  },
  categoryChange(e) { const [p, c] = e.detail.value; this.setData({ categoryIndexes: [p, c], 'form.category': [this.categories[p].name, this.categories[p].children[c]], error: '' }); this.markDirty(); },
  carrierChange(e) { this.setData({ 'form.carrier': this.data.carriers[Number(e.detail.value)] }); this.markDirty(); },
  chooseImages() {
    if (this.data.form.images.length >= 9) return;
    wx.chooseMedia({ count: 9 - this.data.form.images.length, mediaType: ['image'], sourceType: ['album', 'camera'],
      success: async ({ tempFiles }) => {
        try {
        const images = await Promise.all(tempFiles.map((file) => new Promise((resolve, reject) => wx.getFileSystemManager().saveFile({ tempFilePath: file.tempFilePath, success: (result) => resolve(result.savedFilePath), fail: reject }))));
        this.setData({ 'form.images': this.data.form.images.concat(images), photoPreviews: (this.data.photoPreviews || []).concat(images) }); this.markDirty();
        } catch (error) { toast(error.message || '图片保存未完成'); }
      },
      fail: (error) => { if (!/cancel/.test(error.errMsg)) toast('未完成选择，请重新选择图片'); },
    });
  },
  previewImage(e) { wx.previewImage({ current: (this.data.photoPreviews || [])[e.currentTarget.dataset.index], urls: this.data.photoPreviews || [] }); },
  removeImage(e) { this.setData({ 'form.images': this.data.form.images.filter((_, i) => i !== e.currentTarget.dataset.index), photoPreviews: (this.data.photoPreviews || []).filter((_, i) => i !== e.currentTarget.dataset.index) }); this.markDirty(); },
  async saveDraft() { await api.saveDraft(this.data.form); this.dirty = false; wx.disableAlertBeforeUnload(); toast('草稿已保存在本机'); },
  validate() {
    const form = this.data.form;
    if (!form.name.trim()) return '请填写样品名称';
    if (form.category.length !== 2) return '请选择样品分类';
    if (!Number.isInteger(Number(form.quantity)) || Number(form.quantity) < 1) return '寄样数量应为正整数';
    // 新建规格档案必须有可辨认规格：否则同名档案无法由人核对
    if (!this.data.id && this.data.intent === 'createNew' && !form.spec.trim()) return '请填写可辨认规格（如容量、尺寸或型号）';
    if (!form.supplier.trim()) return '请填写厂家名称';
    if (!form.trackingNo.trim()) return '请填写快递单号';
    if (form.cost && (!Number.isFinite(Number(form.cost)) || Number(form.cost) < 0)) return '成本应为不小于 0 的金额';
    return '';
  },
  async submit() {
    if (this.data.saving) return;
    if (this.data.offline) { toast('无法连接云仓库，请检查网络后重试'); return; }
    const error = this.validate();
    if (error) { this.setData({ error }); toast(error); return; }
    const creating = !this.data.id;
    if (creating && !this.data.intent) {
      const message = '请选择已有规格档案；确为新规格时请明确选择「新建规格档案」';
      this.setData({ error: message }); toast(message); return;
    }
    // 旧版云函数没有工作区与建档协议标识：在上传附件之前就挡住，避免「附件已传、建档被后续校验拒绝」
    if (creating && typeof api.savePendingCreate === 'function' && !this.data.workspace) {
      const message = '仓库云函数尚未升级到新版建档协议，请暂停建档并联系管理员';
      this.setData({ error: message }); toast(message); return;
    }
    this.setData({ saving: true, error: '' });
    try {
      // 发出前必须先核对原号：只有服务端确认没有终态才继续用同一编号提交
      if (creating && this.data.pending && this.data.pending.phase !== 'reviewed' && await resolvePending(this)) return;
      const base = { ...this.data.form, supplier: this.data.form.supplier.trim(), trackingNo: this.data.form.trackingNo.trim(), spec: this.data.form.spec.trim(), quantity: Number(this.data.form.quantity) };
      if (api.uploadImages) {
        this.uploaded = this.uploaded || new Map();
        base.images = await api.uploadImages(base.images, this.uploaded);
      }
      for (let attempt = 0; attempt < 4; attempt += 1) {
        // 每次重试都按当前表单重建字段：核对候选可能改选了已有档案
        const fields = { ...base, typeId: this.data.form.typeId, name: this.data.form.name.trim() };
        const outcome = await send(this, fields);
        if (!outcome.review) return;
        const picked = await reviewCandidates(this, outcome.review);
        if (!picked) return;
        if (picked === 'selected') continue;
      }
      this.setData({ error: '候选核对未完成，请稍后重试' });
      toast('候选核对未完成，请稍后重试');
    } finally { this.setData({ saving: false }); }
  },
  goBack: backToList,
}));
