const assert = require('node:assert/strict');
const test = require('node:test');

const globals = globalThis as unknown as Record<string, unknown>;
const apiPath = require.resolve('../apps/miniprogram/services/warehouse-api');
const pagePath = require.resolve('../apps/miniprogram/pages/sample-detail/index');
const pending = { id: 'review', title: '质量审核', kind: 'approval', status: 'active' };
const active = { revision: 2, currentNodeId: 'review', nodes: [pending], tasks: [{ id: 'review', kind: 'approval' }] };
const resolved = { revision: 3, currentNodeId: 'end', nodes: [{ ...pending, status: 'done', approverName: '李四' }], tasks: [] };

type DetailPage = {
  data: {
    sample: Record<string, unknown>; user: { id: string; role: string }; flowRuntime?: typeof active;
    flowProgress?: { business: { detail: string }[]; availability: string }; flowBusy?: boolean; datasetRows?: { details: string }[];
  };
  assignReceiptShelf(event: { currentTarget: { dataset: { id: string } }; detail: { value: number } }): Promise<void>;
  edit(): void;
  receive(): void;
  verifySample(): Promise<void>;
  refresh(): Promise<void>;
  startPrimary(): void;
  changeTab(event: unknown): void;
  openInformationForm(event: unknown): void;
  loadFlowProgress(): Promise<void>;
  loadDatasetRows(): Promise<void>;
  clearDetail(): void;
  submitWorkflowTask(event: { detail: { expectedRevision: number; nodeId: string; values: Record<string, unknown> } }): Promise<void>;
};

function fixture(typeReadable: boolean, getWorkflowRuntime: (sampleId: string) => Promise<unknown>,
  completeWorkflow?: (input: Record<string, unknown>) => Promise<unknown>, getWorkflowDatasetRows?: (sampleId: string) => Promise<unknown>) {
  const toasts: string[] = [];
  globals.wx = { showToast: ({ title }: { title: string }) => toasts.push(title) };
  require.cache[apiPath] = { id: apiPath, filename: apiPath, loaded: true,
    exports: { getWorkflowRuntime, completeWorkflow, getWorkflowDatasetRows } } as unknown as NodeModule;
  let definition: DetailPage | undefined;
  globals.Page = (value: DetailPage) => { definition = value; };
  delete require.cache[pagePath];
  require(pagePath);
  if (!definition) throw new Error('page definition was not registered');
  const page = { ...definition, data: structuredClone(definition.data),
    setData(next: Record<string, unknown>) { Object.assign(this.data, next); } };
  page.data.sample = { id: 'sample-1', status: 'transit', submitterId: 'someone-else', typeReadable };
  page.data.user = { id: 'buyer-1', role: 'buyer' };
  return { page, toasts };
}

test('归档详情不再跳到空收样列表、编辑或发起核实，在用样品仍可进入', async () => {
  const {page}=fixture(false,async()=>assert.fail('unexpected workflow request'));
  const routes:string[]=[];
  globals.wx={navigateTo:({url}:{url:string})=>routes.push(url)};
  Object.assign(page,{id:'sample-1'});
  Object.assign(page.data.sample,{deleted:true,canEdit:true,canReceive:true,canVerify:true});
  page.receive();
  page.edit();
  await page.verifySample();
  assert.deepEqual(routes,[]);
  page.data.sample.deleted=false;
  page.receive();
  page.edit();
  assert.deepEqual(routes,['/pages/sample-receive/index?id=sample-1','/pages/sample-form/index?id=sample-1']);
});

test('row visibility lets a candidate request an approval without granting permissions locally', async () => {
  const { page } = fixture(true, async (sampleId) => {
    assert.equal(sampleId, 'sample-1');
    throw Object.assign(new Error('不可查看'), { code: 'WORKFLOW_ACCESS' });
  });
  await page.loadFlowProgress();
  assert.equal(page.data.flowRuntime, null);
  assert.equal(page.data.flowProgress?.availability, 'private');

  const privateBatch = fixture(false, async () => assert.fail('a private non-submitter batch must not request runtime'));
  await privateBatch.page.loadFlowProgress();
  assert.equal(privateBatch.page.data.flowProgress?.availability, 'private');
});

