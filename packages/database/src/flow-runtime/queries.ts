import type { StageQuery } from '@senche/utils/workflow-stage';
import { stageOverview } from './stage-overview.ts';
import { reviewFields, type ReviewFacts } from './review-fields.ts';
import { canSkip, nodeActions, pricingWaitsForBuyer } from './selection.ts';
import { selectionDefinitionId, specialistKeys } from '../flow-preset.ts';
import { boundRows, projectBoundForms, type BoundRow } from './bound-forms.ts';
import { permissionCode } from '@senche/constants';
import { hasBlindReviewRole, isBlindReviewNode } from '../projection/blind-review.ts';
import { pageWindow } from '../db/query.ts';
import { projectSampleForActor } from '../projection/index.ts';
import { z } from 'zod';
import type { TransactionContext as Tx } from '../database.ts';
import { accessibleSampleIds, denied, invalid, loadAccess, type Actor } from '../rbac-access.ts';
import { computeFieldPatches, fail, type NodeConfig, type Values, type FieldDiff } from '../flow-fields.ts';
import { live, permission, parse } from './policy.ts';
import { recordFields,correctionTask, nodeValues, ownerTask, contexts, type Context, form, node, selectNode } from './context.ts';

export async function view(tx: Tx, c: Context, actor: Actor, key?: string, review?: StageQuery) {
  const access = await loadAccess(tx, actor.userId, actor.clientScope);
  const history = review?.stageKey ? { rows: [] } : await tx.query(
    'SELECT s.id,s.action_type,s.source_client,s.created_at,s.field_diffs,s.comment,t.node_id FROM wf_form_submission s JOIN wf_task t ON s.task_id=t.id WHERE t.instance_id=$1 AND t.deleted_at IS NULL AND s.deleted_at IS NULL ORDER BY s.sample_version,s.id',
    [c.instance.id],
  );
  const rows = await boundRows(tx, c);
  let facts: ReviewFacts | null = null;
  if (review) {
    await tx.query("SELECT set_config('senche.client_scope',$1,true)", [actor.clientScope]);
    try {
      const result = await tx.query<{facts: ReviewFacts | null}>('SELECT stage_review_facts($1,$2,$3,$4) AS facts',
        [actor.userId, c.instance.id, review.stageKey ?? null, review.historyPage ?? 1]);
      facts = result.rows[0].facts;
    } catch (error) {
      if (error instanceof Error && error.message === 'FORBIDDEN') denied();
      if (error instanceof Error && error.message === 'INVALID_ARGUMENT') invalid();
      throw error;
    }
  }
  return projectFlow(c, actor, access, history.rows, rows, key, undefined, facts);
}

// Authorised specialist tasks need their business inputs even during blind review.
// A reviewer without such a task can only see the same restricted data as the overview.
export function taskFields(
  c: Context,
  n: NodeConfig,
  values: Values,
  actor: Actor,
  roles: string[],
  masked = false,
) {
  const specialist = c.tasks.some(
    (t) => isBlindReviewNode(t.node_id) && ownerTask(t, actor, roles),
  );
  const personal = c.tasks.some((t) => t.node_id === n.node_key && ownerTask(t, actor, roles));
  const blind = masked || specialist || hasBlindReviewRole(roles);
  return reviewFields(n, form(c, n), values, roles, blind, personal && specialist);
}

