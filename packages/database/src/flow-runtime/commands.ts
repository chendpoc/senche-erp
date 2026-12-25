import { correctionTask } from './context.ts';
import type { z } from 'zod';
import { stageAction, actionNeedsComment, workflowApprovalBlocker } from '@senche/utils/workflow-stage';
import { permissionCode } from '@senche/constants';
import { assertVersionMatch } from '../db/query.ts';
import { computeFieldDiffs, fieldDiff } from '../audit/index.ts';
import { randomUUID } from 'node:crypto';
import type { TransactionContext as Tx } from '../database.ts';
import {
  assertSampleAccess,
  accessibleSampleIds,
  loadAccess,
  denied,
  conflict,
  type Actor,
} from '../rbac-access.ts';
import {
  computeFieldPatches,
  evaluateFieldPermissions,
  fail,
  validateFlowReferences,
} from '../flow-fields.ts';
import { checkSelectionCommand, selectionNext } from './selection.ts';
import { selectionDefinitionId, standardDefinitionId, standardPricing } from '../flow-preset.ts';
import { live, operation, permission, parse } from './policy.ts';
import { boundRows, checkRequiredForms, submittedFormIds, type BoundRow } from './bound-forms.ts';
import { nodeValues, ownerTask, context, form, node, selectNode, type Context } from './context.ts';
import { taskFields, view } from './queries.ts';
import { outgoing, activate } from './activation.ts';

async function prepare(
  tx: Tx,
  actor: Actor,
  input: unknown,
  write: boolean,
  partial = false,
  excelSupplement = false,
) {
  const p = parse(operation, input);
  if (p.actionType === 'update') {
    await assertSampleAccess(tx, actor, permissionCode.sampleListView, p.sampleId, write ? 'update' : 'share');
  }
  await assertSampleAccess(tx, actor, permission[p.actionType], p.sampleId, write ? 'update' : 'share');
  const c = await context(tx, p.sampleId);
  if (!c) fail('INSTANCE_MISSING', '流程实例不存在', 404);
  const access = await loadAccess(tx, actor.userId, actor.clientScope);
  const { n, task, f, evaluated } = evaluateCommand(c, actor, access, p, partial, excelSupplement);
  await validateFlowReferences(tx, f, p.payload);
  for (const field of f.fields.filter(
    (f) =>
      ['image', 'file'].includes(f.type) && evaluated.field_diffs.some((d) => d.field_key === f.field_key),
  )) {
    const raw = p.payload[field.field_key],
      ids = Array.isArray(raw) ? raw : raw ? [raw] : [];
    const known = await tx.query(
      `SELECT DISTINCT id FROM unnest($1::text[]) id
      WHERE flow_file_allowed($2,$3,$4,$5,$6,$7,$8,id,false)`,
      [ids, actor.userId, p.sampleId, task.id, p.nodeKey, n.form_version_id, field.field_key, field.type],
    );
    if (known.rowCount !== new Set(ids).size) fail('FILE_FORBIDDEN', '附件不属于此样品字段', 403);
  }
  const rows =
    c.instance.definition_id === selectionDefinitionId &&
    !partial &&
    (n.form_bindings?.length || n.node_key === 'N8_CEO_APPROVE')
      ? await boundRows(tx, c)
      : [];
  return planAction(c, n, task, p, evaluated, partial, rows, access.roleIds);
}

export function evaluateCommand(
  c: Context,
  actor: Actor,
  access: { roleIds: string[]; permissions: string[] },
  p: z.infer<typeof operation>,
  partial = false,
  excelSupplement = false,
) {
  if (c.sample.id !== p.sampleId || !access.permissions.includes(permission[p.actionType])) denied();
  assertVersionMatch(c.sample.version, p.expectedVersion, conflict);
  const task = c.tasks.find((t) => t.node_id === p.nodeKey && ownerTask(t, actor, access.roleIds)) ??
    (p.actionType==='update' && correctionTask(c,p.nodeKey,actor,access.roleIds));
  if (!task) denied();
  const n = selectNode(c, actor, access.roleIds, p.nodeKey),
    f = form(c, n);
  for (const key of ['buyer_bom_file','pricing_bom_file']) {
    const value = p.payload[key];
    if (value && !/\.xlsx?$/i.test(String(value))) fail('FILE_INVALID','请上传 Excel 格式的 BOM 文件');
  }
  const action = stageAction({ nodeKey: p.nodeKey, definitionId: c.instance.definition_id }, p.actionType);
  if (actionNeedsComment(action, undefined) && !p.comment) fail('COMMENT_REQUIRED', '退回必须填写原因');
  checkSelectionCommand(c, p, access.roleIds, partial);
  const evaluated = evaluateFieldPermissions(
    n,
    p.skip ? { fields: [] } : f,
    nodeValues(c, n),
    p.payload,
    p.actionType,
    access.roleIds,
    {
      partial,
      excelSupplement,
    },
  );
  return { n, task, f, evaluated };
}

