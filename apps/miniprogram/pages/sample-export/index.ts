const { permissionCode } = require('../../miniprogram_npm/@senche/constants/permissions');
const { sampleStatus } = require('../../miniprogram_npm/@senche/constants/sample-status');
const { errorCode } = require('../../miniprogram_npm/@senche/constants/error-codes');
const { webAction } = require('../../miniprogram_npm/@senche/constants/actions');
const { withPagedList } = require('../../miniprogram_npm/@senche/request/index.js');
const { beginPageRead, cancelPageRead, withAuthGuard, withSubmitLock } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { excelTemplateNodes: nodesForTemplate } = require("../../miniprogram_npm/@senche/utils/sample-view.js");
const warehouse = require("../../services/warehouse-api");
const { accessLost, listReadError } = require("../../services/page-utils");
const { pendingRequest } = require("../../services/ui-request");
const statuses = [
  { id: sampleStatus.pending, name: "待寄出" },
  { id: sampleStatus.transit, name: "运输中" },
  { id: sampleStatus.stored, name: "核收结算" },
  { id: sampleStatus.onsite, name: "现场提报 · 未入库" },
];
const fields = [
  { id: "name", name: "样品名称" },
  { id: "code", name: "样品编号" },
  { id: "supplier", name: "厂家" },
];
const { blankQuery, scopeKey, privateDir, openDocument, saveWorkbook } = require('../../services/sample-workbook');
const isAllowed = (state) =>
  Boolean(state?.user) && state.user.active !== false &&
  withAuthGuard(warehouse, state)(permissionCode.sampleExportXlsx, state.user.role === "admin" && state.user.sampleExport === true);
const importRequestId = (step: string) =>
  'xlsx-' + step + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
const importAllowed = (state) =>
  Boolean(state?.user) && state.user.active !== false && withAuthGuard(warehouse, state)(permissionCode.sampleImportXlsx, false);
const emptyImport = () => ({ importName: "", importPreview: null, importResult: null, importMode: "atomic", importCommitPending: false });
const exportContents = [
  "样品编号、名称、分类与状态",
  "负责人、厂家与创建时间（按权限裁剪）",
  "在库货架与申报、实收、库存数量",
  "导出条件、数据版本与明细行数",
];
const fileSizeLabel = (bytes: number) => bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;

function importView(draft) {
  return draft ? {
    importName: draft.file.name,
    importPreview: draft.preview || null,
    importResult: draft.result || null,
    importMode: draft.mode,
    importCommitPending: Boolean(draft.commitKey && !draft.result),
  } : emptyImport();
}

