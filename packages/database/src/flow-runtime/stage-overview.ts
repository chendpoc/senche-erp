import { denied } from '../rbac-access.ts';
import {
  emptyWorkflowValue,
  type ReviewForm,
  type ReviewStage,
  type StageOverview,
} from '@senche/utils/workflow-stage';
import type { FlowDefinition } from '../flow-fields.ts';
import type { Actor } from '../rbac-access.ts';
import { form, nodeValues, type Context } from './context.ts';
import { boundPolicy, type BoundRow } from './bound-forms.ts';
import { reviewField, reviewFields, reviewHistory, type ReviewFacts } from './review-fields.ts';
import { nodeActions, pricingWaitsForBuyer } from './selection.ts';

const labels = {
  active: '办理中',
  needs_rework: '待重办',
  returned: '已退回',
  completed: '已完成',
  skipped: '已跳过',
  pending: '未到达',
  unselected: '未进入',
  archived: '已归档',
} as const;

// The editor appends new definitions, so use the graph for display order, never the array index.
function stageOrder(graph: FlowDefinition) {
  const edges = graph.transitions.filter((e) => !e.rework);
  const indegree = new Map(graph.nodes.map((n) => [n.node_key, 0]));
  for (const e of edges) indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
  const ordered = graph.nodes.filter((n) => !indegree.get(n.node_key));
  const nodes = new Map(graph.nodes.map((n) => [n.node_key, n]));
  for (const n of ordered) {
    for (const e of edges.filter((e) => e.from === n.node_key)) {
      const incoming = indegree.get(e.to)! - 1;
      indegree.set(e.to, incoming);
      if (!incoming && nodes.has(e.to)) ordered.push(nodes.get(e.to)!);
    }
  }
  // Historical definitions may contain a loop. Keep every defined business stage visible once.
  return [...ordered, ...graph.nodes.filter((n) => !ordered.includes(n))].filter(
    (n) => n.kind !== 'parallel_fork' && n.kind !== 'parallel_join',
  );
}

function futureStages(c: Context) {
  const reached = new Set(c.instance.status === 'completed' ? [] : c.instance.state.activeNodes);
  for (const key of reached) {
    for (const e of c.instance.graph.transitions)
      if (e.from === key && !e.rework) reached.add(e.to);
  }
  return reached;
}

// Walk through gateways without turning them into empty, user-facing steps.
function destinations(
  c: Context,
  from: string,
  seen = new Set<string>(),
): { title: string; label: string; rework: boolean; fork?: string }[] {
  if (seen.has(from)) return [];
  const visited = new Set(seen).add(from);
  return c.instance.graph.transitions
    .filter((e) => e.from === from)
    .flatMap((e) => {
      const target = c.nodes.get(e.to);
      if (!target) return [];
      const route = { title: target.title, label: e.label ?? '', rework: !!e.rework };
      if (target.kind !== 'parallel_join' && target.kind !== 'parallel_fork') return [route];
      return destinations(c, e.to, visited).map((next) => ({
        ...next,
        label: route.label || next.label,
        rework: route.rework || next.rework,
        fork: target.kind === 'parallel_fork' ? target.node_key : next.fork,
      }));
    });
}

function nextStep(c: Context, current: ReviewStage[]) {
  const routes = current.flatMap((s) => destinations(c, s.id)).filter((r) => !r.rework);
  const next = new Set(routes.map((r) => (r.fork ? c.nodes.get(r.fork)!.title : r.title)));
  if (!next.size) return;
  const qualifier = current.every((s) => !!s.groupId)
    ? '齐套后进入'
    : next.size > 1
      ? '可流转至'
      : '下一步';
  return qualifier + ' ' + [...next].join('、');
}

function summary(infos: ReviewStage[], c: Context) {
  if (c.sample.archived_at || c.instance.status === 'completed')
    return (
      (c.sample.archived_at ? '已归档 · ' : '') +
      (c.nodes.get(c.instance.current_node_key)?.title ?? '流程已结束')
    );
  const active = infos.filter((n) => ['active', 'needs_rework'].includes(n.status));
  const group = active[0]?.groupId;
  if (group && active.every((n) => n.groupId === group)) {
    const members = infos.filter((n) => n.groupId === group);
    const done = members.filter((n) => n.status === 'completed').length;
    const skipped = members.filter((n) => n.status === 'skipped').length;
    const rework = members.filter((n) => n.status === 'needs_rework').length;
    return [
      c.nodes.get(group)!.title + ' · ' + members.length + ' 项中已完成 ' + done + ' 项',
      skipped && skipped + ' 项已跳过',
      rework && rework + ' 项待重办',
    ]
      .filter(Boolean)
      .join('，');
  }
  return active.length === 1
    ? active[0].title
    : active.length
      ? active.length + ' 项正在办理'
      : '暂无待办';
}

