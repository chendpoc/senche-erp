const statusNames = [
  { id: SencheWeb.sampleStatus.pending, name: SencheWeb.sampleStatusLabels.pending },
  { id: SencheWeb.sampleStatus.transit, name: SencheWeb.sampleStatusLabels.transit },
  { id: SencheWeb.sampleStatus.stored, name: SencheWeb.sampleStatusLabels.stored },
  { id: 'onsiteAll', name: '全部现场批次' },
  { id: SencheWeb.onsitePhase.awaitingReceipt, name: SencheWeb.onsitePhaseLabels.awaitingReceipt },
  { id: SencheWeb.onsitePhase.awaitingStock, name: SencheWeb.onsitePhaseLabels.awaitingStock },
  { id: SencheWeb.onsitePhase.needsReview, name: SencheWeb.onsitePhaseLabels.needsReview },
  { id: SencheWeb.onsitePhase.stocked, name: SencheWeb.onsitePhaseLabels.stocked },
];
const buyerRoles = [
  { id: SencheWeb.warehouseRole.buyer, name: '外部买手' },
  { id: SencheWeb.warehouseRole.internalBuyer, name: '内部买手' },
];
const roles = [...buyerRoles, { id: SencheWeb.warehouseRole.admin, name: '管理员' }];
const roleName = (r: string) => roles.find((role) => role.id === r)?.name ?? '未分配岗位';
let state: Snapshot | null = null,
  tab = 'samples',
  busy = false,
  listSearch = '',
  listCategory = '',
  single = '',
  editing: Sample | undefined;
let revision = 0,
  requestId = '',
  exportRequest = '',
  preview: Preview | null = null,
  review = '';
type ReleaseNode = { id: string; title: string; kind: string; formId: string; owner?: string };
type ReleaseFile = {
  version: number;
  nodes: ReleaseNode[];
  forms: unknown[];
  layout: Record<string, { x: number; y: number }>;
  transitions: {
    id: string;
    from: string;
    to: string;
    title: string;
    port: string;
    condition?: { fieldId: string; operator: string; value: string };
  }[];
  portableForms?: { nodeId: string; datasetId?: string; schema: unknown }[];
};
type NodeBinding = NonNullable<ReleaseFile['portableForms']>[number];
function bindDataset(graph: ReleaseFile, binding: NodeBinding) {
  const others = (graph.portableForms ?? [])
    .map((item) => {
      if (item.nodeId !== binding.nodeId || item.datasetId) return item;
      const oldId = (item.schema as { id?: string })?.id;
      if (!oldId || !/^[a-z0-9][a-z0-9-]{0,59}$/i.test(oldId)) {
        throw new Error('请先移除旧版绑定，再选择数据集。');
      }
      return { ...item, datasetId: oldId };
    })
    .filter((item) => item.nodeId !== binding.nodeId || item.datasetId !== binding.datasetId);
  graph.portableForms = [...others, binding];
}
type ReleaseHead = {
  scope: string;
  draft?: ReleaseFile;
  revision: number;
  publishedVersion: number;
};
type OnsiteDraft = {
  draftId: string;
  draftVersionId: string;
  nodeCount: number;
  actionCount: number;
};
type OnsiteCatalog = {
  revision: number;
  activeReleaseId: string;
  releases: { releaseId: string; releaseTag: string; publishedAt: string }[];
};
let releaseHead: ReleaseHead | undefined;
let releaseFile: ReleaseFile | undefined;
let draftBaseRevision: number | undefined;
let draftScope: string | undefined;
let releaseAttempt: { fingerprint: string; requestId: string } | undefined;
let onsiteDraft: OnsiteDraft | undefined;
let onsitePublishAttempt: { fingerprint: string; requestId: string } | undefined;
let onsiteActivationAttempt: { fingerprint: string; requestId: string } | undefined;
let confirmedQuery: Record<string, unknown> | null = null;
const notice = (msg: string) => {
  el('notice').textContent = msg;
};
const formData = (form: HTMLFormElement) =>
  Object.fromEntries(new FormData(form)) as Record<string, string>;
