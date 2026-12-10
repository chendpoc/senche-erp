function exportsPage() {
  preview = null;
  confirmedQuery = null;
  el('workspace').innerHTML =
    '<h1>导出 Excel</h1><section class="panel"><form id="exportForm"><div class="grid"><label>导出范围<select name="scope">' +
    options(
      single
        ? [{ id: 'single', name: state!.samples.find((s) => s.id === single)?.name || '所选样品' }]
        : [
            { id: 'filtered', name: '组合筛选' },
            { id: 'all', name: '全部活动样品' },
          ],
    ) +
    '</select></label></div><div id="criteria" class="grid">' +
    '<label>分类' +
    select('categoryId', categories(), '全部分类') +
    '</label><label>状态' +
    select('status', statusNames, '全部状态') +
    '</label>' +
    '<label>负责人' +
    select('owner', state!.exportFilterOptions?.owners || [], '全部负责人') +
    '</label><label>在库货架' +
    select('shelf', state!.exportFilterOptions?.shelves || [], '全部货架') +
    '</label>' +
    input('from', '创建起日', '', false, 'date') +
    input('until', '创建止日', '', false, 'date') +
    '<label>搜索方式<select name="mode"><option value="text">文字包含</option><option value="pattern">模式匹配（grep）</option></select></label><label>模式匹配字段<select name="field"><option value="name">名称</option><option value="code">编号</option><option value="supplier">厂家</option></select></label>' +
    input('search', '搜索内容', '', false, 'text', 'maxlength="128"') +
    '</div><footer><button class="primary">预览导出结果</button></footer></form></section><div id="preview"></div>';
  const f = el<HTMLFormElement>('exportForm');
  const invalidate = () => {
    preview = null;
    confirmedQuery = null;
    el('preview').replaceChildren();
    el('criteria').hidden = formData(f).scope !== 'filtered';
  };
  f.oninput = invalidate;
  f.onchange = invalidate;
  invalidate();
}
async function previewExport() {
  const q = formData(el<HTMLFormElement>('exportForm'));
  const query =
    q.scope === 'filtered'
      ? {
          scope: q.scope,
          categoryId: q.categoryId,
          statuses: q.status ? [q.status] : [],
          ownerIds: q.owner ? [q.owner] : [],
          shelfIds: q.shelf ? [q.shelf] : [],
          from: q.from,
          until: q.until,
          mode: q.mode,
          field: q.field,
          search: q.search,
        }
      : { scope: q.scope, sampleId: single };
  const fingerprint = JSON.stringify(q);
  const result = await excelApi.previewSampleExport<Preview>([query]);
  if (JSON.stringify(formData(el<HTMLFormElement>('exportForm'))) !== fingerprint) return;
  preview = result;
  confirmedQuery = query;
  exportRequest = 'export-' + crypto.randomUUID();
  el('preview').innerHTML =
    '<section class="panel"><div class="sectionhead"><h2>匹配 ' +
    result.total +
    ' 条样品</h2>' +
    (result.total && result.total <= result.limit
      ? button('download', '下载 XLSX', '', 'primary')
      : '') +
    '</div>' +
    table(
      ['编号', '名称', '状态'],
      result.preview.map((r) => tr(escapeText(r.code), escapeText(r.name), escapeText(r.status))),
    ) +
    '</section>';
}
async function download() {
  if (!preview || !confirmedQuery) return;
  const f = await excelApi.exportSamplesXlsx<{ base64: string; fileName: string }>([
    confirmedQuery,
    preview.previewToken,
    exportRequest,
  ]);
  const url = URL.createObjectURL(
    new Blob([Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = f.fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
