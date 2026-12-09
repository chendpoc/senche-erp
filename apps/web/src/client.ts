interface Choice {
  id: string;
  name: string;
}
interface Member extends Choice {
  role: string;
  active: boolean;
  sampleExport?: boolean;
}
interface Sample extends Choice {
  canEdit: boolean;
  deleted?: boolean;
  code: string;
  category: string[];
  categoryId: string;
  brand: string;
  supplier: string;
  spec: string;
  quantity: number;
  carrier: string;
  trackingNo: string;
  description: string;
  status: string;
  statusLabel: string;
  ownerName: string;
}
interface Snapshot {
  permissions?: string[];
  user: Member;

  samples: Sample[];
  categoryNodes: (Choice & { path: string[] })[];
  types: (Choice & { spec: string; selectable: boolean })[];
  workspace: { id: string; memberId: string; accountId: string };
  shelves: (Choice & { count: number; stockQuantity: number })[];
  revision: number;
  exportFilterOptions?: { owners: Choice[]; shelves: Choice[] };
}
interface WhitelistRow { id: string; name: string; maskedPhone: string; active: boolean; role: string; }
interface Roster {
  users: Member[];
  currentId: string;
  invites: { id: string; expires: number; revoked: boolean }[];
  applications: Choice[];
}
interface Preview {
  total: number;
  previewToken: string;
  limit: number;
  preview: { code: string; name: string; status: string }[];
}
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const escapeText = (v: unknown) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
const options = (items: Choice[], selected = '') =>
  items
    .map(
      (i) =>
        '<option value="' +
        escapeText(i.id) +
        '" ' +
        (i.id === selected ? 'selected' : '') +
        '>' +
        escapeText(i.name) +
        '</option>',
    )
    .join('');
const categories = () => state!.categoryNodes.map((c) => ({ id: c.id, name: c.path.join(' / ') }));
const button = (action: string, label: string, id = '', cls = '') =>
  '<button type="button" data-action="' +
  action +
  '" data-id="' +
  escapeText(id) +
  '" class="' +
  cls +
  '">' +
  label +
  '</button>';
const select = (name: string, values: Choice[], empty: string, selected = '') =>
  '<select name="' +
  name +
  '"><option value="">' +
  empty +
  '</option>' +
  options(values, selected) +
  '</select>';
const input = (
  key: string,
  label: string,
  value: unknown = '',
  required = false,
  type = 'text',
  attrs = '',
) =>
  '<label>' +
  label +
  '<input name="' +
  key +
  '" type="' +
  type +
  '" value="' +
  escapeText(value) +
  '" ' +
  (required ? 'required' : '') +
  ' ' +
  attrs +
  '></label>';
const table = (columns: string[], rows: string[]) =>
  rows.length
    ? '<div class="table"><table><thead><tr>' +
      columns.map((c) => '<th>' + c + '</th>').join('') +
      '</tr></thead><tbody>' +
      rows.join('') +
      '</tbody></table></div>'
    : '<p class="empty">暂无符合条件的记录</p>';
const tr = (...cells: string[]) => '<tr>' + cells.map((c) => '<td>' + c + '</td>').join('') + '</tr>';
const statusNames = [
  { id: 'pending', name: '待寄出' },
  { id: 'transit', name: '运输中' },
  { id: 'stored', name: '核收结算' },
  { id: 'onsiteAll', name: '全部现场批次' },
  { id: 'awaitingReceipt', name: '待管理员收样' },
  { id: 'awaitingStock', name: '已收样，未入库' },
  { id: 'needsReview', name: '待核对' },
  { id: 'stocked', name: '现场已入库' },
];
const buyerRoles = [
  { id: 'buyer', name: '外部买手' },
  { id: 'internalBuyer', name: '内部买手' },
];
const roles = [
  ...buyerRoles,
  { id: 'admin', name: '管理员' },
];
const roleName = (r: string) => roles.find(role => role.id === r)?.name ?? '未分配岗位';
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
type ReleaseFile = { version: number; nodes: ReleaseNode[]; forms: unknown[];
  layout: Record<string, { x: number; y: number }>; transitions: {
    id: string; from: string; to: string; title: string; port: string; condition?: { fieldId: string; operator: string; value: string }
  }[]; portableForms?: { nodeId: string; datasetId?: string; schema: unknown }[] };
