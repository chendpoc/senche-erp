const { beginPageRead, cancelPageRead } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const api = require('../../services/warehouse-api');

type Card = {id: string; name: string; photos: string[]};
type Tap = {currentTarget: {dataset: {id: string}}};

Page({
  data: { loading: true, error: '', cards: [], sample: null, isDetail: false },
  onLoad(options: {id?: string}) {
    this.setData({ isDetail: Boolean(options.id) });
    try {
      this.sampleId = options.id ? decodeURIComponent(options.id) : '';
    } catch {
      this.sampleId = null;
    }
  },
  onShow() { return this.refresh(); },
  async refresh() {
    const current = beginPageRead(this);
    this.setData({ loading: true, error: '', cards: [], sample: null });
    try {
      if (this.sampleId === null) throw new Error('样品链接无效');
      const rows: Card[] = await api.meetingSamples(this.sampleId);
      if (!current()) return;
      if (this.sampleId) this.setData({ sample: rows[0] });
      else this.setData({ cards: rows });
    } catch (error) {
      if (current()) this.setData({ error: error instanceof Error ? error.message : '读取失败' });
    } finally {
      if (current()) this.setData({ loading: false });
    }
  },
  open(event: Tap) {
    wx.navigateTo({ url: '/pages/meeting/index?id=' + encodeURIComponent(event.currentTarget.dataset.id) });
  },
  returnToList() {
    const pages = getCurrentPages();
    if (pages[pages.length - 2]?.route === 'pages/meeting/index') {
      wx.navigateBack();
    } else {
      wx.redirectTo({ url: '/pages/meeting/index' });
    }
  },
  exit() {
    const pages = getCurrentPages();
    const start = pages.findIndex(page => page.route === 'pages/meeting/index');
    if (start > 0) {
      wx.navigateBack({ delta: pages.length - start, fail: () => wx.reLaunch({ url: '/pages/samples/index' }) });
    } else {
      wx.reLaunch({ url: '/pages/samples/index' });
    }
  },
  onHide() {
    cancelPageRead(this);
    this.setData({ sample: null, cards: [], loading: true });
  },
  onUnload() { cancelPageRead(this); },
});