export function planAction(
  c: Context,
  n: ReturnType<typeof node>,
  task: (typeof c.tasks)[number],
  p: z.infer<typeof operation>,
  evaluated: ReturnType<typeof evaluateFieldPermissions>,
  partial = false,
  rows: BoundRow[] = [],
  roles: string[] = [],
) {
  // Selection starts the schedule on the business day of the meeting decision.
  const startsSchedule =
    ['N5_PRODUCT_MEETING', 'END_KEEP'].includes(n.node_key) &&
    p.actionType === 'submit' && p.payload.product_decision === 'selected' &&
    !evaluated.values.schedule_start_date &&
    [...c.forms.values()].some((schema) => schema.fields.some((field) => field.field_key === 'oa_contract_payment_days'));
  const startDate = startsSchedule
    ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
    : undefined;
  if (startDate) {
    evaluated.field_diffs.push(...computeFieldDiffs(
      { schedule_start_date: evaluated.values.schedule_start_date },
      { schedule_start_date: startDate },
    ));
    evaluated.values.schedule_start_date = startDate;
  }
  const computed = computeFieldPatches([...c.forms.values()], evaluated.values);
  const values = computed.values,
    extra = { ...evaluated.extraDataPatch, ...computed.extraDataPatch },
    diffs = [...evaluated.field_diffs, ...computed.field_diffs];
  if (c.instance.definition_id === standardDefinitionId) {
    const price = standardPricing(values);
    if (values.final_price !== price.final_price) {
      diffs.push(
        ...computeFieldDiffs({ final_price: values.final_price }, { final_price: price.final_price }),
      );
      extra.final_price = price.final_price;
      values.final_price = price.final_price;
    }
  }
  if (!partial && [selectionDefinitionId, standardDefinitionId].includes(c.instance.definition_id)) {
    const blocker = workflowApprovalBlocker(n.node_key, p.actionType, values);
    if (blocker) fail('INVALID_ARGUMENT', blocker);
  }
  const advance =
    ['submit', 'approve', 'reject'].includes(p.actionType) ||
    (p.actionType === 'supplement' && n.auto_advance_when_complete && evaluated.complete);
  const selection = c.instance.definition_id === selectionDefinitionId;
  if (selection && !partial && advance && !p.skip && p.actionType !== 'reject')
    checkRequiredForms(n, rows, roles);
  const next =
    !partial && advance ? selectionNext(c, p, values, outgoing(c, n, values, p.actionType === 'reject')) : [];
  return {
    p,
    c,
    n,
    task,
    complete: evaluated.complete,
    values,
    boundSubmissions: selection && n.node_key === 'N8_CEO_APPROVE' ? submittedFormIds(rows) : undefined,
    extra: selection ? {} : extra,
    diffs,
    columns: selection
      ? {}
      : {
          ...evaluated.sampleColumnUpdates,
          ...computed.sampleColumnUpdates,
        },
    next,
  };
}

export async function applyBom(
  { c, n, values, extra, diffs }: ReturnType<typeof planAction>,
  bom: 'food' | 'nonfood',
) {
  if (
    ![standardDefinitionId, selectionDefinitionId].includes(c.instance.definition_id) ||
    values.category_family !== bom
  )
    denied();
  const side =
    n.node_key === 'N6A_BUYER_DETAIL' ? 'buyer' : n.node_key === 'N6B_PRICING_BOM' ? 'pricing' : denied();
  const raw = JSON.parse(String(values[side + '_bom_lines'] ?? '{}'));
  const { recomputeBom } = await import('../excel-layout.ts');
  const { cells, price, manufacturingQuote } = recomputeBom(bom, side, raw);
  const quote = side === 'buyer' ? 'buyer_bom_quote' : 'pricing_guidance_price';
  if (values[quote] !== manufacturingQuote) fail('BOM_PRICE_MISMATCH', '成本计算结果不一致', 409);
  const field = side + '_bom_totals',
    summary = {
      template: bom,
      calculated_cells: cells,
      supply_price: price,
      manufacturing_quote: manufacturingQuote,
    };
  const previous = c.sample.extra_data[field] ?? null;
  const diff = fieldDiff(field, previous, summary);
  if (diff) {
    extra[field] = summary;
    diffs.push(diff);
  }
}
export async function previewFlowAction(tx: Tx, actor: Actor, input: unknown) {
  const { p, diffs, next } = await prepare(tx, actor, input, false);
  return {
    sampleId: p.sampleId,
    expectedVersion: p.expectedVersion,
    field_diffs: diffs,
    nextNodes: next,
  };
}