type NodeBinding = NonNullable<ReleaseFile['portableForms']>[number];
function bindDataset(graph: ReleaseFile, binding: NodeBinding) {
  const others = (graph.portableForms ?? []).map(item => {
    if (item.nodeId !== binding.nodeId || item.datasetId) return item;
    const oldId = (item.schema as { id?: string })?.id;
    if (!oldId || !/^[a-z0-9][a-z0-9-]{0,59}$/i.test(oldId)) {
      throw new Error('请先移除旧版绑定，再选择数据集。');
    }
    return { ...item, datasetId: oldId };
  }).filter(item => item.nodeId !== binding.nodeId || item.datasetId !== binding.datasetId);
  graph.portableForms = [...others, binding];
}
type ReleaseHead = { scope: string; draft?: ReleaseFile; revision: number; publishedVersion: number };
type OnsiteDraft = { draftId: string; draftVersionId: string; nodeCount: number; actionCount: number };
type OnsiteCatalog = { revision: number; activeReleaseId: string; releases: { releaseId: string; releaseTag: string; publishedAt: string }[] };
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
const formData = (form: HTMLFormElement) => Object.fromEntries(new FormData(form)) as Record<string, string>;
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
let renewingWebSession: Promise<void> | undefined;
async function api<T>(action: string, args: unknown[] = [], rev?: number, retry = true): Promise<T> {
  const response = await fetch('/mini', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
    body: JSON.stringify({ action, args, revision: rev }),
  });
  const result: import('@senche/types').ApiResponse<T> = await response.json();
  if (!result.ok) {
    if (retry && response.status === 401 && result.code === 'UNAUTHORIZED' &&
        !action.startsWith('auth.') && !['webLogin','webLogout'].includes(action)) {
      renewingWebSession ??= api<void>('auth.refresh', [], undefined, false).finally(() => { renewingWebSession = undefined; });
      await renewingWebSession;
      return api<T>(action, args, rev, false);
    }
    if ((response.status === 401 && action !== 'webLogin') ||
      (result.code === 'SCOPE' && ['workflow.saveDraft', 'workflow.publish'].includes(action))) clearDesk();
    throw Object.assign(new Error(result.message || '操作未完成，请重试'), { status: response.status, code: result.code });
  }
  return result.data;
}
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
  try {
    state = await api<Snapshot>('getSnapshot', [{ exportOptions: true }]);
  } catch (error) {
    if ((error as {status?:number}).status!==403) throw error;
    const profile=await api<Pick<Snapshot,'user'|'workspace'|'permissions'>>('auth.webProfile');
    if (profile.permissions?.includes('sample:list:view')) throw error;
    state={...profile,samples:[],types:[],shelves:[],categoryNodes:[],revision:0};
  }
  el('login').hidden = true;
  el('desk').hidden = false;
  el('logout').hidden = false;
  const admin = state.user.role === 'admin';
  const can = (code: string) => state!.permissions ? state!.permissions.includes(code) : admin;
  el('samplesTab').hidden = !can('sample:list:view');
  el('excelTab').hidden = !['excel:template:download','sample:export:xlsx','sample:import:xlsx','workflow:def:manage'].some(key => state!.permissions?.includes(key));
  el('insightsTab').hidden = !['sample:presentation:view','stats:exec:view','stats:hr:view'].some(key => state!.permissions?.includes(key));
  el('storageTab').hidden = !(can('warehouse:category:manage') || can('warehouse:shelf:manage'));
  el('designTab').hidden = !state.permissions?.includes('workflow:def:manage');
  el('releaseTab').hidden = !can('workflow:def:manage');
  el('peopleTab').hidden = !can('mp:allowlist:view');
  el('rolesTab').hidden = !state.permissions?.includes('sys:role:manage');
  el('exportsTab').hidden = state.permissions ? !can('sample:export:xlsx') : !state.user.sampleExport;
  el('peopleTab').textContent = '成员与准入';
  el('account').textContent = admin ? state.user.name + ' · 管理员' : state.user.name;
  const nav=Array.from(document.querySelectorAll<HTMLButtonElement>('nav [data-tab]')).filter(b=>!b.hidden);
  if (!nav.some(b=>b.dataset.tab===tab)) tab=nav[0]?.dataset.tab??'empty';
  await render();
}
async function render() {
  document
    .querySelectorAll<HTMLElement>('[data-tab]')
    .forEach((b) => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
  if (tab === 'exports' && (state!.permissions ? !state!.permissions.includes('sample:export:xlsx') : !state!.user.sampleExport)) {
    el('workspace').innerHTML = '<h1>导出 Excel</h1><section class="panel"><p>当前管理员尚未获得台账导出权限，请联系仓库负责人为此账号开通。</p></section>';
    return;
  }
  if (tab==='empty') el('workspace').textContent='此账号尚未获分配工作页面。';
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
function storagePage() {
  const section = (kind: 'category' | 'shelf', title: string, items: Choice[]) =>
    '<section class="panel"><div class="sectionhead"><h2>' + title + '</h2>' +
    button(kind + '-add', '新增' + title) + '</div>' +
    table([title, '操作'], items.map(item => tr(escapeText(item.name),
      (kind === 'category' ? button('category-add', '添加子分类', item.id) : '') +
      button(kind + '-rename', '改名', item.id) + button(kind + '-remove', '删除', item.id)))) + '</section>';
  const granted = (code: string) => !state!.permissions || state!.permissions.includes(code);
  el('workspace').innerHTML = '<h1>分类与货架</h1>' +
    (granted('warehouse:category:manage') ? section('category', '分类', categories()) : '') +
    (granted('warehouse:shelf:manage') ? section('shelf', '货架', state!.shelves) : '');
}
async function changeStorage(action: string, id: string) {
  const [kind, operation] = action.split('-');
  const category = kind === 'category';
  const item = (category ? state!.categoryNodes : state!.shelves).find(entry => entry.id === id);
  const title = category ? '分类' : '货架';
  const name = operation === 'remove' ? '' : prompt(title + '名称', operation === 'rename' ? item?.name : '')?.trim();
  if (operation === 'remove' ? !confirm('确认删除' + title + '「' + item?.name + '」？') : !name) return;
  try {
    await api(category ? 'maintainCategory' : 'maintainShelf',
      [operation === 'add' ? { operation, parentId: id, name } : { operation, id, previousName: item?.name, name }],
      state!.revision);
  } finally {
    if (state) await refresh();
  }
  notice(title + '已更新');
}
function workflowDesignerMarkup() {
  return '<section class="panel"><h2>流程与数据集设计</h2>' +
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
    select('sampleId', (state?.samples ?? []).filter(sample => !sample.deleted).map(sample => ({ id: sample.id, name: sample.name })), '选择样品') +
    '<button>查看填报记录</button></form><div id="datasetRows"></div></section>';
}
function appendDesignerField() {
  const row = document.createElement('fieldset');
  row.innerHTML = '<label>字段名称<input required name="fieldLabel" maxlength="80"></label>' +
    '<label>字段键<input required name="fieldKey" pattern="[A-Za-z][A-Za-z0-9_]*" maxlength="64"></label>' +
    '<label>类型<select name="fieldType"><option value="text">单行文本</option><option value="textarea">多行文本</option><option value="number">数字</option><option value="date">日期</option></select></label>' +
    '<label><input type="checkbox" name="required">必填</label><button type="button">移除字段</button>';
  row.querySelector('button')!.onclick = () => row.remove();
  el('designerFields').append(row);
}
function renderGraph() {
  const graph = releaseFile;
  const nodes = graph?.nodes ?? [];
  const choices = (items: ReleaseNode[]) => options(items.map(node => ({ id: node.id, name: node.title })));
  const edges = el<HTMLFormElement>('addFlowEdge');
  edges.querySelector('select[name=from]')!.innerHTML = choices(nodes.filter(node => node.kind !== 'end'));
  edges.querySelector('select[name=to]')!.innerHTML = choices(nodes.filter(node => node.kind !== 'start'));
  el('addDataset').querySelector('select')!.innerHTML = choices(nodes.filter(node => ['task','decision','lane'].includes(node.kind)));
  const reuse = el('reuseDataset');
  reuse.querySelector('[name=nodeId]')!.innerHTML = el('addDataset').querySelector('select')!.innerHTML;
  const sources = [...new Set(graph?.portableForms?.flatMap(item => item.datasetId ? [item.datasetId] : []))];
  reuse.querySelector('[name=source]')!.innerHTML = options(sources.map(id => ({ id, name: id })));
  const summary = el('graphSummary');
  summary.replaceChildren();
  for (const edge of graph?.transitions ?? []) {
    const from = nodes.find(node => node.id === edge.from)?.title;
    const to = nodes.find(node => node.id === edge.to)?.title;
    const row = document.createElement('p');
    row.append(from + ' → ' + to + ' · ' + edge.title + ' ');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '移除连线';
    remove.onclick = () => { if (graph) graph.transitions = graph.transitions.filter(item => item.id !== edge.id); releaseStatus(); };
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
    graph.transitions.push({ id, from: data.from, to: data.to, port: 'forward', title: data.label.trim() || '继续',
      ...(data.label.trim() ? { condition: { fieldId: 'action', operator: 'equals', value: data.label.trim() } } : {}) });
  } else if (form.id === 'reuseDataset') {
    const source = graph.portableForms?.find(binding => binding.datasetId === data.source);
    const node = graph.nodes.find(item => item.id === data.nodeId);
    if (!source || !node) throw new Error('请选择有效的节点和数据集。');
    bindDataset(graph, { ...source, nodeId: node.id });
    node.formId = '';
  } else {
    const fields = Array.from(form.querySelectorAll('fieldset')).map(row => {
      const value = (name: string) => row.querySelector<HTMLInputElement | HTMLSelectElement>('[name=' + name + ']')!.value.trim();
      const key = value('fieldKey');
      return { id: key, key, label: value('fieldLabel'), type: value('fieldType'), width: 'full',
        required: row.querySelector<HTMLInputElement>('[name=required]')!.checked };
    });
    if (!fields.length || new Set(fields.map(field => field.key)).size !== fields.length) throw new Error('至少需要一个字段，且字段键须唯一。');
    const node = graph.nodes.find(item => item.id === data.nodeId);
    if (!node) throw new Error('请选择办理节点。');
    bindDataset(graph, { nodeId: node.id, datasetId: data.datasetId, schema: { schemaVersion: 1, id: data.datasetId,
        title: data.title.trim(), description: '', fields } });
    node.formId = '';
  }
  form.reset();
  releaseStatus();
}

async function readDatasetRows(sampleId: string) {
  const target = el('datasetRows');
  target.replaceChildren();
  const rows = await api<{ datasetId: string; actorId: string; at: string; values: Record<string, unknown> }[]>(
    'workflow.getDatasetRows', [{ sampleId }]);
  for (const row of rows) {
    const item = document.createElement('p');
    const values = Object.entries(row.values).map(([key, value]) => key + '：' +
      (typeof value === 'object' ? JSON.stringify(value) : String(value)));
    item.textContent = [row.datasetId, row.at, row.actorId, ...values].join(' · ');
    target.append(item);
  }
  if (!target.childElementCount) target.textContent = '此样品暂无填报记录';
}
function releaseStatus() {
  renderGraph();
  const file = releaseFile;
  el('workflowSource').textContent = file ? `已载入 ${file.nodes.length} 个节点` : '选择从流程设计导出的 JSON';
  el<HTMLSelectElement>('bindingNode').innerHTML = '<option value="">请选择节点</option>' +
    options((file?.nodes ?? []).filter(node => ['task', 'decision', 'lane'].includes(node.kind))
      .map(node => ({ id: node.id, name: node.title })));
  const panel = el('publishedForms');
  panel.replaceChildren();
  for (const binding of file?.portableForms ?? []) {
    const schema = binding.schema as { title?: string };
    const node = file!.nodes.find(item => item.id === binding.nodeId);
    const label = (node?.title ?? binding.nodeId) + ' · ' + (schema.title || '表单') +
      (binding.datasetId ? ' → ' + binding.datasetId : '');
    const row = document.createElement('p');
    row.append(label + ' ');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '移除关联';
    remove.setAttribute('aria-label', '移除关联 ' + label);
    remove.onclick = () => {
      if (busy || !file || file !== releaseFile || !confirm('从当前流程草稿移除「' + label + '」？')) return;
      file.portableForms = file.portableForms!.filter(item => item !== binding);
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
  const catalog = await api<OnsiteCatalog>('onsite.listReleases').catch(error => {
    if (error.code === 'ONSITE_SETUP') return undefined;
    throw error;
  });
  releaseHead = await api<ReleaseHead>('workflow.getDraft').catch(error => {
    if (catalog && error.code === 'WORKFLOW_SETUP') return undefined;
    throw error;
  });
  if (releaseHead && draftScope && draftScope !== releaseHead.scope) {
    clearDesk();
    throw new Error('当前管理员已变化，请重新登录后载入草稿。');
  }
  const onsitePanel = catalog ? '<section class="panel"><h2>现场流程发布</h2>' +
    '<label>现场流程 JSON<input type="file" id="onsiteFile" accept=".json,application/json"></label>' +
    '<p id="onsiteDraftStatus"></p><form id="publishOnsite"><label>版本标签<input name="releaseTag" maxlength="64" required></label>' +
    '<button type="submit" id="publishOnsiteButton">发布版本</button></form>' +
    '<p>当前生效版本 ' + escapeText(catalog.releases.find(item => item.releaseId === catalog.activeReleaseId)?.releaseTag || '未启用') + '</p>' +
    '<form id="activateOnsite" data-revision="' + catalog.revision + '">' +
    select('releaseId', catalog.releases.map(item => ({ id: item.releaseId, name: item.releaseTag })), '选择发布版本') +
    '<button type="submit"' + (catalog.releases.length ? '' : ' disabled') + '>用于新建现场批次</button></form></section>' : '';
  el('workspace').innerHTML = '<h1>流程发布</h1>' + onsitePanel + (releaseHead ? workflowDesignerMarkup() +
    '<section class="panel"><h2>已有流程版本</h2><p>当前版本 ' + (releaseHead.publishedVersion || '未发布') + '</p>' +
    '<label>流程 JSON<input type="file" id="workflowFile" accept=".json,application/json"></label><p id="workflowSource"></p>' +
    '<form id="bindPublishedForm"><label>节点<select id="bindingNode" name="nodeId" required></select></label>' +
    '<label>数据集标识<input name="datasetId" required maxlength="60" pattern="[A-Za-z][A-Za-z0-9-]*" placeholder="如 receipt"></label>' +
    '<label>表单 JSON<input type="file" id="publishedFormFile" accept=".json,application/json" required></label>' +
    '<button type="submit">关联表单</button></form><div id="publishedForms"></div>' +
    '<button id="publishWorkflow" type="button" class="primary" data-action="publishWorkflow">发布版本</button></section>' +
    '<section class="panel"><h2>给样品启动流程</h2><form id="startPublishedFlow">' +
    select('sampleId', state!.samples.filter(sample => !sample.deleted).map(sample => ({id: sample.id, name: sample.code + ' · ' + sample.name})), '请选择样品') +
    '<button type="submit"' + (releaseHead.publishedVersion ? '' : ' disabled') + '>启动当前版本</button></form></section>' : '');
  if (catalog) {
    el<HTMLInputElement>('onsiteFile').addEventListener('change', () => {
      onsiteDraft = undefined;
      onsitePublishAttempt = undefined;
      onsiteDraftStatus();
      void task(async () => {
        const picker = el<HTMLInputElement>('onsiteFile');
        const file = picker.files?.[0];
        const definition = await readConfigFile(file);
        const draft = await api<OnsiteDraft>('onsite.saveDraft', [{ definition }]);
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
    releaseFile = { version: 1, nodes: [{ id: 'start', title: '开始', kind: 'start', formId: '', owner: '' }],
      transitions: [], forms: [], layout: { start: { x: 0, y: 80 } } };
    releaseStatus();
  };
  el('saveWorkflowDraft').onclick = () => void task(async () => {
    if (!releaseFile || draftBaseRevision === undefined) throw new Error('请先创建流程。');
    const result = await api<{ revision: number }>('workflow.saveDraft', [{ draft: releaseFile, scope: draftScope, expectedRevision: draftBaseRevision, requestId: crypto.randomUUID() }]);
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
      const raw = await readConfigFile(file) as ReleaseFile;
    if (raw?.version !== 1 || !Array.isArray(raw.transitions) || !raw.layout || !Array.isArray(raw.forms) || !Array.isArray(raw.nodes) || raw.nodes.length > 60
      || !raw.nodes.every(node => node && typeof node.id === 'string' && typeof node.title === 'string' && typeof node.kind === 'string')
      || (raw.portableForms !== undefined && (!Array.isArray(raw.portableForms) || raw.portableForms.some(binding =>
        !binding || typeof binding.nodeId !== 'string' || !binding.schema)))) throw new Error('请选择有效的流程 JSON。');
      if (picker.files?.[0] === file && picker.isConnected) {
        releaseFile = raw;
        releaseStatus();
      }
    });
  });
  releaseStatus();
}

function onsiteDraftStatus() {
  el('onsiteDraftStatus').textContent = onsiteDraft ? `已核对 ${onsiteDraft.nodeCount} 个节点、${onsiteDraft.actionCount} 个办理动作` : '选择从流程设计导出的现场流程 JSON';
  el<HTMLButtonElement>('publishOnsiteButton').disabled = !onsiteDraft;
}

async function publishOnsiteRelease(form: HTMLFormElement) {
  if (!onsiteDraft) return;
  const releaseTag = formData(form).releaseTag.trim();
  if (!confirm(`确认发布 ${releaseTag}？发布后可单独启用。`)) return;
  const { draftId, draftVersionId } = onsiteDraft;
  const fingerprint = JSON.stringify([draftId, draftVersionId, releaseTag]);
  if (onsitePublishAttempt?.fingerprint !== fingerprint) onsitePublishAttempt = { fingerprint, requestId: 'publish-' + crypto.randomUUID() };
  await api('onsite.publish', [{ draftId, draftVersionId, releaseTag, requestId: onsitePublishAttempt.requestId }]);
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
  if (onsiteActivationAttempt?.fingerprint !== fingerprint) onsiteActivationAttempt = { fingerprint, requestId: 'activate-' + crypto.randomUUID() };
  await api('onsite.activate', [{ releaseId, expectedRevision, requestId: onsiteActivationAttempt.requestId }]);
  onsiteActivationAttempt = undefined;
  await workflowReleasePage();
  notice('已更新新建现场批次使用的版本');
}

async function readConfigFile(file?: File): Promise<unknown> {
  if (!file) throw new Error('请选择 JSON 文件。');
  if (file.size > 60_000) throw new Error('文件已超过 60 KB。');
  try { return JSON.parse(await file.text()); }
  catch { throw new Error('无法读取 JSON 文件。'); }
}

async function bindPublishedForm(form: HTMLFormElement) {
  if (!releaseFile) throw new Error('请先载入流程 JSON。');
  const node = releaseFile.nodes.find(entry => entry.id === formData(form).nodeId);
  if (!node || !['task', 'decision', 'lane'].includes(node.kind)) throw new Error('请选择办理节点。');
  const schema = await readConfigFile(el<HTMLInputElement>('publishedFormFile').files?.[0]) as { schemaVersion?: number; title?: string };
  if (schema?.schemaVersion !== 1 || typeof schema.title !== 'string') throw new Error('请选择从表单设计导出的 JSON。');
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
  if (new TextEncoder().encode(fingerprint).length > 60_000) throw new Error('流程和表单合计不能超过 60 KB。');
  const previous = releaseAttempt?.fingerprint === fingerprint ? releaseAttempt : undefined;
  releaseAttempt = previous ?? { fingerprint, requestId: 'publish-' + crypto.randomUUID() };
  const result = await api<{ revision: number }>('workflow.publish', [{ definition: releaseFile, scope: draftScope, expectedRevision: draftBaseRevision, requestId: releaseAttempt.requestId }]);
  draftBaseRevision = result.revision;
  releaseAttempt = undefined;
  await workflowReleasePage();
  notice('已发布流程版本 ' + releaseHead.publishedVersion);
}

async function startPublishedFlow(form: HTMLFormElement) {
  if (!releaseHead?.publishedVersion) return;
  const { sampleId } = formData(form);
  if (!sampleId) throw new Error('请选择样品。');
  await api('workflow.start', [{ sampleId, templateVersion: releaseHead.publishedVersion, requestId: 'start-' + crypto.randomUUID() }]);
  notice('样品已启动，可在小程序办理。');
}

function samples() {
  el('workspace').innerHTML =
    '<div class="sectionhead"><h1>样品台账</h1>' +
    (!state!.permissions || state!.permissions.includes('sample:record:create') ? button('new', '登记样品', '', 'primary') : '') + (!el('excelTab').hidden ? button('xlsx-open','下载模板或导入') : '') +
    '</div><section class="panel"><div class="filters"><input id="search" aria-label="搜索样品" placeholder="搜索名称、编号或厂家" value="' +
    escapeText(listSearch) +
    '">' +
    select('listCategory', categories(), '全部分类', listCategory) +
    button('refresh', '刷新') +
    '</div><div id="rows"></div></section>';
  const filter = document.querySelector<HTMLSelectElement>('[name=listCategory]')!;
  filter.setAttribute('aria-label', '筛选分类');
  filter.onchange = () => {
    listCategory = filter.value;
    rows();
  };
  el<HTMLInputElement>('search').oninput = (e) => {
    listSearch = (e.target as HTMLInputElement).value;
    rows();
  };
  rows();
}
function rows() {
  const path = state!.categoryNodes.find((c) => c.id === listCategory)?.path;
  const matches = state!.samples.filter(
    (s) =>
      (!path || path.every((v, i) => s.category[i] === v)) &&
      [s.name, s.code, s.supplier].some((v) => v?.toLowerCase().includes(listSearch.trim().toLowerCase())),
  );
  el('rows').innerHTML =
    '<p>' +
    matches.length +
    ' 条活动样品</p>' +
    table(
      ['样品 / 编号', '分类', '厂家', '数量', '状态', '负责人', '操作'],
      matches.map((s) =>
        tr(
          '<b>' + escapeText(s.name) + '</b><small>' + escapeText(s.code) + '</small>',
          escapeText(s.category.join(' / ')),
          escapeText(s.supplier),
          escapeText(s.quantity),
          '<span class="status">' + escapeText(s.statusLabel) + '</span>',
          escapeText(s.ownerName),
          (s.canEdit && (!state!.permissions || state!.permissions.includes('sample:record:update')) ? button('edit', '编辑', s.id) : '') +
            ' ' +
            (state!.user.sampleExport ? button('single', '导出', s.id) + ' ' : '') +
            ((state!.permissions ? state!.permissions.includes('sample:record:delete') : state!.user.role === 'admin') ? button('archive', '归档', s.id, 'danger') : ''),
        ),
      ),
    );
}
const pendingPrefix = () =>
  ['senche-web-create', state!.workspace.id, state!.workspace.memberId, state!.workspace.accountId, ''].join(
    '.',
  );
async function resolvePending() {
  const prefix = pendingPrefix();
  for (const key of Object.keys(localStorage).filter((k) => k.startsWith(prefix))) {
    const previous = key.slice(prefix.length);
    const args = [previous, state!.workspace];
    let outcome = await api<{ status: string; id?: string }>('getCreateRequestResult', args);
    if (outcome.status === 'pending') {
      if (!confirm('上次登记结果待核对。是否结束原请求后重新登记？')) return false;
      outcome = await api('sealCreateRequest', [...args, 'closedBeforeCommit']);
    }
    if (outcome.status === 'pending') throw Error('上次登记尚未确认，请稍后核对');
    localStorage.removeItem(key);
    if (outcome.status === 'committed') {
      await refresh();
      notice('上次登记已成功：' + outcome.id);
      return false;
    }
  }
  return true;
}
async function openForm(id: string) {
  if (!id && !(await resolvePending())) return;
  const detail = id ? await api<{ sample: Sample; revision: number }>('getSample', [id]) : null;
  if (id && (!detail?.sample || detail.sample.deleted)) {
    await refresh();
    throw Error('该样品已归档或不存在');
  }
  editing = detail?.sample;
  revision = detail?.revision ?? state!.revision;
  requestId = crypto.randomUUID();
  review = '';
  const s = editing;
  el('formError').textContent = '';
  el('formTitle').textContent = s ? '编辑样品 · ' + s.code : '登记样品';
  el('sampleFields').innerHTML =
    input('name', '样品名称', s?.name, true) +
    input('supplier', '厂家', s?.supplier, true) +
    '<label>样品分类<select name="categoryId" required><option value="">选择分类</option>' +
    options(categories(), s?.categoryId) +
    '</select></label>' +
    (s
      ? ''
      : '<label>规格档案' +
        select(
          'typeId',
          state!.types.filter((t) => t.selectable).map((t) => ({ id: t.id, name: t.name + ' · ' + t.spec })),
          '新建规格档案',
        ) +
        '</label>') +
    input('spec', '规格', s?.spec) +
    input('brand', '品牌', s?.brand) +
    input(
      'quantity',
      '申报数量',
      s?.quantity ?? 1,
      true,
      'number',
      'min="1" max="10000" ' + (s && s.status !== 'pending' ? 'readonly' : ''),
    ) +
    input('carrier', '快递公司', s?.carrier, true, 'text', s && s.status !== 'pending' ? 'readonly' : '') +
    input(
      'trackingNo',
      '运单号',
      s?.trackingNo,
      true,
      'text',
      s && s.status !== 'pending' ? 'readonly' : '',
    ) +
    '<label>样品说明<textarea name="description">' +
    escapeText(s?.description) +
    '</textarea></label>';
  el<HTMLDialogElement>('editor').showModal();
}
async function save() {
  const fields = formData(el<HTMLFormElement>('sampleForm'));
  const data = {
    ...fields,
    category: state!.categoryNodes.find((c) => c.id === fields.categoryId)?.path,
    quantity: Number(fields.quantity),
    ...(editing ? {} : { images: [] }),
  };
  const intent = { intent: fields.typeId ? 'useExisting' : 'createNew', review, scope: state!.workspace };
  const key = pendingPrefix() + requestId;
  if (!editing) localStorage.setItem(key, 'pending');
  const result = await api<{
    status?: string;
    reviewToken?: string;
    candidates?: { name: string; spec: string }[];
    id?: string;
  }>('saveSample', [data, editing?.id || '', requestId, intent], revision);
  if (result.status === 'needsReview') {
    localStorage.removeItem(key);
    const names = result.candidates?.map((c) => c.name + ' · ' + c.spec).join('、') || '候选档案已变化';
    if (window.confirm(names + '。确认这是不同规格，要继续新建档案？')) {
      review = result.reviewToken || '';
      await save();
    }
    return;
  }
  if (!result.id) throw new Error('提交结果需核对，请刷新台账');
  localStorage.removeItem(key);
  el<HTMLDialogElement>('editor').close();
  await refresh();
  notice('已保存样品');
}
async function people() {
  const [r, numbers] = await Promise.all([api<Roster>('getMembershipAdmin'), api<WhitelistRow[]>('listPhoneAllowlist')]);
  const active = r.invites.filter((i) => !i.revoked && i.expires > Date.now());
  el('workspace').innerHTML =
    '<h1>成员与准入</h1><section class="panel"><h2>手机号白名单</h2><p>成员须使用名单内的手机号完成微信授权。外部买手可查看本人提交的样品，内部买手可查看本仓库其他人提交的样品。</p>' +
    '<form id="phoneGrant" class="filters">' +
    input('phone', '中国大陆手机号', '', true, 'tel', 'inputmode="numeric" pattern="1[3-9][0-9]{9}" maxlength="11" autocomplete="off"') +
    input('name', '姓名（选填）', '', false, 'text', 'maxlength="32" autocomplete="off"') +
    '<label>买手身份<select name="role">' + options(buyerRoles) + '</select></label>' +
    '<button class="primary">添加或恢复准入</button></form>' +
    table(['手机号', '姓名', '买手身份', '状态', '操作'], numbers.map(n => tr(
      escapeText(n.maskedPhone), escapeText(n.name || '—'), escapeText(roleName(n.role)), n.active ? '允许进入' : '已撤销',
      n.active ? button('revokePhone', '撤销准入', n.id, 'danger') : '重新填写号码可恢复'
    ))) + '</section>' +
    '<section class="panel"><details><summary>预设微信成员岗位</summary><p>预设成员完成白名单手机号验证后即可进入。</p><form id="enroll" class="filters">' +
    input('name', '姓名', '', true, 'text', 'maxlength="32"') +
    input('openId', '本小程序 OpenID', '', true, 'text', 'pattern="[A-Za-z0-9_\\-]{20,128}"') +
    '<label>岗位<select name="role">' + options(roles) +
    '</select></label><button>预设岗位</button></form></details></section>' +
    '<section class="panel"><h2>待处理的历史邀请与申请</h2>' +
    active
      .map(
        (i) =>
          '<p>邀请 ' +
          escapeText(i.id) +
          ' · ' +
          escapeText(new Date(i.expires).toLocaleString()) +
          ' 到期 ' +
          button('revoke', '撤销', i.id) +
          '</p>',
      )
      .join('') +
    table(
      ['申请人', '核准岗位', '操作'],
      r.applications.map((a) =>
        tr(
          escapeText(a.name),
          '<select aria-label="核准岗位">' + options(roles) + '</select>',
          button('approve', '批准', a.id) + ' ' + button('reject', '拒绝', a.id),
        ),
      ),
    ) +
    '</section>' +
    '<section class="panel"><h2>已登记成员</h2>' +
    table(
      ['姓名', '岗位', '状态', '操作'],
      r.users.map((u) =>
        tr(
          escapeText(u.name),
          escapeText(roleName(u.role)),
          u.active ? '已启用' : '已停用',
          u.id === r.currentId
            ? '当前账号'
            : u.active
              ? button('disable', '停用', u.id)
              : '<select aria-label="恢复岗位">' +
                options(roles, u.role) +
                '</select> ' +
                button('enable', '恢复', u.id),
        ),
      ),
    ) +
    '</section>';
}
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
  const result = await api<Preview>('previewSampleExport', [query]);
  if (JSON.stringify(formData(el<HTMLFormElement>('exportForm'))) !== fingerprint) return;
  preview = result;
  confirmedQuery = query;
  exportRequest = 'export-' + crypto.randomUUID();
  el('preview').innerHTML =
    '<section class="panel"><div class="sectionhead"><h2>匹配 ' +
    result.total +
    ' 条样品</h2>' +
    (result.total && result.total <= result.limit ? button('download', '下载 XLSX', '', 'primary') : '') +
    '</div>' +
    table(
      ['编号', '名称', '状态'],
      result.preview.map((r) => tr(escapeText(r.code), escapeText(r.name), escapeText(r.status))),
    ) +
    '</section>';
}
async function download() {
  if (!preview || !confirmedQuery) return;
  const f = await api<{ base64: string; fileName: string }>('exportSamplesXlsx', [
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
document.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  void task(async () => {
    if (form.id === 'passwordAuth') {
      try {
        await api('auth.passwordLogin', [{ ...formData(form), challengeId: window.sencheAccess.challenge() }]);
      } catch (error) {
        form.querySelector<HTMLInputElement>('[name=answer]')!.value = '';
        await window.sencheAccess.requestCaptcha();
        throw error;
      }
      form.reset();
      clearDesk();
      return refresh();
    }
    if (form.id === 'business-insights') return window.flowView.insights(formData(form).month);
    if (form.id === 'meeting-card') return window.flowView.productCard(formData(form).code);
    if (form.id.startsWith('xlsx-')) return window.excelView.submit(form);
    if (form.id.startsWith('flow3-')) return window.flowView.submit(form);
    if (form.id.startsWith('iam-')) return window.sencheAccess.submitAccessForm(form);
    if (form.id === 'auth') {
      const { token } = formData(form);
      await api('webLogin', [token.trim()]);
      form.reset();
      clearDesk();
      await refresh();
    }
    if (['addFlowNode','addFlowEdge','addDataset','reuseDataset'].includes(form.id)) return editWorkflow(form);
    if (form.id === 'readDatasetRows') return readDatasetRows(formData(form).sampleId);
    if (form.id === 'bindPublishedForm') return bindPublishedForm(form);
    if (form.id === 'startPublishedFlow') return startPublishedFlow(form);
    if (form.id === 'publishOnsite') return publishOnsiteRelease(form);
    if (form.id === 'activateOnsite') return activateOnsiteRelease(form);
    if (form.id === 'sampleForm') await save();
    if (form.id === 'exportForm') await previewExport();
    if (form.id === 'phoneGrant') {
      const { phone, name, role } = formData(form);
      const entry = await api<WhitelistRow>('grantPhoneAccess', [phone.trim(), name.trim(), role]);
      form.reset();
      await people();
      notice(entry.role === role
        ? entry.maskedPhone + ' 已按' + roleName(role) + '准入'
        : entry.maskedPhone + ' 已按' + roleName(entry.role) + '准入。更改岗位前请先撤销准入。');
    }
    if (form.id === 'enroll') {
      const data = formData(form);
      if (!confirm('确认预录 ' + data.name + ' 为' + roleName(data.role) + '？')) return;
      await api('addUser', [data]);
      await people();
      notice('岗位已登记，请核对该成员的手机号准入');
    }
  });
});
document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('button');
  if (!b) return;
  if (b.id === 'closeForm' && !busy) {
    el<HTMLDialogElement>('editor').close();
    return;
  }
  if (!b.dataset.action && !b.dataset.tab && b.id !== 'logout') return;
  void task(async () => {
    if (b.id === 'logout') {
      await api('webLogout');
      clearDesk();
      return;
    }
    if (b.dataset.tab) {
      tab = b.dataset.tab;
      single = '';
          await refresh();
      return;
    }
    const a = b.dataset.action,
      id = b.dataset.id || '',
      role = b.closest('tr')?.querySelector('select')?.value || 'buyer';
    if (a === 'xlsx-open') {tab='excel';return render();}
    if (a==='xlsx-remove-column') {b?.closest('fieldset')?.remove();return;}
    if (a?.startsWith('xlsx-')) return window.excelView.click(a,id);
    if (a?.startsWith('flow3-')) return window.flowView.click(a, id);
    if (a === 'captcha') return window.sencheAccess.requestCaptcha();
    if (a?.startsWith('iam-')) return window.sencheAccess.accessAction(a, id);
    if (a?.startsWith('category-') || a?.startsWith('shelf-')) return changeStorage(a, id);
    if (a === 'publishWorkflow') return publishWorkflow();
    if (a === 'new' || a === 'edit') return openForm(id);
    if (a === 'refresh') return refresh();
    if (a === 'single') {
      single = id;
      tab = 'exports';
      return render();
    }
    if (a === 'download') return download();
    if (a === 'archive') {
      if (!confirm('确认归档这条样品？历史和库存记录将保留。')) return;
      await api('deleteSample', [id], state!.revision);
      return refresh();
    }
    if (a === 'revokePhone') {
      const masked = b.closest('tr')?.cells[0]?.textContent || '该号码';
      if (!confirm('撤销 ' + masked + ' 的准入？该成员的小程序访问及网页登录凭证将失效。')) return;
      await api('revokePhoneAccess', [id]);
    }
    if (a === 'revoke') {
      if (!confirm('撤销该邀请码？')) return;
      await api('revokeInvite', [id]);
        }
    if (a === 'approve') {
      if (!confirm('确认核准此申请为' + roleName(role) + '？')) return;
      await api('reviewMembership', [id, 'approve', role]);
    }
    if (a === 'reject') {
      const reason = prompt('请输入拒绝原因');
      if (!reason?.trim()) return;
      await api('reviewMembership', [id, 'reject', reason.trim()]);
    }
    if (a === 'enable' || a === 'disable') {
      if (!confirm((a === 'enable' ? '恢复为' + roleName(role) : '停用') + '此成员？')) return;
      await api('setMemberActive', [id, a === 'enable', role]);
    }
    await people();
  });
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) {
    clearDesk();
    void task(refresh);
  }
});
void task(async () => {
  try {
    await refresh();
  } catch (error) {
    if ((error as { status?: number }).status !== 401) throw error;
  }
});
