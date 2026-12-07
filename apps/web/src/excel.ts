interface ExcelColumn {
  type?: string;
  col_index: number;
  column_key: string;
  header_label: string;
  field_key: string;
  is_key_column: boolean;
  is_editable: boolean;
  is_required: boolean;
  data_validation?: Record<string, unknown>;
}
interface ExcelTemplate {
  id: string;
  name: string;
  version: number;
  enabled: boolean;
  template_code: string;
  workflow_version_id: string;
  target_node_key: string;
  mode: string;
  layout_type: string;
  tamper_policy: string;
  fields?: { node_keys?: string[] };
  columns_json: ExcelColumn[];
}
interface ExcelRow {
  rowNumber: number;
  status: string;
  field_diffs: { field_key: string; old_value: unknown; new_value: unknown }[];
  errors: unknown[];
  warnings: unknown[];
}
interface ExcelJob {
  jobId: string;
  status: string;
  total: number;
  passed: number;
  failed: number;
  committed?: number;
  rows: ExcelRow[];
  receiptUrl?: string;
  hasMore?: boolean;
}
interface ExcelHistory {
  summary?: { total: number };
  id: string;
  jobId?: string;
  status: string;
  created_at: string;
  total: number;
}
interface ExcelPage<T> {
  rows: T[];
  hasMore: boolean;
}
const excelNodeNames: Record<string, string> = {
  N1_SUBMIT: "买手提报",
  N2_WAREHOUSE_IN: "收样入库",
  N3_SAMPLE_AUDIT: "样品初审",
  N4_PRE_PRICING: "初筛核价",
  N6A_BUYER_DETAIL: "买手补录与报价",
  N6B_PRICING_BOM: "指导价核算",
  N6C_QC_AUDIT: "品控验厂",
  N6D_DESIGN: "设计打样",
  N6E_LOGISTICS: "仓配测算",
  N7_EXEC_OFFICE: "总办排期",
};
const excelModes = [
  { id: "batch_create", name: "批量新建" },
  { id: "batch_supplement", name: "补录空项" },
  { id: "batch_update", name: "更新字段" },
];
let excelTemplates: ExcelTemplate[] = [],
  excelEditing: ExcelTemplate | undefined,
  excelJob: ExcelJob | undefined;
let excelEdit = false,
  excelJobPage = 1,
  excelHistoryPage = 1,
  excelDownload = "";
const excelCan = (perm: string) => state?.permissions?.includes(perm);
function safeExcelLink(url: string | undefined, label: string) {
  if (!url) return "";
  try {
    if (new URL(url).protocol === "https:")
      return (
        '<a rel="noopener noreferrer" target="_blank" href="' +
        escapeText(url) +
        '">' +
        label +
        "</a>"
      );
  } catch {}
  return "";
}
function excelDetails(v: unknown): string {
  if (v === null || v === undefined || v === "") return "空";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}
