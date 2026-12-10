const { errorCode } = SencheWeb;

function releaseStatus() {
  renderGraph();
  const file = releaseFile;
  el('workflowSource').textContent = file
    ? `已载入 ${file.nodes.length} 个节点`
    : '选择从流程设计导出的 JSON';
  el<HTMLSelectElement>('bindingNode').innerHTML =
    '<option value="">请选择节点</option>' +
    options(
      (file?.nodes ?? [])
        .filter((node) => ['task', 'decision', 'lane'].includes(node.kind))
        .map((node) => ({ id: node.id, name: node.title })),
    );
  const panel = el('publishedForms');
  panel.replaceChildren();
  for (const binding of file?.portableForms ?? []) {
    const schema = binding.schema as { title?: string };
    const node = file!.nodes.find((item) => item.id === binding.nodeId);
    const label =
      (node?.title ?? binding.nodeId) +
      ' · ' +
      (schema.title || '表单') +
      (binding.datasetId ? ' → ' + binding.datasetId : '');
    const row = document.createElement('p');
    row.append(label + ' ');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '移除关联';
    remove.setAttribute('aria-label', '移除关联 ' + label);
    remove.onclick = () => {
      if (
        busy ||
        !file ||
        file !== releaseFile ||
        !confirm('从当前流程草稿移除「' + label + '」？')
      )
        return;
      file.portableForms = file.portableForms!.filter((item) => item !== binding);
      releaseAttempt = undefined;
      releaseStatus();
      notice('已移除关联，请保存流程草稿。');
    };
    row.append(remove);
    panel.append(row);
  }
  el<HTMLButtonElement>('publishWorkflow').disabled = !file;
}

