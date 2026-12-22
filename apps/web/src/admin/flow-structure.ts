import { graphlib, layout } from '@dagrejs/dagre';
import {
  createNode,
  actionLabels,
  type ConfigTransition,
  type ConfigNode,
  type WorkflowDraft,
  type PublishedForm,
  type ValidationIssue,
} from './config-model.ts';

export type Card = ConfigNode & { formName?: string; state?: string; issue?: boolean };
export function members(d: WorkflowDraft, key: string) {
  const targets = d.transitions.filter((e) => e.from === key && !e.rework).map((e) => e.to);
  return targets.flatMap((t) => d.nodes.filter((n) => n.node_key === t));
}
export function canInsert(d: WorkflowDraft, index: number) {
  const edge = d.transitions[index];
  if (
    !edge ||
    edge.when ||
    edge.rework ||
    ['N1_SUBMIT', 'N2_WAREHOUSE_IN', 'N8_CEO_APPROVE', 'END_KEEP', 'N5_PRODUCT_MEETING'].includes(
      edge.from,
    )
  )
    return false;
  const start = d.nodes.find((n) => n.node_key === edge.from);
  const end = d.nodes.find((n) => n.node_key === edge.to);
  return (
    !!start &&
    !!end &&
    !['parallel_fork', 'decision', 'end'].includes(start.kind) &&
    !['parallel_join', 'end'].includes(end.kind) &&
    members(d, edge.from).length === 1
  );
}
// A return to a completed group reopens its fork, never the automatic join.
function returnTarget(d: WorkflowDraft, key: string) {
  const previous = (id: string) => d.transitions.find((e) => !e.rework && e.to === id)?.from;
  const prior = previous(key);
  if (!prior) throw Error('审核步骤缺少前置步骤');
  if (d.nodes.find((n) => n.node_key === prior)?.kind !== 'parallel_join') return prior;
  const fork = previous(previous(prior) ?? '');
  if (!fork) throw Error('找不到退回的专项组');
  return fork;
}

function syncReturns(d: WorkflowDraft) {
  for (const node of d.nodes.filter(
    (n) => n.node_key.startsWith('node_') && n.kind === 'approval',
  )) {
    const edge = d.transitions.find((e) => e.from === node.node_key && e.rework);
    const to = returnTarget(d, node.node_key);
    if (edge) edge.to = to;
    else d.transitions.push({ from: node.node_key, to, rework: true });
  }
}

export function setStepKind(d: WorkflowDraft, node: ConfigNode, kind: 'task' | 'approval') {
  node.kind = kind;
  node.allowed_actions = kind === 'approval' ? ['approve', 'reject'] : ['submit'];
  if (kind === 'approval') node.assignee_policy = { kind: 'role', id: 'warehouse_manager' };
  else d.transitions = d.transitions.filter((e) => !(e.from === node.node_key && e.rework));
  syncReturns(d);
}

export function insertStep(d: WorkflowDraft, index: number, special: boolean) {
  if (!canInsert(d, index)) throw Error('此处不能新增步骤');
  const { from, to, label: edgeLabel } = d.transitions[index];
  const first = createNode(special ? 'parallel_fork' : 'task', d.nodes);
  first.title = special ? '专项填报' : '新增办理';
  first.assignee_policy = { kind: 'role', id: 'warehouse_manager' };
  d.nodes.push(first);
  d.transitions[index] = { from, to: first.node_key, ...(edgeLabel ? { label: edgeLabel } : {}) };
  let last = first;
  if (special) {
    last = createNode('parallel_join', d.nodes);
    d.nodes.push(last);
    for (const title of ['专项一', '专项二']) {
      const item = createNode('task', d.nodes);
      item.title = title;
      item.assignee_policy = { kind: 'role', id: 'warehouse_manager' };
      d.nodes.push(item);
      d.transitions.push(
        { from: first.node_key, to: item.node_key },
        { from: item.node_key, to: last.node_key },
      );
    }
  }
  d.transitions.push({ from: last.node_key, to });
  syncReturns(d);
  return first.node_key;
}
export function deleteStep(d: WorkflowDraft, key: string) {
  if (!key.startsWith('node_')) throw Error('系统固定（不可删）');
  const drop = new Set([key]);
  if (d.nodes.some((n) => n.node_key === key && n.kind === 'parallel_fork')) {
    for (const n of members(d, key)) {
      drop.add(n.node_key);
      for (const join of members(d, n.node_key))
        if (join.kind === 'parallel_join') drop.add(join.node_key);
    }
  }
  const before = d.transitions.filter((e) => !e.rework && drop.has(e.to) && !drop.has(e.from));
  const after = d.transitions.filter((e) => !e.rework && drop.has(e.from) && !drop.has(e.to));
  if (before.length !== 1 || after.length !== 1 || before[0].rework || after[0].rework)
    throw Error('无法删除有分支的步骤');
  d.nodes = d.nodes.filter((n) => !drop.has(n.node_key));
  d.transitions = d.transitions.filter((e) => !drop.has(e.from) && !drop.has(e.to));
  d.transitions.push({ ...before[0], to: after[0].to });
  syncReturns(d);
}
export function supportsBatchFields(form: PublishedForm) {
  return form.snapshot.fields.every(
    (f) =>
      f.storage_target.startsWith('extra:') &&
      !['file', 'image', 'reference'].includes(f.type) &&
      !f.conditional_rules?.length &&
      !('computed' in f && f.computed) &&
      !('pattern' in (f.validation ?? {})),
  );
}

