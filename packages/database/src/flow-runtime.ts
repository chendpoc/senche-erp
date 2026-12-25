import { saveBoundForm } from './flow-runtime/bound-forms.ts';
import { warehouseAction, webAction } from '@senche/constants';
import { z } from 'zod';
import type { TransactionContext as Tx } from './database.ts';
import { assertSampleAccess, type Actor } from './rbac-access.ts';
import { versionKey } from './flow-fields.ts';
import { parse } from './flow-runtime/policy.ts';
import { context } from './flow-runtime/context.ts';
import { view, listTasks } from './flow-runtime/queries.ts';
import { startFlowInstance } from './flow-runtime/activation.ts';
import { executeFlowAction, previewFields } from './flow-runtime/commands.ts';
import { type Upload, attach } from './flow-runtime/attachments.ts';

export { decodeFlowContexts } from './flow-runtime/context.ts';
export { assignIntakeIdentifiers, planInitialFlow, startFlowInstance } from './flow-runtime/activation.ts';
export { previewFlowAction, executeFlowAction } from './flow-runtime/commands.ts';
export { legacyFlowProjection, projectLegacyContexts } from './flow-runtime/queries.ts';

export async function dispatchFlowRuntime(
  tx: Tx,
  actor: Actor,
  action: string,
  input: unknown,
  upload?: Upload,
) {
  if (action === warehouseAction.workflowPreviewFields) return previewFields(tx, actor, input);
  if (action === webAction.flow.workflowStartInstance) return startFlowInstance(tx, actor, input);
  if (action === warehouseAction.workflowExecuteAction) {
    if (input && typeof input === 'object' && 'formVersionId' in input)
      return saveBoundForm(tx, actor, input);
    return executeFlowAction(tx, actor, input);
  }
  if (action === warehouseAction.workflowUploadAttachment) return attach(tx, actor, input, upload);
  if (action === warehouseAction.workflowListTasks) return listTasks(tx, actor, input);
  const p = parse(z.object({ sampleId: versionKey, nodeKey: versionKey.optional(),
    overview: z.boolean().optional(), stageKey: versionKey.optional(), historyPage: z.number().int().min(1).max(100000).optional() }), input);
  await assertSampleAccess(tx, actor, 'sample:list:view', p.sampleId);
  const c = await context(tx, p.sampleId);
  if (!c) return action === webAction.flow.workflowHistory ? [] : null;
  const result = await view(tx, c, actor, p.nodeKey, p.overview && action === warehouseAction.workflowCurrentNode
    ? { stageKey: p.stageKey, historyPage: p.historyPage } : undefined);
  return action === webAction.flow.workflowHistory ? result.history : result;
}
