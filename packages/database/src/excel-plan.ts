import { buildWorkbook, inspectWorkbook } from './excel-workbook.ts';
import { bindTemplate } from './excel-template.ts';
import { projectDataset, workbook } from './excel-data.ts';
import { actionFor, type Template, type Detail } from './excel-shared.ts';
import { denied, conflict, type Actor } from './rbac-access.ts';
import { evaluateFieldPermissions, fail, buyerIdentityField } from './flow-fields.ts';
import { advanceFlow, resolveAssignment } from './flow-runtime/activation.ts';
import { planAction, applyBom } from './flow-runtime/commands.ts';
import { ownerTask, node, type Context } from './flow-runtime/context.ts';
import { standardDefinitionId } from './flow-preset.ts';

type Sample = Context['sample'] & {
  instance: Omit<Context['instance'], 'graph' | 'definition_id' | 'sample_id' | 'version_id'> & {
    version: number;
  };
  tasks: Context['tasks'];
  head_user_id: string | null;
  attachments: string[][] | null;
};
export interface ExcelContext {
  t: Template;
  wf: Parameters<typeof bindTemplate>[2];
  forms: Parameters<typeof bindTemplate>[3];
  nodeKey: string;
  roles: string[];
  samples: Sample[];
  categories: [string, string[]][];
  shelves: string[];
  users: string[];
  blind: boolean;
  head: string | null;
  stamp: string;
  staged: [string, string][];
  source?: string;
  logs: Detail[];
  job: { status: string; summary: Record<string, number> };
}
export function excelData(ctx: ExcelContext, actor: Actor, workspaceId: string, history = false) {
  const { t, roles: roleIds, nodeKey, wf, forms } = ctx;
  const b = bindTemplate(t, nodeKey, wf, forms, history);
  if (ctx.blind) b.form = { ...b.form, fields: b.form.fields.filter((f) => !buyerIdentityField(f)) };
  const paths = new Map(ctx.categories);
  const choices = new Map([
    ['biz_category', [...paths.keys()]],
    ['biz_shelf', ctx.shelves],
  ]);
  const refs = new Map([...choices, ['sys_user', ctx.users] as const].map(([k, v]) => [k, new Set(v)]));
  const samples =
    t.mode === 'batch_create'
      ? [
          {
            id: null,
            code: null,
            version: null,
            owner_id: actor.userId,
            status: b.node.stage_code,
            extra_data: {},
          },
          ...ctx.samples,
        ]
      : ctx.samples;
  const data = projectDataset(t, b, samples, roleIds, refs, choices, paths, history);
  const w = workbook(t, b, data, actor, { workspaceId });
  const allowed = new Set(ctx.samples.flatMap((s) => s.attachments ?? []).map((v) => JSON.stringify(v)));
  const staged = new Map<string, Set<string>>();
  for (const [key, id] of ctx.staged) {
    if (!staged.has(key)) staged.set(key, new Set());
    staged.get(key)!.add(id);
  }
  return { b, w, data, paths, allowed, staged, byId: new Map(ctx.samples.map((s) => [s.id, s])) };
}

export async function renderTemplate(
  ctx: ExcelContext, actor: Actor, workspace: string, excelSecret: string, read: (id: string) => Promise<Buffer>,
) {
  const { w } = excelData(ctx, actor, workspace);
  const widths: Record<string, number> = {};
  if (ctx.source) {
    const { sheet, meta } = await inspectWorkbook(
      await read(ctx.source),
      excelSecret,
    );
    if (meta.target_node_key === ctx.nodeKey)
      sheet.columns.forEach((c, i) => {
        const key = ctx.t.layout === 'structured_form' ? String(i) : meta.column_keys[i];
        if (key && c.width && c.width >= 5 && c.width <= 100) widths[key] = c.width;
      });
  }
  return { bytes: await buildWorkbook(w.spec, w.rows, excelSecret, widths), total: w.rows.length };
}