Page({
  data: {
    loading: true,
    allowed: false,
    ledgerAllowed:false,
    importAllowed: false,
    ...emptyImport(),
    query: blankQuery(),
    categories: [],
    owners: [],
    shelves: [],
    blind: false,
    statuses,
    fields,
    exportContents,
    categoryIndex: 0,
    fieldIndex: 0,
    templateNodes: [],
    templateNodeIndex: 0,
    templates: [],
    templateAllowed: false,
    templateError: "",
    templateLoading: false,
    templateIndex: 0,
    templateLink: "",
    templateSamples: [],
    selectedSampleIds: [],
    preview: null,
    requestId: "",
    busy: false,
    error: "",
    notice: "",
    panel: "options",
    exportResult: null,
    shareError: "",
  },
  onLoad(options) {
    this.sampleId = options.sampleId || options.id || "";
    this.templateRead = {};
  },
  onUnload() {
    this.importPicker = null;
    this.importDraft = null;
    cancelPageRead(this);
    cancelPageRead(this.templateRead);
  },
  onHide() {
    cancelPageRead(this);
    cancelPageRead(this.templateRead);
    this.setData({
      loading: true,
      allowed: false,
      templateAllowed: false,
      templateError: "",
      templateLoading: false,
      importAllowed: false,
      ...emptyImport(),
      templates: [],
      templateNodes: [],
      templateLink: "",
      templateSamples: [],
      selectedSampleIds: [],
      busy: false,
      preview: null,
      owners: [],
      shelves: [],
      categories: [],
      error: "",
      notice: "",
      panel: "options",
      exportResult: null,
      shareError: "",
    });
  },
  goBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/samples/index' }) });
    else wx.reLaunch({ url: '/pages/samples/index' });
  },
  async onShow() {
    cancelPageRead(this.templateRead);
    const current = beginPageRead(this);
    this.setData({
      loading: true,
      allowed: false,
      templateAllowed: false,
      templateError: "",
      templateLoading: false,
      importAllowed: false,
      ...emptyImport(),
      busy: false,
      preview: null,
      requestId: "",
      error: "",
      notice: "",
      panel: "options",
      exportResult: null,
      shareError: "",
      owners: [],
      shelves: [],
      categories: [],
    });
    try {
      const state = await warehouse.getSnapshot();
      if (!current()) return;
      let ledgerAllowed = isAllowed(state);
      const templateAllowed = Array.isArray(state.permissions) && warehouse.hasPerm(permissionCode.excelTemplateDownload, state);
      const canImport = importAllowed(state);
      if (!ledgerAllowed && !templateAllowed && !canImport) {
        this.importDraft = null;
        throw new Error("当前成员没有台账访问权限");
      }
      this.account = scopeKey(state.workspace);
      this.importActor = state.workspace.memberId;
      let exportOptions = {};
      let exportError = "";
      if (ledgerAllowed) {
        try {
          const options = await warehouse.sampleExportOptions();
          if (!current()) return;
          exportOptions = {
            categories: [{ id: "", name: "全部分类" }, ...options.categories],
            owners: options.blind ? [] : options.owners,
            shelves: options.shelves,
            blind: options.blind,
            fields: options.blind ? fields.filter(field => field.id !== "supplier") : fields,
          };
          privateDir(this.account);
        } catch (error) {
          if (!canImport && !templateAllowed) throw error;
          ledgerAllowed = false;
          exportError = error.message;
        }
      }
      if (!canImport || this.importDraft?.account !== this.account) this.importDraft = null;
      const query = {
        ...blankQuery(),
        scope: this.sampleId ? "single" : "filtered",
        sampleId: this.sampleId,
      };
      this.setData({
        ...exportOptions,
        error: exportError,
        ledgerAllowed,
        templateAllowed,
        importAllowed: canImport,
        ...importView(this.importDraft),
        templates: [],
        templateIndex: 0,
        templateLink: "",
        templateSamples: state.samples || [],
        selectedSampleIds: this.sampleId ? [this.sampleId] : [],
        query,
        categoryIndex: 0,
        fieldIndex: 0,
        loading: false,
        allowed: true,
      });
      if (templateAllowed) await this.loadTemplates();
    } catch (error) {
      if (current()) {
        if (!this.data.importAllowed) this.importDraft = null;
        this.setData({
          loading: false,
          error: error.message || "导出暂不可用",
        });
      }
    }
  },
  retryTemplates() {
    return this.templateAccessLost ? this.onShow() : this.loadTemplates();
  },
  templateFailure(error) {
    this.templateAccessLost = accessLost(error);
    this.setData({
      templateError: listReadError(error, "模板"),
      ...(this.templateAccessLost ? {
        templates: [], templateNodes: [], templateLink: "", templateSamples: [], selectedSampleIds: [],
      } : {}),
    });
  },
  async loadTemplates() {
    if (!this.data.templateAllowed || this.data.templateLoading || this.data.busy) return;
    this.templateAccessLost = false;
    const current = beginPageRead(this.templateRead);
    this.setData({ templateLoading: true, templateError: "", templateLink: "" });
    try {
      const all = await withPagedList(
        page => warehouse.flowRequest(webAction.excel.listTemplates, {
          page, pageSize: 100, ...(this.sampleId ? { sampleId: this.sampleId } : {}),
        }),
        current,
      );
      if (!current()) return;
      const templates = all.filter(row => row.enabled !== false);
      this.setData({
        templates,
        templateIndex: 0,
        templateNodes: nodesForTemplate(templates[0], templates[0]?.node_names),
        templateNodeIndex: 0,
      });
    } catch (error) {
      if (current()) this.templateFailure(error);
    } finally {
      if (current()) this.setData({ templateLoading: false });
    }
  },
  chooseImportFile() {
    if (!this.data.importAllowed || this.data.busy || this.importPicker || this.data.importCommitPending) return;
    const picker = { account: this.account, actor: this.importActor };
    this.importPicker = picker;
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: ['xlsx'],
      success: ({ tempFiles }) => {
        if (this.importPicker !== picker) return;
        this.importPicker = null;
        if (this.account !== picker.account) return;
        const file = tempFiles?.[0];
        if (!file?.path || !/\.xlsx$/i.test(file.name)) {
          if (this.data.importAllowed) this.setData({ error: "请选择 .xlsx 工作簿" });
          return;
        }
        this.importDraft = { account: picker.account, actor: picker.actor, file, previewKey: importRequestId('preview'), mode: 'atomic' };
        if (this.data.importAllowed) this.setData({ ...importView(this.importDraft), error: "", notice: "" });
      },
      fail: (error) => {
        if (this.importPicker !== picker) return;
        this.importPicker = null;
        if (this.data.importAllowed && !/cancel/i.test(error.errMsg || ''))
          this.setData({ error: "工作簿选取失败，请重试" });
      },
    });
  },
  async previewImport() {
    const draft = this.importDraft;
    if (!this.data.importAllowed || this.data.busy || !draft || draft.account !== this.account || draft.preview || draft.commitKey) return;
    const current = beginPageRead(this);
    return withSubmitLock(this, async () => {
      try {
        draft.upload ||= await warehouse.uploadImportWorkbook(draft.file.path, draft.actor);
        if (!current()) return;
        if (warehouse.currentUser()?.id !== draft.actor)
          throw Object.assign(new Error("当前账号已变化，请重新进入"), { status: 401 });
        const preview = await warehouse.call('excel/preview', {
          method: 'POST', body: draft.upload, key: draft.previewKey,
        });
        if (!current()) return;
        if (!preview || typeof preview.jobId !== 'string' || !Array.isArray(preview.rows) ||
            ![preview.total, preview.passed, preview.failed].every(value => Number.isInteger(value) && value >= 0) ||
            preview.passed + preview.failed !== preview.total)
          throw new Error("预览回执不完整，请使用当前工作簿重试");
        draft.preview = preview;
        this.setData(importView(draft));
      } catch (error) {
        const forbidden = error.status === 401 || error.status === 403;
        if (forbidden && this.importDraft === draft) this.importDraft = null;
        if (current()) this.setData({
          ...(forbidden ? { ...emptyImport(), importAllowed: false } : {}),
          error: error.message || "工作簿预览失败，请重试",
        });
      }
    }, { error: "", notice: "" }, current);
  },
  async openImportReceipt() {
    const draft = this.importDraft;
    const url = draft?.preview?.receiptUrl;
    if (!this.data.importAllowed || this.data.busy || !draft || draft.account !== this.account ||
        warehouse.currentUser()?.id !== draft.actor || typeof url !== 'string' ||
        !/^https:\/\//i.test(url)) return;
    const current = beginPageRead(this);
    return withSubmitLock(this, async () => {
      try {
        const path = await new Promise<string>((resolve, reject) => wx.downloadFile({
          url,
          success: (response) => {
            if (response.statusCode === 200 && response.tempFilePath) resolve(response.tempFilePath);
            else reject(new Error("校验回执下载失败或已过期"));
          },
          fail: () => reject(new Error("校验回执下载失败或已过期")),
        }));
        if (current() && warehouse.currentUser()?.id === draft.actor) await openDocument(path);
      } catch (error) {
        if (current()) this.setData({ error: error.message || "无法打开校验回执" });
      }
    }, { error: "" }, current);
  },
  chooseImportMode(event) {
    const mode = event.currentTarget.dataset.mode;
    const draft = this.importDraft;
    if (!this.data.importAllowed || this.data.busy || !draft?.preview || draft.commitKey ||
        !['atomic', 'partial'].includes(mode)) return;
    draft.mode = mode;
    this.setData({ importMode: mode });
  },
  async commitImport() {
    const draft = this.importDraft;
    if (!this.data.importAllowed || this.data.busy || !draft?.preview ||
        draft.account !== this.account || draft.result || !draft.preview.passed ||
        (draft.mode === 'atomic' && draft.preview.failed)) return;
    if (warehouse.currentUser()?.id !== draft.actor) {
      this.importDraft = null;
      this.setData({ ...emptyImport(), importAllowed: false, error: "当前账号已变化，请重新进入" });
      return;
    }
    const current = beginPageRead(this);
    draft.commitKey ||= importRequestId('commit');
    return withSubmitLock(this, async () => {
      try {
        const result = await warehouse.call('excel/commit', {
          method: 'POST', body: { jobId: draft.preview.jobId, commitMode: draft.mode }, key: draft.commitKey,
        });
        if (result?.status !== 'committed' || result.jobId !== draft.preview.jobId ||
            !Number.isInteger(result.committed))
          throw new Error("提交回执不完整，请重试当前提交");
        draft.result = result;
        if (current()) this.setData(importView(draft));
      } catch (error) {
        const forbidden = error.status === 401 || error.status === 403;
        const stale = ['CONFLICT_VERSION_MISMATCH', 'VERSION_CONFLICT'].includes(error.code);
        if (error.status >= 400 && error.status < 500 && error.status !== 429) draft.commitKey = '';
        if ((forbidden || stale) && this.importDraft === draft) this.importDraft = null;
        if (current()) this.setData({
          ...importView(this.importDraft),
          ...(forbidden ? { importAllowed: false } : {}),
          error: stale ? "样品版本已变化，请获取最新模板后重新导入"
            : error.message || "提交结果待确认，请重试当前提交",
        });
      }
    }, { error: "", notice: "", importCommitPending: true }, current);
  },
  chooseTemplate(event) {
    const templateIndex = Number(event.detail.value);
    this.setData({
      templateIndex,
      templateLink: "",
      templateNodes: nodesForTemplate(this.data.templates[templateIndex], this.data.templates[templateIndex].node_names),
      templateNodeIndex: 0,
    });
  },
  chooseTemplateNode(event) {
    this.setData({
      templateNodeIndex: Number(event.detail.value),
      templateLink: "",
    });
  },
  chooseTemplateSamples(event) {
    this.setData({ selectedSampleIds: event.detail.value, templateLink: "" });
  },
  async generateTemplate() {
    const template = this.data.templates[this.data.templateIndex];
    if (!template || !this.data.allowed || this.data.busy) return;
    const sampleIds =
      template.mode === "batch_create" ? [] : this.data.selectedSampleIds;
    if (template.mode !== "batch_create" && !sampleIds.length) {
      this.setData({ error: "请先选择样品" });
      return;
    }
    if (template.layout_type === "structured_form" && sampleIds.length !== 1) {
      this.setData({ error: "BOM 模板需选择一个样品" });
      return;
    }
    const current = beginPageRead(this);
    return withSubmitLock(this, async () => {
      try {
        const node = this.data.templateNodes[this.data.templateNodeIndex];
        const file = await warehouse.flowRequest(webAction.excel.exportTemplate, {
          templateId: template.id,
          sampleIds,
          ...(node || template.target_node_key ? { nodeKey: node?.id || template.target_node_key } : {}),
        });
        if (!current()) return;
        if (typeof file.url !== "string" || !/^https:\/\//.test(file.url))
          throw new Error("下载链接无效");
        this.setData({
          templateLink: file.url,
          notice: "模板已生成，可复制临时链接到电脑下载",
        });
      } catch (e) {
        if (!current()) return;
        if (accessLost(e)) this.templateFailure(e);
        else this.setData({ error: e.message || "模板生成失败" });
      }
    }, { error: "", templateLink: "" }, current);
  },
  copyTemplate() {
    if (this.data.allowed && this.data.templateLink)
      wx.setClipboardData({ data: this.data.templateLink });
  },
  async openTemplate() {
    if (!this.data.allowed || !this.data.templateLink || this.data.busy) return;
    const current = beginPageRead(this);
    return withSubmitLock(this, async () => {
      try {
        const dest = await new Promise<string>((resolve, reject) =>
          wx.downloadFile({
            url: this.data.templateLink,
            success: (r) =>
              r.statusCode === 200
                ? resolve(r.tempFilePath)
                : reject(new Error("下载失败，请重新生成链接")),
            fail: reject,
          }),
        );
        if (current()) await openDocument(dest);
      } catch (e) {
        if (current())
          this.setData({ error: e.message || "无法打开工作簿" });
      }
    }, { error: "" }, current);
  },
  change(values) {
    cancelPageRead(this);
    this.setData({
      ...values,
      busy: false,
      preview: null,
      requestId: "",
      error: "",
      notice: "",
    });
  },
  scope(event) {
    const scope = event.currentTarget.dataset.value;
    if (scope === this.data.query.scope) return;
    this.change({
      query: { ...blankQuery(), scope },
      categoryIndex: 0,
      fieldIndex: 0,
    });
  },
  search(event) {
    this.change({ query: { ...this.data.query, search: event.detail.value } });
  },
  mode(event) {
    this.change({
      query: { ...this.data.query, mode: event.currentTarget.dataset.value },
    });
  },
  field(event) {
    const fieldIndex = Number(event.detail.value);
    this.change({
      fieldIndex,
      query: { ...this.data.query, field: this.data.fields[fieldIndex].id },
    });
  },
  category(event) {
    const categoryIndex = Number(event.detail.value);
    this.change({
      categoryIndex,
      query: {
        ...this.data.query,
        categoryId: this.data.categories[categoryIndex].id,
      },
    });
  },
  multiple(event) {
    const key = event.currentTarget.dataset.key;
    this.change({ query: { ...this.data.query, [key]: event.detail.value } });
  },
  date(event) {
    const key = event.currentTarget.dataset.key;
    this.change({
      query: { ...this.data.query, [key]: event.detail.value || "" },
    });
  },
  clearDates() {
    this.change({ query: { ...this.data.query, from: "", until: "" } });
  },
  async previewRows() {
    if (this.data.busy || !this.data.allowed || !this.data.ledgerAllowed) return;
    const current = beginPageRead(this);
    const query = structuredCloneQuery(this.data.query);
    return withSubmitLock(this, async () => {
      try {
        const preview = await warehouse.previewSampleExport(query);
        if (!current()) return;
        this.setData({
          preview,
          requestId:
            "export-" +
            Date.now().toString(36) +
            "-" +
            Math.random().toString(36).slice(2, 12),
        });
      } catch (error) {
        if (current())
          this.setData({ error: error.message || "预览失败" });
      }
    }, {
      preview: null,
      requestId: "",
      error: "",
      notice: "",
    }, current);
  },
  async generateExport() {
    if (this.data.busy || !this.data.allowed || !this.data.ledgerAllowed || !this.sampleId) return;
    if (this.data.preview && this.data.requestId) {
      await this.download();
      return;
    }
    await this.previewRows();
    const preview = this.data.preview;
    if (!preview || this.data.error) return;
    if (preview.total !== 1) {
      this.setData({
        error: preview.total === 0 ? "未找到可导出的样品" : "单样品导出结果异常，请重新预览",
        preview: null,
        requestId: "",
      });
      return;
    }
    await this.download();
  },
  async download() {
    const { preview, requestId } = this.data;
    if (
      this.data.busy ||
      !preview ||
      preview.total === 0 ||
      preview.total > preview.limit
    )
      return;
    const current = beginPageRead(this);
    return withSubmitLock(this, async () => {
      try {
        const file = await warehouse.exportSamplesXlsx(
          structuredCloneQuery(this.data.query),
          preview.previewToken,
          requestId,
        );
        if (!current()) return;
        const state = await warehouse.getSnapshot();
        if (!current()) return;
        if (!isAllowed(state) || scopeKey(state.workspace) !== this.account)
          throw Object.assign(new Error("当前成员权限已变化，请重新进入"), {
            code: errorCode.exportAccess,
          });
        const saved = await saveWorkbook(file, preview, this.account, requestId);
        if (current()) this.setData({
          notice: "已打开工作簿",
          panel: "result",
          exportResult: { ...saved, sizeLabel: fileSizeLabel(saved.bytes) },
          shareError: "",
        });
      } catch (error) {
        if (!current()) return;
        const reset = [
          errorCode.exportStale,
          errorCode.exportConflict,
          errorCode.exportAccess,
          errorCode.membership,
          errorCode.identity,
        ].includes(error.code);
        const lostAccess = [errorCode.exportAccess, errorCode.membership, errorCode.identity].includes(
          error.code,
        );
        this.setData({
          error: error.message || "导出失败，请重试",
          ...(reset ? { preview: null, requestId: "" } : {}),
          ...(lostAccess
            ? { allowed: false, categories: [], shelves: [], owners: [] }
            : {}),
        });
      }
    }, { error: "", notice: "" }, current);
  },
  async openExportedFile() {
    const result = this.data.exportResult;
    if (this.data.busy || this.data.panel !== "result" || !result?.path) return;
    const current = beginPageRead(this);
    return withSubmitLock(this, async () => {
      try {
        await openDocument(result.path);
        if (current()) this.setData({ notice: "已打开工作簿" });
      } catch (error) {
        if (current()) this.setData({ error: error.message || "无法打开工作簿" });
      }
    }, { error: "", notice: "" }, current);
  },
  async shareExport() {
    if (this.data.busy || this.data.panel !== "result" || !this.data.exportResult) return;
    const current = beginPageRead(this);
    return withSubmitLock(this, async () => {
      try {
        await pendingRequest("导出文件分享");
      } catch (error) {
        if (current()) this.setData({ shareError: `${error.message}（${error.code || "UI_API_PENDING"}）` });
      }
    }, { shareError: "" }, current);
  },
});
function structuredCloneQuery(query) {
  return {
    ...query,
    statuses: [...query.statuses],
    ownerIds: [...query.ownerIds],
    shelfIds: [...query.shelfIds],
  };
}
