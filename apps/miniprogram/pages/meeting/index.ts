const { beginPageRead, cancelPageRead } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const api = require('../../services/warehouse-api');

type Card = {
  id: string;
  name: string;
  code?: string;
  category?: string;
  spec?: string;
  photos: string[];
  qrPayload?: string;
  decision?: string;
};
type Tap = { currentTarget: { dataset: { id?: string; delta?: string } } };

Page({
  data: {
    dossier: null,
    roster: false,
    loading: true,
    error: '',
    cards: [] as Card[],
    sample: null as Card | null,
    isDetail: false,
    demoIndex: 0,
    demoTotal: 0,
    hasPrevious: false,
    hasNext: false,
  },
  onLoad(options: { id?: string; roster?: string }) {
    this.setData({ roster: options.roster === '1', isDetail: Boolean(options.id) });
    try {
      this.sampleId = options.id ? decodeURIComponent(options.id) : '';
    } catch {
      this.sampleId = null;
    }
  },
  onShow() { return this.refresh(); },
  async refresh() {
    const current = beginPageRead(this);
    this.setData({ loading: true, error: '', cards: [], sample: null, demoTotal: 0 });
    try {
      if (this.sampleId === null) throw new Error('样品链接无效');
      if (this.data.roster) {
        if (!api.callAction) throw new Error('全局上会名单不可用');
        const dossier = await require('../../services/dossier').read('_', 'list', { roster: 'all' });
        if (!current()) return;
        if (!dossier.enabled) throw new Error('全局上会名单不可用');
        wx.setNavigationBarTitle({ title: '上会名单' });
        this.setData({ dossier });
        return;
      }
      const rows: Card[] = await api.meetingSamples(this.sampleId);
      if (!current()) return;
      if (this.sampleId) {
        const previousCards = this.demoCardsFromPreviousPage();
        const demoIndex = previousCards.findIndex(card => card.id === this.sampleId);
        this.setData({
          sample: rows[0],
          demoCards: previousCards,
          demoIndex: Math.max(0, demoIndex),
          demoTotal: previousCards.length,
          hasPrevious: demoIndex > 0,
          hasNext: demoIndex >= 0 && demoIndex + 1 < previousCards.length,
        });
      } else {
        this.setData({ cards: rows });
      }
    } catch (error) {
      if (current()) this.setData({ error: error instanceof Error ? error.message : '读取失败' });
    } finally {
      if (current()) this.setData({ loading: false });
    }
  },
  demoCardsFromPreviousPage(): Card[] {
    if (typeof getCurrentPages !== 'function') return [];
    const pages = getCurrentPages();
    const previous = pages[pages.length - 2];
    return previous?.route === 'pages/meeting/index' && Array.isArray(previous.data.cards) ? previous.data.cards : [];
  },
  open(event: Tap) {
    const id = event.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: '/pages/meeting/index?id=' + encodeURIComponent(id) });
  },
  browse(event: Tap) {
    const delta = Number(event.currentTarget.dataset.delta);
    const cards: Card[] = this.data.demoCards || [];
    const next = this.data.demoIndex + delta;
    const target = cards[next];
    if (!target) return;
    wx.redirectTo({ url: '/pages/meeting/index?id=' + encodeURIComponent(target.id) });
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
    this.setData({ dossier: null, sample: null, cards: [], loading: true, demoCards: [], demoTotal: 0 });
  },
  onUnload() { cancelPageRead(this); },
});
