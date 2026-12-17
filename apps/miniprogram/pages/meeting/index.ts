const { beginPageRead, cancelPageRead } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { preparationLabels } = require('../../miniprogram_npm/@senche/constants/sample-status');
const api = require('../../services/warehouse-api');

type Status = 'ready' | 'preparing';
type Card = {id: string; name: string; status: Status; photos: string[]};
type Tap = {currentTarget: {dataset: {status: Status; id: string}}};

Page({
  data: { readyLabel: preparationLabels.ready, loading: true, error: '', cards: [], sample: null, status: 'ready' },
  onLoad(options: {id?: string}) {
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
      else {
        this.rows = rows;
        this.filter(this.data.status);
      }
    } catch (error) {
      if (current()) this.setData({ error: error instanceof Error ? error.message : '读取失败' });
    } finally {
      if (current()) this.setData({ loading: false });
    }
  },
  select(event: Tap) { this.filter(event.currentTarget.dataset.status); },
  filter(status: Status) {
    this.setData({ status, cards: this.rows.filter((row: Card) => row.status === status) });
  },
  open(event: Tap) {
    wx.navigateTo({ url: '/pages/meeting/index?id=' + encodeURIComponent(event.currentTarget.dataset.id) });
  },
  onHide() {
    cancelPageRead(this);
    this.rows = [];
    this.setData({ sample: null, cards: [], loading: true });
  },
  onUnload() { cancelPageRead(this); },
});
