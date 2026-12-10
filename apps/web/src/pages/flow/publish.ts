function onsiteDraftStatus() {
  el('onsiteDraftStatus').textContent = onsiteDraft
    ? `已核对 ${onsiteDraft.nodeCount} 个节点、${onsiteDraft.actionCount} 个办理动作`
    : '选择从流程设计导出的现场流程 JSON';
  el<HTMLButtonElement>('publishOnsiteButton').disabled = !onsiteDraft;
}

async function publishOnsiteRelease(form: HTMLFormElement) {
  if (!onsiteDraft) return;
  const releaseTag = formData(form).releaseTag.trim();
  if (!confirm(`确认发布 ${releaseTag}？发布后可单独启用。`)) return;
  const { draftId, draftVersionId } = onsiteDraft;
  const fingerprint = JSON.stringify([draftId, draftVersionId, releaseTag]);
  if (onsitePublishAttempt?.fingerprint !== fingerprint)
    onsitePublishAttempt = { fingerprint, requestId: 'publish-' + crypto.randomUUID() };
  await flowApi.onsitePublish([
    { draftId, draftVersionId, releaseTag, requestId: onsitePublishAttempt.requestId },
  ]);
  onsitePublishAttempt = undefined;
  onsiteDraft = undefined;
  await workflowReleasePage();
  notice(`已发布 ${releaseTag}`);
}

async function activateOnsiteRelease(form: HTMLFormElement) {
  const { releaseId } = formData(form);
  if (!releaseId || !confirm('确认把此版本用于后续新建的现场批次？')) return;
  const expectedRevision = Number(form.dataset.revision);
  const fingerprint = JSON.stringify([releaseId, expectedRevision]);
  if (onsiteActivationAttempt?.fingerprint !== fingerprint)
    onsiteActivationAttempt = { fingerprint, requestId: 'activate-' + crypto.randomUUID() };
  await flowApi.onsiteActivate([
    { releaseId, expectedRevision, requestId: onsiteActivationAttempt.requestId },
  ]);
  onsiteActivationAttempt = undefined;
  await workflowReleasePage();
  notice('已更新新建现场批次使用的版本');
}

async function readConfigFile(file?: File): Promise<unknown> {
  if (!file) throw new Error('请选择 JSON 文件。');
  if (file.size > 60_000) throw new Error('文件已超过 60 KB。');
  try {
    return JSON.parse(await file.text());
  } catch {
    throw new Error('无法读取 JSON 文件。');
  }
}

async function bindPublishedForm(form: HTMLFormElement) {
  if (!releaseFile) throw new Error('请先载入流程 JSON。');
  const node = releaseFile.nodes.find((entry) => entry.id === formData(form).nodeId);
  if (!node || !['task', 'decision', 'lane'].includes(node.kind))
    throw new Error('请选择办理节点。');
  const schema = (await readConfigFile(el<HTMLInputElement>('publishedFormFile').files?.[0])) as {
    schemaVersion?: number;
    title?: string;
  };
  if (schema?.schemaVersion !== 1 || typeof schema.title !== 'string')
    throw new Error('请选择从表单设计导出的 JSON。');
  const datasetId = String(formData(form).datasetId || '').trim();
  if (!/^[A-Za-z][A-Za-z0-9-]{0,59}$/.test(datasetId)) throw new Error('请输入有效的数据集标识。');
  bindDataset(releaseFile, { nodeId: node.id, datasetId, schema });
  node.formId = '';
  releaseAttempt = undefined;
  form.reset();
  releaseStatus();
}

async function publishWorkflow() {
  if (!releaseFile || !releaseHead || draftBaseRevision === undefined) return;
  if (!confirm('发布后，新启动的样品将使用此版本。确认发布？')) return;
  const fingerprint = JSON.stringify(releaseFile);
  if (new TextEncoder().encode(fingerprint).length > 60_000)
    throw new Error('流程和表单合计不能超过 60 KB。');
  const previous = releaseAttempt?.fingerprint === fingerprint ? releaseAttempt : undefined;
  releaseAttempt = previous ?? { fingerprint, requestId: 'publish-' + crypto.randomUUID() };
  const result = await flowApi.workflowPublish<{ revision: number }>([
    {
      definition: releaseFile,
      scope: draftScope,
      expectedRevision: draftBaseRevision,
      requestId: releaseAttempt.requestId,
    },
  ]);
  draftBaseRevision = result.revision;
  releaseAttempt = undefined;
  await workflowReleasePage();
  notice('已发布流程版本 ' + releaseHead.publishedVersion);
}

async function startPublishedFlow(form: HTMLFormElement) {
  if (!releaseHead?.publishedVersion) return;
  const { sampleId } = formData(form);
  if (!sampleId) throw new Error('请选择样品。');
  await flowApi.workflowStart([
    {
      sampleId,
      templateVersion: releaseHead.publishedVersion,
      requestId: 'start-' + crypto.randomUUID(),
    },
  ]);
  notice('样品已启动，可在小程序办理。');
}
