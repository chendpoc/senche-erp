const { shelfStock } = require('../../services/shelf-stock');
const { beginPageRead, cancelPageRead } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { sampleStatus, sampleStatusLabels, onsitePhase, onsitePhaseLabels, deliveryMode } = require('../../miniprogram_npm/@senche/constants/sample-status');
const warehouse = require('../../services/warehouse-api');
const { sampleThumbnail, cameraAttempt, recordResolvedScan, resumableScan, withScanIntent, isAdmissionDenied } = require('../../services/page-utils');

const SAMPLE_QR_NAMESPACE = /^SENCHE:SQ/i;
const SAMPLE_QR_FORMAT = /^SENCHE:SQ1:[0-9a-f]{32}$/;

const INVENTORY_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: 'not_stocked', label: '未入库' },
  { value: 'stored', label: '已入库' },
];
const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: sampleStatus.pending, label: sampleStatusLabels.pending },
  { value: sampleStatus.transit, label: sampleStatusLabels.transit },
  { value: sampleStatus.stored, label: sampleStatusLabels.stored },
  { value: sampleStatus.onsite, label: sampleStatusLabels.onsite },
  { value: 'onsiteAll', label: '全部现场批次' },
  { value: onsitePhase.awaitingReceipt, label: onsitePhaseLabels.awaitingReceipt },
  { value: onsitePhase.awaitingStock, label: onsitePhaseLabels.awaitingStock },
  { value: onsitePhase.needsReview, label: onsitePhaseLabels.needsReview },
  { value: onsitePhase.stocked, label: onsitePhaseLabels.stocked },
];

const emptyFilters = () => ({ keyword: '', status: '', shelf: '', owner: '', type: '' });
const normalize = (value) => String(value || '').trim().toLowerCase();
const unitsOf = (sample) => sample.units || [];
const exactMatch = (sample, keyword) => Boolean(keyword) && (
  normalize(sample.code) === keyword || unitsOf(sample).some((unit) => normalize(unit.code) === keyword)
);

function matchesStatus(sample, status) {
  if (!status) return true;
  if (sample.inventoryStatus && ['stored', 'not_stocked'].includes(status)) return sample.inventoryStatus === status;
  if (status === 'onsiteAll') return sample.deliveryMode === deliveryMode.onsite || Boolean(sample.onsiteProgress) || sample.status === 'onsite';
  if (status === onsitePhase.awaitingReceipt) return sample.onsiteProgress ? sample.onsiteProgress.phase === status : sample.status === sampleStatus.onsite;
  return sample.status === status || sample.onsiteProgress?.phase === status;
}

function matches(sample, filters, keyword, trackingVisible) {
  if (!matchesStatus(sample, filters.status)) return false;
  if (filters.owner && sample.ownerId !== filters.owner) return false;
  if (filters.type && sample.typeId !== filters.type) return false;
  if (filters.shelf && !shelfStock(sample, filters.shelf).length) return false;
  if (!keyword) return true;
  const fields = [sample.name, sample.code, sample.brand, sample.supplier, sample.typeCode];
  if (trackingVisible) fields.push(sample.trackingNo);
  return fields.some((field) => normalize(field).includes(keyword)) ||
    unitsOf(sample).some((unit) => normalize(unit.code).includes(keyword));
}

function ownerOptions(samples) {
  const names = new Map();
  for (const sample of samples) {
    if (sample.ownerId && !names.has(sample.ownerId)) names.set(sample.ownerId, sample.ownerName || '未命名人员');
  }
  const counts = new Map();
  for (const name of names.values()) counts.set(name, (counts.get(name) || 0) + 1);
  return [{ value: '', label: '全部负责人' }, ...Array.from(names, ([value, name]) => ({
    value,
    label: counts.get(name) > 1 ? `${name}（${value}）` : name,
  }))];
}

function projectCard(sample, shelf, shelfNames) {
  const storedUnits = shelfStock(sample, shelf);
  const locations = new Map();
  for (const unit of storedUnits) {
    locations.set(unit.shelfId, unit.shelfName || shelfNames.get(unit.shelfId) || '未命名货架');
  }
  const progress = sample.onsiteProgress;
  return {
    id: sample.id,
    name: sample.name || '未命名样品',
    code: sample.code || '—',
    owner: sample.ownerName || '—',
    status: sample.status,
    statusLabel: sample.selectionLabel || progress?.label || sample.statusLabel || STATUS_OPTIONS.find((option) => option.value === sample.status)?.label || '—',
    stock: shelf ? storedUnits.reduce((sum, item) => sum + item.quantity, 0) : (progress?.currentStockQuantity ?? sample.stockQuantity ?? 0),
    onsiteQuantities: progress ? `本批实收 ${progress.receivedQuantity == null ? '—' : `${progress.receivedQuantity} 件`} · 累计入库 ${progress.stockedQuantity} 件` : '',
    locations: Array.from(locations.values()).join('、') || '—',
    image: sampleThumbnail(sample),
    archived: sample.archived,
  };
}

