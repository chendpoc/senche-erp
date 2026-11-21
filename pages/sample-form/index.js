const api = require('../../services/mock-api');
const { toast, confirm, backToList } = require('../../services/page-utils');
const defaults = () => ({ name: '', brand: '', category: [], quantity: '1', supplier: '', cost: '', contact: '', description: '', sellingPoints: '', carrier: '顺丰速运', trackingNo: '', images: [] });
Page({
  data: { form: defaults(), loading: true, saving: false, user: {}, id: '', categoryRanges: [], categoryIndexes: [0, 0], carriers: ['顺丰速运', '圆通速递', '京东物流', '中通快递', '申通快递', '韵达快递', '邮政EMS', '其他快递'], unavailable: false, error: '' },
  async onLoad(options) {
    const state = await api.getSnapshot();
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
    this.setData({ user: state.user, form, id: options.id || '', loading: false, categoryRanges: [state.categories.map((c) => c.name), state.categories[parent].children], categoryIndexes: [parent, child] });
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
        const images = await Promise.all(tempFiles.map((file) => new Promise((resolve, reject) => wx.getFileSystemManager().saveFile({ tempFilePath: file.tempFilePath, success: (result) => resolve(result.savedFilePath), fail: reject }))));
        this.setData({ 'form.images': this.data.form.images.concat(images) }); this.markDirty();
      },
      fail: (error) => { if (!/cancel/.test(error.errMsg)) toast('未完成选择，请重新选择图片'); },
    });
  },
  previewImage(e) { wx.previewImage({ current: this.data.form.images[e.currentTarget.dataset.index], urls: this.data.form.images }); },
  removeImage(e) { this.setData({ 'form.images': this.data.form.images.filter((_, i) => i !== e.currentTarget.dataset.index) }); this.markDirty(); },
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
    const error = this.validate();
    if (error) { this.setData({ error }); toast(error); return; }
    this.setData({ saving: true, error: '' });
    try {
      const fields = { ...this.data.form, name: this.data.form.name.trim(), supplier: this.data.form.supplier.trim(), trackingNo: this.data.form.trackingNo.trim(), quantity: Number(this.data.form.quantity) };
      const saved = await api.saveSample(fields, this.data.id);
      if (!this.data.id) await api.clearDraft();
      this.dirty = false; wx.disableAlertBeforeUnload();
      wx.redirectTo({ url: `/pages/sample-detail/index?id=${encodeURIComponent(saved.id)}&saved=1` });
    } finally { this.setData({ saving: false }); }
  },
  goBack: backToList,
});
