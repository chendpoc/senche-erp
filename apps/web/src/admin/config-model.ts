// Daily assignments and internal forms share the active business role options.
export const workflowRoles = [
  { value: 'warehouse_manager', label: '内部管理员' },
  { value: 'internal_buyer', label: '内部买手' },
];

export interface ConfigField {
  field_key: string;
  label: string;
  type:
    | 'short_text'
    | 'long_text'
    | 'number'
    | 'decimal'
    | 'date'
    | 'select'
    | 'multi_select'
    | 'image'
    | 'file'
    | 'reference';
  storage_target: string;
  excel_column_key: string;
  validation?: {
    required?: boolean;
    placeholder?: string;
    min?: number;
    max?: number;
    options?: string[];
  };
  reference?: 'biz_category' | 'biz_shelf' | 'biz_supplier' | 'sys_user';
  conditional_rules?: {
    when: {
      field: string;
      op: 'equals' | 'notEquals' | 'in' | 'empty' | 'gt' | 'lt';
      value?: unknown;
    };
    visible?: boolean;
    required?: boolean;
  }[];
}
export interface ConfigNode {
  node_key: string;
  title: string;
  kind: 'start' | 'task' | 'approval' | 'decision' | 'parallel_fork' | 'parallel_join' | 'end';
  stage_code: string;
  information_tab?: string;
  assignee_policy: {
    kind: 'owner' | 'role' | 'department_head' | 'user' | 'category_role';
    id?: string;
    routes?: Record<string, string>;
  };
  form_version_id?: string | null;
  receipt_form_version_id?: string;
  inspection_form_version_id?: string;
  category_forms?: Record<string, string>;
  form_bindings?: {
    scope: 'sample';
    title: string;
    role_id: string;
    required: boolean;
    form_version_id: string;
  }[];
  allowed_actions: ('submit' | 'approve' | 'reject' | 'supplement' | 'update')[];
  field_permissions: Record<
    string,
    'hidden' | 'readonly' | 'editable' | 'fill_once' | 'supplement_only'
  >;
  role_permissions?: Record<
    string,
    Record<string, 'hidden' | 'readonly' | 'editable' | 'fill_once' | 'supplement_only'>
  >;
  layout?: { x: number; y: number };
  auto_advance_when_complete?: boolean;
}
export interface ConfigTransition {
  from: string;
  to: string;
  label?: string;
  when?: {
    field: string;
    op: 'equals' | 'notEquals' | 'in' | 'empty' | 'gt' | 'lt';
    value?: unknown;
  };
  fallback?: boolean;
  rework?: boolean;
}
export interface WorkflowDraft {
  nodes: ConfigNode[];
  transitions: ConfigTransition[];
}
export interface PublishedForm {
  schemaId?: string;
  id: string;
  name: string;
  number: number;
  snapshot: { fields: ConfigField[] };
}
export interface ValidationIssue {
  message: string;
  nodeKey?: string;
}

export const fieldTypeLabels: Record<ConfigField['type'], string> = {
  short_text: '单行文本',
  long_text: '多行文本',
  number: '整数',
  decimal: '小数',
  date: '日期',
  select: '单选下拉',
  multi_select: '多选下拉',
  image: '图片上传',
  file: '附件上传',
  reference: '业务关联选择',
};
export const nodeKindLabels: Record<ConfigNode['kind'], string> = {
  start: '开始节点',
  task: '办理节点',
  approval: '审核节点',
  decision: '决策节点',
  parallel_fork: '并行开始',
  parallel_join: '并行汇合',
  end: '结束节点',
};
export const actionLabels = {
  submit: '提交到下一步',
  approve: '审核通过',
  reject: '退回',
  supplement: '仅补录空项',
  update: '允许修改已填内容',
} as const;
export const permissionLabels = {
  editable: '可编辑',
  fill_once: '仅首次填写',
  supplement_only: '仅空位补录',
  readonly: '只读查看',
  hidden: '隐藏',
} as const;

export function createField(type: ConfigField['type'], existing: ConfigField[]): ConfigField {
  const key = `field_${crypto.randomUUID().replaceAll('-', '_')}`,
    index = existing.filter((field) => field.type === type).length + 1;
  return {
    field_key: key,
    label: index > 1 ? `${fieldTypeLabels[type]}${index}` : fieldTypeLabels[type],
    type,
    storage_target: 'extra:' + key,
    excel_column_key: key,
    validation: {
      required: false,
      placeholder: '',
      ...(['select', 'multi_select'].includes(type) ? { options: ['选项一', '选项二'] } : {}),
    },
    ...(type === 'reference' ? { reference: 'biz_supplier' } : {}),
  };
}
export function createNode(kind: ConfigNode['kind'], nodes: ConfigNode[]): ConfigNode {
  const key = `node_${crypto.randomUUID()}`;
  return {
    node_key: key,
    title: nodeKindLabels[kind].replace('节点', ''),
    kind,
    stage_code: key,
    assignee_policy: { kind: 'owner' },
    allowed_actions:
      kind === 'task' ? ['submit'] : kind === 'approval' || kind === 'decision' ? ['approve'] : [],
    field_permissions: {},
    layout: nextNodePosition(nodes),
  };
}
export function createWorkflowDraft(): WorkflowDraft {
  const start = createNode('start', []),
    task = createNode('task', [start]),
    end = createNode('end', [start, task]);
  return {
    nodes: [start, task, end],
    transitions: [
      { from: start.node_key, to: task.node_key, fallback: true },
      { from: task.node_key, to: end.node_key, fallback: true },
    ],
  };
}