function makeScope(snapshot) {
  const user = snapshot.user;
  const admin = user.role === 'admin';
  const active = (snapshot.samples || []).map((sample) => ({ ...sample, archived: false }));
  const archived = admin ? (snapshot.archivedSamples || []).map((sample) => ({ ...sample, archived: true })) : [];
  const all = [...active, ...archived];
  return {
    user,
    all,
    byId: new Map(all.map((sample) => [sample.id, sample])),
    types: new Map((snapshot.types || []).map((type) => [type.id, type.name || type.code || type.id])),
    shelves: new Map((snapshot.shelves || []).map((shelf) => [shelf.id, shelf.name || shelf.code || shelf.id])),
  };
}

function errorView(error) {
  switch (error?.code) {
    case 'INVITE_REQUIRED':
    case 'ACCOUNT_DISABLED':
      return { state: 'access', message: error.message };
    case 'MEMBERSHIP':
      return { state: 'access', message: '当前账号未加入仓库，请联系管理员开通后重试。' };
    case 'IDENTITY':
      return { state: 'access', message: '无法确认当前账号身份，请重新进入小程序后重试。' };
    case 'SETUP':
      return { state: 'error', message: '云仓库尚未完成初始化，请联系管理员后重试。' };
    default:
      return { state: 'error', message: '无法连接云仓库，请检查网络后重试。' };
  }
}

