function workflowDesignerMarkup() {
  return (
    '<section class="panel"><h2>流程与数据集设计</h2>' +
    '<button id="newWorkflow" type="button">新建流程</button><div id="graphSummary"></div>' +
    '<form id="addFlowNode"><label>节点名称<input required maxlength="80" name="title"></label>' +
    '<label>类型<select name="kind"><option value="task">办理</option><option value="end">结束</option></select></label><button>添加节点</button></form>' +
    '<form id="addFlowEdge"><label>起点<select name="from" required></select></label><label>终点<select name="to" required></select></label>' +
    '<label>办理选项<input name="label" maxlength="64" placeholder="多条出口时必填"></label><button>添加流转</button></form>' +
    '<form id="addDataset"><label>办理节点<select name="nodeId" required></select></label><label>数据集标识<input name="datasetId" required pattern="[A-Za-z][A-Za-z0-9\\-]*" maxlength="60"></label>' +
    '<label>表单名称<input required name="title" maxlength="80"></label><div id="designerFields"></div>' +
    '<button id="addField" type="button">添加字段</button><button>保存到节点</button></form>' +
    '<form id="reuseDataset"><label>办理节点<select name="nodeId" required></select></label>' +
    '<label>已有数据集<select name="source" required></select></label><button>关联已有数据集</button></form>' +
    '<button type="button" id="saveWorkflowDraft">保存流程草稿</button></section>' +
    '<section class="panel"><h2>样品填报记录</h2><form id="readDatasetRows">' +
    select(
      'sampleId',
      (state?.samples ?? [])
        .filter((sample) => !sample.deleted)
        .map((sample) => ({ id: sample.id, name: sample.name })),
      '选择样品',
    ) +
    '<button>查看填报记录</button></form><div id="datasetRows"></div></section>'
  );
}
function appendDesignerField() {
  const row = document.createElement('fieldset');
  row.innerHTML =
    '<label>字段名称<input required name="fieldLabel" maxlength="80"></label>' +
    '<label>字段键<input required name="fieldKey" pattern="[A-Za-z][A-Za-z0-9_]*" maxlength="64"></label>' +
    '<label>类型<select name="fieldType"><option value="text">单行文本</option><option value="textarea">多行文本</option><option value="number">数字</option><option value="date">日期</option></select></label>' +
    '<label><input type="checkbox" name="required">必填</label><button type="button">移除字段</button>';
  row.querySelector('button')!.onclick = () => row.remove();
  el('designerFields').append(row);
}
function renderGraph() {
  const graph = releaseFile;
  const nodes = graph?.nodes ?? [];
  const choices = (items: ReleaseNode[]) =>
    options(items.map((node) => ({ id: node.id, name: node.title })));
  const edges = el<HTMLFormElement>('addFlowEdge');
  edges.querySelector('select[name=from]')!.innerHTML = choices(
    nodes.filter((node) => node.kind !== 'end'),
  );
  edges.querySelector('select[name=to]')!.innerHTML = choices(
    nodes.filter((node) => node.kind !== 'start'),
  );
  el('addDataset').querySelector('select')!.innerHTML = choices(
    nodes.filter((node) => ['task', 'decision', 'lane'].includes(node.kind)),
  );
  const reuse = el('reuseDataset');
  reuse.querySelector('[name=nodeId]')!.innerHTML =
    el('addDataset').querySelector('select')!.innerHTML;
  const sources = [
    ...new Set(graph?.portableForms?.flatMap((item) => (item.datasetId ? [item.datasetId] : []))),
  ];
  reuse.querySelector('[name=source]')!.innerHTML = options(
    sources.map((id) => ({ id, name: id })),
  );
  const summary = el('graphSummary');
  summary.replaceChildren();
  for (const edge of graph?.transitions ?? []) {
    const from = nodes.find((node) => node.id === edge.from)?.title;
    const to = nodes.find((node) => node.id === edge.to)?.title;
    const row = document.createElement('p');
    row.append(from + ' → ' + to + ' · ' + edge.title + ' ');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '移除连线';
    remove.onclick = () => {
      if (graph) graph.transitions = graph.transitions.filter((item) => item.id !== edge.id);
      releaseStatus();
    };
    row.append(remove);
    summary.append(row);
  }
}
function editWorkflow(form: HTMLFormElement) {
  const graph = releaseFile;
  if (!graph) throw new Error('请先新建或载入流程。');
  const data = formData(form);
  const id = crypto.randomUUID();
  if (form.id === 'addFlowNode') {
    graph.nodes.push({ id, title: data.title.trim(), kind: data.kind, formId: '', owner: '' });
    graph.layout[id] = { x: 160 * graph.nodes.length, y: 80 };
  } else if (form.id === 'addFlowEdge') {
    if (data.from === data.to) throw new Error('请选择两个不同节点。');
    graph.transitions.push({
      id,
      from: data.from,
      to: data.to,
      port: 'forward',
      title: data.label.trim() || '继续',
      ...(data.label.trim()
        ? { condition: { fieldId: 'action', operator: 'equals', value: data.label.trim() } }
        : {}),
    });
  } else if (form.id === 'reuseDataset') {
    const source = graph.portableForms?.find((binding) => binding.datasetId === data.source);
    const node = graph.nodes.find((item) => item.id === data.nodeId);
    if (!source || !node) throw new Error('请选择有效的节点和数据集。');
    bindDataset(graph, { ...source, nodeId: node.id });
    node.formId = '';
  } else {
    const fields = Array.from(form.querySelectorAll('fieldset')).map((row) => {
      const value = (name: string) =>
        row
          .querySelector<HTMLInputElement | HTMLSelectElement>('[name=' + name + ']')!
          .value.trim();
      const key = value('fieldKey');
      return {
        id: key,
        key,
        label: value('fieldLabel'),
        type: value('fieldType'),
        width: 'full',
        required: row.querySelector<HTMLInputElement>('[name=required]')!.checked,
      };
    });
    if (!fields.length || new Set(fields.map((field) => field.key)).size !== fields.length)
      throw new Error('至少需要一个字段，且字段键须唯一。');
    const node = graph.nodes.find((item) => item.id === data.nodeId);
    if (!node) throw new Error('请选择办理节点。');
    bindDataset(graph, {
      nodeId: node.id,
      datasetId: data.datasetId,
      schema: {
        schemaVersion: 1,
        id: data.datasetId,
        title: data.title.trim(),
        description: '',
        fields,
      },
    });
    node.formId = '';
  }
  form.reset();
  releaseStatus();
}

async function readDatasetRows(sampleId: string) {
  const target = el('datasetRows');
  target.replaceChildren();
  const rows = await flowApi.workflowGetDatasetRows<
    { datasetId: string; actorId: string; at: string; values: Record<string, unknown> }[]
  >([{ sampleId }]);
  for (const row of rows) {
    const item = document.createElement('p');
    const values = SencheWeb.formatDatasetEntries(row.values);
    item.textContent = [row.datasetId, row.at, row.actorId, ...values].join(' · ');
    target.append(item);
  }
  if (!target.childElementCount) target.textContent = '此样品暂无填报记录';
}
