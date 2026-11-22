const api = require('../../services/warehouse-api');
const { toast, confirm, backToList } = require('../../services/page-utils');
const defaults = () => ({ typeId: '', name: '', brand: '', category: [], quantity: '1', supplier: '', cost: '', contact: '', description: '', sellingPoints: '', carrier: '顺丰速运', trackingNo: '', images: [] });
const { prompt, choose, guardPage } = require('../../services/page-utils');
// 显式新建用独立选项，与「未选」和「选用已有档案」互斥
const NEW_TYPE = '__new__';
const PLACEHOLDER = '请选择已有规格档案或新建';
const newRequestId = () => 'create-' + Date.now() + '-' + Math.random().toString(36).slice(2);

// 以下流程写在模块作用域：页面方法只做入口，内部步骤不经过 guardPage，错误按调用链上抛
function finishPending(page) {
  const pending = page.data.pending;
  if (!pending) { page.setData({ requestId: '', reviewToken: '' }); return; }
  try {
    if (typeof api.clearPendingCreate === 'function') api.clearPendingCreate(pending.requestId);
  } catch { toast('样品已登记，本机原号未能清理'); }
  page.setData({ pending: null, requestId: '', reviewToken: '' });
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
  if (!pending || typeof api.getCreateRequestResult !== 'function') return false;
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

async function replayPending(page) {
  const pending = page.data.pending;
  if (!pending || typeof api.saveSample !== 'function') return true;
  try {
    // 原样重放冻结参数：不重新上传、不改内容，编号与协议保持原样
    const saved = await api.saveSample(pending.fields, '', pending.requestId, { intent: pending.intent, review: pending.review || '' });
    if (saved && saved.status === 'needsReview') { toast('原内容需重新核对候选，请先结束原提交再重新填写'); return true; }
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
  } catch (error) {
    toast(error.message || '原内容未提交，请稍后核对');
    return true;
  }
}

async function sealPending(page) {
  const pending = page.data.pending;
  if (!pending || typeof api.sealCreateRequest !== 'function') return true;
  const sure = await confirm('结束原提交', '仅在确认原寄样尚未登记时使用。结束后可用新编号重新填写。', '结束原提交');
  if (!sure) return true;
  try {
    const result = await api.sealCreateRequest(pending.requestId);
    if (result.status === 'rejectedFinal') { finishPending(page); toast('原提交已结束，可重新填写'); return false; }
    toast(result.code === 'CAPACITY' ? '暂时无法结束原提交，请稍后重试' : '原提交仍未结束，请稍后核对');
    return true;
  } catch (error) { toast(error.message || '原提交未结束'); return true; }
}

// 候选只作可见范围内的核对提示；确认后才带上服务端签发的快照继续新建
async function reviewCandidates(page, result) {
  const items = result.candidates.map((row) => ({ label: `${row.name} · ${row.code} · 可用 ${row.availableQuantity} 件`, typeId: row.id }));
  items.push({ label: '这是不同规格，继续新建', create: true }, { label: '取消', cancel: true });
  const picked = await choose(result.reason === 'candidatesChanged' ? '候选已变化，请重新核对' : '发现同名规格档案，请核对', items);
  if (!picked || picked.cancel) return false;
  if (picked.typeId) {
    const typeIndex = Math.max(0, page.data.types.findIndex((type) => type.id === picked.typeId));
    page.setData({ typeIndex, typeLabel: page.data.types[typeIndex].name, intent: 'useExisting', reviewToken: '', 'form.typeId': picked.typeId });
    return true;
  }
  page.setData({ intent: 'createNew', reviewToken: result.reviewToken, 'form.typeId': '' });
  return true;
}

async function send(page, fields) {
  const creating = !page.data.id;
  const intent = creating ? page.data.intent : '';
  const review = creating && intent === 'createNew' ? page.data.reviewToken || '' : '';
  if (creating && !page.data.requestId) page.setData({ requestId: newRequestId() });
  const requestId = page.data.requestId;
  if (creating && typeof api.savePendingCreate === 'function') {
    // 同步持久化原号与冻结参数：写盘失败直接抛出，没有本机原号就不发送
    api.savePendingCreate({ workspace: page.data.workspace, requestId, intent, review, fields });
    page.setData({ pending: { requestId, intent, review, fields } });
  }
  const saved = await api.saveSample(fields, page.data.id, creating ? requestId : '', creating ? { intent, review } : undefined);
  if (saved && saved.status === 'needsReview') return { review: saved };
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
  data: { form: defaults(), loading: true, saving: false, user: {}, id: '', categoryRanges: [], categoryIndexes: [0, 0], carriers: ['顺丰速运', '圆通速递', '京东物流', '中通快递', '申通快递', '韵达快递', '邮政EMS', '其他快递'], unavailable: false, error: '', offline: false, types: [], typeIndex: 0, typeLabel: PLACEHOLDER, locked: false, intent: '', reviewToken: '', pending: null, requestId: '', workspace: null },
  async onLoad(options) {
    // 先按本机配置定位未决槽，再联网验证身份：断网时仍能认出有未核实的原号，但不展示其内容
    const pending = typeof api.readPendingCreate === 'function' ? api.readPendingCreate() : null;
    if (pending) this.setData({ pending });
    let state;
    try {
      state = await api.getSnapshot();
    } catch (error) {
      // 身份未确认：只报告「有未核实的提交」，不展示原号内容
      this.setData({ loading: false, offline: true, pending: pending ? { ...pending, hidden: true } : null, error: pending ? '存在待核实的寄样提交，联网确认同一账号后可核对原编号' : error.message });
      return;
    }
    if (typeof api.rememberWorkspace === 'function') api.rememberWorkspace(state);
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
    const types = [{ id: '', name: PLACEHOLDER }]
      .concat((state.types || []).map((type) => ({ id: type.id, name: `${type.name} · ${type.code}` })), [{ id: NEW_TYPE, name: '＋ 新建规格档案' }]);
    const typeIndex = Math.max(0, types.findIndex((type) => type.id === (form.typeId || '')));
    this.setData({
      user: state.user, types, typeIndex, typeLabel: types[typeIndex].name, intent: form.typeId ? 'useExisting' : '',
      locked: Boolean(options.id && form.status !== 'pending'), form, photoPreviews: form.imageUrls || form.images,
      id: options.id || '', loading: false, workspace: state.workspace || null,
      categoryRanges: [state.categories.map((c) => c.name), state.categories[parent].children], categoryIndexes: [parent, child],
    });
    if (pending) await resolvePending(this);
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
    this.setData({ saving: true, error: '' });
    try {
      // 发出前必须先核对原号：只有服务端确认没有终态才继续用同一编号提交
      if (creating && this.data.pending && await resolvePending(this)) return;
      const base = { ...this.data.form, supplier: this.data.form.supplier.trim(), trackingNo: this.data.form.trackingNo.trim(), quantity: Number(this.data.form.quantity) };
      if (api.uploadImages) {
        this.uploaded = this.uploaded || new Map();
        base.images = await api.uploadImages(base.images, this.uploaded);
      }
      for (let attempt = 0; attempt < 4; attempt += 1) {
        // 每次重试都按当前表单重建字段：核对候选可能改选了已有档案
        const fields = { ...base, typeId: this.data.form.typeId, name: this.data.form.name.trim() };
        const outcome = await send(this, fields);
        if (!outcome.review) return;
        if (!await reviewCandidates(this, outcome.review)) return;
      }
      this.setData({ error: '候选核对未完成，请稍后重试' });
      toast('候选核对未完成，请稍后重试');
    } finally { this.setData({ saving: false }); }
  },
  goBack: backToList,
}));
