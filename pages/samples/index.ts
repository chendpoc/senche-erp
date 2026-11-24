const api = require('../../services/warehouse-api');
const { toast, confirm, detail, prompt, choose, guardPage } = require('../../services/page-utils');

type PickerEvent = { detail: { value: string | number } };
type CategoryTap = { currentTarget: { dataset: { index: number } } };
type CategoryOption = { label: string; path: string[] };

function categoryDraft(options: CategoryOption[], selected: number) {
  const index = options[selected] ? selected : 0;
  const path = options[index].path;
  const parentIndex = Math.max(0, options.findIndex((option) => option.path.length === 1 && option.path[0] === path[0]));
  const children = options.flatMap((option, childIndex) =>
    option.path.length === 2 && option.path[0] === path[0] ? [{ label: option.path[1], index: childIndex }] : []);
  return { draftCategoryIndex: index, parentIndex, categoryChildren: children };
}

Page(guardPage({
  data: {
    tab: 'library', loading: true, user: {}, counts: {}, samples: [], filtered: [], shelves: [], logs: [],
    keyword: '', status: '', onlyMine: false, categoryIndex: 0, categoryOptions: [{ label: '全部分类', path: [] }], shelfId: '', shelfLabel: '',
    categoryVisible: false, draftCategoryIndex: 0, parentIndex: 0, categoryChildren: [], statusIndex: 0, categoryLabel: '全部分类', emptySummary: '',
    scanVisible: false, logsVisible: false, archivedSamples: [], tasks: [], types: [], unclaimedExceptions: [], archiveVisible: false,
    statuses: [{ value: '', label: '全部' }, { value: 'pending', label: '待寄出' }, { value: 'transit', label: '运输中' }, { value: 'stored', label: '已入库' }],
    tabs: [{ value: 'library', label: '样品库', icon: 'app' }, { value: 'workbench', label: '工作台', icon: 'task' }, { value: 'profile', label: '我的', icon: 'user' }],
  },
  async onShow() { await this.refresh(); },
  async onPullDownRefresh() { try { await this.refresh(); } finally { wx.stopPullDownRefresh(); } },
  async refresh() {
    let state;
    try {
      state = await api.getSnapshot({ thumbnails: true });
    } catch (error) {
      const failure = error as { code?: string; message?: string };
      const accessDenied = ['MEMBERSHIP', 'IDENTITY'].includes(failure.code || '');
      this.setData({ user: {}, users: [], samples: [], filtered: [], tasks: [], logs: [], archivedSamples: [],
        loading: false, accessDenied, error: failure.message || '无法连接云仓库' });
      return;
    }
    const categoryOptions: CategoryOption[] = [{ label: '全部分类', path: [] }];
    state.categories.forEach((c) => {
      categoryOptions.push({ label: c.name, path: [c.name] });
      c.children.forEach((child) => categoryOptions.push({ label: `${c.name} / ${child}`, path: [c.name, child] }));
    });
    const oldCategory = this.data.categoryOptions[this.data.categoryIndex]?.label;
    const categoryIndex = Math.max(0, categoryOptions.findIndex((option) => option.label === oldCategory));
    const categoryParents = categoryOptions.flatMap((option, index) => option.path.length < 2 ? [{ label: option.label, index }] : []);
    this.setData({ ...state, error: '', accessDenied: false, isCloud: Boolean(api.isCloud), loading: false, categoryOptions, categoryParents, categoryIndex,
      ...categoryDraft(categoryOptions, categoryIndex), pendingReceive: state.samples.filter((s) => s.status === 'transit'), myTransit: state.samples.filter((s) => s.ownerId === state.user.id && s.status === 'transit') });
    this.applyFilters();
  },
  applyFilters() {
    const { samples, keyword, status, categoryOptions, categoryIndex, onlyMine, user, shelfId } = this.data;
    const query = keyword.trim().toLowerCase();
    const category = (categoryOptions[categoryIndex] || categoryOptions[0]).path;
    const source = shelfId && user.role === 'admin' ? samples.concat(this.data.archivedSamples || []) : samples;
    const filtered = source.filter((s) => {
      const text = [s.name, s.code, s.brand, s.supplier, s.ownerName, s.trackingNo, s.typeCode].join(' ').toLowerCase();
      return (!query || text.includes(query)) && (!status || s.status === status) && (!onlyMine || s.ownerId === user.id) && category.every((c, i) => s.category[i] === c) && (!shelfId || (s.units || []).some((u) => u.status === 'stored' && u.shelfId === shelfId));
    });
    const statusIndex = Math.max(0, this.data.statuses.findIndex((option) => option.value === status));
    const filters = [category.length && '分类「' + category.join(' / ') + '」', status && '状态「' + this.data.statuses[statusIndex].label + '」',
      onlyMine && '仅看我的', shelfId && '货架「' + this.data.shelfLabel + '」'].filter(Boolean);
    const emptySummary = [filters.join('、'), query ? '未找到匹配「' + keyword.trim() + '」的样品记录（共 0 条）' : '共 0 条样品记录'].filter(Boolean).join('，');
    const categoryLabel = category.length ? '分类：' + category[category.length - 1] : '全部分类';
    this.setData({ filtered, statusIndex, hasFilters: Boolean(query || filters.length), categoryLabel, emptySummary });
  },
  changeTab(e) { this.setTab(e.currentTarget.dataset.tab); },
  setTab(tab: 'library' | 'workbench' | 'profile') {
    this.setData({ tab });
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },
  search(e) { this.setData({ keyword: e.detail.value }); this.applyFilters(); },
  changeStatus(e) { this.setData({ status: e.currentTarget.dataset.status }); this.applyFilters(); },
  pickStatus(e: PickerEvent) {
    const selected = this.data.statuses[Number(e.detail.value)];
    if (!selected) return;
    this.setData({ status: selected.value });
    this.applyFilters();
  },
  changeCategory(e: PickerEvent) { this.setData({ categoryIndex: Number(e.detail.value) }); this.applyFilters(); },
  openCategories() {
    this.setData({ ...categoryDraft(this.data.categoryOptions, this.data.categoryIndex), categoryVisible: true });
  },
  stageCategory(e: CategoryTap) {
    this.setData(categoryDraft(this.data.categoryOptions, Number(e.currentTarget.dataset.index)));
  },
  closeCategories() { this.setData({ categoryVisible: false }); },
  applyCategory() {
    if (!this.data.categoryVisible) return;
    this.setData({ categoryVisible: false, categoryIndex: this.data.draftCategoryIndex });
    this.applyFilters();
  },
  toggleMine() { this.setData({ onlyMine: !this.data.onlyMine }); this.applyFilters(); },
  resetFilters() { this.setData({ keyword: '', status: '', onlyMine: false, categoryIndex: 0, shelfId: '', shelfLabel: '' }); this.applyFilters(); },
  openSample(e) { detail(e.detail?.id || e.currentTarget.dataset.id); },
  addSample() { wx.navigateTo({ url: '/pages/sample-form/index' }); },
  receive() { wx.navigateTo({ url: '/pages/sample-receive/index' }); },
  showStatus(e) { this.resetFilters(); this.setData({ status: e.currentTarget.dataset.status }); this.applyFilters(); this.setTab('library'); },
  showMine() { this.resetFilters(); this.setData({ onlyMine: true }); this.applyFilters(); this.setTab('library'); },
  openShelf(e) {
    const shelf = this.data.shelves.find((s) => s.id === e.currentTarget.dataset.id);
    if (!shelf) return;
    this.resetFilters(); this.setData({ shelfId: shelf.id, shelfLabel: `${shelf.area} · ${shelf.name}`, scanVisible: false }); this.applyFilters(); this.setTab('library');
  },
  openScan() { this.setData({ scanVisible: true }); },
  closeScan() { this.setData({ scanVisible: false }); },
  async demoScanSample(e) { const id = e.currentTarget.dataset.id; await api.logScan(id); this.closeScan(); detail(id); },
  realScan() {
    wx.scanCode({
      scanType: ['qrCode'],
      success: async ({ result }) => {
        try { await this.resolveInput(result); } catch (error) { toast(error.message); }
      },
      fail: (error) => { if (!/cancel/.test(error.errMsg)) toast('扫码未完成，请使用下方演示码'); },
    });
  },
  openMembership() { wx.navigateTo({ url: '/pages/membership/index' }); },
  async switchRole() {
    const selected = await choose('演示身份',this.data.users.filter((u) => u.active !== false).map((u) => ({label:u.name + ' · ' + (u.role === 'admin' ? '管理员' : '买手'),id:u.id})));
    if (!selected) return;
    await api.switchUser(selected.id); this.resetFilters(); await this.refresh(); toast('演示身份已切换');
  },
  showLogs() { this.setData({ logsVisible: true }); },
  closeLogs() { this.setData({ logsVisible: false }); },
  toggleArchive() { this.setData({ archiveVisible: !this.data.archiveVisible }); },
  async manageUsers() {
    if (api.isCloud) {
      wx.navigateTo({ url: '/pages/membership/index?mode=admin' });
      return;
    }
    const mode = await choose('人员管理', [{ label: '登记微信成员', id: 'add' }, { label: '交接并停用人员', id: 'handover' }]);
    if (!mode) return;
    if (mode.id === 'add') {
      const name = await prompt('人员姓名'); if (!name) return;
      const role = await choose('角色', [{label:'买手',id:'buyer'},{label:'管理员',id:'admin'}]); if (!role) return;
      await api.addUser({ name, role: role.id, department: '内部人员' });
    } else {
      const users = this.data.users.filter((u) => u.active !== false);
      const from = await choose('选择停用人员', users.filter((u) => u.id !== this.data.user.id).map((u) => ({label:u.name,id:u.id}))); if (!from) return;
      const to = await choose('选择接任人', users.filter((u) => u.id !== from.id).map((u) => ({label:u.name,id:u.id}))); if (!to) return;
      if (!await confirm('确认交接并停用', '记录和未解决异常一并交接，历史提交人保持不变。')) return;
      await api.handoverUser(from.id,to.id);
    }
    await this.refresh(); toast('人员信息已更新');
  },
  async unclaimed() {
    const carrier = await prompt('未知包裹：快递公司'); if (!carrier) return;
    const trackingNo = await prompt('快递单号'); if (!trackingNo) return;
    const note = await prompt('待认领问题说明'); if (!note) return;
    const who = await choose('指定负责人',this.data.users.filter((u) => u.active !== false).map((u) => ({label:u.name,id:u.id}))); if (!who) return;
    await api.openUnclaimedParcel({carrier,trackingNo,note,assigneeId:who.id}); await this.refresh();
  },
  async claimParcel(e) {
    const id = e.currentTarget.dataset.id;
    const ex = this.data.unclaimedExceptions.find((x) => x.id === id);
    const candidates = this.data.samples.concat(this.data.archivedSamples || []).filter((x) => x.parcelId === ex.parcelId);
    const sample = await choose('关联同包裹寄样记录',candidates.map((x) => ({label:x.name + ' · ' + x.code,id:x.id})));
    if (!sample) { toast('请先新增同快递公司及运单的寄样记录'); return; }
    await api.linkParcelException(id,sample.id); detail(sample.id);
  },
  async taskOpen(e) {
    const task = this.data.tasks.find((x) => x.id === e.currentTarget.dataset.id);
    if (!task) return;
    if (task.sampleId) detail(task.sampleId);
    else if (this.data.user.role === 'admin') await this.claimParcel({currentTarget:{dataset:{id:task.exceptionId}}});
    else { const note = await prompt('追加包裹认领跟进说明'); if (note) { await api.addExceptionNote(task.exceptionId,note); await this.refresh(); } }
  },
  async findCode() { const code = await prompt('输入类型、单件、寄样或货架编号'); if (code) await this.resolveInput(code); },
  async resolveInput(code) {
    const result = await api.resolveCode(code);
    if (!result) { toast('未找到对应编号'); return; }
    this.closeScan();
    if (result.sampleId) { wx.navigateTo({url:'/pages/sample-detail/index?id=' + encodeURIComponent(result.sampleId) + (result.unitId ? '&unitId=' + encodeURIComponent(result.unitId) : '')}); return; }
    if (result.shelfId) { this.openShelf({currentTarget:{dataset:{id:result.shelfId}}}); return; }
    const rows = result.samples || [];
    const selected = await choose('合集在库 ' + ((result.type || {}).stockQuantity || 0) + ' 件',rows.map((x) => ({label:x.name + ' · ' + x.code,id:x.id})));
    if (selected) detail(selected.id);
  },
  async resetData() { if (await confirm('重置演示数据', '将重置 V1.4 本地演示样品与操作记录，原版数据和草稿保留。', '重置')) { await api.reset(); this.resetFilters(); await this.refresh(); toast('演示数据已重置'); } },
}));