Page({
  data: {
    state: 'loading', message: '', cards: [], filters: emptyFilters(),
    statusOptions: STATUS_OPTIONS, shelfOptions: [], ownerOptions: [],
    statusIndex: 0, shelfIndex: 0, ownerIndex: 0, typeLabel: '', isFiltered: false,
    scanPending: false, manualOpen: false, manualCode: '',
  },

  onLoad() {
    this._scanRevision = 0;
    this._filters = emptyFilters();
  },

  onShow() {
    return this.loadSnapshot();
  },

  onHide() {
    cancelPageRead(this);
    this._scanRevision += 1;
    this._scope = null;
    this.setData({ state: 'loading', cards: [], shelfOptions: [], ownerOptions: [], filters: emptyFilters(),
      typeLabel: '', scanPending: false, manualOpen: false, manualCode: '' });
  },

  interruptedCamera() {
    const camera = this._camera;
    return camera && resumableScan(camera.reply?.result, camera.attempt.memberId, camera.attempt);
  },
  onAdmissionLost(error) {
    this.onHide();
    this._filters = emptyFilters();
    this._scanScope = this._identity = this._camera = null;
    this.setData(errorView(error));
  },

  onUnload() {
    cancelPageRead(this);
    this._scanRevision += 1;
    this._scope = null;
    this._camera = null;
  },

  async onPullDownRefresh() {
    try {
      await this.loadSnapshot();
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  async loadSnapshot() {
    const current = beginPageRead(this);
    this._scanRevision += 1;
    if (this._scanScope) {
      this._filters = { ...this._filters, [this._scanScope.filter]: '' };
      this._scanScope = null;
    }
    this._scope = null;
    this.setData({ state: 'loading', message: '', cards: [], shelfOptions: [], ownerOptions: [], filters: emptyFilters(),
      typeLabel: '', scanPending: false, manualOpen: false, manualCode: '' });
    try {
      const snapshot = await warehouse.getSnapshot({ thumbnails: true });
      if (!current()) return;
      if (!snapshot?.user?.id) throw Object.assign(new Error('身份缺失'), { code: 'IDENTITY' });
      if (!['admin', 'internalBuyer', 'buyer'].includes(snapshot.user.role)) throw Object.assign(new Error('没有仓库权限'), { code: 'MEMBERSHIP' });
      const identity = JSON.stringify([snapshot.user.id, snapshot.user.role]);
      if (identity !== this._identity) this._filters = emptyFilters();
      this._scope = makeScope(snapshot);
      this._presentation = snapshot.presentationMode === true;
      this._identity = identity;
      this.renderResults();
      await this.finishCamera();
    } catch (error) {
      if (!current()) return;
      this._scope = null;
      this._camera = null;
      if (isAdmissionDenied(error?.code)) {
        this._filters = emptyFilters();
        this._identity = null;
      }
      this.setData(errorView(error));
    }
  },

  renderResults() {
    const scope = this._scope;
    if (!scope) return;
    const shelfOptions = [{ value: '', label: '全部货架' }, ...Array.from(scope.shelves, ([value, label]) => ({ value, label }))];
    const statusOptions = scope.all.some(row => row.inventoryStatus) ? INVENTORY_OPTIONS : STATUS_OPTIONS;
    const owners = ownerOptions(scope.all);
    const filters = { ...this._filters };
    const shelfIndex = Math.max(0, shelfOptions.findIndex((option) => option.value === filters.shelf));
    const ownerIndex = Math.max(0, owners.findIndex((option) => option.value === filters.owner));
    filters.shelf = shelfOptions[shelfIndex].value;
    filters.owner = owners[ownerIndex].value;
    if (!scope.types.has(filters.type)) filters.type = '';
    this._filters = filters;
    const keyword = normalize(filters.keyword);
    const cards = scope.all.filter((sample) => {
      if (this._scanScope && !this._scanScope.sampleIds.has(sample.id)) return false;
      if (sample.archived && (filters.type || (!filters.shelf && !exactMatch(sample, keyword)))) return false;
      const trackingVisible = sample.logisticsVisible !== false &&
        (scope.user.role === 'admin' || sample.ownerId === scope.user.id);
      return matches(sample, filters, keyword, trackingVisible);
    }).map((sample) => projectCard(sample, filters.shelf, scope.shelves));
    this.setData({
      state: 'ready', filters, cards, shelfOptions, ownerOptions: owners, shelfIndex, ownerIndex,
      statusOptions, statusIndex: Math.max(0, statusOptions.findIndex((option) => option.value === filters.status)),
      typeLabel: scope.types.get(filters.type) || '',
      isFiltered: Boolean(keyword || filters.shelf || filters.owner || filters.status || filters.type),
    });
  },

  updateFilter(key, value) {
    if (!this._scope) return;
    if (this._scanScope?.filter === key && this._filters[key] !== value) this._scanScope = null;
    this._filters = { ...this._filters, [key]: value };
    this.renderResults();
  },

  onKeywordChange(event) { this.updateFilter('keyword', String(event.detail.value || '')); },
  onKeywordClear() { this.updateFilter('keyword', ''); },
  onThumbnailError(event) {
    const { id, src } = event.currentTarget.dataset;
    const sample = this._scope?.byId.get(id);
    if (sample && src && src === sampleThumbnail(sample)) {
      sample.thumbnailUrl = '';
      this.renderResults();
    }
  },
  onStatusChange(event) { this.updateFilter('status', this.data.statusOptions[event.detail.value]?.value || ''); },
  onShelfChange(event) { this.updateFilter('shelf', this.data.shelfOptions[event.detail.value]?.value || ''); },
  onOwnerChange(event) { this.updateFilter('owner', this.data.ownerOptions[event.detail.value]?.value || ''); },
  clearType() { this.updateFilter('type', ''); },

  resetFilters() {
    this._scanScope = null;
    this._filters = emptyFilters();
    this.renderResults();
  },

  openManual() {
    if (this._scope) this.setData({ manualOpen: true, manualCode: '' });
  },

  closeManual() { this.setData({ manualOpen: false, manualCode: '' }); },
  onManualChange(event) { this.setData({ manualCode: event.detail.value }); },
  submitManual() { return this.resolveAndOpen(this.data.manualCode); },

  scanCode() {
    if (!this._scope || this._camera || this.data.scanPending) return;
    const camera = this._camera = { attempt: cameraAttempt(this._scope.user.id) };
    this.setData({ scanPending: true });
    wx.scanCode({
      onlyFromCamera: true,
      scanType: ['barCode', 'qrCode'],
      success: ({ result }) => {
        if (camera !== this._camera) return;
        camera.reply = { result };
        return this.finishCamera();
      },
      fail: (error) => {
        if (camera !== this._camera) return;
        camera.reply = { error };
        return this.finishCamera();
      },
    });
  },
  finishCamera() {
    const camera = this._camera;
    if (!camera || !this._scope) return;
    if (camera.attempt.memberId !== this._scope.user.id) {
      this._camera = null;
      this.setData({ scanPending: false });
      return;
    }
    if (!camera.reply) { this.setData({ scanPending: true }); return; }
    this._camera = null;
    this.setData({ scanPending: false });
    if (camera.reply.error) {
      if (!/cancel/i.test(camera.reply.error.errMsg || '')) {
        this.openManual();
        wx.showToast({ title: '无法使用相机，请手输编码', icon: 'none' });
      }
      return;
    }
    return this.resolveAndOpen(camera.reply.result, camera.attempt);
  },

  async resolveAndOpen(raw, attempt = null) {
    if (!this._scope || this.data.scanPending) return;
    const code = String(raw || '').trim();
    if (!code) {
      wx.showToast({ title: '请输入完整编码', icon: 'none' });
      return;
    }
    const isSampleQr = SAMPLE_QR_NAMESPACE.test(code);
    const revision = ++this._scanRevision;
    const withIntent = run => withScanIntent(this, code, attempt, this._scope.user.id, () => revision === this._scanRevision, run);
    this.setData({ scanPending: true });
    try {
      const result = isSampleQr && !SAMPLE_QR_FORMAT.test(code) ? null : await withIntent(() => warehouse.usesRbac?.() ? warehouse.scanWarehouseCode(code,this._presentation) : warehouse.resolveCode(code));
      if (revision !== this._scanRevision) return;
      if (result?.kind === 'blocked') { wx.showModal({title:'样品扫码',content:result.message,showCancel:false}); return; }
      if (result?.presentation) { wx.navigateTo({url:'/pages/product-card/index?code='+encodeURIComponent(code)}); return; }
      if (result?.kind === 'deletedShelf') { wx.showToast({ title: '货架已删除', icon: 'none' }); return; }
      const open = this.destinationFor(result, isSampleQr);
      if (!open) { wx.showToast({ title: '未找到可查看的记录', icon: 'none' }); return; }
      if (attempt) {
        try { await withIntent(() => recordResolvedScan(warehouse, attempt, result)); }
        catch (error) {
          if (revision === this._scanRevision) wx.showToast({title: '扫码记录未确认，请重新扫码', icon: 'none'});
          return;
        }
        if (revision !== this._scanRevision) return;
      }
      this.closeManual();
      open();
    } catch (error) {
      if (revision !== this._scanRevision) return;
      if (isAdmissionDenied(error?.code)) {
        await this.loadSnapshot();
        return;
      }
      wx.showToast({ title: '查询失败，请重试', icon: 'none' });
    } finally {
      if (revision === this._scanRevision) this.setData({ scanPending: false });
    }
  },

  destinationFor(result, isSampleQr) {
    const scope = this._scope;
    if (!scope || !result) return false;
    if (result.resolved?.kind === 'receipt' && result.resolved.receiptBatchId && result.sampleId) {
      return () => this.openDetail(result.sampleId, '', result.resolved.receiptBatchId);
    }
    if (isSampleQr) {
      const { kind, sampleId } = result;
      if (kind !== 'sample' || typeof sampleId !== 'string' || !sampleId.trim()) return false;
      // A newly registered sample may be missing from the current snapshot.
      return () => this.openDetail(sampleId);
    }
    if (result.kind === 'unit' || result.kind === 'sample') {
      const sample = scope.byId.get(result.sampleId);
      if (!sample || (result.kind === 'unit' && !unitsOf(sample).some((unit) => unit.id === result.unitId))) return false;
      return () => this.openDetail(sample.id, result.kind === 'unit' ? result.unitId : '');
    }
    const filter = result.kind;
    const id = filter === 'type' ? result.typeId : result.shelfId;
    const options = filter === 'type' ? scope.types : filter === 'shelf' ? scope.shelves : null;
    if (!options?.has(id) || !Array.isArray(result.samples)) return false;
    return () => {
      this._filters = { ...emptyFilters(), [filter]: id };
      this._scanScope = { filter, sampleIds: new Set(result.samples.map((sample) => sample.id)) };
      this.renderResults();
    };
  },

  onCardTap(event) {
    const id = event.currentTarget.dataset.id;
    if (this._scope && this.data.cards.some((card) => card.id === id)) this.openDetail(id);
  },

  openDetail(id, unitId, receiptId) {
    const receipt = receiptId ? '&receiptId=' + encodeURIComponent(receiptId) : '';
    const unit = unitId ? `&unitId=${encodeURIComponent(unitId)}` : '';
    wx.navigateTo({ url: `/pages/sample-detail/index?id=${encodeURIComponent(id)}${unit}${receipt}`,
      fail: () => { wx.showToast({ title: '打开详情失败，请重试', icon: 'none' }); } });
  },
});
