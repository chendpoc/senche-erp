const { receiptQr, intakeRows } = require('../../miniprogram_npm/@senche/constants/sample-status');
const { shelfStock } = require('../../services/shelf-stock');
const { withSubmitLock } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const api = require('../../services/warehouse-api');
const { toast, backToList, isAdmissionDenied } = require('../../services/page-utils');
const detailSlotKey = (scope, sampleId) => 'senche.detail.v1:' + scope + ':' + sampleId;
const { prompt, guardPage, photoSections, evidenceFile } = require('../../services/page-utils');
function batchHistory(row, intake) {
  const render = (entry, template, title) => ({
    title, at: entry.recordedAt || '', note: entry.reason || entry.note || '',
    fields: (template?.fields || []).filter(field => Object.hasOwn(entry.formValues || {}, field.field_key)).map(field => {
      const value = entry.formValues[field.field_key];
      const label = v => field.validation?.options?.find(option => option.value === v)?.label || v;
      return { label: field.label, value: Array.isArray(value) ? value.map(label).join('、') : label(value) };
    }),
    files: (entry.evidenceFiles || []).map((fileId, index) => evidenceFile(fileId, entry.evidenceMime?.[fileId], index)),
  });
  const outcomes = { passed: '合格', failed: '不合格', closed: '关单' };
  return [render(row, intake?.receiptForm, '收样登记'), ...(row.inspections || []).map((inspection, index) =>
    render(inspection, intake?.inspectionForm, '第 ' + (index + 1) + ' 次质检 · ' + outcomes[inspection.outcome]))];
}