export function stageOverview(
  c: Context,
  actor: Actor,
  access: { roleIds: string[]; permissions: string[] },
  facts: ReviewFacts,
  boundRows: BoundRow[],
): StageOverview {
  const { state, graph } = c.instance;
  const future = futureStages(c);
  const forms: Record<string, ReviewForm> = {};
  const roles = access.roleIds;
  const archived = !!c.sample.archived_at;
  const infos = stageOrder(graph).map((defined): ReviewStage => {
    const id = defined.node_key;
    const n = c.nodes.get(id)!;
    const tasks = facts.tasks.filter((t) => t.node === id);
    const live = c.tasks.filter((t) => t.node_id === id);
    const current = live.length > 0;
    const status = state.skippedNodes?.includes(id)
      ? 'skipped'
      : state.completedNodes.includes(id)
        ? 'completed'
        : current && archived
          ? 'archived'
          : live.some((t) => t.status === 'needs_rework')
            ? 'needs_rework'
            : current
              ? 'active'
              : tasks.at(-1)?.status === 'returned'
                ? 'returned'
                : future.has(id)
                  ? 'pending'
                  : 'unselected';
    const active = status === 'active' || status === 'needs_rework';
    const entered = tasks.length > 0 || state.completedNodes.includes(id);
    const selected = facts.selected === id;
    const fields =
      entered && (selected || active)
        ? reviewFields(n, form(c, n), nodeValues(c, n), roles, facts.blind)
        : [];
    const missing = active
      ? fields.filter((f) => f.required && emptyWorkflowValue(f.value)).map((f) => f.label)
      : [];
    if (active && pricingWaitsForBuyer(c, id)) missing.unshift('等待买手提交 BOM 报价');
    const extraFormRefs: string[] = [];
    const formRef = selected && entered ? 'main' : undefined;
    if (formRef)
      forms[formRef] = {
        title: n.title,
        fields: fields.map((f) => reviewField(c, f, facts)),
        history: reviewHistory(c, n, facts, roles),
      };
    for (const b of n.form_bindings ?? []) {
      const rows = boundRows.filter((r) => r.node_id === id && r.form_id === b.form_version_id);
      const submitted = rows.some((r) => r.action_type === 'submit');
      if (active && b.required && !submitted) missing.push(b.title + '未提交');
      if (!selected || !entered) continue;
      const schema = facts.schemas[b.form_version_id];
      if (!schema) continue;
      const ref = 'extra-' + extraFormRefs.length;
      const policy = boundPolicy(n, schema);
      extraFormRefs.push(ref);
      forms[ref] = {
        title: b.title,
        status: submitted ? '已提交' : rows[0]?.revision ? '已暂存' : '未填写',
        fields: reviewFields(policy, schema, rows[0]?.values_json ?? {}, roles, facts.blind).map(
          (f) =>
            reviewField(c, f, facts, undefined, {
              task: rows[0]?.task_id,
              form: b.form_version_id,
            }),
        ),
        history: reviewHistory(c, policy, facts, roles, b.form_version_id),
      };
    }
    const parent = graph.transitions.find(
      (e) => e.to === id && c.nodes.get(e.from)?.kind === 'parallel_fork',
    );
    const assignees = tasks
      .filter((t) => live.some((item) => t.id === item.id))
      .map((t) => {
        const role =
          t.role ||
          (n.assignee_policy.kind === 'owner'
            ? '样品负责人'
            : n.assignee_policy.kind === 'department_head'
              ? '部门负责人'
              : '');
        return [role, t.assignee].filter(Boolean).join(' · ');
      })
      .filter(Boolean);
    return {
      id,
      title: n.title,
      ...(n.information_tab ? { informationTab: n.information_tab } : {}),
      status,
      statusLabel: labels[status],
      display: true,
      enable: false,
      actions: [],
      hasDetails: entered && (tasks.length > 0 || !!n.form_version_id || !!n.form_bindings?.length),
      actionable: active && !archived && nodeActions(c, n, actor, access).length > 0,
      rounds: tasks.at(-1)?.round ?? 0,
      formRef,
      extraFormRefs,
      missing,
      ...(parent ? { groupId: parent.from } : {}),
      ...(active
        ? { assignee: [...new Set(assignees)].join('、') || (facts.blind ? '已指派' : '未指派') }
        : {}),
      next: destinations(c, id).map(
        (r) => (r.label ? r.label + ' → ' : r.rework ? '退回 → ' : '') + r.title,
      ),
    };
  });
  return {
    id: c.sample.id,
    instanceId: c.instance.id,
    expectedVersion: c.sample.version,
    definitionVersionId: c.instance.version_id,
    definitionNumber: facts.definitionNumber,
    historyPage: facts.historyPage,
    hasMoreHistory: facts.hasMoreHistory,
    nextStep: nextStep(
      c,
      infos.filter((n) => n.status === 'needs_rework' || n.status === 'active'),
    ),
    archived,
    selectedStageId: facts.selected ?? undefined,
    blind: facts.blind,
    infos,
    forms,
    summary: summary(infos, c),
  };
}

// Call only on a fresh, server-projected stage. A sample id or a storage key alone grants no access.
export function reviewedAttachment(view: unknown, key: string) {
  const overview = (view as { overview?: StageOverview } | null)?.overview;
  if (!overview?.selectedStageId || overview.blind) denied();
  for (const form of Object.values(overview.forms)) {
    const fields = [...form.fields, ...form.history.flatMap((h) => h.fields)];
    for (const field of fields) {
      const file = field.files?.find((f) => f.id === key);
      if (file)
        return { object_key: key, mime: file.mime, bytes: file.bytes, original_name: file.label };
    }
  }
  denied();
}
