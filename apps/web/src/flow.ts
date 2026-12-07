type FlowRecord = Record<string, unknown>;
interface FlowField extends FlowRecord {
  field_key: string;
  label: string;
  type: string;
  storage_target: string;
  excel_column_key: string;
}
interface NodeSpec extends FlowRecord {
  node_key: string;
  title: string;
  kind: string;
  stage_code: string;
  form_version_id?: string;
  assignee_policy: { kind: string; id?: string };
  allowed_actions: string[];
  field_permissions: Record<string, string>;
  role_permissions?: Record<string, Record<string, string>>;
}
interface EdgeSpec extends FlowRecord {
  from: string;
  to: string;
}
interface EditableDraft<T> {
  id: string;
  name: string;
  version: number;
  state: string;
  active_version_id?: string;
  draft: T;
}
type Design = EditableDraft<{ nodes: NodeSpec[]; transitions: EdgeSpec[] }>;
type FormDesign = EditableDraft<{ fields: FlowField[] }>;
const permissionChoices = [
  { id: "hidden", name: "隐藏" },
  { id: "readonly", name: "只读" },
  { id: "fill_once", name: "仅填一次" },
  { id: "supplement_only", name: "只可补空" },
  { id: "editable", name: "可更新" },
];
const flowNames = {
  submit: "提交",
  supplement: "补录",
  update: "更新",
  approve: "审批",
  reject: "退回",
};
const actionChoices = Object.entries(flowNames).map(([id, name]) => ({
  id,
  name,
}));
let designs: Design[] = [],
  formDesigns: FormDesign[] = [],
  selectedDesign = "",
  selectedForm = "",
  selectedField = "",
  selectedNode = "";