function excelJobPanel(job: ExcelJob) {
  return (
    '<section class="panel"><h2>导入结果</h2><p>共 ' +
    escapeText(job.total) +
    " 行 · 通过 " +
    escapeText(job.passed) +
    " 行 · 失败 " +
    escapeText(job.failed) +
    " 行" +
    (job.committed === undefined
      ? ""
      : " · 已写入 " + escapeText(job.committed) + " 行") +
    "</p>" +
    safeExcelLink(job.receiptUrl, "下载校验回执 XLSX") +
    table(
      ["行", "状态", "字段变化", "错误或提醒"],
      (job.rows || []).map((r) =>
        tr(
          escapeText(r.rowNumber),
          escapeText(r.status),
          (r.field_diffs || [])
            .map(
              (d) =>
                escapeText(d.field_key) +
                " · " +
                escapeText(excelDetails(d.old_value)) +
                " → " +
                escapeText(excelDetails(d.new_value)),
            )
            .join("<br>"),
          [...(r.errors || []), ...(r.warnings || [])]
            .map((x) => escapeText(excelDetails(x)))
            .join("<br>"),
        ),
      ),
    ) +
    (excelJobPage > 1 ? button("xlsx-row-prev", "上一页") : "") +
    (job.hasMore ? button("xlsx-row-next", "下一页") : "") +
    (job.status === "previewed" && excelCan("sample:import:xlsx")
      ? '<form id="xlsx-commit"><label>提交方式<select name="commitMode"><option value="atomic">全部通过才写入</option><option value="partial">仅写入通过行</option></select></label><button class="primary">确认导入</button></form>'
      : "") +
    "</section>"
  );
}
function excelColumnInputs(c?: ExcelColumn) {
  return (
    '<fieldset class="grid">' +
    input("header_label", "表头", c?.header_label, true) +
    input("column_key", "列标识", c?.column_key, true) +
    input("field_key", "表单字段", c?.field_key, true) +
    (["is_key_column", "is_editable", "is_required"] as const)
      .map(
        (key, i) =>
          '<label><input type="checkbox" name="' +
          key +
          '" ' +
          (c?.[key] ? "checked" : "") +
          ">" +
          ["定位主键", "允许填写", "必填"][i] +
          "</label>",
      )
      .join("") +
    input(
      "data_validation",
      "数据校验规则（JSON）",
      c?.data_validation ? JSON.stringify(c.data_validation) : "",
    ) +
    '<button type="button" data-action="xlsx-remove-column">移除此列</button>' +
    "</fieldset>"
  );
}
function excelEditor() {
  const t = excelEditing;
  return (
    '<section class="panel"><h2>' +
    (t ? "编辑模板" : "新建批量模板") +
    '</h2><form id="xlsx-save"><div class="grid">' +
    input("name", "模板名称", t?.name, true) +
    input("template_code", "模板编码", t?.template_code, true) +
    input(
      "workflow_version_id",
      "已发布流程版本标识",
      t?.workflow_version_id,
      true,
    ) +
    input("target_node_key", "目标节点", t?.target_node_key, true) +
    "<label>导入模式" +
    select("mode", excelModes, "请选择", t?.mode || "batch_update") +
    "</label><label>只读列被修改时" +
    select(
      "tamper_policy",
      [
        { id: "reject_row", name: "拒绝整行" },
        { id: "ignore_readonly", name: "忽略该列并继续校验" },
      ],
      "请选择",
      t?.tamper_policy || "reject_row",
    ) +
    "</label></div>" +
    '<h3>列映射</h3><div id="xlsx-columns">' +
    (t?.columns_json || [undefined]).map(excelColumnInputs).join("") +
    "</div>" +
    button("xlsx-add-column", "增加列") +
    '<button class="primary">保存模板</button></form></section>'
  );
}
async function renderExcel() {
  const owner = scopeOf(),
    manage = excelCan("workflow:def:manage"),
    canImport = excelCan("sample:import:xlsx");
  let page = 1,
    templates: ExcelTemplate[] = [];
  for (;;) {
    const part = await api<ExcelPage<ExcelTemplate>>("excel.listTemplates", [
      { page, pageSize: 100, includeDisabled: !!manage },
    ]);
    templates = templates.concat(part.rows);
    if (!part.hasMore) break;
    page++;
  }
  const history = canImport
    ? await api<ExcelPage<ExcelHistory>>("excel.listJobs", [
        { page: excelHistoryPage, pageSize: 20 },
      ])
    : null;
  if (owner !== scopeOf() || tab !== "excel") return;
  excelTemplates = templates;
  const available = templates.filter((t) => t.enabled !== false);
  const attachments = available
    .filter((t) => t.mode === "batch_create")
    .flatMap((t) =>
      t.columns_json
        .filter(
          (c) =>
            c.is_editable &&
            (c.type === "image" ||
              c.type === "file" ||
              (!c.type &&
                [
                  "product_images",
                  "factory_credentials",
                  "initial_bom",
                ].includes(c.field_key))),
        )
        .map((c) => ({
          id: JSON.stringify([t.id, c.field_key]),
          name: t.name + " · " + c.header_label,
        })),
    );
  el("workspace").innerHTML =
    "<h1>模板与导入</h1>" +
    (excelCan("excel:template:download") || excelCan("sample:export:xlsx")
      ? '<section class="panel"><h2>下载受保护模板</h2><form id="xlsx-download"><label>业务模板' +
        select("templateId", available, "请选择") +
        '</label><label hidden id="xlsx-target-label">填报环节<select name="nodeKey"></select></label><label>样品（批量新建可留空，BOM 选一个）<select multiple name="samples">' +
        options(
          state!.samples.map((s) => ({
            id: s.id,
            name: s.code + " · " + s.name,
          })),
        ) +
        "</select></label><button>生成模板</button></form>" +
        safeExcelLink(excelDownload, "下载 XLSX") +
        "</section>"
      : "") +
    (canImport
      ? '<section class="panel"><h2>上传预检</h2><form id="xlsx-preview"><label>业务模板' +
        select("templateId", available, "请选择") +
        '</label><label>填写后的工作簿<input name="file" type="file" accept=".xlsx" required></label><button>校验并查看差异</button></form></section>'
      : "") +
    (attachments.length && canImport && excelCan("sample:record:create")
      ? '<section class="panel"><h2>新样品附件</h2><form id="xlsx-stage"><label>填报字段' +
        select("field", attachments, "请选择") +
        '</label><label>图片或文件（最大 2 MiB）<input type="file" name="file" accept=".png,.jpg,.jpeg,.webp,.pdf,.xlsx,.docx" required></label><button>上传并取得附件标识</button></form><div id="xlsx-file-result" aria-live="polite"></div></section>'
      : "") +
    (excelJob ? excelJobPanel(excelJob) : "") +
    (history
      ? '<section class="panel"><h2>我的导入记录</h2>' +
        table(
          ["创建时间", "状态", "行数", ""],
          history.rows.map((h) =>
            tr(
              escapeText(h.created_at),
              escapeText(h.status),
              escapeText(h.summary?.total ?? h.total),
              button("xlsx-job", "查看", h.jobId || h.id),
            ),
          ),
        ) +
        (excelHistoryPage > 1 ? button("xlsx-prev", "上一页") : "") +
        (history.hasMore ? button("xlsx-next", "下一页") : "") +
        "</section>"
      : "") +
    (manage
      ? '<section class="panel"><h2>模板配置</h2>' +
        button("xlsx-new", "新建模板") +
        table(
          ["模板", "目标节点", "版本", "状态", ""],
          templates.map((t) =>
            tr(
              escapeText(t.name),
              escapeText(t.target_node_key),
              escapeText(t.version),
              t.enabled ? "启用" : "停用",
              button("xlsx-edit", "编辑", t.id) +
                button("xlsx-toggle", t.enabled ? "停用" : "启用", t.id),
            ),
          ),
        ) +
        "</section>" +
        (excelEdit ? excelEditor() : "")
      : "");
  const downloadForm =
    document.querySelector<HTMLFormElement>("#xlsx-download");
  if (downloadForm) {
    const picker =
      downloadForm.querySelector<HTMLSelectElement>("[name=templateId]")!;
    const target =
      downloadForm.querySelector<HTMLSelectElement>("[name=nodeKey]")!;
    picker.onchange = () => {
      const t = available.find((t) => t.id === picker.value);
      const nodes = t?.fields?.node_keys ?? [];
      const visible = !!t && t.layout_type === "list_table" && nodes.length > 0;
      el("xlsx-target-label").hidden = !visible;
      target.replaceChildren();
      if (visible && t)
        target.innerHTML = options(
          [t.target_node_key, ...nodes].map((id) => ({
            id,
            name: excelNodeNames[id] || id,
          })),
          t.target_node_key,
        );
    };
  }
}
async function loadExcelJob(id: string) {
  const owner = scopeOf(),
    result = await api<ExcelJob>("excel.getJob", [
      { jobId: id, page: excelJobPage, pageSize: 50 },
    ]);
  if (tab === "excel" && scopeOf() === owner) excelJob = result;
}
async function excelClick(action: string, id: string) {
  const t = excelTemplates.find((t) => t.id === id);
  if (action === "xlsx-add-column") {
    el("xlsx-columns").insertAdjacentHTML("beforeend", excelColumnInputs());
    return;
  }
  if (action === "xlsx-remove-column") return;
  if (action === "xlsx-edit" || action === "xlsx-new") {
    excelEditing = t;
    excelEdit = true;
  }
  if (action === "xlsx-toggle" && t)
    await api("excel.toggleTemplate", [
      { id, expectedVersion: t.version, enabled: !t.enabled },
    ]);
  if (action === "xlsx-job") {
    excelJobPage = 1;
    await loadExcelJob(id);
  }
  if (action === "xlsx-row-next" || action === "xlsx-row-prev") {
    excelJobPage += action === "xlsx-row-next" ? 1 : -1;
    await loadExcelJob(excelJob!.jobId);
  }
  if (action === "xlsx-next" || action === "xlsx-prev")
    excelHistoryPage += action === "xlsx-next" ? 1 : -1;
  await renderExcel();
}
async function readExcelInput(file: File, limit: number) {
  if (file.size > limit) throw new Error("文件超过允许大小");
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("无法读取文件"));
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file);
  });
}
async function excelSubmit(form: HTMLFormElement) {
  const v = formData(form),
    owner = scopeOf();
  if (form.id === "xlsx-download") {
    if (!v.templateId) throw new Error("请选择模板");
    const sampleIds = Array.from(
      form.querySelector<HTMLSelectElement>("[name=samples]")!.selectedOptions,
      (o) => o.value,
    );
    const f = await api<{ url: string }>("excel.exportTemplate", [
      {
        templateId: v.templateId,
        sampleIds,
        ...(v.nodeKey ? { nodeKey: v.nodeKey } : {}),
      },
    ]);
    if (scopeOf() !== owner) return;
    excelDownload = f.url;
  } else if (form.id === "xlsx-stage") {
    const file =
      form.querySelector<HTMLInputElement>("[name=file]")?.files?.[0];
    if (!v.field || !file) throw new Error("请选择附件字段和文件");
    const [templateId, fieldKey] = JSON.parse(v.field);
    const result = await api<{ fileId: string; expiresAt: string }>(
      "excel.stageAttachment",
      [
        {
          templateId,
          fieldKey,
          fileName: file.name,
          contentBase64: await readExcelInput(file, 2 * 1024 * 1024),
        },
      ],
    );
    if (owner === scopeOf() && tab === "excel")
      el("xlsx-file-result").innerHTML =
        "<label>将标识填入对应单元格，有效至 " +
        escapeText(new Date(result.expiresAt).toLocaleString()) +
        '<input readonly value="' +
        escapeText(result.fileId) +
        '"></label>';
    return;
  } else if (form.id === "xlsx-preview") {
    const file =
      form.querySelector<HTMLInputElement>("[name=file]")?.files?.[0];
    if (!file || !v.templateId) throw new Error("请选择模板和已填写的工作簿");
    const contentBase64 = await readExcelInput(file, 4 * 1024 * 1024);
    const result = await api<ExcelJob>("excel.previewImport", [
      { templateId: v.templateId, contentBase64 },
    ]);
    if (owner !== scopeOf()) return;
    excelJobPage = 1;
    excelJob={...result,rows:result.rows.slice(0,50),hasMore:result.hasMore || result.total>50};
  } else if (form.id === "xlsx-commit" && excelJob) {
    const result = await api<ExcelJob>("excel.commitImport", [
      { jobId: excelJob.jobId, commitMode: v.commitMode },
    ]);
    if (owner !== scopeOf()) return;
    await loadExcelJob(result.jobId);
    notice(
      "本次写入 " + result.committed + " 行，失败 " + result.failed + " 行",
    );
  } else if (form.id === "xlsx-save") {
    const columns_json = Array.from(form.querySelectorAll("fieldset")).map(
      (row, i) => {
        const get = (key: string) =>
          row.querySelector<HTMLInputElement>("[name=" + key + "]")!;
        return {
          col_index: i + 1,
          column_key: get("column_key").value,
          header_label: get("header_label").value,
          field_key: get("field_key").value,
          is_key_column: get("is_key_column").checked,
          is_editable: get("is_editable").checked,
          is_required: get("is_required").checked,
          ...(get("data_validation").value
            ? { data_validation: JSON.parse(get("data_validation").value) }
            : {}),
        };
      },
    );
    await api("excel.saveTemplate", [
      {
        ...(excelEditing ? { id: excelEditing.id } : {}),
        expectedVersion: excelEditing?.version || 0,
        template_code: v.template_code,
        name: v.name,
        workflow_version_id: v.workflow_version_id,
        target_node_key: v.target_node_key,
        mode: v.mode,
        layout_type: excelEditing?.layout_type || "list_table",
        tamper_policy: v.tamper_policy,
        columns_json,
      },
    ]);
    excelEdit = false;
  }
  if (owner === scopeOf() && tab === "excel") await renderExcel();
}
const excelView = {
  render: renderExcel,
  click: excelClick,
  submit: excelSubmit,
  reset() {
    excelTemplates = [];
    excelJob = undefined;
    excelEditing = undefined;
    excelEdit = false;
    excelDownload = "";
    excelJobPage = 1;
    excelHistoryPage = 1;
  },
};
interface Window {
  excelView: typeof excelView;
}
Object.assign<Window, { excelView: typeof excelView }>(window, { excelView });