test('losing an approval race refreshes the timeline and invalidates the old approval command', async () => {
  let current = active;
  const submitted: Record<string, unknown>[] = [];
  const { page, toasts } = fixture(true, async () => current, async (input) => {
    submitted.push(input);
    current = resolved;
    throw Object.assign(new Error('流程已更新'), { code: 'WORKFLOW_CONFLICT' });
  });
  await page.loadFlowProgress();
  assert.deepEqual(page.data.flowRuntime?.tasks, active.tasks);
  const action = { detail: { expectedRevision: 2, nodeId: 'review', values: {} } };
  await page.submitWorkflowTask(action);
  assert.equal(page.data.flowRuntime?.revision, 3);
  assert.deepEqual(page.data.flowRuntime?.tasks, []);
  assert.equal(page.data.flowProgress?.business[0]?.detail, '审核通过 · 李四');
  assert.equal(page.data.flowBusy, false);
  assert.deepEqual(toasts, ['流程已更新，正在查看最新结果']);
  await page.submitWorkflowTask(action);
  const [{ requestId, ...command }] = submitted;
  assert.equal(submitted.length, 1);
  assert.match(String(requestId), /^flow-/);
  assert.deepEqual(command, { expectedRevision: 2, nodeId: 'review', sampleId: 'sample-1', values: {} });
});


test('sample detail displays dataset values and discards a response after access is cleared', async () => {
  let finish: (rows: unknown[]) => void;
  const { page } = fixture(true, async () => null, undefined, (sampleId) => {
    assert.equal(sampleId, 'sample-1');
    return new Promise(resolve => { finish = resolve; });
  });
  const rows = [{ datasetId: 'inspection', at: '2026-12-07', values: { quantity: 2 } }];
  const first = page.loadDatasetRows();
  finish!(rows);
  await first;
  assert.equal(page.data.datasetRows?.[0].details, 'quantity：2');
  const late = page.loadDatasetRows();
  page.clearDetail();
  finish!(rows);
  await late;
  assert.deepEqual(page.data.datasetRows, []);
});

test('详情默认展示档案首页及八类资料，样品建档后无需买手送审，收样与复检记录各自回读', async () => {
  const { page } = fixture(true, async () => null);
  require(apiPath).getSample = async () => ({
    sample: { id: 'sample-1', name: '样品', status: 'pending', reviewStatus: 'pending' },
    receipts: [{ id: 'receipt-a', quantity: 2, inspections: [
      { outcome: 'failed', reason: '破损', evidenceFiles: ['cloud://proof.jpg'] },
      { outcome: 'passed', evidenceFiles: ['cloud://report'], evidenceMime: { 'cloud://report': 'application/pdf' } },
    ] }],
  });
  await page.refresh();
  const { tab, receipts } = page.data as typeof page.data & {
    tab: string; infoGroups: { title: string }[]; receipts: { forms: { note: string; files: { fileId: string; name: string }[] }[] }[];
  };
  assert.equal(tab, 'home');
  assert.equal((page.data as typeof page.data & { infoGroups: unknown[] }).infoGroups.length, 8);
  assert.equal('submitReview' in page, false);
  assert.equal(receipts[0].forms[1].note, '破损');
  assert.deepEqual(receipts[0].forms[2].files[0], { fileId: 'cloud://report', name: '附件 1.pdf' });
});

test('详情补货位仅对已确认且无货位的寄样提交一次归属变更', async () => {
  const { page } = fixture(true, async () => null);
  const assignments: unknown[][] = [];
  require(apiPath).assignReceiptShelf = async (...args: unknown[]) => { assignments.push(args); };
  const receipt = {id: 'batch', version: 4, state: 'pending', shelfId: ''};
  page.setData({ receipts: [receipt], shelves: [{id: 'A'}] });
  const assign = () => page.assignReceiptShelf({currentTarget:{dataset:{id: 'batch'}},detail:{value:0}});
  page.refresh = async () => { receipt.shelfId = 'A'; };
  await assign();
  page.data.sample.canConfirm = true;
  await assign();
  assert.deepEqual(assignments, []);
  receipt.state = 'confirmed';
  await assign();
  assert.deepEqual(assignments, []);
  page.data.sample.canLocation = true;
  await assign();
  await assign();
  assert.deepEqual(assignments, [['batch',4,'A']]);
});