let roleOverride = "";
const scopeOf = () => state?.workspace?.id + "|" + state?.user.id;
async function readDesigns() {
  const [w, f] = await Promise.all([
    api<{ rows: Design[] }>("workflow.list", [{}]),
    api<{ rows: FormDesign[] }>("form.list", [{}]),
  ]);
  designs = w.rows;
  formDesigns = f.rows;
}
const selected = () => designs.find((row) => row.id === selectedDesign);
const chosenForm = () => formDesigns.find((row) => row.id === selectedForm);
function codeChoices(keys: string[]) {
  return keys.map((id) => ({ id, name: id }));
}
function labeledSelect(
  name: string,
  label: string,
  list: Choice[],
  value = "",
) {
  return "<label>" + label + select(name, list, "请选择", value) + "</label>";
}
async function renderDesign() {
  const scope = scopeOf();
  await readDesigns();
  if (tab !== "design" || scope !== scopeOf()) return;
  const d = selected(),
    f = chosenForm();
  const editingField = f?.draft.fields.find(
    (v) => v.field_key === selectedField,
  );
  const rules = editingField?.validation as FlowRecord | undefined;
  const node = d?.draft.nodes.find((n) => n.node_key === selectedNode);
  let fields: FlowField[] = [];
  if (node?.form_version_id) {
    const result = await api<{ snapshot: { fields: FlowField[] } }>(
      "form.getVersion",
      [{ versionId: node.form_version_id }],
    );
    fields = result.snapshot.fields;
    if (tab !== "design" || scope !== scopeOf()) return;
  }
  const versions = d
    ? (
        await api<{ rows: { number: number; id: string }[] }>(
          "workflow.listVersions",
          [{ definitionId: d.id }],
        )
      ).rows
    : [];
  if (tab !== "design" || scope !== scopeOf()) return;
  const choose = (
    action: string,
    rows: { id: string; name: string; version: number }[],
  ) =>
    rows
      .map((r) => button(action, escapeText(r.name) + " · v" + r.version, r.id))
      .join(" ");
  el("workspace").innerHTML =
    '<h1>节点与表单</h1><section class="panel"><h2>表单定义</h2>' +
    choose("flow3-form", formDesigns) +
    '<details><summary>新建表单</summary><form id="flow3-create-form">' +
    input("id", "标识", "", true) +
    input("name", "名称", "", true) +
    input("firstKey", "首个文本字段标识", "", true) +
    input("firstLabel", "字段名称", "", true) +
    "<button>创建</button></form></details>" +
    (f
      ? "<h3>" +
        escapeText(f.name) +
        "</h3>" +
        table(
          ["字段", "类型", "写入位置"],
          f.draft.fields.map((v) =>
            tr(
              button("flow3-edit-field", escapeText(v.label), v.field_key),
              escapeText(v.type),
              escapeText(v.storage_target),
            ),
          ),
        ) +
        '<form id="flow3-field">' +
        input("key", "字段标识", editingField?.field_key, true) +
        input("label", "字段名称", editingField?.label, true) +
        labeledSelect(
          "type",
          "类型",
          codeChoices([
            "short_text",
            "long_text",
            "number",
            "decimal",
            "date",
            "select",
            "multi_select",
            "image",
            "file",
            "reference",
          ]),
          editingField?.type || "short_text",
        ) +
        input(
          "target",
          "写入位置，例如 extra:brand",
          editingField?.storage_target,
          true,
        ) +
        input(
          "choices",
          "可选值，以逗号分隔",
          ((rules?.options as string[]) || []).join(","),
        ) +
        input("min", "数值下限", String(rules?.min ?? "")) +
        input("max", "数值上限", String(rules?.max ?? "")) +
        input("pattern", "文本校验表达式", String(rules?.pattern ?? "")) +
        input(
          "conditional",
          "条件规则（JSON 数组）",
          editingField?.conditional_rules
            ? JSON.stringify(editingField.conditional_rules)
            : "",
        ) +
        labeledSelect(
          "computed",
          "自动计算",
          codeChoices([
            "product_volume_m3",
            "product_total_weight_kg",
            "gross_weight_kg",
            "total_schedule_days",
            "estimated_delivery_date",
          ]),
          String(editingField?.computed ?? ""),
        ) +
        labeledSelect(
          "reference",
          "引用字段的数据表",
          codeChoices(["biz_category", "biz_shelf", "sys_user"]),
          String(editingField?.reference ?? ""),
        ) +
        '<label><input type="checkbox" name="required" ' +
        (rules?.required ? "checked" : "") +
        " /> 必填</label><button>保存字段</button></form>" +
        (state?.permissions?.includes("workflow:def:publish")
          ? button("flow3-publish-form", "发布表单版本", f.id)
          : "")
      : "") +
    '</section><section class="panel"><h2>流程定义</h2>' +
    choose("flow3-design", designs) +
    '<details><summary>新建流程</summary><form id="flow3-create-design">' +
    input("id", "标识", "", true) +
    input("name", "名称", "", true) +
    "<button>创建</button></form></details>" +
    (d
      ? "<h3>" +
        escapeText(d.name) +
        "</h3><p>已发布版本 " +
        escapeText(versions.map((v) => "v" + v.number).join("、") || "无") +
        "</p>" +
        d.draft.nodes
          .map((n) => button("flow3-node", escapeText(n.title), n.node_key))
          .join(" ") +
        '<form id="flow3-node">' +
        input("key", "节点标识", node?.node_key, true) +
        input("title", "节点名称", node?.title, true) +
        labeledSelect(
          "kind",
          "类型",
          codeChoices([
            "start",
            "task",
            "approval",
            "decision",
            "parallel_fork",
            "parallel_join",
            "end",
          ]),
          node?.kind || "task",
        ) +
        input("stage", "阶段编码", node?.stage_code, true) +
        labeledSelect(
          "form",
          "表单版本",
          formDesigns
            .filter((r) => r.active_version_id)
            .map((r) => ({ id: r.active_version_id!, name: r.name })),
          node?.form_version_id,
        ) +
        labeledSelect(
          "assignee",
          "负责人规则",
          codeChoices([
            "owner",
            "role",
            "department_head",
            "user",
            "category_role",
          ]),
          node?.assignee_policy.kind || "owner",
        ) +
        input("x", "节点横坐标", String((node?.layout as FlowRecord)?.x ?? 0)) +
        input("y", "节点纵坐标", String((node?.layout as FlowRecord)?.y ?? 0)) +
        input("assigneeId", "角色或用户标识", node?.assignee_policy.id) +
        checkboxes(
          "actions",
          "节点动作",
          actionChoices,
          node?.allowed_actions,
        ) +
        '<label><input type="checkbox" name="auto" ' +
        (node?.auto_advance_when_complete ? "checked" : "") +
        " /> 必填齐备后自动推进</label><button>保存节点</button></form>" +
        (node && fields.length
          ? "<h3>字段权限 · " +
            escapeText(node.title) +
            '</h3><form id="flow3-select-role">' +
            input("role", "角色标识（留空配置节点默认权限）", roleOverride) +
            '<button>切换角色</button></form><form id="flow3-matrix">' +
            fields
              .map((v, i) =>
                labeledSelect(
                  "f" + i,
                  escapeText(v.label),
                  permissionChoices,
                  (roleOverride
                    ? node.role_permissions?.[roleOverride]?.[v.field_key]
                    : undefined) ||
                    node.field_permissions[v.field_key] ||
                    "hidden",
                ),
              )
              .join("") +
            "<button>保存字段权限</button></form>"
          : "") +
        "<h3>节点连线</h3>" +
        table(
          ["起点", "终点", "用途"],
          d.draft.transitions.map((edge) =>
            tr(
              escapeText(edge.from),
              escapeText(edge.to),
              (edge.rework ? "退回" : edge.fallback ? "默认" : "流转") +
                " " +
                button(
                  "flow3-delete-edge",
                  "移除",
                  String(d.draft.transitions.indexOf(edge)),
                ),
            ),
          ),
        ) +
        '<form id="flow3-edge">' +
        ["from", "to"]
          .map((name, i) =>
            labeledSelect(
              name,
              i ? "终点" : "起点",
              d.draft.nodes.map((n) => ({ id: n.node_key, name: n.title })),
            ),
          )
          .join("") +
        input("field", "条件字段（选填）") +
        labeledSelect(
          "op",
          "条件",
          codeChoices(["equals", "notEquals", "in", "empty", "gt", "lt"]),
          "equals",
        ) +
        input("value", "比较值") +
        '<label><input type="checkbox" name="fallback" /> 默认连线</label><label><input type="checkbox" name="rework" /> 退回连线</label>' +
        "<button>保存连线</button></form>" +
        (state?.permissions?.includes("workflow:def:publish")
          ? button("flow3-publish", "发布新版本") +
            button("flow3-archive", "归档流程")
          : "") +
        (d.active_version_id
          ? '<form id="flow3-start">' +
            labeledSelect("sample", "为样品启动此版本", state!.samples) +
            "<button>启动流程</button></form>"
          : "")
      : "") +
    "</section>";
  const matrix = document.getElementById("flow3-matrix");
  if (matrix)
    matrix.dataset.keys = JSON.stringify(fields.map((f) => f.field_key));
}
async function clickDesign(action: string, id: string) {
  if (action === "flow3-form") {
    selectedForm = id;
    selectedField = "";
  }
  if (action === "flow3-edit-field") selectedField = id;
  if (action === "flow3-design") {
    selectedDesign = id;
    selectedNode = "";
    roleOverride = "";
  }
  if (action === "flow3-node") {
    selectedNode = id;
    roleOverride = "";
  }
  const d = selected(),
    f = chosenForm();
  if (action === "flow3-delete-edge" && d) {
    const draft = structuredClone(d.draft);
    draft.transitions.splice(Number(id), 1);
    await api("workflow.saveDraft", [
      { definitionId: d.id, name: d.name, expectedVersion: d.version, draft },
    ]);
  }
  if (action === "flow3-publish-form" && f)
    await api("form.publish", [{ formId: f.id, expectedVersion: f.version }]);
  if (action === "flow3-publish" && d)
    await api("workflow.publish", [
      { definitionId: d.id, expectedVersion: d.version },
    ]);
  if (
    action === "flow3-archive" &&
    d &&
    confirm("归档此流程？在途样品继续使用已绑定版本。")
  )
    await api("workflow.archive", [
      { definitionId: d.id, expectedVersion: d.version },
    ]);
  await renderDesign();
}
async function submitDesign(form: HTMLFormElement) {
  const v = formData(form);
  const d = selected(),
    f = chosenForm();
  if (form.id === "flow3-create-form") {
    await api("form.saveDraft", [
      {
        formId: v.id,
        name: v.name,
        expectedVersion: 0,
        draft: {
          fields: [
            {
              field_key: v.firstKey,
              label: v.firstLabel,
              type: "short_text",
              storage_target: "extra:" + v.firstKey,
              excel_column_key: v.firstKey,
            },
          ],
        },
      },
    ]);
    selectedForm = v.id;
  } else if (form.id === "flow3-create-design") {
    await api("workflow.saveDraft", [
      {
        definitionId: v.id,
        name: v.name,
        expectedVersion: 0,
        draft: {
          nodes: [
            {
              node_key: "start",
              title: "开始",
              kind: "start",
              stage_code: "start",
              assignee_policy: { kind: "owner" },
              allowed_actions: ["submit"],
              field_permissions: {},
            },
          ],
          transitions: [],
        },
      },
    ]);
    selectedDesign = v.id;
  } else if (form.id === "flow3-field" && f) {
    const old = f.draft.fields.find((item) => item.field_key === v.key);
    const field = {
      ...old,
      field_key: v.key,
      label: v.label,
      type: v.type,
      storage_target: v.target,
      excel_column_key: v.key,
      reference: v.type === "reference" ? v.reference : undefined,
      computed: v.computed || undefined,
      conditional_rules: v.conditional ? JSON.parse(v.conditional) : undefined,
      validation: {
        min: v.min !== "" ? Number(v.min) : undefined,
        max: v.max !== "" ? Number(v.max) : undefined,
        pattern: v.pattern || undefined,
        required: v.required === "on",
        ...(v.choices
          ? { options: v.choices.split(",").map((s) => s.trim()) }
          : {}),
      },
    };
    await api("form.saveDraft", [
      {
        formId: f.id,
        name: f.name,
        expectedVersion: f.version,
        draft: {
          ...f.draft,
          fields: [
            ...f.draft.fields.filter((i) => i.field_key !== v.key),
            field,
          ],
        },
      },
    ]);
  } else if (form.id === "flow3-start" && d) {
    await api("workflow.startInstance", [
      { sampleId: v.sample, definitionId: d.id },
    ]);
    notice("已启动流程");
  } else if (form.id === "flow3-select-role") roleOverride = v.role.trim();
  else if (d) {
    const draft = structuredClone(d.draft);
    if (form.id === "flow3-node") {
      const existing = draft.nodes.find((n) => n.node_key === v.key);
      const node = {
        ...existing,
        node_key: v.key,
        title: v.title,
        layout: { x: Number(v.x), y: Number(v.y) },
        kind: v.kind,
        stage_code: v.stage,
        assignee_policy: {
          ...existing?.assignee_policy,
          kind: v.assignee,
          ...(v.assigneeId ? { id: v.assigneeId } : {}),
        },
        form_version_id: v.form || undefined,
        field_permissions: existing?.field_permissions || {},
        allowed_actions: checkedValues(form, "actions"),
        auto_advance_when_complete: v.auto === "on",
      };
      if (existing) draft.nodes[draft.nodes.indexOf(existing)] = node;
      else draft.nodes.push(node);
      selectedNode = v.key;
    } else if (form.id === "flow3-edge") {
      const edge: EdgeSpec = {
        from: v.from,
        to: v.to,
        ...(v.rework ? { rework: true } : {}),
        ...(v.fallback ? { fallback: true } : {}),
      };
      if (v.field) {
        let value: unknown = v.value;
        try {
          value = JSON.parse(v.value);
        } catch {}
        edge.when = {
          field: v.field,
          op: v.op,
          ...(v.op === "empty" ? {} : { value }),
        };
      }
      draft.transitions.push(edge);
    } else if (form.id === "flow3-matrix") {
      const node = draft.nodes.find((n) => n.node_key === selectedNode)!;
      const keys: string[] = JSON.parse(form.dataset.keys || "[]");
      const matrix = Object.fromEntries(
        keys.map((key, i) => [key, v["f" + i]]),
      );
      if (roleOverride)
        node.role_permissions = {
          ...node.role_permissions,
          [roleOverride]: matrix,
        };
      else node.field_permissions = matrix;
    }
    await api("workflow.saveDraft", [
      { definitionId: d.id, name: d.name, expectedVersion: d.version, draft },
    ]);
  }
  await renderDesign();
}
async function insights(
  month = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" })
    .format(new Date())
    .slice(0, 7),
) {
  const owner = scopeOf();
  const can = (key: string) => state?.permissions?.includes(key);
  let html = "<h1>业务看板</h1>";
  if (can("sample:presentation:view"))
    html +=
      '<section class="panel"><h2>产品会投屏</h2><form id="meeting-card"><label>样品码<input required name="code"></label><button>查看产品卡</button></form><div id="meetingResult"></div></section>';
  if (can("stats:hr:view")) {
    const result = await api<{ rows: FlowRecord[] }>("stats.hrMonthlyInbound", [
      { month },
    ]);
    html +=
      '<section class="panel"><h2>劳务买手入库</h2><form id="business-insights"><label>月份<input type="month" required name="month" value="' +
      escapeText(month) +
      '"></label><button>查询</button></form>' +
      table(
        ["买手", "入库数量"],
        result.rows.map((r) =>
          tr(escapeText(r.buyer_name), escapeText(r.inbound_count)),
        ),
      ) +
      "</section>";
  }
  if (can("stats:exec:view")) {
    const result = await api<Record<string, FlowRecord[]>>(
      "stats.execDashboard",
      [{}],
    );
    const sections = [
      { key: "categories", title: "品类定品情况" },
      { key: "buyers", title: "买手提报" },
      { key: "resource_pool", title: "产品库资源池" },
    ];
    const labels: Record<string, string> = {
      category_id: "品类编号",
      category_name: "品类",
      total: "总数",
      total_count: "总数",
      selected: "定品数",
      selected_count: "定品数",
      selected_ratio: "定品比例",
      buyer_id: "买手编号",
      buyer_name: "买手",
      submitted_count: "提报数",
      sample_code: "样品码",
      sample_name: "样品名称",
      received_at: "入库时间",
      submission_count: "提报数",
      sample_id: "样品编号",
      name: "样品",
      code: "样品码",
      status: "状态",
      stage_code: "阶段",
      updated_at: "更新时间",
    };
    for (const { key, title } of sections) {
      const rows = result[key] || [];
      const keys = Object.keys(rows[0] || {});
      html +=
        '<section class="panel"><h2>' +
        title +
        "</h2>" +
        (keys.length
          ? table(
              keys.map((k) => labels[k] || k),
              rows.map((row) => tr(...keys.map((k) => escapeText(row[k])))),
            )
          : "<p>暂无记录</p>") +
        "</section>";
    }
  }
  if (tab === "insights" && owner === scopeOf())
    el("workspace").innerHTML = html;
}
async function productCard(code: string) {
  const owner = scopeOf();
  const r = await api<{
    available: boolean;
    message?: string;
    sample?: FlowRecord;
  }>("qrcode.resolve", [{ code: code.trim(), mode: "presentation" }]);
  if (tab !== "insights" || scopeOf() !== owner) return;
  const sample = r.sample;
  if (!r.available || !sample) {
    el("meetingResult").textContent = r.message || "当前样品不可展示";
    return;
  }
  const parameters = sample.parameters as FlowRecord | undefined;
  el("meetingResult").innerHTML =
    "<h2>" +
    escapeText(sample.name) +
    "</h2>" +
    table(
      ["项目", "内容"],
      Object.entries({
        样品码: sample.code,
        当前阶段: sample.stage_code,
        核价状态: sample.pricing_complete ? "已核价" : "待核价",
        买手报价: sample.buyer_quoted_price,
        核价指导价: sample.pricing_guidance_price,
        最终价格: sample.final_price,
        ...parameters,
      }).map(([key, value]) => tr(escapeText(key), escapeText(value ?? "—"))),
    );
}
const flowView = {
  insights,
  productCard,
  render: renderDesign,
  click: clickDesign,
  submit: submitDesign,
  reset() {
    designs = [];
    formDesigns = [];
    selectedDesign = "";
    selectedForm = "";
    selectedField = "";
    selectedNode = "";
    roleOverride = "";
  },
};
interface Window {
  flowView: typeof flowView;
}
Object.assign<Window, { flowView: typeof flowView }>(window, { flowView });
