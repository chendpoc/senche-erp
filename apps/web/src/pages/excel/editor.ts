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
type ExcelPage<T> = import('@senche/types').PageResult<T>;
const webNodeNames = { N1_SUBMIT: "买手提报", N6B_PRICING_BOM: "指导价核算" };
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
    (job.status === "previewed" && excelCan(SencheWeb.permissionCode.sampleImportXlsx)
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