// RPC only accepts closed workflow effects. Reuse the same field calculations and graph traversal as interactive submissions.
export async function planExcelRow(
  ctx: ExcelContext,
  actor: Actor,
  d: ReturnType<typeof excelData>,
  r: Detail,
) {
  const { t, roles, nodeKey } = ctx;
  const { b, data, paths, allowed, staged } = d;
  const creating = t.mode === 'batch_create';
  const sample = d.byId.get(String(r.sampleId));
  if (!creating && !sample) denied();
  if (sample && sample.version !== r.expectedVersion) conflict();
  const values = data.valuesById.get(String(r.sampleId))!;
  const owner = creating ? actor.userId : sample!.owner_id;
  const head = creating ? ctx.head : sample!.head_user_id;
  const assignment = creating ? resolveAssignment(b.node, values, owner, head) : undefined;
  const start = assignment?.[0];
  const task = start
    ? {
        id: 'start',
        node_id: nodeKey,
        assignee_user_id: start[0] ?? null,
        assignee_role_id: start[1] ?? null,
        status: 'active',
      }
    : sample!.tasks.find((a) => a.node_id === nodeKey && ownerTask(a, actor, roles));
  if (!task || !ownerTask(task, actor, roles)) denied();
  const id = sample?.id ?? 'new';
  const c: Context = {
    previousTasks: [],
    sample: sample ?? {
      id,
      version: 2,
      owner_id: owner,
      status: b.node.stage_code,
      category_id: null,
      extra_data: {},
    },
    instance: {
      ...(sample?.instance ?? {
        id: 'new',
        state: { activeNodes: [nodeKey], completedNodes: [] },
        current_node_key: nodeKey,
        status: 'active',
      }),
      definition_id: b.definitionId,
      graph: ctx.wf.graph,
      version_id: t.workflow_version_id,
      sample_id: id,
    },
    nodes: b.nodes,
    forms: b.formsById,
    values,
    tasks: sample?.tasks ?? [task],
  };
  const action = actionFor(t.mode);
  const evaluated = evaluateFieldPermissions(b.node, b.form, values, r.payload, action, roles, {
    excelSupplement: true,
  });
  const files: string[][] = [];
  for (const f of b.form.fields) {
    const raw = r.payload[f.field_key];
    if (raw == null || raw === '') continue;
    if (f.reference && !data.references.get(f.reference)?.has(String(raw)))
      fail('REFERENCE_INVALID', '关联记录已变更');
    if (!['image', 'file'].includes(f.type)) continue;
    for (const file of Array.isArray(raw) ? raw : [raw]) {
      if (creating) {
        if (!staged.get(f.field_key)?.has(file)) denied();
        files.push([f.field_key, file]);
      } else if (!allowed.has(JSON.stringify([id, nodeKey, f.field_key, file]))) denied();
    }
  }
  if (creating) {
    const qty = Number(r.payload.sample_quantity ?? 1);
    if (!Number.isInteger(qty) || qty < 1 || qty > 10000) fail('FIELD_INVALID', '样品数量无效');
  }
  const plan = planAction(
    c,
    b.node,
    task,
    { sampleId: id, nodeKey, actionType: action, expectedVersion: c.sample.version, payload: r.payload },
    evaluated,
  );
  if (t.layout === 'structured_form') await applyBom(plan, d.w.kind);
  const { state } = c.instance;
  let { next } = plan;
  let taskStatus: string | undefined, intake: string | undefined;
  if (next.length) {
    if (!state.completedNodes.includes(nodeKey)) state.completedNodes.push(nodeKey);
    taskStatus = next.some((k) => node(c, k).kind === 'parallel_join') ? 'ready' : 'completed';
    if (taskStatus === 'completed') state.activeNodes = state.activeNodes.filter((k) => k !== nodeKey);
  } else if (task.status === 'ready' && !plan.complete) {
    state.completedNodes = state.completedNodes.filter((k) => k !== nodeKey);
    taskStatus = 'active';
  } else if (
    task.status === 'ready' &&
    b.definitionId === standardDefinitionId &&
    state.activeNodes.some((k) => k.startsWith('N6'))
  )
    next = ['SELECTED_JOIN'];
  const tasks = [],
    completed: string[] = [];
  for (const effect of advanceFlow(c, next, plan.values)) {
    if (effect.kind === 'complete') completed.push(...effect.nodes);
    else if (effect.kind === 'intake') intake = effect.categoryId;
    else {
      for (const [user, role] of resolveAssignment(effect.node, plan.values, owner, head))
        tasks.push([effect.node.node_key, user, role]);
    }
  }
  return {
    taskId: task.id,
    instanceVersion: sample?.instance.version,
    start,
    files,
    category: paths.get(String(r.payload.category_id)) ?? [],
    formId: b.node.form_version_id,
    action,
    extra: plan.extra,
    columns: plan.columns,
    diffs: plan.diffs,
    taskStatus,
    intake,
    tasks,
    completed,
    state,
    node: c.instance.current_node_key,
    status: c.instance.status,
    stage: node(c, c.instance.current_node_key).stage_code,
  };
}
