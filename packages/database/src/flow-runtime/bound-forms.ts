import { z } from 'zod';
import { randomUUID } from "node:crypto";
import { permissionCode } from "@senche/constants";
import type { TransactionContext as Tx } from "../database.ts";
import {
  assertSampleAccess,
  conflict,
  denied,
  loadAccess,
  type Actor,
} from "../rbac-access.ts";
import {
  evaluateFieldPermissions,
  fail,
  projectFields,
  validateFlowReferences,
  type NodeConfig,
  type FormSchema,
} from "../flow-fields.ts";
import { isBlindReviewNode } from "../projection/blind-review.ts";
import { context, selectNode, type Context } from "./context.ts";
import { operation, parse, permission } from "./policy.ts";

// A return creates a new task. Never count a prior task's submission for this round.
async function bindings(tx: Tx, c: Context) {
  const nodes = c.instance.graph.nodes.filter((n) => n.form_bindings?.length);
  if (!nodes.length) return [];
  const result = await tx.query<{ id: string; node_id: string }>(
    `SELECT DISTINCT ON (node_id) id,node_id FROM wf_task
      WHERE instance_id=$1 AND node_id=ANY($2::text[]) AND deleted_at IS NULL
      ORDER BY node_id,created_at DESC,id DESC`,
    [c.instance.id, nodes.map((n) => n.node_key)],
  );
  return result.rows.flatMap((task) => {
    const n = c.nodes.get(task.node_id)!;
    return n.form_bindings!.map((b) => ({ taskId: task.id, n, b }));
  });
}

export async function requireBoundForms(tx: Tx, c: Context) {
  const required = (await bindings(tx, c)).filter(({ b }) => b.required);
  if (!required.length) return;
  const missing = await tx.query(
    `SELECT FROM unnest($1::text[], $2::text[]) AS b(task_id,form_version_id)
      WHERE NOT EXISTS (SELECT FROM wf_bound_submission s WHERE s.task_id=b.task_id
        AND s.form_version_id=b.form_version_id AND action_type='submit') LIMIT 1`,
    [required.map((r) => r.taskId), required.map((r) => r.b.form_version_id)],
  );
  if (missing.rowCount) fail("FIELD_REQUIRED", "请先提交全部必填附表");
}

function policy(n: NodeConfig, form: FormSchema): NodeConfig {
  return {
    ...n,
    allowed_actions: ["submit", "update"],
    role_permissions: {},
    field_permissions: Object.fromEntries(
      form.fields.map((f) => [f.field_key, "editable" as const]),
    ),
  };
}

export async function boundViews(
  tx: Tx,
  c: Context,
  actor: Actor,
  access: Awaited<ReturnType<typeof loadAccess>>,
) {
  if (isBlindReviewNode(selectNode(c, actor, access.roleIds).node_key))
    return [];
  const visible = (await bindings(tx, c)).filter(({ b }) =>
    access.roleIds.includes(b.role_id),
  );
  if (!visible.length) return [];
  const rows = await tx.query(
    `SELECT t.id AS task_id,v.id AS form_id,v.snapshot,s.revision,s.action_type,s.values_json,s.field_diffs,
       s.actor_id,u.name AS actor_name,s.created_at FROM unnest($1::text[], $2::text[]) AS b(task_id,form_id)
       JOIN wf_task t ON t.id=b.task_id JOIN wf_form_version v ON v.id=b.form_id
       LEFT JOIN wf_bound_submission s ON s.task_id=t.id AND s.form_version_id=v.id LEFT JOIN sys_user u ON u.id=s.actor_id ORDER BY s.revision DESC`,
    [visible.map((r) => r.taskId), visible.map((r) => r.b.form_version_id)],
  );
  return visible.map(({ n, b, taskId }) => {
    const history = rows.rows.filter(
      (r) => r.task_id === taskId && r.form_id === b.form_version_id,
    );
    const latest = history[0];
    const form = latest.snapshot as FormSchema;
    const submitted = history.some((r) => r.action_type === "submit");
    const canEdit = access.permissions.includes(permission.update);
    const actions = policy(n, form).allowed_actions.filter(
      (a) =>
        access.permissions.includes(permission[a]) &&
        (!submitted || (a === "submit" && canEdit)),
    );
    return {
      nodeKey: n.node_key,
      formVersionId: b.form_version_id,
      taskId,
      formRevision: latest.revision ?? 0,
      title: b.title,
      required: b.required,
      fields: projectFields(
        policy(n, form),
        form,
        latest.values_json ?? {},
        access.roleIds,
      ),
      allowedActions: actions,
      history: history
        .filter((r) => r.action_type === "submit")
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

export async function saveBoundForm(tx: Tx, actor: Actor, input: unknown) {
  const p = parse(operation.extend({
    taskId:z.string().min(1),
    formRevision:z.number().int().nonnegative(),
  }), input);
  if (p.actionType !== "submit" && p.actionType !== "update") denied();
  await assertSampleAccess(
    tx,
    actor,
    permissionCode.sampleListView,
    p.sampleId,
    "update",
  );
  await assertSampleAccess(tx, actor, permission[p.actionType], p.sampleId);
  const c = await context(tx, p.sampleId);
  if (!c) denied();

  const access = await loadAccess(tx, actor.userId, actor.clientScope);
  if (isBlindReviewNode(selectNode(c, actor, access.roleIds).node_key))
    denied();
  const match = (await bindings(tx, c)).find(
    ({ n, b }) =>
      n.node_key === p.nodeKey &&
      b.form_version_id === p.formVersionId &&
      access.roleIds.includes(b.role_id),
  );
  if (!match) denied();
  const { taskId, n, b } = match;
  // The locked sample serializes writes, but only this task and form own the revision.
  if (taskId !== p.taskId) conflict();
  const row = (
    await tx.query(
      `SELECT v.snapshot,s.values_json,s.revision,s.action_type FROM wf_form_version v
      LEFT JOIN wf_bound_submission s ON s.form_version_id=v.id AND s.task_id=$1
      WHERE v.id=$2 ORDER BY s.revision DESC LIMIT 1`,
      [taskId, b.form_version_id],
    )
  ).rows[0];
  if ((row.revision ?? 0) !== p.formRevision) conflict();
  if (row.action_type === "submit") {
    if (p.actionType !== "submit") denied();
    await assertSampleAccess(tx, actor, permission.update, p.sampleId);
  }
  const form = row.snapshot as FormSchema;
  const result = evaluateFieldPermissions(
    policy(n, form),
    form,
    row.values_json ?? {},
    p.payload,
    p.actionType,
    access.roleIds,
  );
  await validateFlowReferences(tx, form, p.payload);
  await tx.query(
    `INSERT INTO wf_bound_submission
    (id,task_id,form_version_id,revision,action_type,actor_id,values_json,field_diffs)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      randomUUID(),
      taskId,
      b.form_version_id,
      (row.revision ?? 0) + 1,
      p.actionType,
      actor.userId,
      JSON.stringify(result.values),
      JSON.stringify(result.field_diffs),
    ],
  );
  await tx.query(
    "UPDATE biz_sample SET version=version+1,updated_at=now() WHERE id=$1",
    [p.sampleId],
  );
  return { sampleId: p.sampleId, expectedVersion: c.sample.version + 1 };
}