const { businessInfo, detailPages, informationTabs, workflowMethods } = require('./workflow');
const { filterAuditLogs } = require('../../services/dossier');
function dossierInfo(dossier, tab) {
  const { names, labels } = require('../../services/dossier');
  const rights = dossier.rights || {};
  const fields = Array.isArray(dossier.fields) ? dossier.fields : [];
  const missing = Array.isArray(dossier.missing) ? dossier.missing : [];
  const infoGroups = Object.keys(names).filter(key => rights[key]).map(key => {
    const groupFields = fields.filter(field => field.group === key);
    const count = groupFields.filter(field => missing.includes(field.key)).length;
    const status = count ? '待补充 ' + count + ' 项' : groupFields.length ? '已完善' : '无需填写';
    return { key, title:names[key], description:'', status, theme:count?'warning':groupFields.length?'success':'default', missingCount:count };
  });
  const completed = infoGroups.filter(group => group.status === '已完善').length;
  const pending = infoGroups.find(group => group.missingCount > 0 && rights[group.key] === 2);
  const dossierTodo = pending ? {
    kind: 'dossier', group: pending.key, title: '待补充 ' + pending.title,
    detail: pending.missingCount + ' 项资料待补充', label: '去完善',
  } : null;
  const dossierProgress = {
    completed, visible: infoGroups.length, total: Object.keys(names).length,
    label: '已完善 ' + completed + '/' + infoGroups.length + (infoGroups.length === Object.keys(names).length ? '' : '（仅计可见资料）'),
  };
  const decisionHistory = tab !== 'history' ? [] : (dossier.history || []).map(e=>({
    previous:(e.previous || []).map(a=>({...a,label:a.label+(e.op==='intakeCheck'?'':'修改前'),file:dossier.files[a.fileKey]?.name})),
    title:[labels[e.op], names[e.group] || e.value].filter(Boolean).join(' · '),
    description:e.actor+' · '+String(e.at || '').slice(0,16).replace('T',' '),
  }));
  return { infoGroups, decisionHistory, dossierProgress, dossierTodo };
}
Page(guardPage({
  ...workflowMethods(api),
  ...require('./onsite')(api),
  ...require('./published')(api),
  ...require('./attachments')(api),
  data: { loading: true, sample: null, flowProgress: null, flowPending: false, flowRuntime: null, flowBusy: false, flowError: '', tab: 'home', infoGroups: [], documentGroups: [], dossierProgress: null, dossierTodo: null, infoView: null, informationLoading: false, informationError: '', primaryAction: null, activeGroup: null, user: {}, logs: [], visibleLogs: [], logFilter: 'all', logStatus: 'loading', logError: '', canViewAudit: false, hasMoreLogs: false, busy: false, actionDialog: '', cardVisible: false, codeVisible: false, qrPayload: '', qrPending: false, qrError: '', sellingPoints: [], tracking: null, trackingPending: false, trackingError: '', trackingRetryAfter: 0, logisticsNotice: false, tabs: [], stockShelfRows: [], quantityDisplay: {},
    onsiteRuntime: null, onsiteActionId: '', onsiteViewGeneration: 0, onsiteShelfIndex: 0, onsiteLoading: false, onsiteLoadError: '', onsiteBusy: false, onsiteError: '', onsiteRetry: false },
  onUnload() { this.unloaded = true; this.fileDraft = null; },
  onLoad(options) {
    this.id = options.id;
    this.receiptId = options.receiptId;
    this.unitId = options.unitId || '';
    this.detailSubpage = options.sub === '1';
    this.section = options.section || '';
    const tab = detailPages.includes(options.group) ? options.group : this.unitId || this.receiptId ? 'receipt' : 'home';
    if (tab !== this.data.tab) this.setData({ tab });
    if (tab !== 'home') this.setDetailTitle(tab);
    this.showCreatedQr = options.saved === 'created';
    if (options.saved) toast('样品资料已保存');
  },
  onHide() { this.detailHidden = true; this.clearDetail(true); },
  async onShow() {
    this.detailHidden = false;
    await this.refresh();
    if (this.fileDraft && !this.detailHidden) wx.nextTick(() => this.resumeDossierFile());
  },
  async exportWorkbook() {
    const { sample, user, canDownloadWorkbook, exporting } = this.data;
    if (exporting || !canDownloadWorkbook || !sample || sample.deleted) return;
    const revision = this.refreshRevision;
    const current = () => !this.unloaded && !this.detailHidden && revision === this.refreshRevision;
    this.setData({ exporting: true });
    try {
      await require('../../services/sample-workbook').exportSample(sample.id, user.id, current);
    } catch (error) {
      if (current()) toast(error.message || '导出失败，请重试');
    } finally {
      if (!this.unloaded) this.setData({ exporting: false });
    }
  },
  async reloadDossier(event) {
    if (this.detailHidden || this.unloaded) return;
    const { record, previous } = event?.detail || {};
    try {
      if (record?.enabled && record.id === this.id && this.data.dossier?.revision === previous &&
          record.revision > previous && (!this.section || record.rights[this.section])) {
        const info = dossierInfo(record, this.data.tab);
        this.setData({ dossier: record, ...info, documentGroups: info.infoGroups, 'sample.name': record.name, error: '' });
        return;
      }
      await this.refresh();
    } catch {
      if (this.unloaded || this.detailHidden) return;
      this.clearDetail();
      this.setData({ error: '资料刷新失败，请重新打开样品' });
    }
  },
  async refresh() {
    if (this.detailHidden) return;
    const revision = this.refreshRevision = (this.refreshRevision || 0) + 1;
    if (this.data.datasetRows?.length || this.data.datasetRowsMessage || this.data.datasetRowsPending)
      this.setData({ datasetRows: [], datasetRowsMessage: '', datasetRowsPending: false });
    let result;
    let dossier;
    try {
      const home = this.data.tab === 'home' && !this.section && !this.receiptId && !this.unitId;
      [result, dossier] = home && api.getSampleHome ? await api.getSampleHome(this.id) : await Promise.all([
        api.getSample(this.id, { view: 'detailPage' }),
        api.callAction ? require('../../services/dossier').read(this.id) : null,
      ]);
    }
    catch (error) {
      if (this.unloaded || revision !== this.refreshRevision) return;
      this.clearDetail();
      if (this.data.tab === 'history') this.setData({ logStatus: 'error', logError: error.message || '操作记录读取失败，请重试' });
      throw error;
    }
    if (this.unloaded || revision !== this.refreshRevision) return;
    if (!result) {
      this.clearDetail();
      return;
    }
    const { sample } = result;
    if (result.presentationMode === true) {
      this.showCreatedQr = false;
      this.clearDetail();
      const photos = (sample.imageUrls || sample.images || []).filter((url, index) =>
        url && sample.imageKinds?.[index] === '样品实拍');
      this.setData({
        presentationMode: true,
        sample: { name: sample.name, code: sample.code, brand: sample.brand, spec: sample.spec },
        categoryLabel: (sample.category || []).join(' / '),
        coverUrl: photos[0] || '',
        sellingPoints: String(sample.sellingPoints || '').split(/[；;\n]+/).map(value => value.trim()).filter(Boolean),
      });
      return;
    }
    if (this.detailScope !== result.detailScope) this.setData({ onsiteActionId: '', onsiteError: '' });
    this.detailScope = result.detailScope;
    if (this.detailScope) {
      this.pendingDetail = wx.getStorageSync(detailSlotKey(this.detailScope, this.id)) || null;
      this.setData({ retryWrite: Boolean(this.pendingDetail) });
    }
    result.intakeRows = sample.intake ? intakeRows(sample.intake, sample.reviewStatus) : [];
    result.units = (result.units || sample.units || []).map((u) => ({...u, selected: u.id === this.unitId, label:u.statusLabel || ({stored:'在库',consumed:'已领用',returned:'已退样',scrapped:'已报废'})[u.status] || u.status}));
    result.canDownloadWorkbook = api.hasPerm?.('sample:export:xlsx', result) || result.user?.sampleExport === true;
    result.canViewAudit = typeof api.hasPerm === 'function' ? api.hasPerm('audit:log:view', result) : true;
    result.logStatus = result.auditAvailability === 'unsupported' || result.logsAvailability === 'unsupported'
      ? 'unsupported' : result.canViewAudit ? 'ready' : 'denied';
    result.logError = '';
    result.logs = result.canViewAudit ? result.logs || [] : [];
    result.visibleLogs = filterAuditLogs(result.logs, this.data.logFilter);
    result.hasMoreLogs = result.logStatus === 'ready' && result.logs.length >= 100;
    result.receipts = (result.receipts || sample.receipts || []).map(row => ({
      ...row, forms: batchHistory(row, sample.intake || sample),
      receivedAt: row.received_at || row.receivedAt || '',
      confirmedAt: row.confirmed_at || row.confirmedAt || '',
      batchNumber: row.batchCode || row.receiptCode || row.code || row.id,
      stateLabel: ({ registered: '待确认入库', confirmed: '已确认入库', voided: '已作废' })[row.state] || row.stateLabel || '状态待核实',
      outcomeLabel: ({ passed: '合格', failed: '不合格', closed: '关单' })[row.outcome] || row.outcome || '—',
      scanned: row.id === this.receiptId,
    }));
    if (this.receiptId) result.receipts.sort((a,b) => Number(b.scanned) - Number(a.scanned));
    const timeline = [];
    if (sample.pendingInboundQuantity > 0) {
      timeline.push({ title: '已收样待入库', text: sample.pendingInboundQuantity + ' 件待确认', time: '' });
    }
    if (sample.receipt && !sample.onsiteProgress) {
      const receipt = sample.receipt;
      const total = sample.settled ? `累计实收 ${sample.receivedQuantity} 件，历史差额 ${sample.historicalGap} 件` : `仍待核收 ${sample.remainingQuantity} 件`;
      timeline.push({ title: sample.settled ? '核收已结清' : sample.remainingQuantity > 0 ? '已部分入库，仍待收齐' : '已确认入库',
        text: `${receipt.receiver} · 实收 ${receipt.quantity} 件 · ${receipt.shelfName || sample.shelfName} · ${total}`, time: receipt.receivedAt });
    }
    if (sample.status !== 'pending' && sample.deliveryMode !== 'onsite') {
      if (!sample.receipt) timeline.push(sample.settled
        ? { title: '核收已结清', text: `累计实收 ${sample.receivedQuantity} 件，历史差额 ${sample.historicalGap} 件`, time: '' }
        : { title: '运输中', text: `仍待管理员核收 ${sample.remainingQuantity} 件`, time: '' });
      timeline.push({ title: '寄样信息已登记', text: '快递与样品资料已登记', time: sample.createdAt });
    }
    const submissionTitle = sample.onsiteProgress ? '现场提报' : (sample.deliveryMode === 'onsite' ? '现场提报 · 未入库' : '待寄出');
    timeline.push({ title: submissionTitle, text: sample.deliveryMode === 'onsite' ? `${sample.submitterName || ''}已登记本批样品` : (sample.submitterName ? `${sample.submitterName}已填报寄样信息` : '已填报寄样信息'), time: sample.createdAt });
    // 清掉不属于当次运单的旧回包后再渲染，避免旧轨迹跟新运单同屏
    this.settleTracking(sample);
    const shelfNames = new Map((result.shelves || []).map(shelf => [shelf.id, shelf.name]));
    const stockShelves = [...new Set(shelfStock({ ...sample, units: result.units })
      .map(item => item.shelfName || shelfNames.get(item.shelfId)).filter(Boolean))];
    const stockLocation = stockShelves.join('、') || (sample.stockQuantity > 0 ? '货位待核对' : (sample.receivedQuantity ? '暂无在库件' : '未分配'));
    const stockShelfRows = (sample.stockByShelf || []).map(item => ({
      ...item, shelfName: item.shelfName || shelfNames.get(item.shelfId) || item.shelfId || '货位待核对',
    }));
    const quantityText = value => value == null ? '—' : value;
    const quantityDisplay = {
      declared: quantityText(sample.quantity),
      received: sample.onsiteProgress ? quantityText(sample.onsiteProgress.receivedQuantity) : quantityText(sample.receivedQuantity),
      stocked: quantityText(sample.onsiteProgress ? sample.onsiteProgress.stockedQuantity : sample.stockedQuantity),
      pending: quantityText(sample.pendingInboundQuantity),
      stock: quantityText(sample.onsiteProgress ? sample.onsiteProgress.currentStockQuantity : sample.stockQuantity),
    };
    const pictures = photoSections(sample.images || [], sample.imageKinds, sample.imageUrls).filter((g) => g.rows.length);
    const coverUrl = (sample.imageUrls || sample.images || [])[0] || '';
    if(this.unloaded||this.detailHidden||revision!==this.refreshRevision)return;
    const nodeFlow = !dossier?.enabled && Boolean(api.workflowReady?.());
    const info = dossier?.enabled
      ? { infoGroups: [], primaryAction: null, workflowRecords: [] }
      : businessInfo(null, sample, result.intakeRows);
    let tab = this.data.tab === 'shipping' && !sample.logisticsVisible ? 'home' : this.data.tab;
    let decisionHistory = [];
    let dossierProgress = null;
    let dossierTodo = null;
    if (dossier?.enabled) {
      ({ infoGroups: info.infoGroups, decisionHistory, dossierProgress, dossierTodo } = dossierInfo(dossier, tab));
      if (dossier.rights[this.section]) {
        tab = 'dossier';
        wx.setNavigationBarTitle?.({title:require('../../services/dossier').names[this.section]});
      } else if (!['receipt','shipping','history','more'].includes(tab)) tab = 'home';
    }
    this.setData({ ...result, ...info, decisionHistory, dossierProgress, dossierTodo,
      documentGroups: info.infoGroups.filter(group => group.key !== 'receipt'),
      section:this.section, activeGroup: dossier?.enabled ? null : info.infoGroups.find(group=>group.key===tab) || null,
      dossier,nodeFlow, infoView:null, informationLoading:nodeFlow, informationError:'', presentationMode:false,
      error:'', categoryLabel:(sample.category || []).join(' / '), timeline, stockLocation, stockShelfRows, quantityDisplay, coverUrl, photoSections:pictures,
      tab, loading:false, sellingPoints:String(sample.sellingPoints || '').split(/[；;\n]+/).map(s=>s.trim()).filter(Boolean) });
    if (this.receiptId && result.receipts[0]?.scanned) {
      wx.nextTick(() => wx.pageScrollTo({ selector: '#scanned-receipt', duration: 0 }));
      this.receiptId = '';
    }
    if (!dossier?.enabled) {
      if (sample.onsiteProgress) await this.loadOnsiteRuntime();
      if (nodeFlow) await this.loadInformation(revision);
      else if (!sample.onsiteProgress && ['published', 'home'].includes(this.data.tab)) void this.loadFlowProgress();
    }
    if (this.unloaded || this.detailHidden || revision !== this.refreshRevision) return;
    if (this.showCreatedQr) {
      this.showCreatedQr = false;
      await this.openCode();
    }
  },
  onAdmissionLost(error) {
    this.clearDetail();
    this.setData({ error: error.message });
  },
  clearDetail(loading = false) {
    this.refreshRevision = (this.refreshRevision || 0) + 1;
    this.invalidateTracking();
    this.clearCode();
    this.detailScope = '';
    this.pendingDetail = null;
    this.setData({ datasetRows: [], datasetRowsMessage: '', datasetRowsPending: false,
      loading, presentationMode: false, error: '', sample: null, dossier:null, decisionHistory:[], photoSections: [], intakeRows: [], workflowRecords:[], documentUrls: {}, user: {}, units: [], receipts: [], shelves: [],
      logs: [], visibleLogs: [], logStatus: loading ? 'loading' : 'error', logError: '', canViewAudit: false, hasMoreLogs: false, timeline: [], infoView:null, infoGroups:[], documentGroups: [], dossierProgress: null, dossierTodo: null, primaryAction:null, activeGroup:null, informationLoading:false, informationError:'', flowProgress: null, flowPending: false, flowRuntime: null, flowBusy: false, flowError: '', actionDialog: '', stockLocation: '', stockShelfRows: [], quantityDisplay: {}, coverUrl: '', cardVisible: false, sellingPoints: [], retryWrite: false, detailScope: '', logisticsNotice: false,
      onsiteRuntime: null, onsiteActionId: '', onsiteViewGeneration: 0, onsiteShelfIndex: 0, onsiteLoading: false, onsiteLoadError: '', onsiteBusy: false, onsiteError: '', onsiteRetry: false });
  },
  // 轨迹只对「当次票 + 当前可见范围」成立：换票、失去可见范围或失权后必须清掉，
  // 并递增代次让在途请求作废，旧回包无论成功还是失败都不得落到新票或已失权的页面上
  settleTracking(sample) {
    const key = sample && sample.logisticsVisible ? `${sample.carrier}|${sample.trackingNo || ''}` : '';
    if (key === this.trackingKey) return;
    this.invalidateTracking();
  },
  invalidateTracking() {
    this.trackingKey = '';
    this.trackingGeneration = (this.trackingGeneration || 0) + 1;
    if (this.data.tracking || this.data.trackingError || this.data.trackingPending || this.data.trackingRetryAfter)
      this.setData({ tracking: null, trackingError: '', trackingRetryAfter: 0, trackingPending: false });
  },
  // 主动查询：只在用户点击时出站，回包带查询时间与来源；失败不保留上一次结果。
  // 每次查询领一个代次，回包（成功或失败）先核对代次与当前票，换票或失权后的旧回包直接丢弃。
  async queryTracking() {
    if (this.unloaded || this.data.trackingPending) return;
    const sample = this.data.sample;
    if (!sample || !sample.logisticsVisible) return;
    if (!sample.trackingNo) { this.setData({ tracking: null, trackingError: '未填写运单号，无法查询' }); return; }
    const key = `${sample.carrier}|${sample.trackingNo}`;
    // 在途请求也占住这个票标识：同一张票刷新时不清状态，换票时由 settleTracking 作废代次
    this.trackingKey = key;
    const generation = this.trackingGeneration = (this.trackingGeneration || 0) + 1;
    const stillCurrent = () => !this.unloaded && generation === this.trackingGeneration &&
      Boolean(this.data.sample && this.data.sample.logisticsVisible) &&
      `${this.data.sample.carrier}|${this.data.sample.trackingNo || ''}` === key;
    this.setData({ trackingPending: true, trackingError: '', trackingRetryAfter: 0 });
    try {
      const result = await api.queryTracking(this.id);
      if (!stillCurrent()) return;
      this.setData({ tracking: result, trackingPending: false, trackingError: '' });
    } catch (error) {
      if (!stillCurrent()) return;
      this.trackingKey = '';
      this.setData({
        tracking: null, trackingPending: false,
        trackingError: error?.code === 'ACTION_UNKNOWN' ? '物流查询待接入' : (error && error.message) || '物流查询未完成，请稍后重试',
        trackingRetryAfter: Number(error && error.retryAfterSeconds) || 0,
      });
    }
  },
  setDetailTitle(tab) {
    const title = this.data.infoGroups?.find(g=>g.key===tab)?.title || informationTabs().find(g=>g.key===tab)?.title ||
      ({home:'样品档案',more:'更多',history:'操作记录',shipping:'物流信息',published:'办理资料'})[tab];
    if (title) wx.setNavigationBarTitle?.({title});
  },
  changeTab(e) {
    const tab = e.currentTarget.dataset.tab || e.detail?.value;
    if (this.detailHidden || !this.data.sample || this.unloaded || this.data.busy) return;
    if (tab === 'home') {
      if (this.detailSubpage) return wx.navigateBack({delta:1});
      this.setData({tab,activeGroup:null});
      return this.setDetailTitle(tab);
    }
    if (this.data.dossier?.rights?.[tab]) {
      const url = '/pages/sample-detail/index?id=' + encodeURIComponent(this.id) + '&section=' + encodeURIComponent(tab) + '&sub=1';
      return wx.navigateTo({url});
    }
    if (!detailPages.includes(tab) || (tab === 'shipping' && !this.data.sample.logisticsVisible)) return;
    const url = '/pages/sample-detail/index?id=' + encodeURIComponent(this.id) + '&group=' + encodeURIComponent(tab) + '&sub=1';
    if (this.detailSubpage) return wx.redirectTo({url});
    return wx.navigateTo({url});
  },
  handleIntake(event) {
    const row = this.data.intakeRows?.[event.currentTarget.dataset.index];
    if (!row?.action || !this.data.sample || this.data.sample.deleted || this.detailHidden || this.data.busy || this.data.retryWrite) return;
    const id = encodeURIComponent(this.id);
    if (row.action === 'edit') return this.edit();
    if (row.action === 'receive') return this.receive();
    if (row.action === 'form') {
      const f = row.form;
      const binding = f.formVersionId ? '&formVersionId=' + encodeURIComponent(f.formVersionId) + '&taskId=' + encodeURIComponent(f.taskId) : '';
      return wx.navigateTo({ url: '/pages/sample-form/index?id=' + id + '&nodeKey=' + encodeURIComponent(f.nodeKey) + binding });
    }
    if (row.batchId) wx.navigateTo({ url: '/pages/sample-receive/index?id=' + id + '&receiptId=' + encodeURIComponent(row.batchId) });
  },
  assignReceiptShelf(event) {
    const { sample, receipts, shelves } = this.data;
    if (this.detailHidden || !sample?.canLocation || sample.deleted) return;
    const receipt = receipts.find(row => row.id === event.currentTarget.dataset.id);
    const shelf = shelves[event.detail.value];
    if (!shelf || receipt?.state !== 'confirmed' || receipt.shelfId) return;
    return this.withWrite(async () => {
      await api.assignReceiptShelf(receipt.id, receipt.version, shelf.id);
      if (this.unloaded || this.detailHidden || sample !== this.data.sample) return;
      toast('货位已补充');
      await this.refresh();
    });
  },
  async verifySample() {
    if (!this.data.sample?.canVerify || this.data.sample.deleted || this.data.sample.verified || this.data.busy) return;
    this.setData({ busy: true });
    try {
      await api.saveSample({ ...this.data.sample, verified: true }, this.id, 'verify-' + Date.now(), { verify: true });
      if (!this.unloaded) await this.refresh();
    } finally { if (!this.unloaded) this.setData({ busy: false }); }
  },
  edit() {
    const sample = this.data.sample;
    if (!sample?.canEdit || sample.deleted) return;
    wx.navigateTo({ url: `/pages/sample-form/index?id=${encodeURIComponent(this.id)}` });
  },
  receive() {
    const sample = this.data.sample;
    if (sample?.deleted || !(sample?.canReceive || sample?.canConfirm)) return;
    wx.navigateTo({ url: `/pages/sample-receive/index?id=${encodeURIComponent(this.id)}` });
  },
  registerReceipt() {
    const sample = this.data.sample;
    if (sample?.deleted || !sample?.canReceive) return;
    wx.navigateTo({ url: `/pages/sample-receive/index?id=${encodeURIComponent(this.id)}` });
  },
  confirmReceipt(event) {
    const sample = this.data.sample;
    const receiptId = event?.currentTarget?.dataset?.id || '';
    if (sample?.deleted || !sample?.canConfirm) return;
    if (receiptId && !this.data.receipts.some(row => row.id === receiptId && row.state === 'registered')) return;
    wx.navigateTo({ url: `/pages/sample-receive/index?id=${encodeURIComponent(this.id)}` +
      (receiptId ? '&receiptId=' + encodeURIComponent(receiptId) : '') });
  },
  openDossierTodo() {
    const action = this.data.dossierTodo;
    if (action?.group && this.data.dossier?.rights?.[action.group] === 2) {
      this.changeTab({ currentTarget: { dataset: { tab: action.group } } });
    }
  },
  dismissAction(event) {
    if (this.data.busy || event?.detail?.visible === true) return;
    this.setData({ actionDialog: '' });
  },
  confirmAction() {
    const action = this.data.actionDialog;
    const sample = this.data.sample;
    if (!sample || sample.deleted || action !== 'archive' || !sample.canEdit || sample.version == null) return;
    return this.withWrite(async () => {
      const expectedVersion = sample.version;
      const latest = await api.getSample(this.id);
      if (this.unloaded || this.detailHidden) return;
      if (latest?.sample?.version !== expectedVersion) {
        this.setData({ actionDialog: '' });
        await this.refresh();
        throw Object.assign(new Error('样品已更新，请核对最新版本后再归档'), { code: 'VERSION_CONFLICT' });
      }
      this.setData({ actionDialog: '' });
      await api.deleteSample(this.id);
      if (!this.unloaded) backToList();
    });
  },
  addSampleNote() {
    return this.withWrite(async () => {
      if (!this.data.sample?.canEdit || this.data.sample.deleted) return;
      const note = await prompt('记录样品进展', '填写本次跟进情况，最多 500 字');
      if (!note || this.unloaded) return;
      await api.addSampleNote(this.id, note, 'note-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10));
      if (this.unloaded) return;
      toast('进展已记录');
      await this.refresh();
    });
  },
  remove() {
    if (this.data.sample?.canEdit && !this.data.sample.deleted && !this.data.busy && !this.data.retryWrite)
      this.setData({ actionDialog: 'archive' });
  },
  async withWrite(action, retry = false) {
    if (this.unloaded || this.data.flowBusy || this.data.onsiteBusy || (this.data.retryWrite && !retry)) return;
    await withSubmitLock(this, action, {}, () => !this.unloaded);
  },
  async sendDetailOperation(action, args, message) {
    if (this.unloaded) return;
    const operation = { action, args, message, id: 'detail-' + Date.now() + '-' + Math.random().toString(36).slice(2),
      userId: this.data.user.id, scope: this.detailScope };
    if (api.isCloud && !operation.scope) { toast('云仓库版本不支持安全提交，请联系管理员'); return; }
    if (operation.scope) {
      const key = detailSlotKey(operation.scope, this.id);
      const previous = wx.getStorageSync(key);
      if (previous) {
        this.pendingDetail = previous;
        this.setData({ retryWrite: true });
        toast('请先核实已有操作');
        return;
      }
      wx.setStorageSync(key, operation);
    }
    this.pendingDetail = operation;
    await this.replayDetailOperation();
  },
  clearDetailOperation(operation) {
    if (operation.scope) {
      const key = detailSlotKey(operation.scope, this.id);
      if (wx.getStorageSync(key)?.id === operation.id) wx.removeStorageSync(key);
    }
    this.pendingDetail = null;
  },
  async replayDetailOperation() {
    const operation = this.pendingDetail;
    if (!operation || this.unloaded) return;
    let dispatched = false;
    try {
      const result = await api.getSample(this.id);
      if (this.unloaded) return;
      if (!result?.user || result.user.id !== operation.userId || result.detailScope !== operation.scope) {
        this.clearDetail();
        toast('成员身份或仓库已变化，请重新打开档案');
        return;
      }
      dispatched = true;
      const response = await api[operation.action](...operation.args, operation.id, operation.scope);
      if (operation.scope && response?.operationId !== operation.id) throw new Error('无法确认本次提交，请按原操作核实');
    } catch (error) {
      if (this.unloaded) return;
      if (error.code === 'SCOPE' || isAdmissionDenied(error.code)) {
        this.clearDetail();
      } else if (dispatched && ['REJECTED', 'CAPACITY'].includes(error.code) && !this.data.retryWrite) {
        this.clearDetailOperation(operation);
      } else {
        this.setData({ retryWrite: true });
      }
      toast(error.message);
      return;
    }
    if (!this.unloaded) {
      this.clearDetailOperation(operation);
      this.setData({ retryWrite: false });
      toast(operation.message);
      await this.refresh();
    }
  },
  retryDetailOperation() { return this.withWrite(() => this.replayDetailOperation(), true); },
  copyCode() { wx.setClipboardData({ data: this.data.sample.code }); },
  copyTracking() { wx.setClipboardData({ data: this.data.sample.trackingNo }); },
  openProductCard() {
    const sample = this.data.sample;
    if (!sample?.code) return;
    wx.navigateTo({ url: '/pages/product-card/index?code=' + encodeURIComponent(sample.code) +
      '&id=' + encodeURIComponent(sample.id) });
  },
  openExport() {
    const sample = this.data.sample;
    if (!sample || sample.deleted || !this.data.canDownloadWorkbook) return;
    wx.navigateTo({ url: '/pages/sample-export/index?scope=single&sampleId=' + encodeURIComponent(sample.id) });
  },
  openLogistics() { this.setData({ logisticsNotice: true }); },
  closeLogistics() { this.setData({ logisticsNotice: false }); },
  filterLogs(event) {
    const filter = event.currentTarget.dataset.filter;
    if (!['all', 'receive', 'document'].includes(filter) || this.data.logStatus !== 'ready') return;
    this.setData({ logFilter: filter, visibleLogs: filterAuditLogs(this.data.logs, filter) });
  },
  retryLogs() { return this.refresh(); },
  loadMoreLogs() {
    if (this.data.hasMoreLogs) toast('加载更多待接入，完整记录请前往 Web 端审计中心');
  },
  openCard() { this.setData({ cardVisible: true }); },
  closeCard() { this.setData({ cardVisible: false }); },
  copyCard() { const s = this.data.sample; wx.setClipboardData({ data: `${s.name}\n${s.brand}\n${s.code}\n${this.data.sellingPoints.map((p, i) => `${i + 1}. ${p}`).join('\n')}` }); },
  openReceiptCode(event) {
    const row = this.data.receipts.find(r => r.id === event.currentTarget.dataset.id);
    if (!row || row.state === 'voided') return;
    this.qrRevision = (this.qrRevision || 0) + 1;
    this.setData({ codeVisible: true, batchNumber: row.batchNumber, qrPayload: receiptQr(row.id), qrPending: false, qrError: '' });
  },
  openCode() {
    if (this.data.batchNumber) this.clearCode();
    if (this.data.sample?.qrCode) {
      this.setData({ codeVisible: true, qrPayload: this.data.sample.qrCode, qrPending: false, qrError: '' });
      return;
    }
    this.setData({ codeVisible: true });
    if (this.data.qrPayload || this.data.qrPending) return undefined;
    return this.loadSampleQr();
  },
  closeCode() { this.setData({ codeVisible: false }); },
  clearCode() {
    this.showCreatedQr = false;
    this.qrRevision = (this.qrRevision || 0) + 1;
    if (this.data.codeVisible || this.data.batchNumber || this.data.qrPayload || this.data.qrPending || this.data.qrError)
      this.setData({ codeVisible: false, batchNumber: '', qrPayload: '', qrPending: false, qrError: '' });
  },
  retryCode() { return this.loadSampleQr(); },
  async loadSampleQr() {
    if (this.unloaded) return;
    // 每次取码带令牌：迟到的旧回包不会把重试后的结果改回去
    const revision = (this.qrRevision || 0) + 1;
    this.qrRevision = revision;
    this.setData({ qrPending: true, qrError: '' });
    let payload = '';
    let failure = '';
    try {
      const result = await api.getOrCreateSampleQr(this.id);
      payload = typeof result?.payload === 'string' ? result.payload : '';
      if (!payload) failure = '样品码暂时无法生成，请稍后重试';
    } catch (error) {
      failure = error?.message || '样品码暂时无法生成，请稍后重试';
    }
    if (this.unloaded || revision !== this.qrRevision) return;
    this.setData(payload ? { qrPayload: payload, qrPending: false, qrError: '' }
      : { qrPending: false, qrError: failure });
  },
  goBack: backToList,
}));
