const api = require('../../services/mock-api');
const { toast, confirm, backToList } = require('../../services/page-utils');
Page({
  data: { loading: true, sample: null, tab: 'archive', user: {}, logs: [], busy: false, cardVisible: false, codeVisible: false, sellingPoints: [], tabs: [{ value: 'archive', label: '样品档案' }, { value: 'logistics', label: '寄样物流' }, { value: 'history', label: '操作记录' }] },
  onLoad(options) { this.id = options.id; if (options.saved) toast('样品资料已保存'); },
  async onShow() { await this.refresh(); },
  async refresh() {
    const result = await api.getSample(this.id);
    if (!result) { this.setData({ loading: false, sample: null }); return; }
    const { sample } = result;
    const timeline = [];
    if (sample.receipt) timeline.push({ title: '已签收入库', text: `${sample.receipt.receiver} · 实收 ${sample.receipt.quantity} 件 · ${sample.shelfName}`, time: sample.receipt.receivedAt });
    if (sample.status !== 'pending') {
      timeline.push({ title: sample.receipt ? '样品间已签收' : '运输中', text: sample.receipt ? '包裹已送达样品间' : '包裹正在运送至样品间，请留意收货通知', time: sample.receipt ? sample.receipt.receivedAt : '预计 1–2 天送达（演示）' });
      timeline.push({ title: '已寄出', text: `${sample.carrier}已揽收`, time: sample.shippedAt });
    }
    timeline.push({ title: '待寄出', text: `${sample.ownerName}已填报寄样信息`, time: sample.createdAt });
    this.setData({ ...result, timeline, loading: false, sellingPoints: String(sample.sellingPoints || '').split(/[；;\n]+/).map((s) => s.trim()).filter(Boolean) });
  },
  changeTab(e) { this.setData({ tab: e.currentTarget.dataset.tab }); },
  edit() { wx.navigateTo({ url: `/pages/sample-form/index?id=${encodeURIComponent(this.id)}` }); },
  receive() { wx.navigateTo({ url: `/pages/sample-receive/index?id=${encodeURIComponent(this.id)}` }); },
  async ship() {
    if (this.data.busy || !await confirm('确认样品已寄出', `${this.data.sample.carrier} ${this.data.sample.trackingNo}\n确认后状态更新为「运输中」。`, '确认寄出')) return;
    this.setData({ busy: true });
    try { await api.shipSample(this.id); await this.refresh(); this.setData({ tab: 'logistics' }); toast('已记录寄出'); } finally { this.setData({ busy: false }); }
  },
  async remove() {
    if (this.data.busy || !await confirm('删除样品', '将从样品库移除此档案，编号和操作记录仍会保留。', '删除')) return;
    this.setData({ busy: true });
    try { await api.deleteSample(this.id); wx.reLaunch({ url: '/pages/samples/index' }); } finally { this.setData({ busy: false }); }
  },
  copyCode() { wx.setClipboardData({ data: this.data.sample.code }); },
  copyTracking() { wx.setClipboardData({ data: this.data.sample.trackingNo }); },
  previewImage(e) { wx.previewImage({ current: this.data.sample.images[e.currentTarget.dataset.index], urls: this.data.sample.images }); },
  openCard() { this.setData({ cardVisible: true }); },
  closeCard() { this.setData({ cardVisible: false }); },
  copyCard() { const s = this.data.sample; wx.setClipboardData({ data: `${s.name}\n${s.brand}\n${s.code}\n${this.data.sellingPoints.map((p, i) => `${i + 1}. ${p}`).join('\n')}` }); },
  openCode() { this.setData({ codeVisible: true }); },
  closeCode() { this.setData({ codeVisible: false }); },
  goBack: backToList,
});
