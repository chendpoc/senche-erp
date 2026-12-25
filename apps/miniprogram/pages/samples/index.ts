const { shelfStock } = require('../../services/shelf-stock');
const { beginPageRead, cancelPageRead, withAuthGuard } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { permissionCode } = require('../../miniprogram_npm/@senche/constants/permissions');
const api = require('../../services/warehouse-api');
const todoApi = require('../../services/todo-api');
const { sampleListStage, sampleListStageOptions, sampleStageMatches, sampleReceiptCandidate } = require('../../miniprogram_npm/@senche/constants/sample-status');
const { cameraAttempt, recordResolvedScan, toast, confirm, detail, prompt, choose, guardPage, catalogOptions, isAdmissionDenied, resumableScan, withScanIntent, takeRedirectedScan, detailQuery, accessLost, listReadError } = require('../../services/page-utils');

const { todoBuckets, todoBucketLabels, emptyTodoOverview, pageTitle, profileRole, libraryCell, categoryDraft } = require('./view');
import type { CategoryOption, CategoryTap, PickerEvent } from './view';

Page(guardPage({
  data: {
    dossier:null, libraryPage: 0, libraryPages: 0, loadingAll: false, librarySummary: '共 0 个样品',
    access: { categories: false, shelves: false, members: false, export: false, create: false, archive: false, meeting: false, supplier: false },
    accessDenied: false, error: '', profileComplete: true,
    presentationMode: false,
    tab: 'library', navbarTitle: '样品库', profileRole: '外部买手', quickId: '', quickSample: null, quickError: '', loading: true, user: {}, counts: {}, samples: [], filtered: [], batchGroups: [], styleRows: [], individualBatches: [], expandedType: '', expandedBatches: [], shelves: [], logs: [],
    keyword: '', status: '', stage: '', stageIndex: 0, stageOptions: [{ value: '', label: '全部阶段' }], relationIndex: 0, relations: ['全部人员', '我提报的', '我负责的'], archiveScopeIndex: 0, categoryIndex: 0, categoryOptions: [{ id: '', parentId: '', name: '全部分类', label: '全部分类', path: [] }], shelfId: '', shelfLabel: '',
    archiveScopes: ['未归档', '已归档', '全部样品'], filterTags: [],
    filterVisible: false, categoryVisible: false, draftCategoryIndex: 0, categoryColumns: [], categoryTrail: [],
    draftStage: '', draftStatus: '', draftRelationIndex: 0, draftArchiveScopeIndex: 0, draftFilterCount: 0, applyFilterLabel: '确定',
    statusIndex: 0, categoryLabel: '全部分类', emptySummary: '',
    scanVisible: false, logsVisible: false, archivedSamples: [], tasks: [], types: [],
    todoStatus: 'loading', todoError: '', todoBucket: '', todoBuckets,
    todoOverview: emptyTodoOverview(), workflowRows: [], todoCount: null,
    profileCounts: { mine: null, submitted: null },
    statuses: [{ value: '', label: '全部' }, { value: 'pending', label: '待寄出' }, { value: 'transit', label: '运输中' }, { value: 'stored', label: '已入库' }, { value: 'onsite', label: '现场提报 · 未入库' }],
  },
  onLoad(options: { id?: string; unitId?: string; resumeScan?: string; tab?: string } = {}) {
    const requestedTab = options.tab || '';
    const tab = ['library', 'todo', 'profile'].includes(requestedTab) ? requestedTab : 'library';
    this.todoReadHost = {};
    this.setData({ tab, navbarTitle: pageTitle(tab) });
    const app = typeof getApp === 'function' && getApp();
    if (app?.librarySession) {
      this.launchSession = app.librarySession;
      app.librarySession = null;
    }
    this.returnScan = takeRedirectedScan(options.resumeScan);
    this.returnDetail = detailQuery(options.id, options.unitId);
  },
  onHide() {
    clearTimeout(this.searchTimer);
    if (this.todoReadHost) cancelPageRead(this.todoReadHost);
    this.libraryHidden = true;
    this.libraryLabels = null;
    this.previousStyle = { id: this.data.expandedType, member: this.data.user.id };
    this.closeQuickSample();
    this.refreshRevision = (this.refreshRevision || 0) + 1;
    // Keep the active camera lookup while the native scanner is in the foreground.
    this.setData({ loading: true, user: {}, scanVisible: false, categoryVisible: false, filterVisible: false, sensitivePolicy: null, samples: [], filtered: [], batchGroups: [], styleRows: [], individualBatches: [], expandedType: '', expandedBatches: [], archivedSamples: [],
      pendingReceive: [], logs: [], logsVisible: false, todoStatus: 'loading', todoError: '', todoOverview: emptyTodoOverview(), workflowRows: [], todoCount: null });
  },
  async onShow() { this.libraryHidden = false; await this.loadLibrary(this.data.libraryPage || 1); },
  onUnload() {
    clearTimeout(this.searchTimer);
    if (this.todoReadHost) cancelPageRead(this.todoReadHost);
    this.unloaded = true;
    this.activeLookup = null;
    this.pendingCamera = null;
    this.cameraLookup = null;
  },
  async onPullDownRefresh() { try { await this.loadLibrary(1, false, true); } finally { wx.stopPullDownRefresh(); } },
  clearWarehouse(failure) {
    this.previousStyle = null;
    if (this.todoReadHost) cancelPageRead(this.todoReadHost);
    this.refreshRevision = (this.refreshRevision || 0) + 1;
    const camera = this.pendingCamera;
    if (failure.code === 'INVITE_REQUIRED' && camera && this.activeLookup === camera.lookup) {
      this.returnScan = resumableScan(camera.result, camera.attempt.memberId, camera.attempt);
    } else if (isAdmissionDenied(failure.code) && failure.code !== 'INVITE_REQUIRED') this.returnScan = null;
    this.closeQuickSample();
    this.activeLookup = null;
    this.pendingCamera = null;
    this.cameraLookup = null;
    this.libraryLabels = null;
    this.setData({ dossier:null, libraryPage: 0, libraryPages: 0, loadingAll: false, user: {}, access: { categories: false, shelves: false, members: false, export: false, create: false, archive: false, meeting: false, supplier: false }, sensitivePolicy: null, numberPrefixes: null, users: [], demoPersonas: [], samples: [], filtered: [], batchGroups: [], styleRows: [], individualBatches: [], expandedType: '', expandedBatches: [], tasks: [], logs: [], archivedSamples: [],
      counts: {}, shelves: [], types: [], parcels: [], pendingReceive: [], workspace: null,
      scanVisible: false, categoryVisible: false, filterVisible: false, logsVisible: false, tab: 'library', navbarTitle: '样品库', profileRole: '外部买手', filterTags: [],
      todoStatus: 'loading', todoError: '', todoOverview: emptyTodoOverview(), workflowRows: [], todoCount: null, profileCounts: { mine: null, submitted: null },
      keyword: '', stage: '', stageIndex: 0, stageOptions: [{ value: '', label: '全部阶段' }], relationIndex: 0, archiveScopeIndex: 0, shelfId: '', shelfLabel: '', status: '', categoryIndex: 0, categoryColumns: [], categoryTrail: [],
      categoryOptions: [{ id: '', parentId: '', name: '全部分类', label: '全部分类', path: [] }],
      loading: false, accessDenied: isAdmissionDenied(failure.code),
      error: failure.message || '无法连接云仓库' });
  },
  noop() {},
  openAdmission() {
    wx.reLaunch({ url: '/pages/auth-gate/index' });
  },
  openProfile() {
    wx.navigateTo({ url: '/pages/profile/index' });
  },
  needsFullLibrary() {
    const d = this.data;
    return d.tab !== 'library' || Boolean(d.archiveScopeIndex || d.shelfId);
  },
  libraryFilters() {
    const { keyword, status, stage, relationIndex, categoryOptions, categoryIndex } = this.data;
    const path = categoryOptions[categoryIndex]?.path || [];
    const today = new Date();
    return {
      q: keyword.trim(), status, stage, relation: relationIndex,
      today: [today.getFullYear(), today.getMonth() + 1, today.getDate()].join('-'),
      ...(path.length ? { categories: categoryOptions.filter(option =>
        path.every((name, i) => option.path[i] === name)).map(option => option.id) } : {}),
    };
  },
  async turnLibrary(e) {
    const page = Number(e.currentTarget.dataset.page);
    if (this.data.loading || this.data.loadingAll || page < 1 || page > this.data.libraryPages) return;
    this.setData({ loading: true });
    await this.loadLibrary(page, true);
    if (!this.libraryHidden && !this.unloaded) wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },
  refresh() { return this.loadLibrary(1); },
  async loadLibrary(page: number, reuse = false, fresh = false) {
    clearTimeout(this.searchTimer);
    if (this.libraryHidden) return;
    if (this.data.quickId) this.closeQuickSample();
    const revision = this.refreshRevision = (this.refreshRevision || 0) + 1;
    let state;
    let profileComplete = this.data.profileComplete;
    try {
      const workbench = api.isCloud && api.getWorkbench && this.data.tab !== 'library';
      const libraryPage = api.isCloud && api.getLibraryPage && !this.needsFullLibrary();
      if (!reuse && typeof api.getProfile === 'function') {
        const parallel = (libraryPage || workbench) && typeof api.startSession === 'function';
        const verifying = parallel ? (this.launchSession || api.startSession()) : null;
        this.launchSession = null;
        if (!api.sessionReady?.()) await verifying;
        if (this.unloaded || revision !== this.refreshRevision) return;
        const [profile, firstPage] = await Promise.all([
          parallel && api.getProfileStatus ? api.getProfileStatus(verifying, fresh) : api.getProfile(parallel),
          workbench ? api.getWorkbench(verifying) : parallel ? api.getLibraryPage(page, this.libraryFilters(), false, verifying) : null,
        ]);
        state = firstPage;
        if (this.unloaded || revision !== this.refreshRevision) return;
        profileComplete = profile?.complete === true;
        if (!profileComplete) {
          wx.reLaunch({ url: '/pages/profile/index?required=1', fail: () => this.clearWarehouse(new Error('未能打开个人信息页，请重试')) });
          return;
        }
      }
      if (libraryPage && (reuse || !api.getProfile || !api.startSession))
        state = await api.getLibraryPage(page, this.libraryFilters(), reuse);
      if (this.unloaded || revision !== this.refreshRevision) return;
      if (!state && workbench) state = await api.getWorkbench();
      if (!state) state = await api.getSnapshot({ thumbnails: true });
      if (this.unloaded || revision !== this.refreshRevision) return;
      if (state.libraryPage > 1 && !state.samples.length) return this.refresh();
      if (!state.libraryPage && api.callAction && !state.presentationMode && !libraryPage && !workbench)
        state.dossier = await require('../../services/dossier').read('_', 'list', { view: 'library' });
      if (this.unloaded || revision !== this.refreshRevision) return;
      if (!state.libraryPage && state.dossier?.enabled) {
        const { labels, admin } = state.dossier;
        state.samples = state.samples.map(sample => {
          const info = labels[sample.id];
          const decision = info?.decisions.decision || '';
          const stageLabel = info?.missing ? '待补充 ' + info.missing + ' 项' : '';
          const meetingLabel = info?.listed && !info.done ? [decision, '待评审'].filter(Boolean).join(' · ') : decision;
          return { ...sample, dossierStock:info?.stock, stageLabel, meetingLabel, reviewLabel: '', preparationLabel: '', meetingOutcome: null };
        });
        this.libraryLabels = labels;
        state.dossier = { enabled: true, admin };
      } else this.libraryLabels = null;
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
    const access = { meeting: state.user.canWorkbench && allowed(permissionCode.samplePresentationView, false), supplier: allowed(permissionCode.warehouseSupplierManage, admin), tasks: allowed(permissionCode.workflowNodeSubmit, false) || allowed(permissionCode.workflowNodeApprove, false), categories: allowed(permissionCode.warehouseCategoryManage, admin), shelves: allowed(permissionCode.warehouseShelfManage, admin),
      members: allowed(permissionCode.sysUserManage, admin), export: allowed(permissionCode.sampleExportXlsx, admin && state.user.sampleExport) || allowed(permissionCode.excelTemplateDownload, false) || allowed(permissionCode.sampleImportXlsx, false),
      create: allowed(permissionCode.sampleRecordCreate, true), archive: allowed(permissionCode.sampleRecordDelete, admin) };
    if (state.dossier?.enabled) access.tasks = false;
    const candidates = !state.libraryPage && state.user.canWorkbench && state.user.canReceive ? state.samples.filter(sampleReceiptCandidate) : [];
    let pendingReceive = candidates.filter(sample => Number(sample.remainingQuantity) > 0);
    if (!state.receiptTotalsReady && typeof api.getSample === 'function') {
      try {
        const detailed = await Promise.all(candidates.map(sample => api.getSample(sample.id)));
        if (this.unloaded || revision !== this.refreshRevision) return;
        pendingReceive = detailed.map(result => result.sample).filter(sample => Number(sample.remainingQuantity) > 0);
      } catch (error) {
        if (!this.unloaded && revision === this.refreshRevision) this.clearWarehouse(error);
        return;
      }
    }
    const pendingInbound = !state.libraryPage && state.user.canWorkbench && (state.user.canReceive || state.user.canConfirm)
      ? state.samples.filter(sample => sample.pendingInboundQuantity > 0) : [];
    pendingReceive = [...new Map([...pendingReceive, ...pendingInbound].map(sample => [sample.id, sample])).values()];
    const profileCounts = state.profileCounts || (state.libraryPage ? { mine: null, submitted: null } : {
      mine: state.samples.filter(sample => sample.ownerId === state.user.id).length,
      submitted: state.samples.filter(sample => sample.submitterId === state.user.id).length,
    });
    const patch = { dossier: null, libraryPage: 0, libraryPages: 0, ...state, loadingAll: false, profileComplete, access, profileCounts, demoPersonas: api.isCloud ? [] : state.demoPersonas || [], presentationMode: state.presentationMode === true, batchGroups: state.batchGroups || [], error: '', accessDenied: false, isCloud: Boolean(api.isCloud), loading: false, categoryOptions, categoryIndex,
      ...categoryDraft(categoryOptions, draftIndex < 0 ? categoryIndex : draftIndex), pendingReceive,
      tab: this.data.tab === 'workbench' ? 'todo' : this.data.tab };
    if (this.data.shelfId) {
      const shelf = state.shelves.find(item => item.id === this.data.shelfId);
      Object.assign(patch, { shelfId: shelf?.id || '', shelfLabel: shelf?.name || '' });
      if (!shelf) toast('货架已删除');
    }
    if (this.previousStyle) {
      patch.expandedType = this.previousStyle.member === state.user.id ? this.previousStyle.id : '';
      this.previousStyle = null;
    }
    this.renderLibrary(patch);
    if (api.isCloud && api.getWorkbench && this.data.tab === 'profile')
      void this.loadCounts(fresh);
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
    if (this.data.tab === 'todo') await this.loadTodo();
  },
  applyFilters() {
    if (!this.data.libraryPage) return this.renderLibrary();
    this.setData({ loadingAll: true, filtered: [], individualBatches: [] });
    return this.loadLibrary(1, true);
  },
  renderLibrary(patch = {}) {
    const data = { ...this.data, ...patch };
    const { samples, keyword, status, stage, categoryOptions, categoryIndex, relationIndex, user, shelfId } = data;
    const query = keyword.trim().toLowerCase();
    const category = (categoryOptions[categoryIndex] || categoryOptions[0]).path;
    const archiveScopeIndex = data.access.archive ? data.archiveScopeIndex : 0;
    const archived = data.archivedSamples || [];
    const source = archiveScopeIndex === 1 ? archived : archiveScopeIndex === 2 ? samples.concat(archived) : samples;
    const independent = data.dossier?.enabled;
    const stageOptions = independent
      ? ['', '资料待补充', '资料已完善', '已实收', '未实收', '30天内到期', '已过期',
        ...(data.dossier.admin ? ['资质待审核', '资质通过', '资质不通过', '报价待审核', '报价通过', '报价不通过', '待评审', '已评审', '定品', '留样', '淘汰'] : [])
      ].map(value => ({value, label:value || '全部状态'}))
      : [{ value: '', label: '全部阶段' }, ...sampleListStageOptions(source, stage)];
    const stageIndex = Math.max(0, stageOptions.findIndex(option => option.value === stage));
    const selected = stageOptions[stageIndex].value;
    const today = new Date();
    today.setHours(0,0,0,0);
    const matchesState = s => {
      if (!independent) return sampleStageMatches(s, stage);
      if (!selected) return true;
      const info = this.libraryLabels?.[s.id];
      if (!info) return false;
      const {qa,bid,decision} = info.decisions;
      const days = (Date.parse(info.expires + 'T00:00:00') - today.getTime()) / 86400000;
      return [info.missing ? '资料待补充' : '资料已完善', info.received > 0 ? '已实收' : '未实收',
        days < 0 ? '已过期' : days <= 30 ? '30天内到期' : '',
        '资质' + (qa || '待审核'), '报价' + (bid || '待审核'), decision,
        info.listed ? (info.done ? '已评审' : '待评审') : ''].includes(selected);
    };
    const eligible = data.libraryPage ? source : source.filter(s => matchesState(s) && (!status || (s.inventoryStatus || s.status) === status) &&
      (relationIndex !== 1 || s.submitterId === user.id) && (relationIndex !== 2 || s.ownerId === user.id) &&
      category.every((c, i) => s.category[i] === c) &&
      (!shelfId || shelfStock(s, shelfId).length > 0));
    const batches = new Map(eligible.map(sample => [sample.id, sample] as const));
    const types = new Map(data.types.map(type => [type.id, type] as const));
    const matches = fields => !query || fields.join(' ').toLowerCase().includes(query);
    const matchesBatch = s => matches([s.name, s.code, s.brand, s.supplier, s.ownerName, s.trackingNo]);
    const groupedIds = new Set();
    const matchingIds = new Set();
    const styleRows = [];
    let expandedBatches = [];
    for (const group of data.batchGroups) {
      const type = types.get(group.typeId);
      if (!type) continue;
      const rows = group.batchIds.map(id => batches.get(id)).filter(Boolean);
      for (const row of rows) groupedIds.add(row.id);
      const hits = matches([type.name, type.code, type.spec]) ? rows : rows.filter(matchesBatch);
      if (!hits.length) continue;
      for (const hit of hits) matchingIds.add(hit.id);
      styleRows.push({ thumbnailUrl: hits.find(row => row.thumbnailUrl)?.thumbnailUrl || '', id: type.id, name: type.name, code: type.code, spec: type.spec, selectable: type.selectable === true, count: rows.length });
      if (type.id === data.expandedType) expandedBatches = rows;
    }
    const individualBatches = eligible.filter(s => !groupedIds.has(s.id) && (data.libraryPage || matchesBatch(s)));
    for (const sample of individualBatches) matchingIds.add(sample.id);
    const filtered = eligible.filter(s => matchingIds.has(s.id));
    const statusIndex = Math.max(0, data.statuses.findIndex((option) => option.value === status));
    const filters = [stage && (independent ? selected : '阶段「' + stageOptions[stageIndex].label + '」'), category.length && '分类「' + category.join(' / ') + '」', status && '状态「' + data.statuses[statusIndex].label + '」',
      relationIndex && data.relations[relationIndex], archiveScopeIndex && data.archiveScopes[archiveScopeIndex], shelfId && '货架「' + data.shelfLabel + '」'].filter(Boolean);
    const emptySummary = [filters.join('、'), query ? '未找到匹配「' + keyword.trim() + '」的样品记录（共 0 条）' : '共 0 条样品记录'].filter(Boolean).join('，');
    const categoryLabel = category.length ? '分类：' + category[category.length - 1] : '全部分类';
    const stageText = stage ? (independent ? selected : stageOptions[stageIndex].label) : '';
    const filterTags = [
      query ? { key: 'keyword', label: '搜索「' + keyword.trim() + '」' } : null,
      category.length ? { key: 'category', label: '品类 ' + category.join(' / ') } : null,
      stageText ? { key: 'stage', label: '阶段 ' + stageText } : null,
      status ? { key: 'status', label: '状态 ' + data.statuses[statusIndex].label } : null,
      relationIndex ? { key: 'relation', label: data.relations[relationIndex] } : null,
      archiveScopeIndex ? { key: 'archive', label: data.archiveScopes[archiveScopeIndex] } : null,
      shelfId ? { key: 'shelf', label: '货架 ' + data.shelfLabel } : null,
    ].filter(Boolean);
    const librarySummary = data.libraryPage && data.libraryPages > 1 ? `本页 ${filtered.length} 个样品` : `共 ${filtered.length} 个样品`;
    this.setData({ ...patch, filtered: filtered.map(libraryCell), styleRows, individualBatches: individualBatches.map(libraryCell), expandedType: expandedBatches.length ? data.expandedType : '', expandedBatches: expandedBatches.map(libraryCell), statusIndex, stageIndex, stageOptions, archiveScopeIndex, hasFilters: Boolean(query || filters.length), filterTags, librarySummary, navbarTitle: pageTitle(data.tab), profileRole: profileRole(user), categoryLabel, emptySummary });
  },
  async loadCounts(fresh = false) {
    const revision = this.refreshRevision;
    const scope = api.lookupRevision?.();
    const current = () => !this.unloaded && !this.libraryHidden && this.refreshRevision === revision &&
      this.data.tab === 'profile' && scope === api.lookupRevision?.();
    this.setData({ profileCounts: { mine: null, submitted: null } });
    try {
      const profileCounts = await api.callAction('workbench.profile.get', [{}], { fresh });
      if (current()) this.setData({ profileCounts });
    } catch (error) {
      if (!current()) return;
      if (accessLost(error)) this.clearWarehouse(error);
      else toast('样品数量读取失败，请下拉刷新');
    }
  },
  changeTab(e) { this.setTab(e.currentTarget.dataset.tab || e.currentTarget.dataset.value); },
  changeMainTab(e) { this.setTab(e.detail.value); },
  setTab(tab: 'library' | 'todo' | 'workbench' | 'profile' | 'mine') {
    const selected = tab === 'workbench' ? 'todo' : tab === 'mine' ? 'profile' : tab;
    if (selected === this.data.tab) return;
    clearTimeout(this.searchTimer);
    this.refreshRevision = (this.refreshRevision || 0) + 1;
    if (this.data.tab === 'todo' && this.todoReadHost) cancelPageRead(this.todoReadHost);
    this.setData({ tab: selected, navbarTitle: pageTitle(selected), loadingAll: false, filterVisible: false, categoryVisible: false });
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    if (api.isCloud && api.getWorkbench && this.data.user.id) {
      if (selected === 'todo') return this.loadTodo();
      if (selected === 'profile') return this.loadCounts();
      this.setData({ loadingAll: true });
      return this.loadLibrary(1, true);
    }
    if (selected === 'todo' && this.data.user.id) return this.loadTodo();
  },
  search(e) {
    this.setData({ keyword: e.detail.value });
    if (!this.data.libraryPage) return this.applyFilters();
    clearTimeout(this.searchTimer);
    this.refreshRevision++;
    this.setData({ loadingAll: true, filtered: [], individualBatches: [] });
    this.searchTimer = setTimeout(() => this.applyFilters(), 250);
  },
  pickStage(e: PickerEvent) {
    const stage = this.data.stageOptions[Number(e.detail.value)]?.value || '';
    const archiveScopeIndex = !this.data.dossier?.enabled && this.data.access.archive && ['淘汰', 'meeting:eliminated'].includes(stage) ? 1 : this.data.archiveScopeIndex;
    this.setData({ stage, archiveScopeIndex });
    this.applyFilters();
  },
  pickStatus(e: PickerEvent) {
    const selected = this.data.statuses[Number(e.detail.value)];
    if (!selected) return;
    this.setData({ status: selected.value });
    this.applyFilters();
  },
  openCategories() {
    this.setData({
      ...categoryDraft(this.data.categoryOptions, this.data.categoryIndex),
      draftStage: this.data.stage,
      draftStatus: this.data.status,
      draftRelationIndex: this.data.relationIndex,
      draftArchiveScopeIndex: this.data.archiveScopeIndex,
      filterVisible: true,
      categoryVisible: true,
    });
    this.updateDraftFilterMeta();
  },
  updateDraftFilterMeta() {
    const count = [this.data.draftCategoryIndex, this.data.draftStage, this.data.draftStatus,
      this.data.draftRelationIndex, this.data.draftArchiveScopeIndex].filter(Boolean).length;
    this.setData({ draftFilterCount: count, applyFilterLabel: count ? `确定（${count} 项）` : '确定' });
  },
  stageCategory(e: CategoryTap) {
    this.setData(categoryDraft(this.data.categoryOptions, Number(e.currentTarget.dataset.index)));
    this.updateDraftFilterMeta();
  },
  selectDraftStage(e) {
    this.setData({ draftStage: e.currentTarget.dataset.value || '' });
    this.updateDraftFilterMeta();
  },
  selectDraftStatus(e) {
    this.setData({ draftStatus: e.currentTarget.dataset.value || '' });
    this.updateDraftFilterMeta();
  },
  selectDraftRelation(e) {
    this.setData({ draftRelationIndex: Number(e.currentTarget.dataset.value) || 0 });
    this.updateDraftFilterMeta();
  },
  selectDraftArchive(e) {
    const value = Number(e.currentTarget.dataset.value) || 0;
    if (!this.data.access.archive || !this.data.archiveScopes[value]) return;
    this.setData({ draftArchiveScopeIndex: value });
    this.updateDraftFilterMeta();
  },
  closeCategories() { this.setData({ categoryVisible: false, filterVisible: false }); },
  applyCategory() {
    if (!this.data.categoryVisible) return;
    let archiveScopeIndex = this.data.draftArchiveScopeIndex;
    if (!this.data.dossier?.enabled && this.data.access.archive && ['淘汰', 'meeting:eliminated'].includes(this.data.draftStage)) archiveScopeIndex = 1;
    this.setData({
      categoryVisible: false,
      filterVisible: false,
      categoryIndex: this.data.draftCategoryIndex,
      stage: this.data.draftStage,
      status: this.data.draftStatus,
      relationIndex: this.data.draftRelationIndex,
      archiveScopeIndex,
    });
    this.applyFilters();
  },
  resetFilterDraft() {
    this.setData({
      ...categoryDraft(this.data.categoryOptions, 0),
      draftStage: '',
      draftStatus: '',
      draftRelationIndex: 0,
      draftArchiveScopeIndex: 0,
    });
    this.updateDraftFilterMeta();
  },
  pickRelation(e: PickerEvent) { this.setData({ relationIndex: Number(e.detail.value) }); this.applyFilters(); },
  pickArchiveScope(e: PickerEvent) {
    const index = Number(e.detail.value);
    if (!this.data.access.archive || !this.data.archiveScopes[index]) return;
    this.setData({ archiveScopeIndex: index }); this.applyFilters();
  },
  toggleStyle(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ expandedType: this.data.expandedType === id ? '' : id }); this.applyFilters();
  },
  clearSearch() { this.setData({ keyword: '' }); this.applyFilters(); },
  removeFilter(e) {
    const key = e.currentTarget.dataset.key;
    const patch = {
      keyword: { keyword: '' },
      category: { categoryIndex: 0 },
      stage: { stage: '' },
      status: { status: '' },
      relation: { relationIndex: 0 },
      archive: { archiveScopeIndex: 0 },
      shelf: { shelfId: '', shelfLabel: '' },
    }[key];
    if (!patch) return;
    this.setData(patch);
    this.applyFilters();
  },
  resetFilters() {
    this.setData({
      keyword: '', status: '', stage: '', relationIndex: 0, archiveScopeIndex: 0, categoryIndex: 0, shelfId: '', shelfLabel: '',
      draftStatus: '', draftStage: '', draftRelationIndex: 0, draftArchiveScopeIndex: 0, draftCategoryIndex: 0,
    });
    this.applyFilters();
  },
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
      const [result, record] = this.data.dossier?.enabled && api.getSampleHome
        ? await api.getSampleHome(id) : await Promise.all([
        api.getSample(id),
        this.data.dossier?.enabled ? require('../../services/dossier').read(id) : null,
      ]);
      const { sample, user } = result;
      if (request !== this.quickRequest || this.unloaded || this.data.user.id !== member.id || this.data.user.role !== 'admin') return;
      if (user?.role !== 'admin' || user.active === false || user.id !== member.id || sample?.id !== id) {
        this.setData({ quickError: '当前身份无法查看此档案' });
        return;
      }
      const privateVisible = this.data.user.sensitiveView === true && user.sensitiveView === true && sample.sensitiveVisible === true;
      const independent = Boolean(record?.enabled);
      const meeting = independent ? [record.decisions.decision, record.round && !record.done ? '本轮待评审' : ''].filter(Boolean).join(' · ') : '';
      this.setData({ quickSample: {
        independent, stock:record?.stock, received:record?.received,
        name: sample.name, code: sample.code, status: sample.status, statusLabel: sample.inventoryLabel || sample.statusLabel, archived: Boolean(sample.archived || sample.deleted), stageLabel: independent ? meeting : sampleListStage(sample),
        reviewLabel: sample.reviewLabel, preparationLabel: sample.preparationLabel,
        image: (sample.imageUrls || [])[0] || sample.thumbnailUrl || '',
        tracking: sample.logisticsVisible && sample.trackingNo ? [sample.carrier, sample.trackingNo].filter(Boolean).join(' · ') : '',
        category: (sample.category || []).join(' / '), quantity: sample.quantity,
        submitter: sample.submitterName, at: sample.createdAt, points: sample.sellingPoints || sample.description,
        privateVisible:privateVisible && !independent, cost: privateVisible && !independent ? sample.cost : '', contact: privateVisible && !independent ? sample.contact : '',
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
    if (this.data.archiveScopeIndex !== 1 && this.data.expandedType === id && this.data.styleRows.some(row => row.id === id && row.selectable)) {
      wx.navigateTo({ url: '/pages/sample-form/index?typeId=' + encodeURIComponent(id) });
    }
  },
  receive() { wx.navigateTo({ url: '/pages/sample-receive/index' }); },
  showStatus(e) { this.resetFilters(); this.setData({ status: e.currentTarget.dataset.status }); this.setTab('library'); if (!api.isCloud || !api.getWorkbench) this.applyFilters(); },
  showMine() { this.resetFilters(); this.setData({ relationIndex: 2 }); this.setTab('library'); if (!api.isCloud || !api.getWorkbench) this.applyFilters(); },
  showSubmitted() { this.resetFilters(); this.setData({ relationIndex: 1 }); this.setTab('library'); if (!api.isCloud || !api.getWorkbench) this.applyFilters(); },
  openShelf(e) {
    const shelf = this.data.shelves.find((s) => s.id === e.currentTarget.dataset.id);
    if (!shelf) return;
    this.resetFilters(); this.setData({ shelfId: shelf.id, shelfLabel: shelf.name, scanVisible: false, archiveScopeIndex: this.data.access.archive ? 2 : 0 }); this.setTab('library'); if (!api.isCloud || !api.getWorkbench) this.applyFilters();
  },
  openScan() {
    if (this.cameraLookup) return;
    this.activeLookup = null;
    this.setData({ scanVisible: true });
  },
  closeScan() {
    if (this.pendingCamera) this.cameraLookup = null;
    this.activeLookup = null;
    this.pendingCamera = null;
    this.setData({ scanVisible: false });
  },
  beginLookup() {
    const lookup = {};
    this.activeLookup = lookup;
    return lookup;
  },
  async demoScanSample(e) {
    const id = e.detail?.id || e.currentTarget.dataset.id;
    const lookup = this.beginLookup();
    try { await api.logScan(id); }
    catch (error) { if (this.activeLookup === lookup) throw error; return; }
    if (this.activeLookup !== lookup) return;
    this.closeScan(); detail(id);
  },
  realScan() {
    if (this.cameraLookup || this.data.loading) return;
    const attempt = cameraAttempt(this.data.user.id);
    const lookup = this.cameraLookup = this.beginLookup();
    wx.scanCode({
      scanType: ['qrCode'],
      success: ({ result }) => {
        if (this.cameraLookup !== lookup) return;
        if (this.activeLookup !== lookup) {
          this.cameraLookup = null;
          return;
        }
        this.pendingCamera = { lookup, attempt, result };
        return this.finishCamera();
      },
      fail: (error) => {
        if (this.cameraLookup !== lookup) return;
        this.cameraLookup = null;
        if (this.activeLookup === lookup && !/cancel/.test(error.errMsg)) toast(api.isCloud ? '扫码未完成，请重试或手动搜索样品' : '扫码未完成，请使用下方演示码');
      },
    });
  },
  async finishCamera() {
    const camera = this.pendingCamera;
    if (!camera || this.libraryHidden || this.data.loading) return;
    this.pendingCamera = null;
    try {
      if (this.activeLookup === camera.lookup && camera.attempt.memberId === this.data.user.id) {
        await this.resolveInput(camera.result, camera.lookup, camera.attempt);
      }
    } finally {
      if (this.cameraLookup === camera.lookup) this.cameraLookup = null;
    }
  },
  async switchRole() {
    const selected = await choose('演示身份',this.data.demoPersonas.filter((u) => u.active !== false).map((u) => ({label:u.name + ' · ' + (u.role === 'admin' ? '管理员' : (u.role === 'internalBuyer' ? '内部买手' : '外部买手')),id:u.id})));
    if (!selected) return;
    await api.switchUser(selected.id); this.resetFilters(); await this.refresh(); toast('演示身份已切换');
  },
  async showLogs() {
    const revision = this.refreshRevision;
    try {
      const logs = this.data.isCloud && api.getLibraryLogs ? await api.getLibraryLogs() : this.data.logs;
      if (!this.unloaded && revision === this.refreshRevision) this.setData({ logs, logsVisible: true });
    } catch (error) {
      if (!this.unloaded && revision === this.refreshRevision) toast(error.message || '日志加载失败');
    }
  },
  closeLogs() { this.setData({ logsVisible: false }); },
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
  selectTodoBucket(e) {
    const todoBucket = e.currentTarget.dataset.value || '';
    const rows = this.data.todoOverview.workflow.rows
      .filter(row => !todoBucket || row.bucket === todoBucket)
      .map(row => ({ ...row, bucketLabel: todoBucketLabels[row.bucket] || '待办理' }));
    this.setData({ todoBucket, workflowRows: rows });
  },
  retryTodo() { return this.loadTodo(); },
  async loadTodo() {
    const member = this.data.user.id;
    if (!member || this.data.tab !== 'todo') return;
    this.todoReadHost ||= {};
    const currentRead = beginPageRead(this.todoReadHost);
    this.setData({ todoStatus: 'loading', todoError: '', todoOverview: emptyTodoOverview(), workflowRows: [], todoCount: null });
    try {
      const overview = await todoApi.getTodoOverview(api.isCloud ? api.callAction : undefined);
      if (!currentRead() || this.data.user.id !== member || this.data.tab !== 'todo') return;
      const workflowRows = overview.workflow.rows
        .filter(row => !this.data.todoBucket || row.bucket === this.data.todoBucket)
        .map(row => ({ ...row, bucketLabel: todoBucketLabels[row.bucket] || '待办理' }));
      const empty = !overview.receive.rows.length && !overview.inbound.rows.length && !overview.workflow.rows.length;
      this.setData({
        todoStatus: empty ? 'empty' : 'ready',
        todoOverview: overview,
        workflowRows,
        todoCount: overview.badgeTotal,
      });
    } catch (error) {
      if (!currentRead() || this.data.user.id !== member) return;
      if (accessLost(error) || isAdmissionDenied(error.code)) {
        const message = isAdmissionDenied(error.code) ? error.message : listReadError(error, '待办');
        this.clearWarehouse(Object.assign(new Error(message), { code: error.code, status: error.status }));
        return;
      }
      this.setData({ todoStatus: 'error', todoError: listReadError(error, '待办'), todoOverview: emptyTodoOverview(), workflowRows: [], todoCount: null });
    }
  },
  openTodoItem(e) {
    const kind = e.currentTarget.dataset.kind;
    const index = Number(e.currentTarget.dataset.index);
    const source = kind === 'workflow' ? this.data.workflowRows : this.data.todoOverview[kind]?.rows;
    const row = source?.[index];
    if (!row?.sampleId) return;
    if (kind === 'receive') {
      wx.navigateTo({ url: '/pages/sample-receive/index?id=' + encodeURIComponent(row.sampleId) });
      return;
    }
    if (kind === 'inbound') {
      if (!row.receiptBatchId) return toast('入库批次已变化，请刷新待办');
      wx.navigateTo({ url: '/pages/sample-receive/index?id=' + encodeURIComponent(row.sampleId) + '&receiptId=' + encodeURIComponent(row.receiptBatchId) });
      return;
    }
    if (kind === 'workflow') {
      if (!row.nodeKey || !row.taskId) return toast('流程任务参数已变化，请刷新待办');
      wx.navigateTo({
        url: '/pages/sample-form/index?id=' + encodeURIComponent(row.sampleId) +
          '&nodeKey=' + encodeURIComponent(row.nodeKey) +
          '&taskId=' + encodeURIComponent(row.taskId) +
          (row.formVersionId ? '&formVersionId=' + encodeURIComponent(row.formVersionId) : ''),
      });
    }
  },
  taskOpen(e) {
    const index = this.data.workflowRows.findIndex(row => row.id === e.currentTarget.dataset.id || row.taskId === e.currentTarget.dataset.id);
    if (index >= 0) this.openTodoItem({ currentTarget: { dataset: { kind: 'workflow', index } } });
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
