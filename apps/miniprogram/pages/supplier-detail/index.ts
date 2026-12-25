const { beginPageRead, cancelPageRead, withAuthGuard, withSubmitLock } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const server = require('../../services/server-api');
const { accessLost, detail: openSampleDetail, guardPage, toast } = require('../../services/page-utils');
const { toPageErrorMessage } = require('../../services/ui-request');
const {
  createSupplier, downloadSupplierQualification, getSupplier, listSupplierSamples,
  reviewSupplier, setSupplierEnabled, updateSupplier, uploadSupplierQualification,
} = require('../../services/supplier-api');
const {
  accessDeniedState,
  actionError,
  createDetailData,
  detailState,
  emptyEditorErrors,
  emptyEditorForm,
  hiddenDetailState,
  pageTitle,
  reviewConfirmed,
  stableRequestId,
  supplierInputFromForm,
  validateSupplierInput,
} = require('./model');
import type { LocalFile, SupplierDetail } from '../../services/supplier-api';
import type { FieldEvent, FileEvent, SampleEvent, ValueEvent } from './model';

Page(guardPage({
  data: createDetailData(),
  onLoad(options: { id?: string; mode?: string } = {}) {
    this.supplierId = options.id || '';
    this.pageMode = options.mode === 'new' || options.mode === 'edit' ? options.mode : 'view';
    this.requestAttempts = {};
    this.sampleRead = {};
    this.editorReady = false;
    const navigationTitle = pageTitle(this.pageMode);
    this.setData({
      supplierId: this.supplierId,
      mode: this.pageMode,
      isEditor: this.pageMode !== 'view',
      navigationTitle,
    });
    wx.setNavigationBarTitle({ title: navigationTitle });
  },
  onShow() {
    this.visible = true;
    this.setData({ visible: true });
    return this.refresh();
  },
  onHide() {
    this.visible = false;
    cancelPageRead(this);
    cancelPageRead(this.sampleRead);
    this.editorReady = false;
    this.setData(hiddenDetailState());
  },
  onUnload() {
    this.gone = true;
    this.visible = false;
    cancelPageRead(this);
    cancelPageRead(this.sampleRead);
  },
  goBack() {
    if (this.data.busy) return;
    const pages = getCurrentPages();
    if (pages.length > 1) wx.navigateBack();
    else wx.reLaunch({ url: '/pages/suppliers/index' });
  },
  isCurrent(current: () => boolean, actor?: string) {
    return current() && !this.gone && this.visible && (!actor || server.currentUser()?.id === actor);
  },
  clearAccess(message: string) {
    cancelPageRead(this);
    cancelPageRead(this.sampleRead);
    this.setData(accessDeniedState(message));
  },
  applyDetail(detail: SupplierDetail, resetEditor = false) {
    if (resetEditor) this.editorReady = true;
    this.setData(detailState(detail, resetEditor));
  },
  async refresh() {
    const current = beginPageRead(this);
    const actor = server.currentUser()?.id;
    this.setData({ loading: true, error: '' });
    try {
      await server.startSession();
      const user = server.currentUser();
      const permissions = server.permissions();
      const allowed = Boolean(user) && user.active !== false &&
        withAuthGuard(server, { permissions })('warehouse:supplier:manage', () => user?.role === 'admin');
      if (!this.isCurrent(current, actor)) return;
      if (!allowed) {
        this.clearAccess('暂无权限查看或维护供应商，请联系管理员开通权限');
        return;
      }
      this.setData({ allowed: true });
      if (this.pageMode === 'new') {
        if (!this.editorReady) {
          this.editorReady = true;
          this.setData({ form: emptyEditorForm(), errors: emptyEditorErrors(), formError: '' });
        }
        this.setData({ loading: false, detail: null, isEditor: true });
        return;
      }
      if (!this.supplierId) {
        this.setData({ loading: false, detail: null, error: '缺少供应商标识，无法读取档案' });
        return;
      }
      const detail: SupplierDetail = await getSupplier(this.supplierId);
      if (!this.isCurrent(current, actor)) return;
      this.applyDetail(detail, this.pageMode === 'edit');
    } catch (error) {
      if (!this.isCurrent(current, actor)) return;
      if (accessLost(error)) {
        this.clearAccess('登录状态或供应商权限已失效，请重新登录或联系管理员');
        return;
      }
      this.setData({
        loading: false,
        detail: null,
        error: toPageErrorMessage(error, '供应商档案暂时无法加载，请重试'),
      });
    }
  },
  retry() {
    if (!this.data.loading && !this.data.busy) return this.refresh();
  },
  inputField(event: FieldEvent) {
    const field = event.currentTarget.dataset.field;
    if (!Object.hasOwn(emptyEditorForm(), field) || this.data.busy) return;
    this.setData({
      [`form.${field}`]: event.detail.value,
      [`errors.${field}`]: '',
      formError: '',
    });
  },
  attempt(slot: string, fingerprint: string): string {
    return stableRequestId(this.requestAttempts, slot, fingerprint);
  },
  async saveSupplier() {
    if (!this.data.allowed || !this.data.isEditor || this.data.busy) return;
    const input = supplierInputFromForm(this.data.form, this.data.detail?.qualifications || []);
    const errors = validateSupplierInput(input);
    if (Object.values(errors).some(Boolean)) {
      this.setData({ errors, formError: '请先修正表单中的问题' });
      return;
    }
    const id = this.supplierId;
    const version = this.data.detail?.version;
    const operation = this.pageMode === 'new' ? 'create' : 'edit';
    const operationId = this.attempt(operation, JSON.stringify([id, version, input]));
    const actor = server.currentUser()?.id;
    const current = beginPageRead(this);
    return withSubmitLock(this, async () => {
      try {
        const result = operation === 'create'
          ? await createSupplier(input, operationId)
          : await updateSupplier(id, input, version, operationId);
        const fresh: SupplierDetail = await getSupplier(result.id);
        if (!this.isCurrent(current, actor)) return;
        if (fresh.version < result.version || fresh.name !== input.name || fresh.contactPhone !== input.contactPhone) {
          throw new Error('供应商保存结果未能完整回读，请刷新核对');
        }
        this.pageMode = 'view';
        this.supplierId = result.id;
        this.applyDetail(fresh);
        this.setData({ mode: 'view', isEditor: false, navigationTitle: '供应商档案', formError: '' });
        wx.setNavigationBarTitle({ title: '供应商档案' });
        toast('供应商已保存');
      } catch (error) {
        if (!this.isCurrent(current, actor)) return;
        if (accessLost(error)) {
          this.clearAccess('登录状态或供应商权限已失效，请重新登录或联系管理员');
          return;
        }
        const message = actionError(error);
        this.setData({ formError: message });
        toast(message);
      }
    }, { formError: '', errors: emptyEditorErrors() }, () => !this.gone);
  },
  editSupplier() {
    const detail = this.data.detail;
    if (!this.data.allowed || !detail || this.data.busy) return;
    this.pageMode = 'edit';
    this.editorReady = false;
    this.setData({ mode: 'edit', isEditor: true, navigationTitle: '编辑供应商', formError: '' });
    wx.setNavigationBarTitle({ title: '编辑供应商' });
    this.applyDetail(detail, true);
  },
  openAudit() {
    if (!this.data.allowed || !this.data.detail || this.data.busy) return;
    this.setData({
      auditVisible: true,
      auditConclusion: 'approved',
      auditNote: '',
      auditError: '',
    });
  },
  closeAudit() {
    if (!this.data.busy) this.setData({ auditVisible: false, auditError: '' });
  },
  selectAuditConclusion(event: ValueEvent) {
    const value = event.currentTarget.dataset.value;
    if (this.data.busy || !['approved', 'risky', 'incomplete'].includes(value)) return;
    this.setData({ auditConclusion: value, auditError: '' });
  },
  inputAuditNote(event: { detail: { value: string } }) {
    if (!this.data.busy) this.setData({ auditNote: event.detail.value, auditError: '' });
  },
  async recoverDetail(current: () => boolean, actor?: string): Promise<SupplierDetail | null> {
    if (!this.supplierId || !this.isCurrent(current, actor)) return null;
    try {
      const fresh: SupplierDetail = await getSupplier(this.supplierId);
      if (this.isCurrent(current, actor)) {
        this.applyDetail(fresh);
        return fresh;
      }
    } catch (error) {
      if (this.isCurrent(current, actor) && accessLost(error)) {
        this.clearAccess('登录状态或供应商权限已失效，请重新登录或联系管理员');
      }
    }
    return null;
  },
  async saveAudit() {
    const detail = this.data.detail;
    if (!this.data.allowed || !detail || this.data.busy) return;
    const conclusion = this.data.auditConclusion;
    const note = this.data.auditNote.trim();
    if (conclusion !== 'approved' && !note) {
      this.setData({ auditError: '标记风险或资质不全时必须填写说明' });
      return;
    }
    const input = { conclusion, note, version: detail.version };
    const operationId = this.attempt('review', JSON.stringify([detail.id, input]));
    const actor = server.currentUser()?.id;
    const current = beginPageRead(this);
    return withSubmitLock(this, async () => {
      try {
        const result = await reviewSupplier(detail.id, input, operationId);
        const fresh: SupplierDetail = await getSupplier(detail.id);
        if (!this.isCurrent(current, actor)) return;
        if (fresh.version < result.version || !reviewConfirmed(fresh, conclusion)) {
          throw new Error('审核结果未能回读，请刷新核对');
        }
        this.applyDetail(fresh);
        this.setData({ auditVisible: false, auditError: '' });
        toast('审核结果已保存');
      } catch (error) {
        if (!this.isCurrent(current, actor)) return;
        if (accessLost(error)) {
          this.clearAccess('登录状态或供应商权限已失效，请重新登录或联系管理员');
          return;
        }
        const message = actionError(error);
        this.setData({ auditError: message });
        const fresh = await this.recoverDetail(current, actor);
        if (fresh && fresh.version !== detail.version) {
          this.setData({ auditVisible: false, auditError: '' });
          toast(reviewConfirmed(fresh, conclusion) ? '已核实审核结果' : '档案已更新，请核对后重新审核');
          return;
        }
        toast(message);
      }
    }, { auditError: '' }, () => !this.gone);
  },
  openEnabledDialog() {
    if (!this.data.allowed || !this.data.detail || this.data.busy) return;
    this.setData({ enabledDialog: true, enabledError: '' });
  },
  closeEnabledDialog() {
    if (!this.data.busy) this.setData({ enabledDialog: false, enabledError: '' });
  },
  async confirmEnabled() {
    const detail = this.data.detail;
    if (!this.data.allowed || !detail || this.data.busy) return;
    const enabled = !detail.enabled;
    const operationId = this.attempt('enabled', JSON.stringify([detail.id, enabled, detail.version]));
    const actor = server.currentUser()?.id;
    const current = beginPageRead(this);
    return withSubmitLock(this, async () => {
      try {
        const result = await setSupplierEnabled(detail.id, enabled, detail.version, operationId);
        const fresh: SupplierDetail = await getSupplier(detail.id);
        if (!this.isCurrent(current, actor)) return;
        if (fresh.version < result.version || fresh.enabled !== enabled) {
          throw new Error('启停结果未能回读，请刷新核对');
        }
        this.applyDetail(fresh);
        this.setData({ enabledDialog: false, enabledError: '' });
        toast(enabled ? '供应商已恢复' : '供应商已停用');
      } catch (error) {
        if (!this.isCurrent(current, actor)) return;
        if (accessLost(error)) {
          this.clearAccess('登录状态或供应商权限已失效，请重新登录或联系管理员');
          return;
        }
        const message = actionError(error);
        this.setData({ enabledError: message });
        const fresh = await this.recoverDetail(current, actor);
        if (fresh && fresh.version !== detail.version) {
          this.setData({ enabledDialog: false, enabledError: '' });
          toast(fresh.enabled === enabled ? '已核实启停结果' : '档案已更新，请核对后重新操作');
          return;
        }
        toast(message);
      }
    }, { enabledError: '' }, () => !this.gone);
  },
  chooseQualification() {
    if (!this.data.allowed || !this.data.detail || this.data.busy) return;
    const actor = server.currentUser()?.id;
    return withSubmitLock(this, async () => {
      try {
        const file = await new Promise<LocalFile | null>((resolve, reject) => {
          wx.chooseMessageFile({
            count: 1,
            type: 'all',
            success: (result: { tempFiles?: Array<{ path?: string; name?: string; size: number }> }) => {
              const item = result.tempFiles?.[0];
              resolve(item?.path ? { path: item.path, name: item.name || '资质附件', size: item.size } : null);
            },
            fail: (error: { errMsg?: string }) => error.errMsg?.includes('cancel') ? resolve(null) : reject(error),
          });
        });
        if (!file || !this.visible || this.gone) return;
        const operationId = this.attempt('upload', JSON.stringify([this.supplierId, file.path, file.name, file.size]));
        await uploadSupplierQualification(file, operationId);
      } catch (error) {
        if (!this.visible || this.gone || (actor && server.currentUser()?.id !== actor)) return;
        const message = actionError(error);
        this.setData({ qualificationError: message });
        toast(message);
      }
    }, { qualificationError: '' }, () => !this.gone);
  },
  previewQualification(event: FileEvent) {
    const fileId = event.currentTarget.dataset.fileId;
    if (!this.data.allowed || !fileId || this.data.busy) return;
    return withSubmitLock(this, async () => {
      try {
        const file = await downloadSupplierQualification(fileId);
        if (!this.visible || this.gone) return;
        if (file.mime.startsWith('image/')) wx.previewImage({ urls: [file.url] });
        else wx.openDocument({ filePath: file.url, showMenu: true });
      } catch (error) {
        if (!this.visible || this.gone) return;
        const message = actionError(error);
        this.setData({ qualificationError: message });
        toast(message);
      }
    }, { qualificationError: '' }, () => !this.gone);
  },
  showAllSamples() {
    if (!this.data.allowed || !this.data.detail?.canViewSamples || this.data.busy) return;
    this.setData({ samplesExpanded: true });
    return this.loadSamples(1);
  },
  closeSamples() {
    cancelPageRead(this.sampleRead);
    this.setData({ samplesExpanded: false, samplesLoading: false, samplesError: '', sampleRows: [] });
  },
  async loadSamples(page: number) {
    const current = beginPageRead(this.sampleRead);
    const actor = server.currentUser()?.id;
    this.setData({ samplesLoading: true, samplesError: '' });
    try {
      const result = await listSupplierSamples(this.supplierId, { page, pageSize: this.data.samplePageSize });
      if (!this.isCurrent(current, actor) || !this.data.samplesExpanded) return;
      this.setData({
        sampleRows: result.rows,
        samplePage: result.page,
        sampleHasMore: result.hasMore,
        samplesLoading: false,
      });
    } catch (error) {
      if (!this.isCurrent(current, actor)) return;
      if (accessLost(error)) {
        this.clearAccess('登录状态或样品权限已失效，请重新登录或联系管理员');
        return;
      }
      this.setData({ sampleRows: [], samplesLoading: false, samplesError: toPageErrorMessage(error, '关联样品读取失败，请重试') });
    }
  },
  retrySamples() {
    if (!this.data.samplesLoading) return this.loadSamples(this.data.samplePage);
  },
  previousSamples() {
    if (!this.data.samplesLoading && this.data.samplePage > 1) return this.loadSamples(this.data.samplePage - 1);
  },
  nextSamples() {
    if (!this.data.samplesLoading && this.data.sampleHasMore) return this.loadSamples(this.data.samplePage + 1);
  },
  openSample(event: SampleEvent) {
    const id = event.currentTarget.dataset.id;
    if (id) openSampleDetail(id);
  },
  noop() {},
}));