function clearDesk() {
  state = null;
  window.sencheAccess?.reset();
  window.flowView?.reset();
  window.excelView?.reset();
  draftBaseRevision = undefined;
  draftScope = undefined;
  releaseHead = undefined;
  releaseFile = undefined;
  releaseAttempt = undefined;
  onsiteDraft = undefined;
  onsitePublishAttempt = undefined;
  onsiteActivationAttempt = undefined;
  preview = null;
  confirmedQuery = null;
  editing = undefined;
  review = '';
  requestId = '';
  single = '';
  listSearch = '';
  listCategory = '';
  tab = 'samples';
  el<HTMLDialogElement>('editor').close();
  el('sampleFields').replaceChildren();
  el('workspace').replaceChildren();
  el('account').textContent = '';
  el('logout').hidden = true;
  el('desk').hidden = true;
  el('login').hidden = false;
}
const {
  auth,
  access,
  samples: sampleApi,
  flow: flowApi,
  excel: excelApi,
} = SencheWeb.createWebApi(clearDesk);
async function task(operation: () => Promise<void>) {
  if (busy) return;
  busy = true;
  notice('');
  document.body.setAttribute('aria-busy', 'true');
  try {
    await operation();
  } catch (error) {
    const msg = error instanceof Error ? error.message : '操作失败';
    if (el<HTMLDialogElement>('editor').open) el('formError').textContent = msg;
    else notice(msg);
  } finally {
    busy = false;
    document.body.removeAttribute('aria-busy');
  }
}
async function refresh() {
  const permissions = SencheWeb.permissionCode;
  try {
    state = await sampleApi.getSnapshot<Snapshot>([{ exportOptions: true }]);
  } catch (error) {
    if ((error as { status?: number }).status !== 403) throw error;
    const profile = await auth.webProfile<Pick<Snapshot, 'user' | 'workspace' | 'permissions'>>();
    if (profile.permissions?.includes(permissions.sampleListView)) throw error;
    state = { ...profile, samples: [], types: [], shelves: [], categoryNodes: [], revision: 0 };
  }
  el('login').hidden = true;
  el('desk').hidden = false;
  el('logout').hidden = false;
  const admin = state.user.role === 'admin';
  const can = (code: string) => (state!.permissions ? state!.permissions.includes(code) : admin);
  el('samplesTab').hidden = !can(permissions.sampleListView);
  el('excelTab').hidden = ![
    permissions.excelTemplateDownload,
    permissions.sampleExportXlsx,
    permissions.sampleImportXlsx,
    permissions.workflowDefManage,
  ].some((key) => state!.permissions?.includes(key));
  el('insightsTab').hidden = ![
    permissions.samplePresentationView,
    permissions.statsExecView,
    permissions.statsHrView,
  ].some((key) => state!.permissions?.includes(key));
  el('storageTab').hidden = !(
    can(permissions.warehouseCategoryManage) || can(permissions.warehouseShelfManage)
  );
  el('designTab').hidden = !state.permissions?.includes(permissions.workflowDefManage);
  el('releaseTab').hidden = !can(permissions.workflowDefManage);
  el('peopleTab').hidden = !can(permissions.mpAllowlistView);
  el('rolesTab').hidden = !state.permissions?.includes(permissions.sysRoleManage);
  el('exportsTab').hidden = state.permissions
    ? !can(permissions.sampleExportXlsx)
    : !state.user.sampleExport;
  el('peopleTab').textContent = '成员与准入';
  el('account').textContent = admin ? state.user.name + ' · 管理员' : state.user.name;
  const nav = Array.from(document.querySelectorAll<HTMLButtonElement>('nav [data-tab]')).filter(
    (b) => !b.hidden,
  );
  if (!nav.some((b) => b.dataset.tab === tab)) tab = nav[0]?.dataset.tab ?? 'empty';
  await render();
}
async function render() {
  document
    .querySelectorAll<HTMLElement>('[data-tab]')
    .forEach((b) => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
  if (
    tab === 'exports' &&
    (state!.permissions
      ? !state!.permissions.includes(SencheWeb.permissionCode.sampleExportXlsx)
      : !state!.user.sampleExport)
  ) {
    el('workspace').innerHTML =
      '<h1>导出 Excel</h1><section class="panel"><p>当前管理员尚未获得台账导出权限，请联系仓库负责人为此账号开通。</p></section>';
    return;
  }
  if (tab === 'empty') el('workspace').textContent = '此账号尚未获分配工作页面。';
  else if (tab === 'samples') samples();
  else if (tab === 'storage' && !el('storageTab').hidden) storagePage();
  else if (tab === 'people' && state!.permissions) await window.sencheAccess.renderAccessList();
  else if (tab === 'people') await people();
  else if (tab === 'insights' && !el('insightsTab').hidden) await window.flowView.insights();
  else if (tab === 'excel' && !el('excelTab').hidden) await window.excelView.render();
  else if (tab === 'design') await window.flowView.render();
  else if (tab === 'roles') await window.sencheAccess.renderRoleManager();
  else if (tab === 'workflow') {
    if (el('releaseTab').hidden) throw new Error('当前账号没有流程管理权限。');
    await workflowReleasePage();
  } else exportsPage();
}