export function projectFlow(
  c: Context,
  actor: Actor,
  access: { roleIds: string[]; permissions: string[] },
  history: Record<string, unknown>[],
  rows: BoundRow[],
  key?: string,
  previewValues?: Values,
  review?: ReviewFacts | null,
) {
  const n = selectNode(c, actor, access.roleIds, key);
  if (key?.startsWith('info_') && (!access.permissions.includes(permission.update) || review?.blind)) denied();
  const detailOnly = !!review?.selected;
  const fields = detailOnly ? [] : taskFields(c, n,
    previewValues ?? computeFieldPatches([...c.forms.values()], nodeValues(c, n)).values,
    actor, access.roleIds, review?.blind);
  const visible = new Set(fields.map((f) => f.field_key));
  const assigned = c.tasks.find((t) => t.node_id === n.node_key && ownerTask(t, actor, access.roleIds));
  const v21 = c.instance.definition_id === selectionDefinitionId;
  const hasTask = c.tasks.some(t => ownerTask(t, actor, access.roleIds));
  const blind = review?.blind || hasBlindReviewRole(access.roleIds) || isBlindReviewNode(n.node_key) || (v21 && (access.roleIds.includes('external_buyer') ||
    c.tasks.some(t => isBlindReviewNode(t.node_id) && ownerTask(t, actor, access.roleIds))));
  const skippedNodes = c.instance.state.skippedNodes ?? [];
  return {
    ...(!blind && access.permissions.includes(permission.update) && correctionTask(c,'info_basic',actor,access.roleIds)
      ? { manageRecords:true, records:Object.fromEntries(Object.keys(recordFields).map(key=>{
          const record=selectNode(c,actor,access.roleIds,key);
          return [key,taskFields(c,record,nodeValues(c,record),actor,access.roleIds)];
        })), highlights:{
          risk:c.values.supplier_risk_free,credentials:c.values.credentials_complete,
          quote:c.values.buyer_quoted_price, bom:!!c.values.buyer_bom_file
        }} : {}),
    sampleId: c.sample.id,
    definitionId: c.instance.definition_id,
    ...(review ? { overview: stageOverview(c,actor,access,review,rows) } : {}),
    boundForms: detailOnly || review?.blind ? [] : projectBoundForms(c, actor, access, rows),
    ...(v21
      ? {
          v21,
          skippedNodes,
          canSkip:
            !detailOnly && !!assigned &&
            access.permissions.includes(permission.submit) &&
            canSkip(c, n.node_key, access.roleIds),
          returnOptions:
            !detailOnly && assigned && n.node_key === 'N7_EXEC_OFFICE'
              ? specialistKeys.map((value) => ({ value, label: node(c, value).title }))
              : [],
        }
      : {}),
    instanceId: c.instance.id,
    ...(!detailOnly && assigned ? { activeTaskId: assigned.id } : {}),
    expectedVersion: c.sample.version,
    currentNodeKey: c.instance.current_node_key,
    nodeKey: n.node_key,
    title: n.title,
    status: c.instance.status,
    activeNodes: [...new Set(c.tasks.map(t => t.node_id))].map(nodeKey => {
      const tasks = c.tasks.filter(t => t.node_id === nodeKey);
      const mine = tasks.find(t => ownerTask(t,actor,access.roleIds));
      return {
        nodeKey,
        title: node(c,nodeKey).title,
        status: (mine ?? tasks[0]).status,
        selectable: hasTask ? !!mine : nodeKey === c.instance.current_node_key,
      };
    }),
    fields: v21 && !assigned && access.roleIds.includes('external_buyer') ? [] : fields,
    allowedActions: detailOnly ? [] : nodeActions(c, n, actor, access),
    ...(assigned && pricingWaitsForBuyer(c,n.node_key) ? { submitBlocked: '请先完成买手 BOM 报价' } : {}),
    history: detailOnly ? [] : history.map((r) => ({
      id: r.id,
      nodeKey: r.node_id,
      actionType: r.action_type,
      sourceClient: r.source_client,
      at: r.created_at,
      comment: blind ? null : r.comment,
      field_diffs:
        v21 && (r.node_id !== n.node_key || (!assigned && access.roleIds.includes('external_buyer')))
          ? []
          : (r.field_diffs as FieldDiff[]).filter((d) => visible.has(d.field_key)),
    })),
  };
}

