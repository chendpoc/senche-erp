import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { permissionCode } from '@senche/constants';
import type { TransactionContext as Tx } from '../database.ts';
import { assertSampleAccess, conflict, denied, loadAccess, type Actor } from '../rbac-access.ts';
import {
  evaluateFieldPermissions,
  fail,
  type Values,
  projectFields,
  validateFlowReferences,
  type NodeConfig,
  type FormSchema,
} from '../flow-fields.ts';
import { isBlindReviewNode } from '../projection/blind-review.ts';
import { context, selectNode, type Context } from './context.ts';
import { operation, parse, permission } from './policy.ts';
import { selectionDefinitionId } from '../flow-preset.ts';

type Access = { permissions: string[]; roleIds: string[] };
export type BoundRow = {
  submission_id: string | null;
  task_id: string;
  node_id: string;
  form_id: string;
  snapshot: FormSchema;
  revision: number | null;
  action_type: string | null;
  actor_id: string;
  actor_name: string;
  created_at: string;
  values_json: Values;
  field_diffs: unknown[];
};

export async function boundRows(tx: Tx, c: Context): Promise<BoundRow[]> {
  if (!c.instance.graph.nodes.some((n) => n.form_bindings?.length)) return [];
  return (await tx.query('SELECT flow_bound_rows($1) AS rows', [c.instance.id])).rows[0].rows;
}

function bindings(c: Context, rows: BoundRow[]) {
  return c.instance.graph.nodes.flatMap((n) =>
    (n.form_bindings ?? []).flatMap((b) => {
      const history = rows.filter((r) => r.node_id === n.node_key && r.form_id === b.form_version_id);
      return history.length ? [{ n, b, history, latest: history[0] }] : [];
    }),
  );
}

export function checkRequiredForms(n: NodeConfig, rows: BoundRow[], roles: string[]) {
  const pending = n.form_bindings?.filter(
    (b) =>
      b.required &&
      !rows.some(
        (r) => r.node_id === n.node_key && r.form_id === b.form_version_id && r.action_type === 'submit',
      ),
  );
  if (!pending?.length) return;
  const titles = pending.filter((b) => roles.includes(b.role_id)).map((b) => b.title);
  fail('FIELD_REQUIRED', titles.length ? '请先提交' + titles.join('、') : '请等待其他负责人提交必填表单');
}

export function submittedFormIds(rows: BoundRow[]) {
  const ids = new Map<string, string>();
  for (const row of rows) {
    const key = JSON.stringify([row.task_id, row.form_id]);
    if (row.action_type === 'submit' && row.submission_id && !ids.has(key)) ids.set(key, row.submission_id);
  }
  return [...ids.values()];
}

export function boundPolicy(n: NodeConfig, form: FormSchema): NodeConfig {
  return {
    ...n,
    allowed_actions: ['submit', 'update'],
    role_permissions: {},
    field_permissions: Object.fromEntries(form.fields.map((f) => [f.field_key, 'editable' as const])),
  };
}

export async function boundViews(
  tx: Tx,
  c: Context,
  actor: Actor,
  access: Awaited<ReturnType<typeof loadAccess>>,
) {
  return projectBoundForms(c, actor, access, await boundRows(tx, c));
}

export function projectBoundForms(c: Context, actor: Actor, access: Access, rows: BoundRow[]) {
  if (
    isBlindReviewNode(selectNode(c, actor, access.roleIds).node_key) ||
    access.roleIds.some((id) => ['pricing_food', 'pricing_nonfood', 'quality_control'].includes(id))
  )
    return [];
  return bindings(c, rows)
    .filter(({ b }) => access.roleIds.includes(b.role_id))
    .map(({ n, b, history, latest }) => {
      const taskId = latest.task_id;
      const form = latest.snapshot as FormSchema;
      const started = latest.revision !== null;
      const final = latest.action_type === 'submit';
      const canEdit = access.permissions.includes(permission.update);
      const actions =
        c.instance.definition_id === selectionDefinitionId && c.instance.status !== 'active'
          ? []
          : boundPolicy(n, form).allowed_actions.filter(
              (a) =>
                access.permissions.includes(permission[a]) &&
                (!started || canEdit) &&
                (!final || a === 'submit'),
            );
      return {
        nodeKey: n.node_key,
        formVersionId: b.form_version_id,
        taskId,
        formRevision: latest.revision ?? 0,
        title: b.title,
        required: b.required,
        fields: projectFields(boundPolicy(n, form), form, latest.values_json ?? {}, access.roleIds),
        allowedActions: actions,
        history: history
          .filter((r) => r.action_type === 'submit')
          .map((r) => ({
            revision: r.revision,
            actorId: r.actor_id,
            actorName: r.actor_name,
            at: r.created_at,
            values: r.values_json,
            changes: r.field_diffs,
          })),
      };
    });
}