export function validateStructure(
  d: WorkflowDraft,
  forms: PublishedForm[],
  counts: Record<string, number>,
) {
  const errors: ValidationIssue[] = [];
  const ids = new Set(forms.map((f) => f.id));
  for (const n of d.nodes) {
    const fail = (text: string) =>
      errors.push({ message: '「' + n.title + '」' + text, nodeKey: n.node_key });
    if (
      n.allowed_actions.length &&
      !['N4_CONFIRM_MEETING', 'END_KEEP'].includes(n.node_key) &&
      !n.form_version_id
    )
      fail('未关联表单');
    const batch = [n.receipt_form_version_id, n.inspection_form_version_id].filter(
      (id): id is string => !!id,
    );
    const main = new Set([
      ...(n.form_version_id ? [n.form_version_id] : []),
      ...Object.values(n.category_forms ?? {}),
    ]);
    const attached = [...main, ...batch, ...(n.form_bindings ?? []).map((b) => b.form_version_id)];
    if (attached.some((id) => !ids.has(id))) fail('请补齐有效的已发布表单');
    if (new Set(attached).size !== attached.length) fail('同一节点不可重复挂载表单版本');
    if (batch.some((id) => forms.some((f) => f.id === id && !supportsBatchFields(f))))
      fail('收样和质检只能添加文字、数字、日期、选项');
    if (
      n.assignee_policy.kind === 'role' &&
      counts[n.assignee_policy.id ?? ''] === 0 &&
      n.allowed_actions.length
    )
      fail('办理角色没有在职成员');
    for (const binding of n.form_bindings ?? []) {
      if (!binding.title.trim() || !binding.role_id) fail('请填写关联表单名称和办理角色');
      if (counts[binding.role_id] === 0) fail(binding.title + '没有在职办理人');
    }
    const next = members(d, n.node_key);
    if (
      n.kind !== 'end' &&
      next.length <
        (n.node_key === 'N5_PRODUCT_MEETING'
          ? 3
          : n.kind === 'decision' || n.kind === 'parallel_fork'
            ? 2
            : 1)
    )
      fail('分支缺少出口');
  }
  return errors;
}
const labels: Record<string, string> = {
  SELECTED_FORK: '定品',
  END_KEEP: '留样',
  END_ELIMINATED: '淘汰',
  END: '批准',
  END_DECLINED: '不批准',
};
export function transitionLabel(edge: ConfigTransition, node?: ConfigNode) {
  if (edge.label) return edge.label;
  if (edge.rework)
    return edge.from === 'N5_PRODUCT_MEETING' && edge.to === 'N4_CONFIRM_MEETING'
      ? '打回重新上会'
      : '退回';
  if (node?.kind === 'parallel_join') return '齐套';
  if (node?.kind === 'parallel_fork') return '自动分派';
  if (edge.from === 'END_KEEP') return edge.to === 'SELECTED_FORK' ? '转定品' : '转淘汰';
  if (['N5_PRODUCT_MEETING', 'N8_CEO_APPROVE'].includes(edge.from) && labels[edge.to])
    return labels[edge.to];
  const action = node?.allowed_actions.find((a) => a === 'approve' || a === 'submit');
  return action ? actionLabels[action] : '';
}
export function diagram(
  d: { nodes: Card[]; transitions: WorkflowDraft['transitions']; completedNodes?: string[] },
  readonly: boolean,
) {
  const hidden = new Map<string, string>();
  const groups = new Map<string, Card[]>();
  for (const fork of d.nodes.filter((n) => n.kind === 'parallel_fork')) {
    const tasks = members(d, fork.node_key) as Card[];
    groups.set(fork.node_key, tasks);
    for (const item of tasks) {
      hidden.set(item.node_key, fork.node_key);
      for (const join of members(d, item.node_key))
        if (join.kind === 'parallel_join') hidden.set(join.node_key, fork.node_key);
    }
  }
  const graph = new graphlib.Graph()
    .setGraph({ rankdir: 'LR', nodesep: 44, ranksep: 132 })
    .setDefaultEdgeLabel(() => ({}));
  const visible = d.nodes.filter((n) => !hidden.has(n.node_key));
  const width = 236,
    height = 76;
  for (const node of visible) graph.setNode(node.node_key, { width, height });
  const edges = d.transitions.flatMap((e, i) => {
    if (e.rework || e.from === 'END_KEEP') return [];
    const source = hidden.get(e.from) ?? e.from,
      target = hidden.get(e.to) ?? e.to;
    if (source === target || !graph.hasNode(source) || !graph.hasNode(target)) return [];
    graph.setEdge(source, target);
    return [
      {
        id: 'step-' + i,
        source,
        target,
        type: 'smoothstep',
        label: transitionLabel(
          e,
          d.nodes.find((n) => n.node_key === e.from),
        ),
        data: { index: i, insert: !readonly && canInsert(d, i) },
      },
    ];
  });
  layout(graph);
  // Keep the business order 定品 / 留样 / 淘汰 from top to bottom even if Dagre mirrors a subtree.
  const fork = graph.node('SELECTED_FORK'),
    eliminated = graph.node('END_ELIMINATED');
  const mirror = Boolean(fork && eliminated && fork.y > eliminated.y);
  const nodes = visible.map((n) => {
    const { x, y } = graph.node(n.node_key);
    const group = groups.get(n.node_key);
    let data = { ...n };
    if (group) {
      const count = group.filter((t) =>
        readonly
          ? (d.completedNodes?.includes(t.node_key) ?? t.state === 'completed')
          : t.form_version_id,
      ).length;
      data = {
        ...data,
        title: n.node_key === 'SELECTED_FORK' ? '定品后专项填报' : n.title,
        issue: group.some((t) => t.issue) || n.issue,
        formName: (readonly ? '已齐套 ' : '已关联 ') + count + '/' + group.length + ' 项',
        state: readonly
          ? group.some((t) => t.state === 'current')
            ? 'current'
            : count === group.length
              ? 'completed'
              : 'pending'
          : undefined,
      };
    }
    return {
      id: n.node_key,
      type: 'step',
      position: { x: x - width / 2, y: (mirror ? -y : y) - height / 2 },
      data,
    };
  });
  return { nodes, edges, hidden };
}

