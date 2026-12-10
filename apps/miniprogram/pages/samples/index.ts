const { withAuthGuard } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { permissionCode } = require('../../miniprogram_npm/@senche/constants/permissions');
const api = require('../../services/warehouse-api');
const { phoneAuthorizationMessage, cameraAttempt, recordResolvedScan, toast, confirm, detail, prompt, choose, guardPage, catalogOptions, isAdmissionDenied, resumableScan, withScanIntent, takeRedirectedScan, detailQuery } = require('../../services/page-utils');

type PickerEvent = { detail: { value: string | number } };
type CategoryTap = { currentTarget: { dataset: { index: number } } };
type CategoryOption = { id: string; parentId: string; name: string; label: string; path: string[] };

type PhoneCallback = { code?: string; errno?: number | string; errMsg?: string; encryptedData?: string; iv?: string };

function categoryDraft(options: CategoryOption[], selected: number) {
  const index = options[selected] ? selected : 0;
  const ancestors = [];
  let cursor = index;
  while (cursor > 0) {
    ancestors.unshift({ label: options[cursor].name, index: cursor });
    cursor = options.findIndex(node => node.id === options[cursor].parentId);
  }
  const columns = [0, ...ancestors.map(node => node.index)].map((parent, depth) => ({
    parent,
    active: ancestors[depth]?.index ?? (depth === 0 ? 0 : -1),
    choices: options.flatMap((node, child) =>
      child && node.parentId === options[parent].id ? [{ label: node.name, index: child }] : []),
  })).filter(column => column.choices.length);
  return { draftCategoryIndex: index, categoryTrail: ancestors, categoryColumns: columns.slice(-3) };
}

