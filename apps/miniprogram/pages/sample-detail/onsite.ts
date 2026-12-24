const { errorCode } = require('../../miniprogram_npm/@senche/constants/error-codes');
const onsiteSlotKey = (scope, sampleId) => 'senche.onsite.v1:' + scope + ':' + sampleId;
const { toast, isAdmissionDenied } = require('../../services/page-utils');
module.exports = (api) => ({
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
});
