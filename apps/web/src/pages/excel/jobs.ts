async function renderExcel() {
  const owner = scopeOf(),
    manage = excelCan(SencheWeb.permissionCode.workflowDefManage),
    canImport = excelCan(SencheWeb.permissionCode.sampleImportXlsx);
  const templates = await SencheWeb.withPagedList(page => excelApi.listTemplates<ExcelPage<ExcelTemplate>>([
    { page, pageSize: 100, includeDisabled: !!manage },
  ]));
  const history = canImport
    ? await excelApi.listJobs<ExcelPage<ExcelHistory>>([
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
    (excelCan(SencheWeb.permissionCode.excelTemplateDownload) || excelCan(SencheWeb.permissionCode.sampleExportXlsx)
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
    (attachments.length && canImport && excelCan(SencheWeb.permissionCode.sampleRecordCreate)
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
      const nodes = SencheWeb.excelTemplateNodes(t, webNodeNames);
      const visible = nodes.length > 0;
      el("xlsx-target-label").hidden = !visible;
      target.replaceChildren();
      if (visible && t)
        target.innerHTML = options(
          nodes,
          t.target_node_key,
        );
    };
  }
}