Page(guardPage({
  data: {
    access: { categories: false, shelves: false, members: false, export: false, create: false },
    accessDenied: false, canAuthorizePhone: false, authorizingPhone: false, error: '',
    presentationMode: false, savingPresentationMode: false,
    tab: 'library', quickId: '', quickSample: null, quickError: '', loading: true, user: {}, counts: {}, samples: [], filtered: [], batchGroups: [], styleRows: [], individualBatches: [], expandedType: '', expandedBatches: [], shelves: [], logs: [],
    keyword: '', status: '', relationIndex: 0, relations: ['全部人员', '我提报的', '我负责的'], includeArchived: false, categoryIndex: 0, categoryOptions: [{ id: '', parentId: '', name: '全部分类', label: '全部分类', path: [] }], shelfId: '', shelfLabel: '',
    categoryVisible: false, draftCategoryIndex: 0, categoryColumns: [], statusIndex: 0, categoryLabel: '全部分类', emptySummary: '',
    sensitivePolicy: null, numberPrefixes: null, scanVisible: false, logsVisible: false, archivedSamples: [], tasks: [], types: [], unclaimedExceptions: [], archiveVisible: false,
    statuses: [{ value: '', label: '全部' }, { value: 'pending', label: '待寄出' }, { value: 'transit', label: '运输中' }, { value: 'stored', label: '已入库' }, { value: 'onsite', label: '现场提报 · 未入库' }],
    tabs: [{ value: 'library', label: '样品库', icon: 'app' }, { value: 'workbench', label: '工作台', icon: 'task' }, { value: 'profile', label: '我的', icon: 'user' }],
  },
  onLoad(options: { id?: string; unitId?: string; resumeScan?: string } = {}) {
    this.returnScan = takeRedirectedScan(options.resumeScan);
    this.returnDetail = detailQuery(options.id, options.unitId);
  },
  onHide() {
    this.libraryHidden = true;
    this.previousStyle = { id: this.data.expandedType, member: this.data.user.id };
    this.closeQuickSample();
    this.refreshRevision = (this.refreshRevision || 0) + 1;
    // Keep the active camera lookup while the native scanner is in the foreground.
    this.setData({ loading: true, scanVisible: false, categoryVisible: false, sensitivePolicy: null, samples: [], filtered: [], batchGroups: [], styleRows: [], individualBatches: [], expandedType: '', expandedBatches: [], archivedSamples: [],
      pendingReceive: [], myTransit: [], logs: [], logsVisible: false, archiveVisible: false });
  },
  async onShow() { this.libraryHidden = false; await this.refresh(); },
  onUnload() { this.unloaded = true; this.activeLookup = null; this.pendingCamera = null; },
  async onPullDownRefresh() { try { await this.refresh(); } finally { wx.stopPullDownRefresh(); } },
  clearWarehouse(failure) {
    this.previousStyle = null;
    this.refreshRevision = (this.refreshRevision || 0) + 1;
    const camera = this.pendingCamera;
    if (failure.code === 'PHONE_REQUIRED' && camera && this.activeLookup === camera.lookup) {
      this.returnScan = resumableScan(camera.result, camera.attempt.memberId, camera.attempt);
    } else if (isAdmissionDenied(failure.code) && failure.code !== 'PHONE_REQUIRED') this.returnScan = null;
    this.closeQuickSample();
    this.activeLookup = null;
    this.pendingCamera = null;
    this.setData({ user: {}, sensitivePolicy: null, numberPrefixes: null, users: [], demoPersonas: [], samples: [], filtered: [], batchGroups: [], styleRows: [], individualBatches: [], expandedType: '', expandedBatches: [], tasks: [], logs: [], archivedSamples: [],
      counts: {}, shelves: [], types: [], parcels: [], unclaimedExceptions: [], pendingReceive: [], myTransit: [], workspace: null,
      scanVisible: false, categoryVisible: false, logsVisible: false, archiveVisible: false, tab: 'library',
      keyword: '', relationIndex: 0, includeArchived: false, shelfId: '', shelfLabel: '', status: '', categoryIndex: 0, categoryColumns: [], categoryTrail: [],
      categoryOptions: [{ id: '', parentId: '', name: '全部分类', label: '全部分类', path: [] }],
      loading: false, accessDenied: isAdmissionDenied(failure.code), canAuthorizePhone: failure.code === 'PHONE_REQUIRED',
      error: failure.code === 'PHONE_REQUIRED' ? '请授权微信手机号，以核对仓库访问白名单。' : (failure.message || '无法连接云仓库') });
  },
  async authorizePhone(event) {
    if (this.data.authorizingPhone || !this.data.canAuthorizePhone) return;
    const result: PhoneCallback = event.detail || {};
    const code = result.code;
    if (typeof code !== 'string' || !code.trim()) {
      this.setData({ error: phoneAuthorizationMessage(result) });
      return;
    }
    this.setData({ authorizingPhone: true, error: '' });
    try {
      await api.loginPhone(code);
      if (!this.unloaded) await this.refresh();
    } catch (error) {
      if (this.unloaded || this.libraryHidden) return;
      if (error.code === 'MEMBERSHIP' || error.code === 'IDENTITY') this.clearWarehouse(error);
      else this.setData({ error: error.message || '手机号登录失败，请重试。' });
    } finally {
      if (!this.unloaded) this.setData({ authorizingPhone: false });
    }
  },
  async refresh() {
    if (this.libraryHidden) return;
    if (this.data.quickId) this.closeQuickSample();
    const revision = this.refreshRevision = (this.refreshRevision || 0) + 1;
    let state;
    try {
      state = await api.getSnapshot({ thumbnails: true });
    } catch (error) {
      if (this.unloaded || revision !== this.refreshRevision) return;
      this.clearWarehouse(error);
      return;
    }
    if (this.unloaded || revision !== this.refreshRevision) return;
    this.closeQuickSample();
    const categoryOptions: CategoryOption[] = [{ id: '', parentId: '', name: '全部分类', label: '全部分类', path: [] }, ...catalogOptions(state)];
    const matchCategory = (index: number) => categoryOptions.findIndex(option => option.id === this.data.categoryOptions[index]?.id);
    const categoryIndex = Math.max(0, matchCategory(this.data.categoryIndex));
    const draftIndex = this.data.categoryVisible ? matchCategory(this.data.draftCategoryIndex) : categoryIndex;
    const allowed = withAuthGuard(api, state);
    const admin = state.user.role === 'admin';
    const access = { tasks: allowed(permissionCode.workflowNodeSubmit, false) || allowed(permissionCode.workflowNodeApprove, false), categories: allowed(permissionCode.warehouseCategoryManage, admin), shelves: allowed(permissionCode.warehouseShelfManage, admin),
      members: allowed(permissionCode.sysUserManage, admin), export: allowed(permissionCode.sampleExportXlsx, admin && state.user.sampleExport) || allowed(permissionCode.excelTemplateDownload, false),
      create: allowed(permissionCode.sampleRecordCreate, true) };
    const candidates = state.samples.filter(sample => ['pending', 'transit', 'stored', 'sealed'].includes(sample.status));
    let pendingReceive = candidates.filter(sample => Number(sample.remainingQuantity) > 0);
    if (typeof api.getSample === 'function') {
      try {
        const detailed = await Promise.all(candidates.map(sample => api.getSample(sample.id)));
        if (this.unloaded || revision !== this.refreshRevision) return;
        pendingReceive = detailed.map(result => result.sample).filter(sample => Number(sample.remainingQuantity) > 0);
      } catch (error) {
        if (!this.unloaded && revision === this.refreshRevision) this.clearWarehouse(error);
        return;
      }
    }
    this.setData({ ...state, access, demoPersonas: api.isCloud ? [] : state.demoPersonas || [], presentationMode: state.presentationMode === true, batchGroups: state.batchGroups || [], sensitivePolicy: state.sensitivePolicy || null, numberPrefixes: state.numberPrefixes || null, error: '', accessDenied: false, canAuthorizePhone: false, isCloud: Boolean(api.isCloud), loading: false, categoryOptions, categoryIndex,
      ...categoryDraft(categoryOptions, draftIndex < 0 ? categoryIndex : draftIndex), pendingReceive,
      myTransit: pendingReceive.filter(sample => sample.ownerId === state.user.id) });
    if (this.data.shelfId) {
      const shelf = state.shelves.find(item => item.id === this.data.shelfId);
      this.setData({ shelfId: shelf?.id || '', shelfLabel: shelf?.name || '' });
      if (!shelf) toast('货架已删除');
    }
    if (this.previousStyle) {
      this.setData({ expandedType: this.previousStyle.member === state.user.id ? this.previousStyle.id : '' });
      this.previousStyle = null;
    }
    this.applyFilters();
    if (this.returnDetail) {
      const query = this.returnDetail;
      this.returnDetail = '';
      wx.navigateTo({ url: '/pages/sample-detail/index?' + query, fail: () => {
        this.returnDetail = query;
        toast('未能打开样品详情，请刷新重试');
      } });
    }
    const scan = this.returnScan;
    this.returnScan = null;
    if (scan && scan.memberId === state.user.id) await this.resolveInput(scan.code, this.beginLookup(), scan.attempt);
    await this.finishCamera();
  },
  applyFilters() {
    const { samples, keyword, status, categoryOptions, categoryIndex, relationIndex, user, shelfId } = this.data;
    const query = keyword.trim().toLowerCase();
    const category = (categoryOptions[categoryIndex] || categoryOptions[0]).path;
    const includeHistory = user.role === 'admin' && (this.data.includeArchived || shelfId);
    const source = includeHistory ? samples.concat(this.data.archivedSamples || []) : samples;
    const eligible = source.filter(s => (!status || s.status === status) &&
      (relationIndex !== 1 || s.submitterId === user.id) && (relationIndex !== 2 || s.ownerId === user.id) &&
      category.every((c, i) => s.category[i] === c) &&
      (!shelfId || (s.units || []).some(u => u.status === 'stored' && u.shelfId === shelfId)));
    const batches = new Map(eligible.map(sample => [sample.id, sample] as const));
    const types = new Map(this.data.types.map(type => [type.id, type] as const));
    const matches = fields => !query || fields.join(' ').toLowerCase().includes(query);
    const matchesBatch = s => matches([s.name, s.code, s.brand, s.supplier, s.ownerName, s.trackingNo]);
    const groupedIds = new Set();
    const matchingIds = new Set();
    const styleRows = [];
    let expandedBatches = [];
    for (const group of this.data.batchGroups) {
      const type = types.get(group.typeId);
      if (!type) continue;
      const rows = group.batchIds.map(id => batches.get(id)).filter(Boolean);
      for (const row of rows) groupedIds.add(row.id);
      const hits = matches([type.name, type.code, type.spec]) ? rows : rows.filter(matchesBatch);
      if (!hits.length) continue;
      for (const hit of hits) matchingIds.add(hit.id);
      styleRows.push({ id: type.id, name: type.name, code: type.code, spec: type.spec, selectable: type.selectable === true, count: rows.length });
      if (type.id === this.data.expandedType) expandedBatches = rows;
    }
    const individualBatches = eligible.filter(s => !groupedIds.has(s.id) && matchesBatch(s));
    for (const sample of individualBatches) matchingIds.add(sample.id);
    const filtered = eligible.filter(s => matchingIds.has(s.id));
    const statusIndex = Math.max(0, this.data.statuses.findIndex((option) => option.value === status));
    const filters = [category.length && '分类「' + category.join(' / ') + '」', status && '状态「' + this.data.statuses[statusIndex].label + '」',
      relationIndex && this.data.relations[relationIndex], this.data.includeArchived && '含归档', shelfId && '货架「' + this.data.shelfLabel + '」'].filter(Boolean);
    const emptySummary = [filters.join('、'), query ? '未找到匹配「' + keyword.trim() + '」的样品记录（共 0 条）' : '共 0 条样品记录'].filter(Boolean).join('，');
    const categoryLabel = category.length ? '分类：' + category[category.length - 1] : '全部分类';
    this.setData({ filtered, styleRows, individualBatches, expandedType: expandedBatches.length ? this.data.expandedType : '', expandedBatches, statusIndex, hasFilters: Boolean(query || filters.length), categoryLabel, emptySummary });
  },
  changeTab(e) { this.setTab(e.currentTarget.dataset.tab); },
  setTab(tab: 'library' | 'workbench' | 'profile') {
    this.setData({ tab });
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },
  search(e) { this.setData({ keyword: e.detail.value }); this.applyFilters(); },
  pickStatus(e: PickerEvent) {
    const selected = this.data.statuses[Number(e.detail.value)];
    if (!selected) return;
    this.setData({ status: selected.value });
    this.applyFilters();
  },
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
  pickRelation(e: PickerEvent) { this.setData({ relationIndex: Number(e.detail.value) }); this.applyFilters(); },
  toggleHistory() {
    if (this.data.user.role !== 'admin') return;
    this.setData({ includeArchived: !this.data.includeArchived }); this.applyFilters();
  },
  toggleStyle(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ expandedType: this.data.expandedType === id ? '' : id }); this.applyFilters();
  },
  resetFilters() { this.setData({ keyword: '', status: '', relationIndex: 0, includeArchived: false, categoryIndex: 0, shelfId: '', shelfLabel: '' }); this.applyFilters(); },
  openLibrarySample(e) {
    if (this.data.user.role !== 'admin') return this.openSample(e);
    return this.loadQuickSample(e.detail?.id || e.currentTarget.dataset.id);
  },
  async loadQuickSample(id: string) {
    const member = this.data.user;
    if (!id || member.role !== 'admin' || this.libraryHidden) return;
    const request = this.quickRequest = {};
    this.setData({ quickId: id, quickSample: null, quickError: '' });
    try {
      const { sample, user } = await api.getSample(id);
      if (request !== this.quickRequest || this.unloaded || this.data.user.id !== member.id || this.data.user.role !== 'admin') return;
      if (user?.role !== 'admin' || user.active === false || user.id !== member.id || sample?.id !== id) {
        this.setData({ quickError: '当前身份无法查看此档案' });
        return;
      }
      const privateVisible = this.data.user.sensitiveView === true && user.sensitiveView === true && sample.sensitiveVisible === true;
      this.setData({ quickSample: {
        name: sample.name, code: sample.code, status: sample.status, statusLabel: sample.statusLabel,
        image: (sample.imageUrls || [])[0] || sample.thumbnailUrl || '',
        tracking: sample.logisticsVisible && sample.trackingNo ? [sample.carrier, sample.trackingNo].filter(Boolean).join(' · ') : '',
        category: (sample.category || []).join(' / '), quantity: sample.quantity,
        submitter: sample.submitterName, at: sample.createdAt, points: sample.sellingPoints || sample.description,
        privateVisible, cost: privateVisible ? sample.cost : '', contact: privateVisible ? sample.contact : '',
        canEdit: sample.canEdit && !sample.deleted, canReceive: sample.canReceive && !sample.deleted,
      } });
    } catch (error) {
      if (request === this.quickRequest && !this.unloaded) this.setData({ quickError: error.message || '无法读取样品档案' });
    }
  },
  retryQuickSample() { return this.loadQuickSample(this.data.quickId); },
  closeQuickSample(e?) {
    if (e?.detail?.visible === true) return;
    this.quickRequest = null;
    if (this.data.quickId) this.setData({ quickId: '', quickSample: null, quickError: '' });
  },
  openSample(e) { detail(e.detail?.id || e.currentTarget.dataset.id); },
  addSample() { wx.navigateTo({ url: '/pages/sample-form/index?first=1' }); },
  appendBatch(e) {
    const id = e.currentTarget.dataset.id;
    if (this.data.expandedType === id && this.data.styleRows.some(row => row.id === id && row.selectable)) {
      wx.navigateTo({ url: '/pages/sample-form/index?typeId=' + encodeURIComponent(id) });
    }
  },
  receive() { wx.navigateTo({ url: '/pages/sample-receive/index' }); },
  showStatus(e) { this.resetFilters(); this.setData({ status: e.currentTarget.dataset.status }); this.applyFilters(); this.setTab('library'); },
  showMine() { this.resetFilters(); this.setData({ relationIndex: 2 }); this.applyFilters(); this.setTab('library'); },
  openShelf(e) {
    const shelf = this.data.shelves.find((s) => s.id === e.currentTarget.dataset.id);
    if (!shelf) return;
    this.resetFilters(); this.setData({ shelfId: shelf.id, shelfLabel: shelf.name, scanVisible: false }); this.applyFilters(); this.setTab('library');
  },
  openScan() { this.activeLookup = null; this.pendingCamera = null; this.setData({ scanVisible: true }); },
  closeScan() { this.activeLookup = null; this.pendingCamera = null; this.setData({ scanVisible: false }); },
  beginLookup() {
    const lookup = {};
    this.activeLookup = lookup;
    return lookup;
  },
  async demoScanSample(e) {
    const id = e.currentTarget.dataset.id;
    const lookup = this.beginLookup();
    try { await api.logScan(id); }
    catch (error) { if (this.activeLookup === lookup) throw error; return; }
    if (this.activeLookup !== lookup) return;
    this.closeScan(); detail(id);
  },
  realScan() {
    const attempt = cameraAttempt(this.data.user.id);
    const lookup = this.beginLookup();
    wx.scanCode({
      scanType: ['qrCode'],
      success: ({ result }) => {
        if (this.activeLookup !== lookup) return;
        this.pendingCamera = { lookup, attempt, result };
        return this.finishCamera();
      },
      fail: (error) => { if (this.activeLookup === lookup && !/cancel/.test(error.errMsg)) toast('扫码未完成，请使用下方演示码'); },
    });
  },
  finishCamera() {
    const camera = this.pendingCamera;
    if (!camera || this.libraryHidden || this.data.loading) return;
    this.pendingCamera = null;
    if (this.activeLookup === camera.lookup && camera.attempt.memberId === this.data.user.id) {
      return this.resolveInput(camera.result, camera.lookup, camera.attempt);
    }
  },
  async switchRole() {
    const selected = await choose('演示身份',this.data.demoPersonas.filter((u) => u.active !== false).map((u) => ({label:u.name + ' · ' + (u.role === 'admin' ? '管理员' : (u.role === 'internalBuyer' ? '内部买手' : '外部买手')),id:u.id})));
    if (!selected) return;
    await api.switchUser(selected.id); this.resetFilters(); await this.refresh(); toast('演示身份已切换');
  },
  showLogs() { this.setData({ logsVisible: true }); },
  closeLogs() { this.setData({ logsVisible: false }); },
  toggleArchive() { this.setData({ archiveVisible: !this.data.archiveVisible }); },
  async togglePresentationMode() {
    if (this.data.loading || this.data.user.role !== 'admin' || this.data.savingPresentationMode) return;
    this.setData({ savingPresentationMode: true });
    try {
      await api.setPresentationMode(!this.data.presentationMode);
    } finally {
      if (!this.unloaded) {
        await this.refresh();
        if (!this.unloaded) this.setData({ savingPresentationMode: false });
      }
    }
  },
  async toggleSensitiveLock() {
    const policy = this.data.sensitivePolicy;
    if (this.data.user.role !== 'admin' || this.changingPrivacy || !policy) return;
    if (policy.locked && !policy.canRestore) { toast('恢复查看需要原有的敏感查看授权'); return; }
    this.changingPrivacy = true;
    try {
      const locked = !policy.locked;
      const title = locked ? '暂停保密资料查看' : '恢复按原授权查看';
      const detail = locked ? '所有成员将无法查看成本、供货联系人和保密原件。' : '仅已单独获准的在用管理员可查看保密资料。';
      if (!await confirm(title, detail)) return;
      try { await api.setSensitiveLock(locked, policy.locked); }
      finally { await this.refresh(); }
      toast('保密设置已更新');
    } finally { this.changingPrivacy = false; }
  },
  async editNumberPrefix() {
    const rules = this.data.numberPrefixes;
    if (this.data.user.role !== 'admin' || !rules || this.changingPrefix) return;
    this.changingPrefix = true;
    try {
      const field = await choose('编号规则', [
        { kind: 'sample', label: '寄样编号 · ' + rules.sample },
        { kind: 'type', label: '规格合集编号 · ' + rules.type },
      ]);
      if (!field) return;
      const current = rules[field.kind];
      const value = await prompt('修改新建编号前缀', '1–12 位字母或数字，以字母开头', current);
      if (!value || value.toUpperCase() === current) return;
      try { await api.setNumberPrefix(field.kind, current, value.toUpperCase()); }
      finally { await this.refresh(); }
      toast('编号前缀已更新');
    } finally { this.changingPrefix = false; }
  },
  async manageUsers() {
    if (api.isCloud) {
      wx.navigateTo({ url: '/pages/membership/index?mode=admin' });
      return;
    }
    const mode = await choose('人员管理', [{ label: '登记微信成员', id: 'add' }, { label: '交接并停用人员', id: 'handover' }]);
    if (!mode) return;
    if (mode.id === 'add') {
      const name = await prompt('人员姓名'); if (!name) return;
      const role = await choose('角色', [{label:'外部买手',id:'buyer'},{label:'内部买手',id:'internalBuyer'},{label:'管理员',id:'admin'}]); if (!role) return;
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
    const who = await choose('指定负责人',this.data.users.filter((u) => u.active !== false && (u.role === 'admin' || u.role === 'internalBuyer')).map((u) => ({label:u.name,id:u.id}))); if (!who) return;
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
    else toast('该包裹待仓库管理员关联样品');
  },
  async findCode() {
    const lookup = this.beginLookup();
    const code = await prompt('输入类型、单件、寄样或货架编号');
    if (code && this.activeLookup === lookup) await this.resolveInput(code, lookup);
  },
  async resolveInput(code, lookup = this.beginLookup(), attempt = null) {
    const withIntent = run => withScanIntent(this, code, attempt, this.data.user.id, () => this.activeLookup === lookup, run);
    let result;
    try { result = await withIntent(() => api.usesRbac?.() ? api.scanWarehouseCode(code,this.data.presentationMode) : api.resolveCode(code)); }
    catch (error) { if (this.activeLookup === lookup) throw error; return; }
    if (this.activeLookup !== lookup) return;
    if (!result) { toast('未找到对应编号'); return; }
    if (result.kind === 'blocked') { wx.showModal({title:'样品扫码',content:result.message,showCancel:false}); return; }
    if (result.presentation) { wx.navigateTo({url:'/pages/product-card/index?code='+encodeURIComponent(code)}); return; }
    if (result.kind === 'deletedShelf') { toast('货架已删除'); return; }
    if (attempt) {
      try { await withIntent(() => recordResolvedScan(api, attempt, result)); }
      catch (error) { if (this.activeLookup === lookup) toast('扫码记录未确认，请重新扫码'); return; }
      if (this.activeLookup !== lookup) return;
    }
    this.setData({ scanVisible: false });
    if (result.sampleId) { wx.navigateTo({url:'/pages/sample-detail/index?id=' + encodeURIComponent(result.sampleId) + (result.unitId ? '&unitId=' + encodeURIComponent(result.unitId) : '')}); return; }
    if (result.shelfId) {
      if (this.data.shelves.some(shelf => shelf.id === result.shelfId)) {
        this.openShelf({currentTarget:{dataset:{id:result.shelfId}}});
      } else {
        wx.navigateTo({url: '/pages/shelves/index?id=' + encodeURIComponent(result.shelfId)});
      }
      return;
    }
    const rows = result.samples || [];
    const selected = await choose('合集在库 ' + ((result.type || {}).stockQuantity || 0) + ' 件',rows.map((x) => ({label:x.name + ' · ' + x.code,id:x.id})));
    if (selected && this.activeLookup === lookup) detail(selected.id);
  },
  async resetData() { if (await confirm('重置演示数据', '将重置 V1.4 本地演示样品与操作记录，原版数据和草稿保留。', '重置')) { await api.reset(); this.resetFilters(); await this.refresh(); toast('演示数据已重置'); } },
}));