export function transition(plan: ReturnType<typeof planAction>) {
  const { p, c, n, task, next, values } = plan;
  let returned: string[] = [];
  let taskStatus: string = task.status;
  const state = c.instance.state;
  const selection = c.instance.definition_id === selectionDefinitionId;
  if (
    selection &&
    task.status === 'ready' &&
    !next.length &&
    ((n.node_key === 'N6C_QC_AUDIT' && values.qc_passed === 'no') ||
      (n.node_key === 'N6D_DESIGN' && values.design_confirmed === 'no'))
  ) {
    plan.complete = false;
  }
  if (p.skip) (state.skippedNodes ??= []).push(n.node_key);
  if (next.length) {
    if (p.actionType === 'reject') {
      const affected = new Set<string>(),
        pending = [...next];
      while (pending.length) {
        const current = pending.pop()!;
        if (affected.has(current)) continue;
        affected.add(current);
        pending.push(
          ...c.instance.graph.transitions.filter((e) => !e.rework && e.from === current).map((e) => e.to),
        );
      }
      if (selection) {
        affected.delete('N2_WAREHOUSE_IN');
        state.skippedNodes = state.skippedNodes?.filter((key) => !affected.has(key));
      }
      returned = [...affected];
      taskStatus = 'returned';
      state.activeNodes = state.activeNodes.filter((k) => !affected.has(k));
      state.completedNodes = state.completedNodes.filter((k) => !affected.has(k));
    } else {
      if (!state.completedNodes.includes(n.node_key)) state.completedNodes.push(n.node_key);
      const parallel = next.some((k) => node(c, k).kind === 'parallel_join');
      taskStatus = parallel ? 'ready' : 'completed';
      if (!parallel) state.activeNodes = state.activeNodes.filter((k) => k !== n.node_key);
    }
  } else if (!p.nodeKey.startsWith('info_') && task.status === 'ready' && !plan.complete) {
    state.completedNodes = state.completedNodes.filter((k) => k !== n.node_key);
    taskStatus = 'active';
  }
  const calculated = selection && !p.skip && p.actionType !== 'reject'
    ? Object.fromEntries([...c.forms.values()].flatMap((schema) => schema.fields)
        .filter((field) => (field.computed || (field.field_key === 'schedule_start_date' &&
          ['N5_PRODUCT_MEETING', 'END_KEEP'].includes(n.node_key))) &&
          plan.diffs.some((diff) => diff.field_key === field.field_key))
        .map((field) => [field.field_key, values[field.field_key]]))
    : {};
  const submission =
    selection && (p.actionType === 'reject' || n.node_key === 'N8_CEO_APPROVE')
      ? {
          ...p.payload,
          ...calculated,
          snapshot: { ...values, forms: c.instance.form_values, boundSubmissions: plan.boundSubmissions },
          skippedNodes: state.skippedNodes,
          returnNodeKeys: p.returnNodeKeys,
        }
      : { ...p.payload, ...calculated };
  return { returned, taskStatus, submission };
}

export function preparationStatus(c: Context, next: string[]) {
  if (c.instance.definition_id !== selectionDefinitionId || !next.length) return;
  if (c.instance.current_node_key === 'N4_CONFIRM_MEETING') return 'preparing';
  if (c.instance.current_node_key === 'N5_PRODUCT_MEETING') return 'ready';
}

