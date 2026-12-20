import { planBoundForm, projectBoundForms, type BoundRow } from './flow-runtime/bound-forms.ts';
import { decodeFlowContexts, node } from './flow-runtime/context.ts';
import { operation, parse } from './flow-runtime/policy.ts';
import { projectFlow } from './flow-runtime/queries.ts';
import { advanceFlow, resolveAssignment } from './flow-runtime/activation.ts';
import { evaluateCommand, planAction, preparationStatus, transition } from './flow-runtime/commands.ts';
import { selectionDefinitionId } from './flow-preset.ts';
import { denied, type Actor } from './rbac-access.ts';

import { stageOverview } from './flow-runtime/stage-overview.ts';
import type { ReviewFacts } from './flow-runtime/review-fields.ts';

type Snapshot = {
  review?: ReviewFacts;
  boundRows?: BoundRow[];
  contexts: Parameters<typeof decodeFlowContexts>[0];
  actor: Actor;
  roleIds: string[];
  permissions: string[];
  history: Record<string, unknown>[];
};

function context(snapshot: Snapshot) {
  const [c] = decodeFlowContexts(snapshot.contexts);
  if (
    !c ||
    c.instance.definition_id !== selectionDefinitionId ||
    !snapshot.permissions.includes('sample:list:view')
  )
    denied();
  // A plan may be previewed repeatedly without modifying the database snapshot.
  c.instance.state = structuredClone(c.instance.state);
  return c;
}

export function selectionView(snapshot: Snapshot, key?: string, preview?: unknown) {
  const c = context(snapshot);
  let previewValues;
  if (preview !== undefined) {
    const p = parse(operation, preview);
    if (p.formVersionId || p.skip || p.nodeKey !== key) denied();
    const { evaluated } = evaluateCommand(c, snapshot.actor, snapshot, p, true);
    previewValues = evaluated.values;
  }
  return {
    ...projectFlow(c, snapshot.actor, snapshot, snapshot.history, key, previewValues),
    ...(snapshot.review && !preview ? { overview: stageOverview(c,snapshot.actor,snapshot,snapshot.review,snapshot.boundRows ?? []) } : {}),
    boundForms: projectBoundForms(c, snapshot.actor, snapshot, snapshot.boundRows ?? []),
  };
}

// RPC verifies current access, referenced records and attachment ownership again before CAS.
export function selectionPlan(snapshot: Snapshot, input: unknown) {
  const c = context(snapshot);
  const p = parse(operation, input);
  if (p.formVersionId)
    return planBoundForm(c, snapshot.actor, snapshot, snapshot.boundRows ?? [], input).change;
  const { n, task, evaluated } = evaluateCommand(c, snapshot.actor, snapshot, p);
  const plan = planAction(c, n, task, p, evaluated, false, snapshot.boundRows, snapshot.roleIds);
  const { returned, taskStatus, submission } = transition(plan);
  const tasks: { node: string; user: string | null; role: string | null }[] = [];
  const completed: string[] = [];
  for (const effect of advanceFlow(c, plan.next, plan.values)) {
    if (effect.kind === 'complete') completed.push(...effect.nodes);
    if (effect.kind === 'task') {
      for (const [user, role] of resolveAssignment(effect.node, plan.values, c.sample.owner_id, null))
        tasks.push({ node: effect.node.node_key, user, role });
    }
  }
  const currentNodeKey = c.instance.current_node_key;
  return {
    taskId: task.id,
    state: c.instance.state,
    currentNodeKey,
    status: c.instance.status,
    stage: node(c, currentNodeKey).stage_code,
    tasks,
    returned,
    completed,
    taskStatus,
    columns: plan.columns,
    extra: plan.extra,
    values: submission,
    diffs: plan.diffs,
    formId: n.form_version_id ?? null,
    action: p.skip ? 'skip' : p.actionType,
    comment: p.comment ?? null,
    preparation: preparationStatus(c, plan.next),
  };
}
