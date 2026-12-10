const { withSubmitLock } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { errorCode } = require('../../miniprogram_npm/@senche/constants/error-codes');
const { formatDatasetEntries } = require('../../miniprogram_npm/@senche/utils/sample-view.js');
const api = require('../../services/warehouse-api');
const { toast, confirm, backToList, isAdmissionDenied, sampleProgress } = require('../../services/page-utils');
const detailSlotKey = (scope, sampleId) => 'senche.detail.v1:' + scope + ':' + sampleId;
const onsiteSlotKey = (scope, sampleId) => 'senche.onsite.v1:' + scope + ':' + sampleId;
const { prompt, choose, guardPage, photoSections, openSheetDocument } = require('../../services/page-utils');
Page(guardPage({
  data: { loading: true, sample: null, flowProgress: null, flowPending: false, flowRuntime: null, flowBusy: false, flowError: '', tab: 'archive', user: {}, logs: [], busy: false, actionDialog: '', exceptionDraft: null, cardVisible: false, codeVisible: false, qrPayload: '', qrPending: false, qrError: '', sellingPoints: [], tracking: null, trackingPending: false, trackingError: '', trackingRetryAfter: 0, tabs: [{ value: 'archive', label: '档案详情' }, { value: 'progress', label: '流程进度' }, { value: 'logistics', label: '物流流转' }, { value: 'history', label: '操作记录' }],
    onsiteRuntime: null, onsiteActionId: '', onsiteViewGeneration: 0, onsiteShelfIndex: 0, onsiteLoading: false, onsiteLoadError: '', onsiteBusy: false, onsiteError: '', onsiteRetry: false },
  onUnload() { this.unloaded = true; },
  onLoad(options) {
    this.id = options.id;
    this.unitId = options.unitId || '';
    this.openReceiptException = options.action === 'receiptException';
    this.showCreatedQr = options.saved === 'created';
    if (options.saved) toast('样品资料已保存');
  },
  onHide() { this.detailHidden = true; this.clearDetail(); this.setData({ loading: true }); },
  async onShow() { this.detailHidden = false; await this.refresh(); },
  async refresh() {
    if (this.detailHidden) return;
    const revision = this.refreshRevision = (this.refreshRevision || 0) + 1;
    this.setData({ datasetRows: [], datasetRowsMessage: '', datasetRowsPending: false });
    let result;
    try { result = await api.getSample(this.id, { view: 'detailPage' }); }
    catch (error) {
      if (this.unloaded || revision !== this.refreshRevision) return;
      this.clearDetail();
      throw error;
    }
    if (this.unloaded || revision !== this.refreshRevision) return;
    if (!result) {
      this.clearDetail();
      return;
    }
    const { sample } = result;
    if (result.presentationMode === true) {
      this.openReceiptException = false;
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
    result.units = (result.units || sample.units || []).map((u) => ({...u, selected: u.id === this.unitId, label:u.statusLabel || ({stored:'在库',consumed:'已领用',returned:'已退样',scrapped:'已报废'})[u.status] || u.status}));
    result.canDownloadWorkbook = api.hasPerm?.('excel:template:download', result) || api.hasPerm?.('sample:export:xlsx', result) || result.user?.sampleExport === true;
    result.exceptions = result.exceptions || sample.exceptions || [];
    result.receipts = result.receipts || sample.receipts || [];
    const timeline = [];
    if (sample.receipt && !sample.onsiteProgress) {
      const receipt = sample.receipt;
      const total = sample.settled ? `累计实收 ${sample.receivedQuantity} 件，历史差额 ${sample.historicalGap} 件` : `仍待核收 ${sample.remainingQuantity} 件`;
      timeline.push({ title: sample.settled ? '核收已结清' : '已部分入库，仍待收齐',
        text: `${receipt.receiver} · 实收 ${receipt.quantity} 件 · ${receipt.shelfName || sample.shelfName} · ${total}`, time: receipt.receivedAt });
    }
    if (sample.status !== 'pending' && sample.deliveryMode !== 'onsite') {
      if (!sample.receipt) timeline.push(sample.settled
        ? { title: '核收已结清', text: `累计实收 ${sample.receivedQuantity} 件，历史差额 ${sample.historicalGap} 件`, time: '' }
        : { title: '运输中', text: `仍待管理员核收 ${sample.remainingQuantity} 件`, time: '' });
      timeline.push({ title: '已寄出', text: '已在仓库确认寄出', time: sample.shippedAt });
    }
    const submissionTitle = sample.onsiteProgress ? '现场提报' : (sample.deliveryMode === 'onsite' ? '现场提报 · 未入库' : '待寄出');
    timeline.push({ title: submissionTitle, text: sample.deliveryMode === 'onsite' ? `${sample.submitterName || ''}已登记本批样品` : (sample.submitterName ? `${sample.submitterName}已填报寄样信息` : '已填报寄样信息'), time: sample.createdAt });
    // 清掉不属于当次运单的旧回包后再渲染，避免旧轨迹跟新运单同屏
    this.settleTracking(sample);
    const stockShelves = [...new Set(result.units.filter((unit) => unit.status === 'stored').map((unit) => unit.shelfName).filter(Boolean))];
    const stockLocation = stockShelves.join('、') || (sample.stockQuantity > 0 ? '货位待核对' : (sample.receivedQuantity ? '暂无在库件' : '未分配'));
    const pictures = photoSections(sample.images || [], sample.imageKinds, sample.imageUrls).filter((g) => g.rows.length);
    const coverUrl = (sample.imageUrls || sample.images || [])[0] || '';
    this.setData({ ...result, nodeFlow: Boolean(api.usesRbac?.()), presentationMode: false, error: '', categoryLabel: (sample.category || []).join(' / '), timeline, stockLocation, coverUrl, photoSections: pictures, tabs: [{value:'archive',label:'档案详情'}, {value:'progress',label:'流程进度'}].concat(sample.logisticsVisible ? [{value:'logistics',label:'物流流转'}] : []).concat([{value:'history',label:'操作记录'}]), tab: !sample.logisticsVisible && this.data.tab === 'logistics' ? 'archive' : this.data.tab, loading: false, sellingPoints: String(sample.sellingPoints || '').split(/[；;\n]+/).map((s) => s.trim()).filter(Boolean) });
    if (sample.onsiteProgress) await this.loadOnsiteRuntime();
    else if (this.data.tab === 'progress') void this.loadFlowProgress();
    if (this.unloaded || this.detailHidden || revision !== this.refreshRevision) return;
    if (this.openReceiptException) {
      this.openReceiptException = false;
      if (result.user.role === 'admin' && sample.canReceive && !this.data.retryWrite) {
        this.receiptException = true;
        await this.exceptionOpen();
      }
    }
    if (this.showCreatedQr) {
      this.showCreatedQr = false;
      await this.openCode();
    }
  },
  onAdmissionLost(error) {
    this.clearDetail();
    this.setData({ error: error.message });
  },
  clearDetail() {
    this.refreshRevision = (this.refreshRevision || 0) + 1;
    this.invalidateTracking();
    this.clearCode();
    this.detailScope = '';
    this.pendingDetail = null;
    this.setData({ datasetRows: [], datasetRowsMessage: '', datasetRowsPending: false });
    this.setData({ loading: false, presentationMode: false, error: '', sample: null, photoSections: [], user: {}, units: [], receipts: [], exceptions: [], shelves: [],
      logs: [], timeline: [], flowProgress: null, flowPending: false, flowRuntime: null, flowBusy: false, flowError: '', actionDialog: '', exceptionDraft: null, stockLocation: '', coverUrl: '', cardVisible: false, sellingPoints: [], retryWrite: false, detailScope: '',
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
        trackingError: (error && error.message) || '物流查询未完成，请稍后重试',
        trackingRetryAfter: Number(error && error.retryAfterSeconds) || 0,
      });
    }
  },
  changeTab(e) {
    const tab = e.currentTarget.dataset.tab;
    this.setData({ tab });
    if (tab === 'progress' && !this.data.sample?.onsiteProgress) void this.loadFlowProgress();
  },
  async loadDatasetRows() {
    const { sample, presentationMode, datasetRowsPending } = this.data;
    if (!sample || presentationMode || datasetRowsPending || this.detailHidden || this.unloaded) return;
    const revision = this.refreshRevision;
    const current = () => !this.detailHidden && !this.unloaded && this.refreshRevision === revision;
    this.setData({ datasetRows: [], datasetRowsPending: true, datasetRowsMessage: '' });
    try {
      const rows = await api.getWorkflowDatasetRows(sample.id);
      if (current()) this.setData({ datasetRows: rows.map((row, index) => ({
        index, datasetId: row.datasetId, at: row.at, details: formatDatasetEntries(row.values).join(' · '),
      })), datasetRowsMessage: rows.length ? '' : '此样品暂无填报记录' });
    } catch (error) {
      if (current()) this.setData({ datasetRowsMessage: error.message || '填报记录加载失败，请重试' });
    } finally {
      if (current()) this.setData({ datasetRowsPending: false });
    }
  },
  async loadFlowProgress() {
    const { sample, user } = this.data;
    if (!sample || this.detailHidden || this.unloaded) return;
    const canRequest = !sample.deleted && (user.role === 'admin' || (user.id && (user.id === sample.submitterId || sample.typeReadable === true)));
    const revision = this.refreshRevision;
    const request = this.flowRequest = (this.flowRequest || 0) + 1;
    const stillCurrent = () => !this.unloaded && !this.detailHidden && this.refreshRevision === revision && this.flowRequest === request;
    const canRead = canRequest && typeof api.getWorkflowRuntime === 'function';
    this.setData({ flowProgress: sampleProgress(sample, null, canRequest ? 'missing' : 'private'),
      flowPending: Boolean(canRead), flowRuntime: null, flowError: '', flowBusy: Boolean(this.flowSubmission) });
    if (!canRead) return;
    try {
      const runtime = await api.getWorkflowRuntime(sample.id);
      if (stillCurrent()) this.setData({ flowProgress: sampleProgress(sample, runtime), flowPending: false, flowRuntime: runtime });
    } catch (error) {
      if (!stillCurrent()) return;
      const availability = error?.code === errorCode.workflowAccess ? 'private'
        : ['ACTION', errorCode.workflowSetup].includes(error?.code) ? 'missing' : 'unavailable';
      this.setData({ flowProgress: sampleProgress(sample, null, availability), flowPending: false });
    }
  },
  async submitWorkflowTask(event) {
    const { sample, flowRuntime, flowBusy } = this.data;
    const input = event.detail;
    if (flowBusy || this.flowSubmission || this.data.busy || this.data.onsiteBusy || !sample || !flowRuntime || input.expectedRevision !== flowRuntime.revision
      || input.nodeId !== flowRuntime.currentNodeId || this.detailHidden || this.unloaded) return;
    const approval = flowRuntime.tasks?.some(task => task.id === input.nodeId && task.kind === 'approval');
    const command = { ...input, sampleId: sample.id };
    const fingerprint = JSON.stringify(command);
    if (this.workflowIntent?.fingerprint !== fingerprint) {
      this.workflowIntent = { fingerprint, requestId: 'flow-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12) };
    }
    const intent = this.workflowIntent;
    const submission = this.flowSubmission = {};
    const revision = this.refreshRevision;
    const stillCurrent = () => !this.unloaded && !this.detailHidden && this.refreshRevision === revision;
    this.setData({ flowBusy: true, flowError: '' });
    try {
      await api.completeWorkflow({ ...command, requestId: intent.requestId });
      if (this.workflowIntent === intent) this.workflowIntent = null;
      if (stillCurrent()) {
        toast(approval ? '已审核通过' : '已提交办理');
        await this.loadFlowProgress();
      }
    } catch (error) {
      if (!stillCurrent()) return;
      if (approval && (error.code === errorCode.workflowConflict || error.code === errorCode.workflowAccess)) {
        if (this.workflowIntent === intent) this.workflowIntent = null;
        toast(error.code === errorCode.workflowConflict ? '流程已更新，正在查看最新结果' : '当前审核权限已变化');
        await this.loadFlowProgress();
        return;
      }
      this.setData({ flowError: error.message || '提交未完成，请重试。' });
    } finally {
      if (this.flowSubmission === submission) {
        this.flowSubmission = null;
        if (!this.unloaded) this.setData({ flowBusy: false });
      }
    }
  },
  refreshWorkflow() { if (!this.data.flowBusy) void this.loadFlowProgress(); },
  async loadOnsiteRuntime() {
    const sample = this.data.sample;
    if (!sample?.onsiteProgress || this.unloaded || this.detailHidden) return;
    const scope = this.detailScope;
    const pending = this.readOnsiteOperation();
    const revision = this.refreshRevision;
    const request = this.onsiteRead = (this.onsiteRead || 0) + 1;
    const active = () => !this.unloaded && !this.detailHidden && revision === this.refreshRevision && request === this.onsiteRead;
    const canLoad = !sample.deleted && typeof api.getOnsiteRuntime === 'function';
    this.setData({ onsiteRuntime: null, onsiteViewGeneration: 0, onsiteShelfIndex: 0, onsiteLoading: canLoad, onsiteLoadError: '', onsiteRetry: Boolean(pending),
      onsiteBusy: Boolean(this.onsiteSubmission?.scope === scope && this.onsiteSubmission?.sampleId === sample.id) });
    if (!canLoad) { this.setData({ onsiteActionId: '' }); return; }
    try {
      const runtime = await api.getOnsiteRuntime(sample.id);
      if (!active()) return;
      if (!runtime || runtime.scope !== scope) throw new Error('无法读取此批次的办理信息，请刷新后重试。');
      const actions = (Array.isArray(runtime.actions) ? runtime.actions : []).map((action) => Array.isArray(action.shelfOptions)
        ? { ...action, shelfOptions: [{ label: '请选择入库货位', value: '' }, ...action.shelfOptions] } : action);
      const current = this.data.onsiteActionId;
      const onsiteActionId = actions.some((action) => action.id === current) ? current : (actions.length === 1 ? actions[0].id : '');
      this.setData({ onsiteRuntime: { ...runtime, actions }, onsiteActionId, onsiteViewGeneration: request });
    } catch (error) {
      if (active()) this.setData({ onsiteActionId: '', onsiteLoadError: error.message || '暂时无法读取办理信息。' });
    } finally {
      if (active()) this.setData({ onsiteLoading: false });
    }
  },
  selectOnsiteAction(event) {
    if (this.data.onsiteBusy || this.data.onsiteRetry) return;
    const id = event.currentTarget.dataset.id;
    if (id !== this.data.onsiteActionId && this.data.onsiteRuntime?.actions?.some((action) => action.id === id)) {
      this.setData({ onsiteActionId: id, onsiteShelfIndex: 0, onsiteError: '' });
    }
  },
  selectOnsiteShelf(event) {
    const { id, viewGeneration } = event.currentTarget.dataset;
    if (this.data.onsiteBusy || this.data.onsiteRetry || id !== this.data.onsiteActionId ||
      Number(viewGeneration) !== this.data.onsiteViewGeneration) return;
    const action = this.data.onsiteRuntime?.actions?.find((item) => item.id === this.data.onsiteActionId);
    const index = Number(event.detail.value);
    if (Number.isSafeInteger(index) && action?.shelfOptions?.[index]) this.setData({ onsiteShelfIndex: index, onsiteError: '' });
  },
  readOnsiteOperation() {
    if (!this.detailScope || !this.id) return null;
    const operation = wx.getStorageSync(onsiteSlotKey(this.detailScope, this.id));
    return operation?.scope === this.detailScope && operation?.sampleId === this.id && operation?.requestId ? operation : null;
  },
  async submitOnsiteAction(event) {
    const { onsiteRuntime, onsiteActionId, sample, onsiteBusy, busy, retryWrite } = this.data;
    if (this.unloaded || this.detailHidden || this.onsiteSubmission || onsiteBusy || busy || retryWrite ||
      !sample?.onsiteProgress || sample.deleted || !onsiteRuntime || onsiteRuntime.scope !== this.detailScope || !this.detailScope) return;
    if (this.readOnsiteOperation()) { this.setData({ onsiteRetry: true }); return; }
    const action = onsiteRuntime.actions?.find((item) => item.id === onsiteActionId);
    if (!action?.form || action.form.id !== event.detail.formId || action.id !== event.currentTarget.dataset.id || event.detail.attachments?.length) return;
    const shelfId = action.shelfOptions?.[this.data.onsiteShelfIndex]?.value;
    if (action.shelfOptions && !shelfId) { this.setData({ onsiteError: '请选择入库货位。' }); return; }
    const operation = {
      sampleId: sample.id, actionId: action.id, operationId: action.operationId, expectedRevision: onsiteRuntime.revision,
      requestId: 'onsite-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12),
      values: action.shelfOptions ? { ...event.detail.values, shelfId } : event.detail.values, scope: this.detailScope,
    };
    try {
      wx.setStorageSync(onsiteSlotKey(operation.scope, operation.sampleId), operation);
    } catch {
      this.setData({ onsiteError: '无法保存本次办理，请清理本机存储后重试。' });
      return;
    }
    await this.runOnsiteOperation(operation, false);
  },
  retryOnsiteAction() {
    if (this.onsiteSubmission || this.data.onsiteBusy || this.data.busy || this.data.retryWrite) return;
    const operation = this.readOnsiteOperation();
    if (operation) return this.runOnsiteOperation(operation, true);
    this.setData({ onsiteRetry: false, onsiteError: '' });
    return this.refresh();
  },
  async runOnsiteOperation(operation, verifyFirst) {
    const active = () => !this.unloaded && !this.detailHidden && this.detailScope === operation.scope && this.id === operation.sampleId;
    if (!active() || this.onsiteSubmission) return;
    this.onsiteSubmission = operation;
    const clearStored = () => {
      const key = onsiteSlotKey(operation.scope, operation.sampleId);
      if (wx.getStorageSync(key)?.requestId === operation.requestId) wx.removeStorageSync(key);
    };
    this.setData({ onsiteBusy: true, onsiteError: '' });
    try {
      const query = { sampleId: operation.sampleId, operationId: operation.operationId, requestId: operation.requestId, scope: operation.scope };
      let result = verifyFirst ? await api.getOnsiteActionResult(query) : null;
      if (!result) {
        if (!active()) return;
        if (this.data.sample?.deleted) {
          this.setData({ onsiteError: '本批次已归档，暂无可核实的办理回执。' });
          return;
        }
        result = await api.applyOnsiteAction(operation);
      }
      if (result?.operationId !== operation.operationId || !['applied', 'replayed', 'alreadyApplied'].includes(result?.status)) {
        throw new Error('无法确认本次办理，请按原编号核实。');
      }
      clearStored();
      if (active()) {
        this.setData({ onsiteRetry: false, onsiteActionId: '' });
        toast(result.status === 'alreadyApplied' ? '该操作已完成，已读取办理结果' : '办理已记录');
        await this.refresh();
      }
    } catch (error) {
      if (!active()) return;
      if (error.code === 'SCOPE' || isAdmissionDenied(error.code)) { this.clearDetail(); return; }
      const rejected = [errorCode.onsiteConflict, errorCode.onsiteInvalid, 'REJECTED', 'CAPACITY'].includes(error.code);
      if (rejected) clearStored();
      this.setData({ onsiteRetry: !rejected, onsiteError: error.message || '办理结果待确认，请按原编号核实。' });
    } finally {
      if (this.onsiteSubmission === operation) this.onsiteSubmission = null;
      if (active()) this.setData({ onsiteBusy: false });
    }
  },
  async verifySample() {
    if (!this.data.sample?.canVerify || this.data.sample.verified || this.data.busy) return;
    this.setData({ busy: true });
    try {
      await api.saveSample({ ...this.data.sample, verified: true }, this.id, 'verify-' + Date.now());
      if (!this.unloaded) await this.refresh();
    } finally { if (!this.unloaded) this.setData({ busy: false }); }
  },
  edit() { wx.navigateTo({ url: `/pages/sample-form/index?id=${encodeURIComponent(this.id)}` }); },
  receive() { wx.navigateTo({ url: `/pages/sample-receive/index?id=${encodeURIComponent(this.id)}` }); },
  ship() {
    if (this.data.sample?.canShip && !this.data.sample.deleted && this.data.sample.status === 'pending' && !this.data.busy && !this.data.retryWrite)
      this.setData({ actionDialog: 'ship' });
  },
  dismissAction(event) {
    if (this.data.busy || event?.detail?.visible === true) return;
    const returnToReceipt = this.receiptException && this.data.actionDialog === 'exception';
    this.setData({ actionDialog: '', exceptionDraft: null });
    if (returnToReceipt) { this.receiptException = false; wx.navigateBack(); }
  },
  confirmAction() {
    const action = this.data.actionDialog;
    const sample = this.data.sample;
    if (!sample || sample.deleted || !(action === 'ship' ? sample.canShip : action === 'archive' && sample.canEdit)) return;
    if (action === 'ship' && this.data.sample.status !== 'pending') return;
    return this.withWrite(async () => {
      this.setData({ actionDialog: '' });
      if (action === 'archive') {
        await api.deleteSample(this.id);
        if (!this.unloaded) backToList();
        return;
      }
      await api.shipSample(this.id);
      if (this.unloaded) return;
      await this.refresh();
      if (!this.unloaded && this.data.tabs?.some(tab => tab.value === 'logistics')) this.setData({ tab: 'logistics' });
      toast('已记录寄出');
    });
  },
  addSampleNote() {
    return this.withWrite(async () => {
      if (!this.data.sample?.canEdit || this.data.sample.deleted) return;
      const note = await prompt('记录样品进展', '填写本次跟进情况，最多 500 字');
      if (note && !this.unloaded) await this.sendDetailOperation('addSampleNote', [this.id, note], '进展已记录');
    });
  },
  remove() {
    if (this.data.sample?.canEdit && !this.data.sample.deleted && !this.data.busy && !this.data.retryWrite)
      this.setData({ actionDialog: 'archive' });
  },
  toggleUnit(e) { const id = e.currentTarget.dataset.id; this.setData({units:this.data.units.map((u) => ({...u,selected:u.id === id ? !u.selected : u.selected}))}); },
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
      if (this.receiptException && operation.action === 'openException' && !this.unloaded && !this.detailHidden) {
        this.receiptException = false;
        wx.navigateBack();
      }
    }
  },
  retryDetailOperation() { return this.withWrite(() => this.replayDetailOperation(), true); },
  dispose() { return this.withWrite(() => this.performDispose()); },
  async performDispose() {
    const ids = this.data.units.filter((u) => u.selected && u.status === 'stored').map((u) => u.id);
    if (!ids.length) { toast('请先选择在库单件'); return; }
    const action = await choose('处置 ' + ids.length + ' 件实物',[{label:'消耗',id:'consumed'},{label:'退样',id:'returned'},{label:'报废',id:'scrapped'}]); if (!action) return;
    const reason = await prompt('填写处置原因'); if (!reason) return;
    let destination = '';
    if (action.id === 'returned') { destination = await prompt('退样去向 / 收件人及运单说明'); if (!destination) return; }
    if (!await confirm('确认处置单件', '本次选择 ' + ids.length + ' 件，确认后减少在库数量。')) return;
    await this.sendDetailOperation('disposeUnits', [this.id, ids, action.id, reason, destination], '实物处置已记录');
  },
  async exceptionOpen() {
    const { sample, user, busy, retryWrite } = this.data;
    if (!sample || busy || retryWrite || (!sample.canEdit && user.role !== 'admin')) return;
    const revision = this.refreshRevision;
    const state = await api.getSnapshot();
    if (this.unloaded || this.detailHidden || revision !== this.refreshRevision || state.user.id !== user.id) return;
    const assignees = state.users.filter((person) => person.active !== false);
    this.setData({ actionDialog: 'exception', exceptionDraft: { kinds: [
      { label: '少件 / 未收到', id: 'quantity' }, { label: '破损', id: 'damaged' },
      { label: '错货', id: 'wrong' }, { label: '其他', id: 'other' },
    ], assignees: assignees.map((person) => ({ id: person.id, label: person.name + ' · ' + person.id })),
    kindIndex: -1, assigneeIndex: -1, note: '', error: '' } });
  },
  changeException(event) {
    const key = event.currentTarget.dataset.key;
    if (!this.data.exceptionDraft || !['kindIndex','assigneeIndex','note'].includes(key)) return;
    this.setData({ ['exceptionDraft.' + key]: key === 'note' ? event.detail.value : Number(event.detail.value), 'exceptionDraft.error': '' });
  },
  submitException() {
    const draft = this.data.exceptionDraft;
    if (this.data.actionDialog !== 'exception' || !draft) return;
    const kind = draft.kinds[draft.kindIndex], who = draft.assignees[draft.assigneeIndex], note = draft.note.trim();
    if (!kind || !note || !who) {
      this.setData({ 'exceptionDraft.error': !kind ? '请选择异常类型' : (!note ? '请填写异常说明' : '请选择负责人') });
      return;
    }
    return this.withWrite(async () => {
      this.setData({ actionDialog: '', exceptionDraft: null });
      await this.sendDetailOperation('openException', [this.id, { kind: kind.id, note, assigneeId: who.id }], '异常已登记');
    });
  },
  exceptionNote(e) {
    const { id } = e.currentTarget.dataset;
    return this.withWrite(async () => {
      const note = await prompt('追加跟进说明');
      if (note) await this.sendDetailOperation('addExceptionNote', [id, note], '跟进已记录');
    });
  },
  exceptionClose(e) { return this.withWrite(() => this.performExceptionClose(e.currentTarget.dataset.id)); },
  async performExceptionClose(id) {
    const resolution = await prompt('填写实际处理结果'); if (!resolution) return;
    let shortClose = false;
    const ex = this.data.exceptions.find((x) => x.id === id);
    if (ex.kind === 'quantity' && this.data.sample.remainingQuantity > 0) {
      if (!await confirm('确认按实收结清', '仍缺 ' + this.data.sample.remainingQuantity + ' 件。确认不再到货后结束收货，原申报和缺件历史保留。')) return;
      shortClose = true;
    }
    await this.sendDetailOperation('resolveException', [ex.id, { resolution, shortClose }], '异常已结案');
  },
  receiveLateArrival() {
    return this.withWrite(async () => {
      const evidenceRef = await prompt('本批到货凭据', '填写拆包或交接记录编号');
      if (!evidenceRef) return;
      const quantity = await prompt('本次实际到货件数');
      if (!quantity) return;
      const source = await choose('到货来源', [{ label: '原运单迟到', id: 'original' }, { label: '新运单补寄', id: 'new' }]);
      if (!source) return;
      const fields = { evidenceRef, quantity: Number(quantity) };
      if (source.id === 'new') {
        fields.carrier = await prompt('新运单快递公司');
        if (!fields.carrier) return;
        fields.trackingNo = await prompt('新运单号');
        if (!fields.trackingNo) return;
      }
      if (!await confirm('登记后补到货', evidenceRef + ' · 实到 ' + quantity + ' 件')) return;
      await this.sendDetailOperation('receiveLateArrival', [this.id, fields], '后补到货已登记');
    });
  },
  shelveLateUnit(e) {
    const { id } = e.currentTarget.dataset;
    return this.withWrite(async () => {
      const shelf = await choose('选择上架库位', this.data.shelves.map(item => ({ label: item.name, id: item.id })));
      if (shelf) await this.sendDetailOperation('shelveLateUnit', [this.id, id, shelf.id], '单件已上架');
    });
  },
  correctLateUnit(e) {
    const { id } = e.currentTarget.dataset;
    const unit = this.data.units.find(item => item.id === id);
    if (!unit) return;
    return this.withWrite(async () => {
      const reason = await prompt('填写误录冲销原因');
      if (!reason || !await confirm('冲销误录单件', unit.code + ' 冲销后保留原单件编号与批次记录。')) return;
      await this.sendDetailOperation('correctLateUnit', [this.id, id, unit.status, reason], '误录已冲销');
    });
  },
  copyCode() { wx.setClipboardData({ data: this.data.sample.code }); },
  copyTracking() { wx.setClipboardData({ data: this.data.sample.trackingNo }); },
  clearCover(e) {
    if (e.currentTarget.dataset.src === this.data.coverUrl) this.setData({ coverUrl: '' });
  },
  previewImage(e) {
    const index = Number(e.currentTarget.dataset.index);
    const group = this.data.photoSections.find(item => item.rows.some(row => row.index === index && row.src));
    if (group && this.data.sample) wx.navigateTo({ url: '/pages/sample-gallery/index?id=' + encodeURIComponent(this.data.sample.id) +
      '&group=' + encodeURIComponent(group.name) + '&index=' + index });
  },
  async previewSheet() {
    const revision = this.refreshRevision;
    const file = await api.getSampleSheet(this.id);
    const active = () => !this.unloaded && revision === this.refreshRevision;
    if (active()) await openSheetDocument(file, active);
  },
  openCard() { this.setData({ cardVisible: true }); },
  closeCard() { this.setData({ cardVisible: false }); },
  copyCard() { const s = this.data.sample; wx.setClipboardData({ data: `${s.name}\n${s.brand}\n${s.code}\n${this.data.sellingPoints.map((p, i) => `${i + 1}. ${p}`).join('\n')}` }); },
  openCode() {
    this.setData({ codeVisible: true });
    // 弹层打开时才取码：历史样品因此按需补一次，没打开过的记录不写库
    if (this.data.qrPayload || this.data.qrPending) return undefined;
    return this.loadSampleQr();
  },
  closeCode() { this.setData({ codeVisible: false }); },
  clearCode() {
    this.showCreatedQr = false;
    this.qrRevision = (this.qrRevision || 0) + 1;
    this.setData({ codeVisible: false, qrPayload: '', qrPending: false, qrError: '' });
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
