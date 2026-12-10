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
    await flowApi.workflowSaveDraft([
      { definitionId: d.id, name: d.name, expectedVersion: d.version, draft },
    ]);
  }
  if (action === "flow3-publish-form" && f)
    await flowApi.formPublish([{ formId: f.id, expectedVersion: f.version }]);
  if (action === "flow3-publish" && d)
    await flowApi.workflowPublish([
      { definitionId: d.id, expectedVersion: d.version },
    ]);
  if (
    action === "flow3-archive" &&
    d &&
    confirm("归档此流程？在途样品继续使用已绑定版本。")
  )
    await flowApi.workflowArchive([
      { definitionId: d.id, expectedVersion: d.version },
    ]);
  await renderDesign();
}
async function submitDesign(form: HTMLFormElement) {
  const v = formData(form);
  const d = selected(),
    f = chosenForm();
  if (form.id === "flow3-create-form") {
    await flowApi.formSaveDraft([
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
    await flowApi.workflowSaveDraft([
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
    await flowApi.formSaveDraft([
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
    await flowApi.workflowStartInstance([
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
    await flowApi.workflowSaveDraft([
      { definitionId: d.id, name: d.name, expectedVersion: d.version, draft },
    ]);
  }
  await renderDesign();
}