export interface SelectionRow {
  node: ConfigNode;
  depth: number;
  branch?: string;
  group?: string;
}

// Walk the configured transitions, keeping parallel tasks together before their join.
export function selectionRows(d: WorkflowDraft): SelectionRow[] {
  const rows: SelectionRow[] = [];
  const visited = new Set<string>();
  const nodes = new Map(d.nodes.map((node) => [node.node_key, node]));
  const outgoing = (key: string) =>
    d.transitions.filter((edge) => edge.from === key && !edge.rework);

  function visit(key: string, depth: number, branch?: string, group?: string) {
    const node = nodes.get(key);
    if (!node || visited.has(key)) return;
    visited.add(key);
    rows.push({ node, depth, branch, group });
    if (node.kind === 'end' || key === 'END_KEEP') return;

    const edges = outgoing(key);
    if (node.kind === 'parallel_fork') {
      const children = edges
        .map((edge) => nodes.get(edge.to))
        .filter((child) => child !== undefined);
      const join = children.length
        ? outgoing(children[0].node_key)
            .map((edge) => nodes.get(edge.to))
            .find(
              (target) =>
                target?.kind === 'parallel_join' &&
                children.every((child) =>
                  outgoing(child.node_key).some((edge) => edge.to === target.node_key),
                ),
            )
        : undefined;
      if (join) {
        for (const child of children) {
          if (visited.has(child.node_key)) continue;
          visited.add(child.node_key);
          rows.push({ node: child, depth: depth + 1, group: key });
        }
        visit(join.node_key, depth);
        return;
      }
    }
    for (const edge of edges) {
      const branching = edges.length > 1;
      visit(
        edge.to,
        branching ? depth + 1 : depth,
        branching ? transitionLabel(edge, node) : undefined,
      );
    }
  }

  const start = d.nodes.find((node) => node.kind === 'start');
  if (start) visit(start.node_key, 0);
  for (const node of d.nodes) {
    if (!visited.has(node.node_key)) visit(node.node_key, 0, '未连接');
  }
  return rows;
}
