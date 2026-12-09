const { permissionCode } = require('../../miniprogram_npm/@senche/constants/permissions');
const { sampleStatus } = require('../../miniprogram_npm/@senche/constants/sample-status');
const { errorCode } = require('../../miniprogram_npm/@senche/constants/error-codes');
const { webAction } = require('../../miniprogram_npm/@senche/constants/actions');
const { withPagedList } = require('../../miniprogram_npm/@senche/request/index.js');
const { beginPageRead, cancelPageRead, withAuthGuard, withSubmitLock } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { excelTemplateNodes: nodesForTemplate } = require("../../miniprogram_npm/@senche/utils/sample-view.js");
const warehouse = require("../../services/warehouse-api");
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
const blankQuery = () => ({
  scope: "filtered",
  sampleId: "",
  categoryId: "",
  statuses: [] as string[],
  ownerIds: [] as string[],
  shelfIds: [] as string[],
  from: "",
  until: "",
  mode: "text",
  field: "name",
  search: "",
});
const isAllowed = (state) =>
  state?.user?.active === true &&
  withAuthGuard(warehouse, state)(permissionCode.sampleExportXlsx, state.user.role === "admin" && state.user.sampleExport === true);
function scopeKey(scope) {
  const parts = [scope?.id, scope?.memberId, scope?.accountId];
  if (
    !parts.every(
      (v) => typeof v === "string" && /^[a-zA-Z0-9_-]{1,96}$/.test(v),
    )
  )
    throw new Error("无法确认当前仓库和账号");
  return parts.join(".");
}
function options(snapshot) {
  if (!snapshot.exportFilterOptions || !Array.isArray(snapshot.categoryNodes)) {
    throw new Error("云端导出目录尚未就绪，请核对仓库版本");
  }
  return {
    categories: [
      { id: "", name: "全部分类" },
      ...snapshot.categoryNodes.map((c) => ({
        id: c.id,
        name: c.path.join(" / "),
      })),
    ],
    ...snapshot.exportFilterOptions,
  };
}
function privateDir(key: string) {
  const dir = wx.env.USER_DATA_PATH + "/senche-sample-exports/" + key;
  const fs = wx.getFileSystemManager();
  try {
    fs.accessSync(dir);
  } catch {
    fs.mkdirSync(dir, true);
  }
  for (const name of fs.readdirSync(dir)) {
    if (!/^样品台账_\d{14}_export-[a-z0-9-]+\.xlsx$/.test(name)) continue;
    const path = dir + "/" + name;
    try {
      const modified = fs.statSync(path).lastModifiedTime;
      const ms = modified < 1e12 ? modified * 1000 : modified;
      if (ms < Date.now() - 86400000) fs.unlinkSync(path);
    } catch {
      /* The file may already have been removed by WeChat. */
    }
  }
  return dir;
}
function openDocument(path: string) {
  return new Promise<void>((resolve, reject) =>
    wx.openDocument({
      filePath: path,
      fileType: "xlsx",
      showMenu: true,
      success: () => resolve(),
      fail: () => reject(new Error("工作簿已生成，微信未能打开，请重试")),
    }),
  );
}
Page({
  data: {
    loading: true,
    allowed: false,
    ledgerAllowed:false,
    query: blankQuery(),
    categories: [],
    owners: [],
    shelves: [],
    statuses,
    fields,
    categoryIndex: 0,
    fieldIndex: 0,
    templateNodes: [],
    templateNodeIndex: 0,
    templates: [],
    templateIndex: 0,
    templateLink: "",
    templateSamples: [],
    selectedSampleIds: [],
    preview: null,
    requestId: "",
    busy: false,
    error: "",
    notice: "",
  },
  onLoad(options) {
    this.sampleId = options.id || "";
  },
  onUnload() {
    cancelPageRead(this);
  },
  onHide() {
    cancelPageRead(this);
    this.setData({
      loading: true,
      allowed: false,
      templates: [],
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
    });
  },
  async onShow() {
    const current = beginPageRead(this);
    this.setData({
      loading: true,
      allowed: false,
      busy: false,
      preview: null,
      requestId: "",
      error: "",
      notice: "",
      owners: [],
      shelves: [],
      categories: [],
    });
    try {
      const state = await warehouse.getSnapshot({ exportOptions: true });
      if (!current()) return;
      const ledgerAllowed=isAllowed(state);
      const templateAllowed=Array.isArray(state.permissions)&&warehouse.hasPerm(permissionCode.excelTemplateDownload,state);
      if (!ledgerAllowed && !templateAllowed) throw new Error("当前成员没有样品导出授权");
      this.account = scopeKey(state.workspace);
      privateDir(this.account);
      const query = {
        ...blankQuery(),
        scope: this.sampleId ? "single" : "filtered",
        sampleId: this.sampleId,
      };
      this.setData({
        ...(ledgerAllowed?options(state):{}),
        ledgerAllowed,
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
      if (Array.isArray(state.permissions)) {
        const all = await withPagedList(
          page => warehouse.flowRequest(webAction.excel.listTemplates, { page, pageSize: 100 }),
          current,
        );
        if (!current()) return;
        const templates = all.filter(row => row.enabled !== false);
        this.setData({
          templates,
          templateNodes: nodesForTemplate(templates[0]),
          templateNodeIndex: 0,
        });
      }
    } catch (error) {
      if (current())
        this.setData({
          loading: false,
          error: error.message || "导出暂不可用",
        });
    }
  },
  chooseTemplate(event) {
    const templateIndex = Number(event.detail.value);
    this.setData({
      templateIndex,
      templateLink: "",
      templateNodes: nodesForTemplate(this.data.templates[templateIndex]),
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
          ...(node ? { nodeKey: node.id } : {}),
        });
        if (!current()) return;
        if (typeof file.url !== "string" || !/^https:\/\//.test(file.url))
          throw new Error("下载链接无效");
        this.setData({
          templateLink: file.url,
          notice: "模板已生成，可复制临时链接到电脑下载",
        });
      } catch (e) {
        if (current())
          this.setData({ error: e.message || "模板生成失败" });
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
      query: { ...this.data.query, field: fields[fieldIndex].id },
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
        if (
          !/^样品台账_\d{14}\.xlsx$/.test(file.fileName) ||
          !Number.isInteger(file.bytes) ||
          file.bytes <= 0 ||
          file.bytes > 524288 ||
          typeof file.base64 !== "string" ||
          file.base64.length !== Math.ceil(file.bytes / 3) * 4 ||
          file.count !== preview.total ||
          file.revision !== preview.revision
        )
          throw new Error("工作簿回包不完整，请重试");
        const path =
          privateDir(this.account) +
          "/" +
          file.fileName.slice(0, -5) +
          "_" +
          requestId +
          ".xlsx";
        const fs = wx.getFileSystemManager();
        fs.writeFileSync(path, file.base64, "base64");
        if (fs.statSync(path).size !== file.bytes)
          throw new Error("本机工作簿写入不完整，请重试");
        await openDocument(path);
        if (current()) this.setData({ notice: "已打开工作簿" });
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
});
function structuredCloneQuery(query) {
  return {
    ...query,
    statuses: [...query.statuses],
    ownerIds: [...query.ownerIds],
    shelfIds: [...query.shelfIds],
  };
}