export function nextNodePosition(nodes: ConfigNode[]) {
  return {
    x: nodes.length ? Math.max(...nodes.map((node) => node.layout?.x ?? 40)) + 280 : 40,
    y: 60,
  };
}
export function layoutWorkflow(draft: WorkflowDraft): WorkflowDraft {
  const depths = new Map(draft.nodes.map((node) => [node.node_key, 0]));
  const edges = draft.transitions.filter((edge) => !edge.rework);
  for (let pass = 0; pass < draft.nodes.length; pass++) {
    let changed = false;
    for (const edge of edges) {
      const from = depths.get(edge.from),
        to = depths.get(edge.to);
      if (from === undefined || to === undefined || to >= from + 1) continue;
      depths.set(edge.to, from + 1);
      changed = true;
    }
    if (!changed) break;
  }
  const groups = new Map<number, string[]>();
  for (const node of draft.nodes) {
    const depth = depths.get(node.node_key) ?? 0;
    groups.set(depth, [...(groups.get(depth) ?? []), node.node_key]);
  }
  return {
    ...draft,
    nodes: draft.nodes.map((node) => {
      const depth = depths.get(node.node_key) ?? 0;
      return {
        ...node,
        layout: {
          x: 40 + depth * 280,
          y: 50 + (groups.get(depth)?.indexOf(node.node_key) ?? 0) * 180,
        },
      };
    }),
  };
}
function reachable(draft: WorkflowDraft) {
  const start = draft.nodes.find((node) => node.kind === 'start');
  if (!start) return new Set<string>();
  const seen = new Set<string>(),
    pending = [start.node_key];
  while (pending.length) {
    const current = pending.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    pending.push(
      ...draft.transitions
        .filter((edge) => !edge.rework && edge.from === current)
        .map((edge) => edge.to),
    );
  }
  return seen;
}
export function validateWorkflow(draft: WorkflowDraft, forms: PublishedForm[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [],
    starts = draft.nodes.filter((node) => node.kind === 'start'),
    ends = draft.nodes.filter((node) => node.kind === 'end');
  if (starts.length !== 1) issues.push({ message: '必须有且仅有一个「开始」节点' });
  if (!ends.length) issues.push({ message: '至少包含一个「结束」节点' });
  const published = new Map(forms.map((form) => [form.id, form]));
  for (const node of draft.nodes) {
    if (['task', 'approval'].includes(node.kind) && !node.form_version_id)
      issues.push({ message: `「${node.title}」节点尚未挂载表单`, nodeKey: node.node_key });
    if (node.form_version_id && !published.has(node.form_version_id))
      issues.push({
        message: `「${node.title}」挂载的表单尚未发布或已归档`,
        nodeKey: node.node_key,
      });
    if (['task', 'approval'].includes(node.kind) && !node.allowed_actions.length)
      issues.push({ message: `「${node.title}」尚未配置允许动作`, nodeKey: node.node_key });
    if (
      node.kind !== 'end' &&
      !draft.transitions.some((edge) => !edge.rework && edge.from === node.node_key)
    )
      issues.push({ message: `「${node.title}」缺少流向下一节点的连线`, nodeKey: node.node_key });
    if (node.kind === 'start' && draft.transitions.some((edge) => edge.to === node.node_key))
      issues.push({ message: '开始节点不能有进入连线', nodeKey: node.node_key });
    if (node.kind === 'end' && draft.transitions.some((edge) => edge.from === node.node_key))
      issues.push({ message: `「${node.title}」结束节点不能有流出连线`, nodeKey: node.node_key });
  }
  const seen = reachable(draft);
  for (const node of draft.nodes.filter((node) => !seen.has(node.node_key)))
    issues.push({ message: `「${node.title}」是未连接的孤立节点`, nodeKey: node.node_key });
  for (const edge of draft.transitions) {
    const from = draft.nodes.find((node) => node.node_key === edge.from),
      to = draft.nodes.find((node) => node.node_key === edge.to);
    if (!from || !to || edge.from === edge.to)
      issues.push({ message: '存在目标无效的连线，请删除后重新连接', nodeKey: from?.node_key });
    if (edge.rework && from && to && (from.layout?.x ?? 0) < (to.layout?.x ?? 0))
      issues.push({ message: `「${from.title}」只能退回到前置节点`, nodeKey: from.node_key });
    if (!edge.rework && from && from.kind === 'decision' && !edge.when && !edge.fallback)
      issues.push({
        message: `「${from.title}」的条件分支需要配置条件或设为默认流向`,
        nodeKey: from.node_key,
      });
  }
  return issues;
}
export function removeNode(draft: WorkflowDraft, key: string): WorkflowDraft {
  return {
    nodes: draft.nodes.filter((node) => node.node_key !== key),
    transitions: draft.transitions.filter((edge) => edge.from !== key && edge.to !== key),
  };
}
