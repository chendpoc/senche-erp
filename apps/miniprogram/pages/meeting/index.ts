const { beginPageRead, cancelPageRead } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const api = require('../../services/warehouse-api');

type Card = {id: string; name: string; photos: string[]};
type Tap = {currentTarget: {dataset: {id: string}}};

Page({
  data: { dossier:null, roster:false,loading: true, error: '', cards: [], sample: null, isDetail: false },
  onLoad(options: {id?: string;roster?:string}) {
    this.setData({ roster:options.roster==='1', isDetail: Boolean(options.id) });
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
      if(this.data.roster && api.callAction){
        const dossier=await require('../../services/dossier').read('_','list',{roster:'all'});
        if(!current())return;
        if (dossier.enabled) {
          wx.setNavigationBarTitle({ title: '上会名单' });
          this.setData({ dossier });
          return;
        }
      }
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
    this.setData({ dossier: null, sample: null, cards: [], loading: true });
  },
  onUnload() { cancelPageRead(this); },
});
