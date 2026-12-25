const api = require('./warehouse-api');
const { warehouseAction } = require('../miniprogram_npm/@senche/constants/actions');
const { sampleReceiptCandidate } = require('../miniprogram_npm/@senche/constants/sample-status');
const { emptyRows } = require('./ui-request') as typeof import('./ui-request');

export type Availability = 'ready' | 'unsupported';
export type TodoKind = 'receive' | 'inbound' | 'workflow';
export type WorkflowBucket = 'supplement' | 'submit' | 'approve' | 'rework';

export interface TodoItem {
  id: string;
  kind: TodoKind;
  sampleId: string;
  sampleName: string;
  sampleCode: string;
  title: string;
  quantity: number | null;
  expectedQuantity: number | null;
  receiptBatchId: string | null;
  nodeKey: string;
  taskId: string;
  formVersionId: string;
  expectedVersion: number | null;
  bucket: WorkflowBucket | '';
}

export interface TodoSection {
  rows: TodoItem[];
  total: number | null;
  availability: Availability;
}

export interface TodoOverview {
  receive: TodoSection;
  inbound: TodoSection;
  workflow: TodoSection;
  badgeTotal: number | null;
}

export interface TodoPage {
  rows: TodoItem[];
  page: number;
  pageSize: number;
  total: number | null;
  hasMore: boolean;
  availability: Availability;
}

type WorkflowQuery = {
  bucket?: WorkflowBucket;
  page: number;
  pageSize: number;
};

type SampleRecord = {
  id: string;
  name?: string;
  code?: string;
  status?: string;
  quantity?: number;
  remainingQuantity?: number;
  pendingInboundQuantity?: number;
  canReceive?: boolean;
  canConfirm?: boolean;
  receipts?: ReceiptRecord[];
};

type ReceiptRecord = {
  id?: string;
  state?: string;
  quantity?: number;
};

const workflowBuckets = new Set(['supplement', 'submit', 'approve', 'rework']);

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function workflowItem(row: Record<string, unknown>): TodoItem {
  const bucket = typeof row.bucket === 'string' && workflowBuckets.has(row.bucket) ? row.bucket as WorkflowBucket : '';
  return {
    id: 'workflow:' + String(row.id || ''),
    kind: 'workflow',
    sampleId: String(row.sampleId || ''),
    sampleName: String(row.sampleName || ''),
    sampleCode: String(row.sampleCode || ''),
    title: String(row.title || '流程办理'),
    quantity: null,
    expectedQuantity: null,
    receiptBatchId: null,
    nodeKey: String(row.nodeKey || ''),
    taskId: String(row.id || ''),
    formVersionId: String(row.formVersionId || ''),
    expectedVersion: numberOrNull(row.expectedVersion),
    bucket,
  };
}

function readySection(rows: TodoItem[]): TodoSection {
  return { rows, total: rows.length, availability: 'ready' };
}

async function allWorkflowTodos(): Promise<TodoItem[]> {
  const rows: TodoItem[] = [];
  const seen = new Set<string>();
  for (let page = 1; ; page++) {
    const result = await api.flowRequest(warehouseAction.workflowListTasks, { page, pageSize: 100 });
    const current = Array.isArray(result.rows) ? result.rows.map(workflowItem) : [];
    if (!current.length && result.hasMore) throw new Error('流程任务分页异常，请重试');
    for (const row of current) {
      if (!row.taskId || seen.has(row.taskId)) throw new Error('流程任务已变化，请刷新');
      seen.add(row.taskId);
      rows.push(row);
    }
    if (!result.hasMore) return rows;
  }
}

type TaskRow = Pick<TodoItem, 'sampleId' | 'sampleName' | 'sampleCode' | 'quantity' | 'receiptBatchId'>;
type ReadBatches = (action: string, args: object[]) => Promise<{ receive: TaskRow[]; inbound: TaskRow[] }>;

