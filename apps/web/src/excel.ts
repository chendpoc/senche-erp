async function loadExcelJob(id: string) {
  const owner = scopeOf(),
    result = await excelApi.getJob<ExcelJob>([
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
    await excelApi.toggleTemplate([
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
    const f = await excelApi.exportTemplate<{ url: string }>([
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
    const result = await excelApi.stageAttachment<{ fileId: string; expiresAt: string }>([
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
    const result = await excelApi.previewImport<ExcelJob>([
      { templateId: v.templateId, contentBase64 },
    ]);
    if (owner !== scopeOf()) return;
    excelJobPage = 1;
    excelJob={...result,rows:result.rows.slice(0,50),hasMore:result.hasMore || result.total>50};
  } else if (form.id === "xlsx-commit" && excelJob) {
    const result = await excelApi.commitImport<ExcelJob>([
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
    await excelApi.saveTemplate([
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
