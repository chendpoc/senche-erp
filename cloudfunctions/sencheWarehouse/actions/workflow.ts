import { batchTypeReadable } from '@senche/database/warehouse';
import { phoneAdmission } from '../membership.js';
import type { Context } from '../workflow/service.ts';
import { sampleOpen, type Member, type WarehouseAccess } from './sample-access.ts';
import { SCOPE_ERROR } from './warehouse-target.ts';

type Input = { scope?: unknown; sampleId?: unknown };
type WorkflowRequest = {
  action: string; args: Input[]; web: unknown; workspaceId: string; userId: string; member: Member;
  data: WarehouseAccess; revision: number; writeScope: () => string;
  workflow?: (action: string, input: Input, context: Context) => Promise<{ ok: boolean; data?: object }>;
};
export async function runWorkflow({ action, args, web, workflow, workspaceId, userId, member, data, revision, writeScope }: WorkflowRequest) {
  const isAdmin = member?.role === 'admin';
  const isProgress = action === 'workflow.getProgress' || action === 'workflow.getRuntime';
  const design = action === 'workflow.getDraft' || action === 'workflow.saveDraft' || action === 'workflow.publish';
  if (design && !web) return { ok: false, code: 'WORKFLOW_ACCESS', message: '请在 Web 工作台设计和发布流程。' };
  if (!isAdmin && !isProgress && action !== 'workflow.getDatasetRows' && action !== 'workflow.complete') {
    return { ok: false, code: 'WORKFLOW_ACCESS', message: '当前成员没有流程办理权限。' };
  }
  if (design && action !== 'workflow.getDraft' && args[0]?.scope !== writeScope()) return SCOPE_ERROR;
  if (!design && sampleOpen(data, args[0]?.sampleId, member)?.onsiteWorkflow) {
    if (action === 'workflow.getDatasetRows') return { ok: true, data: [] };
    return isProgress ? { ok: true, data: null } : { ok: false, code: 'WORKFLOW_ACCESS', message: '该批次使用已绑定的现场流程。' };
  }
  if (!workflow) return { ok: false, code: 'WORKFLOW_SETUP', message: '流程服务尚未开通。' };
  if (args.length > 1) return { ok: false, code: 'ACTION', message: '流程参数无效。' };
  const readRows = action === 'workflow.getDatasetRows';
  const sample = readRows ? sampleOpen(data, args[0]?.sampleId, member)
    : data.state.samples.find(row => !row.deleted && row.id === args[0]?.sampleId);
  const approvalSampleIds = new Set(sample && batchTypeReadable(data.state, sample, member) ? [sample.id] : []);
  const approvalCandidates = action === 'workflow.publish' ? new Set(data.state.users.filter(candidate =>
    Object.entries(data.members).some(([account, memberId]) => memberId === candidate.id &&
      !phoneAdmission(data, account, candidate))).map(candidate => candidate.id)) : undefined;
  const result = await workflow(action, args[0], {
    workspaceId, actorId: userId, actorName: member.name, isAdmin, approvalSampleIds, approvalCandidates, warehouseRevision: revision,
    sampleIds: new Set(sample && (readRows || isAdmin || sample.submitterId === userId || (member.role === 'internalBuyer' && batchTypeReadable(data.state, sample, member))) ? [sample.id] : []),
  });
  return action === 'workflow.getDraft' && result.ok
    ? { ...result, data: { ...result.data, scope: writeScope() } } : result;
}