async function workflowReleasePage() {
  const catalog = await flowApi.onsiteListReleases<OnsiteCatalog>().catch((error) => {
    if (error.code === errorCode.onsiteSetup) return undefined;
    throw error;
  });
  releaseHead = await flowApi.workflowGetDraft<ReleaseHead>().catch((error) => {
    if (catalog && error.code === errorCode.workflowSetup) return undefined;
    throw error;
  });
  if (releaseHead && draftScope && draftScope !== releaseHead.scope) {
    clearDesk();
    throw new Error('当前管理员已变化，请重新登录后载入草稿。');
  }
  const onsitePanel = catalog
    ? '<section class="panel"><h2>现场流程发布</h2>' +
      '<label>现场流程 JSON<input type="file" id="onsiteFile" accept=".json,application/json"></label>' +
      '<p id="onsiteDraftStatus"></p><form id="publishOnsite"><label>版本标签<input name="releaseTag" maxlength="64" required></label>' +
      '<button type="submit" id="publishOnsiteButton">发布版本</button></form>' +
      '<p>当前生效版本 ' +
      escapeText(
        catalog.releases.find((item) => item.releaseId === catalog.activeReleaseId)?.releaseTag ||
          '未启用',
      ) +
      '</p>' +
      '<form id="activateOnsite" data-revision="' +
      catalog.revision +
      '">' +
      select(
        'releaseId',
        catalog.releases.map((item) => ({ id: item.releaseId, name: item.releaseTag })),
        '选择发布版本',
      ) +
      '<button type="submit"' +
      (catalog.releases.length ? '' : ' disabled') +
      '>用于新建现场批次</button></form></section>'
    : '';
  el('workspace').innerHTML =
    '<h1>流程发布</h1>' +
    onsitePanel +
    (releaseHead
      ? workflowDesignerMarkup() +
        '<section class="panel"><h2>已有流程版本</h2><p>当前版本 ' +
        (releaseHead.publishedVersion || '未发布') +
        '</p>' +
        '<label>流程 JSON<input type="file" id="workflowFile" accept=".json,application/json"></label><p id="workflowSource"></p>' +
        '<form id="bindPublishedForm"><label>节点<select id="bindingNode" name="nodeId" required></select></label>' +
        '<label>数据集标识<input name="datasetId" required maxlength="60" pattern="[A-Za-z][A-Za-z0-9-]*" placeholder="如 receipt"></label>' +
        '<label>表单 JSON<input type="file" id="publishedFormFile" accept=".json,application/json" required></label>' +
        '<button type="submit">关联表单</button></form><div id="publishedForms"></div>' +
        '<button id="publishWorkflow" type="button" class="primary" data-action="publishWorkflow">发布版本</button></section>' +
        '<section class="panel"><h2>给样品启动流程</h2><form id="startPublishedFlow">' +
        select(
          'sampleId',
          state!.samples
            .filter((sample) => !sample.deleted)
            .map((sample) => ({ id: sample.id, name: sample.code + ' · ' + sample.name })),
          '请选择样品',
        ) +
        '<button type="submit"' +
        (releaseHead.publishedVersion ? '' : ' disabled') +
        '>启动当前版本</button></form></section>'
      : '');
  if (catalog) {
    el<HTMLInputElement>('onsiteFile').addEventListener('change', () => {
      onsiteDraft = undefined;
      onsitePublishAttempt = undefined;
      onsiteDraftStatus();
      void task(async () => {
        const picker = el<HTMLInputElement>('onsiteFile');
        const file = picker.files?.[0];
        const definition = await readConfigFile(file);
        const draft = await flowApi.onsiteSaveDraft<OnsiteDraft>([{ definition }]);
        if (picker.files?.[0] === file && picker.isConnected) {
          onsiteDraft = draft;
          onsiteDraftStatus();
        }
      });
    });
    onsiteDraftStatus();
  }
  if (!releaseHead) return;
  if (!releaseFile) {
    draftScope = releaseHead.scope;
    draftBaseRevision = releaseHead.revision;
    releaseFile = releaseHead.draft ? structuredClone(releaseHead.draft) : undefined;
  }
  appendDesignerField();
  el('addField').onclick = appendDesignerField;
  el('newWorkflow').onclick = () => {
    if (releaseFile && !confirm('替换当前编辑内容？')) return;
    releaseFile = {
      version: 1,
      nodes: [{ id: 'start', title: '开始', kind: 'start', formId: '', owner: '' }],
      transitions: [],
      forms: [],
      layout: { start: { x: 0, y: 80 } },
    };
    releaseStatus();
  };
  el('saveWorkflowDraft').onclick = () =>
    void task(async () => {
      if (!releaseFile || draftBaseRevision === undefined) throw new Error('请先创建流程。');
      const result = await flowApi.workflowSaveDraft<{ revision: number }>([
        {
          draft: releaseFile,
          scope: draftScope,
          expectedRevision: draftBaseRevision,
          requestId: crypto.randomUUID(),
        },
      ]);
      draftBaseRevision = result.revision;
      notice('流程草稿已保存');
    });
  el<HTMLInputElement>('workflowFile').addEventListener('change', () => {
    releaseFile = undefined;
    releaseAttempt = undefined;
    releaseStatus();
    void task(async () => {
      const picker = el<HTMLInputElement>('workflowFile');
      const file = picker.files?.[0];
      const raw = (await readConfigFile(file)) as ReleaseFile;
      if (
        raw?.version !== 1 ||
        !Array.isArray(raw.transitions) ||
        !raw.layout ||
        !Array.isArray(raw.forms) ||
        !Array.isArray(raw.nodes) ||
        raw.nodes.length > 60 ||
        !raw.nodes.every(
          (node) =>
            node &&
            typeof node.id === 'string' &&
            typeof node.title === 'string' &&
            typeof node.kind === 'string',
        ) ||
        (raw.portableForms !== undefined &&
          (!Array.isArray(raw.portableForms) ||
            raw.portableForms.some(
              (binding) => !binding || typeof binding.nodeId !== 'string' || !binding.schema,
            )))
      )
        throw new Error('请选择有效的流程 JSON。');
      if (picker.files?.[0] === file && picker.isConnected) {
        releaseFile = raw;
        releaseStatus();
      }
    });
  });
  releaseStatus();
}
