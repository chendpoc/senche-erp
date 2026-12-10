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
    const result = await flowApi.formGetVersion<{ snapshot: { fields: FlowField[] } }>([{ versionId: node.form_version_id }],
    );
    fields = result.snapshot.fields;
    if (tab !== "design" || scope !== scopeOf()) return;
  }
  const versions = d
    ? (
        await flowApi.workflowListVersions<{ rows: { number: number; id: string }[] }>([{ definitionId: d.id }],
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
        (state?.permissions?.includes(SencheWeb.permissionCode.workflowDefPublish)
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
        '<div id="flow-canvas" aria-label="流程画布"></div>' +
        '<p class="canvas-help">拖拽节点调整位置；从节点右侧圆点拖到另一节点左侧圆点创建连线。条件与退回规则请在下方表单配置。</p>' +
        d.draft.nodes
          .map((n) => button("flow3-node", escapeText(n.title), n.node_key))
          .join(" ") +
        '<form id="flow3-node">' +
        input("key", "节点标识", node?.node_key, true) +
        input("title", "节点名称", node?.title, true) +
        labeledSelect(
          "kind",
          "类型",
          codeChoices(Object.values(SencheWeb.flowNodeKind)),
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
        (state?.permissions?.includes(SencheWeb.permissionCode.workflowDefPublish)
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
  renderFlowCanvas(d);
  const matrix = document.getElementById("flow3-matrix");
  if (matrix)
    matrix.dataset.keys = JSON.stringify(fields.map((f) => f.field_key));
}