export function planBoundForm(c: Context, actor: Actor, access: Access, rows: BoundRow[], input: unknown) {
  const p = parse(
    operation.extend({
      taskId: z.string().min(1),
      formRevision: z.number().int().nonnegative(),
    }),
    input,
  );
  if (p.skip || p.returnNodeKeys || c.sample.id !== p.sampleId) denied();
  const visible = projectBoundForms(c, actor, access, rows).find(
    (f) => f.nodeKey === p.nodeKey && f.formVersionId === p.formVersionId,
  );
  if (!visible || !visible.allowedActions.includes(p.actionType)) denied();
  if (visible.taskId !== p.taskId || visible.formRevision !== p.formRevision) conflict();
  const { n, latest } = bindings(c, rows).find(
    ({ latest: r }) => r.task_id === p.taskId && r.form_id === p.formVersionId,
  )!;
  const form = latest.snapshot;
  const result = evaluateFieldPermissions(
    boundPolicy(n, form),
    form,
    latest.values_json ?? {},
    p.payload,
    p.actionType,
    access.roleIds,
  );
  return {
    p,
    form,
    change: {
      taskId: p.taskId,
      formId: visible.formVersionId,
      formRevision: p.formRevision,
      action: p.actionType,
      values: result.values,
      diffs: result.field_diffs,
    },
  };
}

export async function saveBoundForm(tx: Tx, actor: Actor, input: unknown) {
  const { sampleId } = parse(operation, input);
  await assertSampleAccess(tx, actor, permissionCode.sampleListView, sampleId, 'update');
  const c = await context(tx, sampleId);
  if (!c) denied();
  const access = await loadAccess(tx, actor.userId, actor.clientScope);
  const { p, form, change } = planBoundForm(c, actor, access, await boundRows(tx, c), input);
  await assertSampleAccess(tx, actor, permission[p.actionType], sampleId);
  if (p.formRevision) await assertSampleAccess(tx, actor, permission.update, sampleId);
  await validateFlowReferences(tx, form, p.payload);
  for (const field of form.fields.filter((f) => ['file', 'image'].includes(f.type))) {
    const value = p.payload[field.field_key];
    if (!value) continue;
    const ids = Array.isArray(value) ? value : [value];
    const found = await tx.query(
      `SELECT DISTINCT id FROM unnest($1::text[]) id
      WHERE flow_file_allowed($2,$3,$4,$5,$6,$7,$8,id,true)`,
      [ids, actor.userId, sampleId, p.taskId, p.nodeKey, p.formVersionId, field.field_key, field.type],
    );
    if (found.rowCount !== new Set(ids).size) denied();
  }
  await tx.query(
    `INSERT INTO wf_bound_submission
    (id,task_id,form_version_id,revision,action_type,actor_id,values_json,field_diffs)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      randomUUID(),
      p.taskId,
      p.formVersionId,
      p.formRevision + 1,
      p.actionType,
      actor.userId,
      JSON.stringify(change.values),
      JSON.stringify(change.diffs),
    ],
  );
  await tx.query('UPDATE biz_sample SET version=version+1,updated_at=now() WHERE id=$1', [p.sampleId]);
  return { sampleId: p.sampleId, expectedVersion: c.sample.version + 1 };
}
