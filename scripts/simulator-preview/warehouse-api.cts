// Copied as services/warehouse-api.js into the local WeChat DevTools preview only.
type NamedRow = { id: string; name: string };
type Sample = NamedRow & { typeId?: string; deleted?: boolean };
type ApprovalReceipt = { requestId: string; at: string };
type ApprovalInput = {
  sampleId?: string; nodeId?: string; expectedRevision?: number; requestId?: string; formId?: string; values?: unknown;
};
declare const wx: {
  getStorageSync(key: string): ApprovalReceipt | '' | undefined;
  setStorageSync(key: string, value: ApprovalReceipt): void;
  removeStorageSync(key: string): void;
};
const mock = require('./mock-api') as {
  getSample(id: string): Promise<{ sample: Sample; user: { id: string } } | null>;
  getSnapshot(): Promise<{ samples: Sample[]; types: NamedRow[] }>;
  reset(): Promise<unknown>;
};

const sampleId = 'sample-1';
const approvalId = 'preview-approval';
const endId = 'preview-complete';
const storageKey = 'senche.simulator-approval.v1';
const actorId = 'buyer-lin';
const approverName = '张三';

function demoLabel<Row extends NamedRow>(row: Row) {
  return { ...row, name: `${row.name} · 审核演示` };
}

function demoSample(sample: Sample) {
  return sample.id === sampleId ? demoLabel(sample) : sample;
}

function workflowError(code: 'WORKFLOW_ACCESS' | 'WORKFLOW_CONFLICT', message: string) {
  return Object.assign(new Error(message), { code });
}

async function getWorkflowRuntime(id: string) {
  if (id !== sampleId) return null;
  const detail = await mock.getSample(id);
  if (!detail?.sample || detail.sample.deleted) return null;
  const receipt = wx.getStorageSync(storageKey) || null;
  const approval = { id: approvalId, title: '任一人审核', kind: 'approval' };
  return {
    templateVersion: 1,
    revision: receipt ? 2 : 1,
    status: receipt ? 'finished' : 'active',
    currentNodeId: receipt ? endId : approvalId,
    nodes: [
      { ...approval, status: receipt ? 'done' : 'active', at: receipt?.at || '', ...(receipt ? { approverName } : {}) },
      { id: endId, title: '审核演示完成', kind: 'end', status: receipt ? 'done' : 'waiting', at: receipt?.at || '' },
    ],
    transitions: [{ id: 'preview-pass', title: '审核通过', from: approvalId, to: endId, taken: Boolean(receipt) }],
    tasks: !receipt && detail.user.id === actorId ? [{ ...approval, title: '任一人审核 · 模拟张三', form: null, actions: [] }] : [],
  };
}

async function completeWorkflow(input: ApprovalInput) {
  const detail = input?.sampleId === sampleId ? await mock.getSample(sampleId) : null;
  if (!input || !detail?.sample || detail.sample.deleted || detail.user.id !== actorId) {
    throw workflowError('WORKFLOW_ACCESS', '当前身份不能办理这条模拟审核');
  }
  if (input.nodeId !== approvalId || input.expectedRevision !== 1 || typeof input.requestId !== 'string' ||
      !/^flow-[a-z0-9-]{12,96}$/i.test(input.requestId) || input.formId !== '' ||
      !input.values || typeof input.values !== 'object' || Array.isArray(input.values) || Object.keys(input.values).length) {
    throw workflowError('WORKFLOW_CONFLICT', '模拟审核进度已变化，请刷新后重试');
  }
  const receipt = wx.getStorageSync(storageKey) || null;
  if (receipt?.requestId === input.requestId) return { revision: 2, replayed: true };
  if (receipt) throw workflowError('WORKFLOW_CONFLICT', '该模拟审核已通过');
  wx.setStorageSync(storageKey, { requestId: input.requestId, at: new Date().toISOString() });
  return { revision: 2, replayed: false };
}

module.exports = {
  ...mock,
  getSnapshot: async () => {
    const snapshot = await mock.getSnapshot();
    const demoTypeId = snapshot.samples.find((sample) => sample.id === sampleId)?.typeId;
    return { ...snapshot, samples: snapshot.samples.map(demoSample),
      types: snapshot.types.map((type) => type.id === demoTypeId ? demoLabel(type) : type) };
  },
  getSample: async (id: string) => {
    const detail = await mock.getSample(id);
    return detail ? { ...detail, sample: demoSample(detail.sample) } : null;
  },
  async getWorkflowDatasetRows(id: string) {
    if (!(await mock.getSample(id))) throw workflowError('WORKFLOW_ACCESS', '无权查看该样品填报记录');
    // The simulator approval has no bound datasets.
    return [];
  },
  getWorkflowProgress: getWorkflowRuntime,
  getWorkflowRuntime,
  completeWorkflow,
  async reset() {
    const result = await mock.reset();
    wx.removeStorageSync(storageKey);
    return result;
  },
};