test('档案首页从服务端当前待办打开审核，分类跳转独立页面且无法打开未授权表单', async () => {
  const { page } = fixture(true, async () => null);
  const routes: string[] = [];
  globals.wx = { navigateTo: ({ url }: { url: string }) => routes.push(url) };
  const api = require(apiPath);
  api.workflowReady = () => true;
  api.draftOwner = () => 'scope/auditor';
  api.getSample = async () => ({
    sample:{ id:'sample-1', name:'样品', status:'stored', selectionStage:'N3_SAMPLE_AUDIT' },
    user:{id:'auditor',role:'admin'},
  });
  api.flowRequest = async () => ({
    sampleId:'sample-1', nodeKey:'N3_SAMPLE_AUDIT', title:'资质审核', allowedActions:['approve','reject','update'],
    fields:[],
    history:[
      {id:'record-1',nodeKey:'N3_SAMPLE_AUDIT',actionType:'approve',at:'2026-12-21T04:00:00Z',field_diffs:[]},
      {id:'record-hidden',nodeKey:'hidden',actionType:'submit',at:'2026-12-21T04:01:00Z',field_diffs:[]},
    ],
    overview:{ id:'sample-1', infos:[
      { id:'N3_SAMPLE_AUDIT', title:'资质审核', display:true, actionable:true, hasDetails:true, status:'active', missing:[] },
      { id:'N6D_DESIGN', title:'设计', display:true, actionable:false, hasDetails:false, status:'pending', missing:[] },
      { id:'hidden', title:'隐藏资料', display:false, actionable:false, hasDetails:true, status:'completed', missing:[] },
    ] },
  });
  Object.assign(page, { id:'sample-1' });
  await page.refresh();
  const data = page.data as typeof page.data & { primaryAction:{label:string}; infoGroups:{key:string;status:string}[]; workflowRecords:{id:string;title:string;description:string}[] };
  assert.equal(data.primaryAction.label, '查看并审核');
  assert.equal(data.infoGroups.find(g=>g.key==='qualification')?.status, '待审核');
  assert.deepEqual(data.workflowRecords.map(row=>row.id), ['record-1']);
  assert.match(data.workflowRecords[0].title, /供应商资质审核/);
  page.startPrimary();
  page.openInformationForm({currentTarget:{dataset:{nodeKey:'N6D_DESIGN'}}});
  page.changeTab({currentTarget:{dataset:{tab:'pricing'}}});
  page.changeTab({currentTarget:{dataset:{tab:'logistics'}}});
  page.changeTab({currentTarget:{dataset:{tab:'shipping'}}});
  assert.deepEqual(routes, [
    '/pages/sample-form/index?id=sample-1&nodeKey=N3_SAMPLE_AUDIT',
    '/pages/sample-detail/index?id=sample-1&group=pricing&sub=1',
    '/pages/sample-detail/index?id=sample-1&group=logistics&sub=1',
  ]);
});

test('自建审核在指定资料分类显示待办，打开对应节点', async () => {
  const { page } = fixture(true, async () => null);
  const routes: string[] = [];
  globals.wx = { navigateTo: ({ url }: { url: string }) => routes.push(url) };
  const api = require(apiPath);
  api.workflowReady = () => true;
  api.draftOwner = () => 'scope/auditor';
  api.getSample = async () => ({
    sample: { id: 'sample-1', name: '样品', status: 'stored', selectionStage: 'node_legal' },
    user: { id: 'auditor', role: 'admin' },
  });
  api.flowRequest = async () => ({
    sampleId: 'sample-1', nodeKey: 'node_legal', title: '法务审核', allowedActions: ['approve', 'reject'],
    fields: [], history: [],
    overview: { id: 'sample-1', infos: [{
      id: 'node_legal', title: '法务审核', display: true, actionable: true, hasDetails: true,
      status: 'active', missing: [], informationTab: 'qualification',
    }] },
  });
  Object.assign(page, { id: 'sample-1' });
  await page.refresh();
  const data = page.data as typeof page.data & {
    primaryAction: { label: string; group: string; title: string };
    infoGroups: { key: string; status: string }[];
  };
  assert.equal(data.primaryAction.title, '法务审核');
  assert.equal(data.primaryAction.group, 'qualification');
  assert.equal(data.primaryAction.label, '查看并审核');
  assert.equal(data.infoGroups.find(g => g.key === 'qualification')?.status, '待审核');
  page.startPrimary();
  assert.deepEqual(routes, ['/pages/sample-form/index?id=sample-1&nodeKey=node_legal']);
});
