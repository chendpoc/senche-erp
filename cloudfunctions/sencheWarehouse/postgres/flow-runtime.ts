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
  if (action === 'workflow.previewFields') return previewFields(tx, actor, input);
  if (action === 'workflow.startInstance') return startFlowInstance(tx, actor, input);
  if (action === 'workflow.executeAction') return executeFlowAction(tx, actor, input);
  if (action === 'workflow.uploadAttachment') return attach(tx, actor, input, upload);
  if (action === 'workflow.listTasks') return listTasks(tx, actor, input);
  const p = parse(z.object({ sampleId: versionKey, nodeKey: versionKey.optional() }), input);
  await assertSampleAccess(tx, actor, 'sample:list:view', p.sampleId);
  const c = await context(tx, p.sampleId);
  if (!c) return action === 'workflow.history' ? [] : null;
  const result = await view(tx, c, actor, p.nodeKey);
  return action === 'workflow.history' ? result.history : result;
}
