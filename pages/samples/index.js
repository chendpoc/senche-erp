const api = require('../../services/mock-api');
const { toast, confirm, detail } = require('../../services/page-utils');
Page({
  data: {
    tab: 'library', loading: true, user: {}, counts: {}, samples: [], filtered: [], shelves: [], logs: [],
    keyword: '', status: '', onlyMine: false, categoryIndex: 0, categoryOptions: [{ label: '全部分类', path: [] }], shelfId: '', shelfLabel: '',
    scanVisible: false, logsVisible: false,
    statuses: [{ value: '', label: '全部' }, { value: 'pending', label: '待寄出' }, { value: 'transit', label: '运输中' }, { value: 'stored', label: '已入库' }],
    tabs: [{ value: 'library', label: '样品库', icon: 'app' }, { value: 'workbench', label: '工作台', icon: 'task' }, { value: 'profile', label: '我的', icon: 'user' }],
  },
  async onShow() { await this.refresh(); },
  async onPullDownRefresh() { try { await this.refresh(); } finally { wx.stopPullDownRefresh(); } },
  async refresh() {
    const state = await api.getSnapshot();
    const categoryOptions = [{ label: '全部分类', path: [] }];
    state.categories.forEach((c) => {
      categoryOptions.push({ label: c.name, path: [c.name] });
      c.children.forEach((child) => categoryOptions.push({ label: `${c.name} / ${child}`, path: [c.name, child] }));
    });
    this.setData({ ...state, loading: false, categoryOptions, pendingReceive: state.samples.filter((s) => s.status === 'transit'), myTransit: state.samples.filter((s) => s.ownerId === state.user.id && s.status === 'transit') });
    this.applyFilters();
  },
  applyFilters() {
    const { samples, keyword, status, categoryOptions, categoryIndex, onlyMine, user, shelfId } = this.data;
    const query = keyword.trim().toLowerCase();
    const category = categoryOptions[categoryIndex].path;
    const filtered = samples.filter((s) => {
      const text = [s.name, s.code, s.brand, s.supplier, s.ownerName, s.trackingNo].join(' ').toLowerCase();
      return (!query || text.includes(query)) && (!status || s.status === status) && (!onlyMine || s.ownerId === user.id) && category.every((c, i) => s.category[i] === c) && (!shelfId || (s.receipt && s.receipt.shelfId === shelfId));
    });
    this.setData({ filtered, hasFilters: Boolean(query || status || onlyMine || categoryIndex || shelfId) });
  },
  changeTab(e) { this.setData({ tab: e.currentTarget.dataset.tab }); wx.pageScrollTo({ scrollTop: 0, duration: 0 }); },
  search(e) { this.setData({ keyword: e.detail.value }); this.applyFilters(); },
  changeStatus(e) { this.setData({ status: e.currentTarget.dataset.status }); this.applyFilters(); },
  changeCategory(e) { this.setData({ categoryIndex: Number(e.detail.value) }); this.applyFilters(); },
  toggleMine() { this.setData({ onlyMine: !this.data.onlyMine }); this.applyFilters(); },
  resetFilters() { this.setData({ keyword: '', status: '', onlyMine: false, categoryIndex: 0, shelfId: '', shelfLabel: '' }); this.applyFilters(); },
  openSample(e) { detail(e.detail.id || e.currentTarget.dataset.id); },
  addSample() { wx.navigateTo({ url: '/pages/sample-form/index' }); },
  receive() { wx.navigateTo({ url: '/pages/sample-receive/index' }); },
  showStatus(e) { this.resetFilters(); this.setData({ tab: 'library', status: e.currentTarget.dataset.status }); this.applyFilters(); },
  showMine() { this.resetFilters(); this.setData({ tab: 'library', onlyMine: true }); this.applyFilters(); },
  openShelf(e) {
    const shelf = this.data.shelves.find((s) => s.id === e.currentTarget.dataset.id);
    if (!shelf) return;
    this.resetFilters(); this.setData({ tab: 'library', shelfId: shelf.id, shelfLabel: `${shelf.area} · ${shelf.name}`, scanVisible: false }); this.applyFilters();
  },
  openScan() { this.setData({ scanVisible: true }); },
  closeScan() { this.setData({ scanVisible: false }); },
  async demoScanSample(e) { const id = e.currentTarget.dataset.id; await api.logScan(id); this.closeScan(); detail(id); },
  realScan() {
    wx.scanCode({
      scanType: ['qrCode'],
      success: async ({ result }) => {
        const code = result.replace(/^SENCHE:(SAMPLE|SHELF):/, '');
        const sample = this.data.samples.find((s) => s.code === code);
        if (sample) { await api.logScan(sample.id); this.closeScan(); detail(sample.id); return; }
        const shelf = this.data.shelves.find((s) => s.code === code);
        if (shelf) { this.openShelf({ currentTarget: { dataset: { id: shelf.id } } }); return; }
        toast('未找到对应样品或货架');
      },
      fail: (error) => { if (!/cancel/.test(error.errMsg)) toast('扫码未完成，请使用下方演示码'); },
    });
  },
  switchRole() {
    wx.showActionSheet({ itemList: this.data.users.map((u) => `${u.name} · ${u.role === 'admin' ? '管理员' : '买手'}`), success: async ({ tapIndex }) => { await api.switchUser(this.data.users[tapIndex].id); this.resetFilters(); await this.refresh(); toast('演示身份已切换'); } });
  },
  showLogs() { this.setData({ logsVisible: true }); },
  closeLogs() { this.setData({ logsVisible: false }); },
  demos() { wx.navigateTo({ url: '/pages/home/home' }); },
  async resetData() { if (await confirm('重置演示数据', '将清除本机新增样品、草稿和操作记录，恢复初始演示数据。', '重置')) { await api.reset(); this.resetFilters(); await this.refresh(); toast('演示数据已重置'); } },
});