async function getTodoOverview(readBatches?: ReadBatches): Promise<TodoOverview> {
  if (readBatches) {
    const [batches, workflow] = await Promise.all([readBatches('workbench.todo.list', [{}]), allWorkflowTodos()]);
    const tasks = (kind: 'receive' | 'inbound'): TodoItem[] => batches[kind].map(row => ({
      ...row, id: kind + ':' + (row.receiptBatchId || row.sampleId), kind,
      title: kind === 'receive' ? '登记收样' : '确认入库', expectedQuantity: kind === 'receive' ? row.quantity : null,
      receiptBatchId: row.receiptBatchId || null, nodeKey: '', taskId: '', formVersionId: '', expectedVersion: null, bucket: '',
    }));
    const receive = tasks('receive');
    const inbound = tasks('inbound');
    return { receive: readySection(receive), inbound: readySection(inbound), workflow: readySection(workflow),
      badgeTotal: receive.length + inbound.length + workflow.length };
  }
  const [snapshot, workflow] = await Promise.all([
    api.getSnapshot({ thumbnails: false }),
    allWorkflowTodos(),
  ]);
  const samples = Array.isArray(snapshot.samples) ? snapshot.samples as SampleRecord[] : [];
  const receiveCandidates = snapshot.user?.canReceive
    ? samples.filter(sample => sampleReceiptCandidate(sample))
    : [];
  const inboundCandidates = snapshot.user?.canConfirm || snapshot.user?.canReceive
    ? samples.filter(sample => Number(sample.pendingInboundQuantity) > 0)
    : [];
  const detailIds = new Set(inboundCandidates.map(sample => sample.id));
  if (!snapshot.receiptTotalsReady) {
    for (const sample of receiveCandidates) detailIds.add(sample.id);
  }
  const details = new Map<string, { sample: SampleRecord; receipts: ReceiptRecord[] }>();
  await Promise.all([...detailIds].map(async id => {
    const result = await api.getSample(id);
    if (result.sample?.id !== id) throw new Error('样品任务详情已变化，请刷新');
    const receipts = Array.isArray(result.receipts) ? result.receipts : result.sample.receipts;
    details.set(id, { sample: result.sample, receipts: Array.isArray(receipts) ? receipts : [] });
  }));
  const receive = receiveCandidates.flatMap(sample => {
    const current = details.get(sample.id)?.sample || sample;
    const remaining = Number(current.remainingQuantity);
    if (!(remaining > 0)) return [];
    return [{
      id: 'receive:' + current.id,
      kind: 'receive' as const,
      sampleId: current.id,
      sampleName: current.name || '',
      sampleCode: current.code || '',
      title: '登记收样',
      quantity: numberOrNull(current.quantity),
      expectedQuantity: numberOrNull(current.quantity),
      receiptBatchId: null,
      nodeKey: '',
      taskId: '',
      formVersionId: '',
      expectedVersion: null,
      bucket: '' as const,
    }];
  });
  const inbound = inboundCandidates.flatMap(sample => {
    const detail = details.get(sample.id);
    if (!detail) return [];
    const current = detail.sample;
    return detail.receipts.filter(receipt => receipt.id && ['pending', 'late'].includes(String(receipt.state))).map(receipt => ({
      id: 'inbound:' + String(receipt.id),
      kind: 'inbound' as const,
      sampleId: current.id,
      sampleName: current.name || '',
      sampleCode: current.code || '',
      title: '确认入库',
      quantity: numberOrNull(receipt.quantity),
      expectedQuantity: numberOrNull(current.quantity),
      receiptBatchId: String(receipt.id),
      nodeKey: '',
      taskId: '',
      formVersionId: '',
      expectedVersion: null,
      bucket: '' as const,
    }));
  });
  return {
    receive: readySection(receive),
    inbound: readySection(inbound),
    workflow: readySection(workflow),
    badgeTotal: receive.length + inbound.length + workflow.length,
  };
}

async function listWorkflowTodos(query: WorkflowQuery): Promise<TodoPage> {
  const result = await api.flowRequest(warehouseAction.workflowListTasks, {
    page: query.page,
    pageSize: query.pageSize,
    ...(query.bucket ? { bucket: query.bucket } : {}),
  });
  return {
    rows: Array.isArray(result.rows) ? result.rows.map(workflowItem) : [],
    page: query.page,
    pageSize: query.pageSize,
    total: numberOrNull(result.total),
    hasMore: result.hasMore === true,
    availability: 'ready',
  };
}

async function listDoneTodos(query: { page: number; pageSize: number }): Promise<TodoPage> {
  return {
    ...emptyRows<TodoItem>(),
    ...query,
    total: 0,
    availability: 'unsupported',
  };
}

async function listGeneralTodos(query: { page: number; pageSize: number }): Promise<TodoPage> {
  return {
    ...emptyRows<TodoItem>(),
    ...query,
    total: 0,
    availability: 'unsupported',
  };
}

module.exports = { getTodoOverview, listWorkflowTodos, listDoneTodos, listGeneralTodos };