export async function listTasks(tx: Tx, actor: Actor, input: unknown) {
  const p = parse(
    z.object({
      bucket: z.enum(['supplement', 'submit', 'approve', 'rework']).optional(),
      page: z.number().int().positive().max(1000000).default(1),
      pageSize: z.number().int().min(1).max(100).default(30),
    }),
    input,
  );
  const { permissions, roleIds } = await loadAccess(tx, actor.userId, actor.clientScope);
  const ids = await accessibleSampleIds(tx, actor, permissionCode.sampleListView);
  const actionIds = async (code: string) =>
    permissions.includes(code) ? await accessibleSampleIds(tx, actor, code) : [];
  const q = await tx.query(
    `WITH actionable AS (
    SELECT t.id,i.sample_id,t.node_id,n->>'title' AS title,t.status,s.version,s.name AS sample_name,s.code AS sample_code,t.created_at,
      n->'allowed_actions' ? 'approve' AND s.id=ANY($4::text[]) AS approve,
      n->'allowed_actions' ? 'submit' AND s.id=ANY($5::text[]) AS submit,
      n->'allowed_actions' ? 'supplement' AND s.id=ANY($6::text[]) AS supplement,
      n->'allowed_actions' ? 'update' AND s.id=ANY($7::text[]) AS can_update
    FROM wf_task t JOIN wf_instance i ON i.id=t.instance_id JOIN wf_definition_version v ON v.id=i.definition_version_id JOIN biz_sample s ON s.id=i.sample_id
    CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') AS n
    WHERE i.configured_flow AND i.status='active' AND i.deleted_at IS NULL AND t.deleted_at IS NULL AND t.status IN ` +
      live +
      `
    AND i.sample_id=ANY($1::text[]) AND (t.assignee_user_id=$2 OR t.assignee_role_id=ANY($3::text[])) AND n->>'node_key'=t.node_id
  ), filtered AS (
    SELECT *,CASE WHEN status='needs_rework' THEN 'rework'
      WHEN $8='supplement' AND supplement THEN 'supplement' WHEN approve THEN 'approve'
      WHEN submit THEN 'submit' WHEN supplement OR can_update THEN 'supplement' END AS bucket
    FROM actionable WHERE approve OR submit OR supplement OR can_update
  ) SELECT * FROM filtered WHERE $8::text IS NULL OR bucket=$8 ORDER BY created_at,id LIMIT $9 OFFSET $10`,
    [
      ids,
      actor.userId,
      roleIds,
      await actionIds(permission.approve),
      await actionIds(permission.submit),
      await actionIds(permission.supplement),
      await actionIds(permission.update),
      p.bucket ?? null,
      ...pageWindow(p.page, p.pageSize),
    ],
  );
  return {
    ...p,
    hasMore: q.rows.length > p.pageSize,
    rows: q.rows.slice(0, p.pageSize).map((r) => ({
      id: r.id,
      sampleId: r.sample_id,
      sampleName: r.sample_name,
      sampleCode: r.sample_code,
      nodeKey: r.node_id,
      title: r.title,
      status: r.status,
      bucket: r.bucket,
      expectedVersion: r.version,
    })),
  };
}

// Legacy warehouse readers and export jobs must see the same form projection as the workflow page.
export async function legacyFlowProjection(tx: Tx, actor: Actor, roles: string[], sampleIds: string[]) {
  return projectLegacyContexts(await contexts(tx, sampleIds), actor, roles, sampleIds);
}

export function projectLegacyContexts(
  managed: Context[],
  actor: Actor,
  roles: string[],
  sampleIds: string[],
) {
  const projections = new Map<string, Values>();
  const privateTypes = new Set<string>(),
    privateParcels = new Set<string>();
  for (const c of managed) {
    const n = selectNode(c, actor, roles),
      f = form(c, n);
    if (c.sample.extra_data.typeId) privateTypes.add(c.sample.extra_data.typeId);
    if (c.sample.extra_data.parcelId) privateParcels.add(c.sample.extra_data.parcelId);
    projections.set(
      c.sample.id,
      projectSampleForActor(c.sample, {
        node: n,
        form: f,
        roleIds: roles,
        values: computeFieldPatches([...c.forms.values()], c.values).values,
      }),
    );
  }
  return (out: Values, kind: string) => {
    if (!projections.size || !out) return out;
    if (kind === 'resolveCode' && projections.has(String(out.sampleId)))
      fail('QR_POLICY_REQUIRED', '请扫描样品二维码', 403);
    if (out.sample && typeof out.sample === 'object') {
      const id = (out.sample as Values).id ?? (sampleIds.length === 1 ? sampleIds[0] : null);
      const projected = projections.get(String(id));
      if (projected)
        return {
          ...out,
          sample: projected,
          units: [],
          receipts: [],
          exceptions: [],
          logs: [],
        };
    }
    if (!Array.isArray(out.samples)) return out;
    const clean = (rows: Values[]) => rows.map((r) => projections.get(String(r.id)) ?? r);
    const result: Values = { ...out, samples: clean(out.samples) };
    if (Array.isArray(out.archivedSamples)) result.archivedSamples = clean(out.archivedSamples);
    // Unstructured ancillary records may include names, phones or values from a hidden field.
    for (const k of ['logs', 'tasks', 'unclaimedExceptions'])
      if (Array.isArray(result[k]))
        result[k] = result[k].filter((r) => !projections.has(r.sampleId) && !privateParcels.has(r.parcelId));
    if (Array.isArray(result.types)) result.types = result.types.filter((t) => !privateTypes.has(t.id));
    if (Array.isArray(result.parcels))
      result.parcels = result.parcels.filter((p) => !privateParcels.has(p.id));
    if (Array.isArray(result.batchGroups))
      result.batchGroups = result.batchGroups.filter((g) => !privateTypes.has(g.typeId));
    if (
      Array.isArray(out.users) &&
      ((!roles.includes('super_admin') && !roles.includes('warehouse_manager')) ||
        managed.some((c) => isBlindReviewNode(selectNode(c, actor, roles).node_key)))
    )
      result.users = out.users.filter((u) => u.id === actor.userId);
    return result;
  };
}