export async function executeFlowAction(
  tx: Tx,
  actor: Actor,
  input: unknown,
  sourceClient: Actor['clientScope'] | 'excel_import' = actor.clientScope,
  bom?: 'food' | 'nonfood',
) {
  const plan = await prepare(tx, actor, input, true, false, sourceClient === 'excel_import');
  const { p, c, n, task, values, extra, diffs, columns, next } = plan;
  if (bom) {
    if (sourceClient !== 'excel_import') denied();
    await applyBom(plan, bom);
  }
  const { returned, taskStatus, submission } = transition(plan);
  const state = c.instance.state;
  if (next.length) {
    if (n.node_key === 'END_KEEP' && next.includes('N5_PRODUCT_MEETING')) {
      state.completedNodes = state.completedNodes.filter(k => !['END_KEEP','N5_PRODUCT_MEETING'].includes(k));
    }
    if (returned.length) {
      await tx.query(
        "UPDATE wf_task SET status='returned',updated_at=now(),version=version+1 WHERE instance_id=$1 AND node_id=ANY($2::text[]) AND status IN " +
          live,
        [c.instance.id, returned],
      );
    } else {
      await tx.query(
        'UPDATE wf_task SET status=$3,updated_at=now(),version=version+1 WHERE instance_id=$1 AND node_id=$2 AND status IN ' +
          live,
        [c.instance.id, n.node_key, taskStatus],
      );
    }
    await activate(tx, c, next, values, p.actionType === 'reject');
    if (preparationStatus(c, next)) {
      const ready = c.instance.current_node_key === 'N5_PRODUCT_MEETING';
      await tx.query('INSERT INTO preparation_event(sample_id,status,action,actor_id) VALUES($1,$2,$3,$4)', [
        p.sampleId,
        ready ? 'ready' : 'preparing',
        ready ? 'ready' : 'select',
        actor.userId,
      ]);
    }
  } else if (!p.nodeKey.startsWith('info_') && task.status === 'ready' && !plan.complete) {
    await tx.query("UPDATE wf_task SET status='active',updated_at=now(),version=version+1 WHERE id=$1", [
      task.id,
    ]);
    await activate(tx, c, [], values);
  } else if (
    task.status === 'ready' &&
    c.instance.definition_id === standardDefinitionId &&
    state.activeNodes.some((k) => k.startsWith('N6'))
  ) {
    await activate(tx, c, ['SELECTED_JOIN'], values);
  }
  const binds: unknown[] = [
    p.sampleId,
    p.expectedVersion,
    node(c, c.instance.current_node_key).stage_code,
    JSON.stringify(extra),
  ];
  const sets = ['status=$3', 'extra_data=extra_data || $4::jsonb', 'version=version+1', 'updated_at=now()'];
  for (const [col, value] of Object.entries(columns)) {
    if (!['name', 'category_id', 'supplier', 'brand', 'delivery_mode'].includes(col))
      fail('FIELD_READONLY', '字段只读', 403);
    binds.push(value);
    sets.push(col + '=$' + binds.length);
  }
  if (
    !(await tx.query('UPDATE biz_sample SET ' + sets.join(',') + ' WHERE id=$1 AND version=$2', binds))
      .rowCount
  )
    conflict();
  await tx.query(
    'INSERT INTO wf_form_submission(id,task_id,form_version_id,actor_id,values_json,field_diffs,action_type,comment,source_client,sample_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [
      randomUUID(),
      task.id,
      n.form_version_id ?? null,
      actor.userId,
      JSON.stringify(submission),
      JSON.stringify(diffs),
      p.skip ? 'skip' : p.actionType,
      p.comment ?? null,
      sourceClient,
      p.expectedVersion + 1,
    ],
  );
  // Scope may end with assignment. Return an acknowledgement only if the actor lost read access.
  const ids = await accessibleSampleIds(tx, actor, permissionCode.sampleListView);
  if (!ids.includes(p.sampleId))
    return {
      sampleId: p.sampleId,
      expectedVersion: p.expectedVersion + 1,
      status: 'submitted',
      fields: [],
      allowedActions: [],
      activeNodes: [],
      history: [],
    };
  return view(tx, (await context(tx, p.sampleId))!, actor);
}

export async function previewFields(tx: Tx, actor: Actor, input: unknown) {
  const p = parse(
    operation.omit({ actionType: true }).extend({ actionType: operation.shape.actionType.optional() }),
    input,
  );
  await assertSampleAccess(tx, actor, permissionCode.sampleListView, p.sampleId);
  const c = await context(tx, p.sampleId);
  if (!c) denied();
  const access = await loadAccess(tx, actor.userId, actor.clientScope),
    n = selectNode(c, actor, access.roleIds, p.nodeKey);
  const actions = p.actionType
    ? [p.actionType]
    : n.allowed_actions.filter((a) => a !== 'reject' && access.permissions.includes(permission[a]));
  let error: unknown;
  for (const actionType of actions) {
    try {
      const { values } = await prepare(tx, actor, { ...p, actionType }, false, true);
      return { fields: taskFields(c,n,values,actor,access.roleIds) };
    } catch (e) {
      if (!(e instanceof Error) || !('status' in e) || e.status === 409) throw e;
      error ??= e;
    }
  }
  if (error) throw error;
  denied();
}
