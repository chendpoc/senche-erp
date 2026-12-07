import { buildFormSubmission, parseSchema, type BusinessValues, type FormSchema } from '../../../apps/miniprogram/utils/form-schema.ts';

export type Kind = 'start' | 'task' | 'decision' | 'approval' | 'group' | 'lane' | 'end';
type Operator = 'equals' | 'notEquals' | 'empty';
type Mode = 'read' | 'record' | 'write';
type FieldType = 'short' | 'long' | 'choice' | 'reference';
type Node = { id: string; kind: Kind; title: string; owner: string; formId: string; parentId?: string; candidateIds?: string[] };
type Field = {
  id: string; label: string; type: FieldType; mode: Mode; required: boolean; target: string;
  options: { id: string; label: string }[];
};
type Route = {
  id: string; from: string; to: string; title: string; port: string; targetPort?: string;
  condition?: { fieldId: string; operator: Operator; value: string };
  fallback?: boolean; rework?: boolean;
};
type RouteCondition = NonNullable<Route['condition']>;
export type Definition = {
  version: 1; nodes: Node[]; transitions: Route[];
  forms: { id: string; name: string; fields: Field[] }[];
  portableForms?: { nodeId: string; datasetId?: string; schema: FormSchema }[];
  layout: Record<string, { x: number; y: number }>;
};

export class WorkflowError extends Error {
  readonly code: string;
  constructor(message: string, code = 'WORKFLOW_INVALID') {
    super(message);
    this.code = code;
  }
}

export function requireThat(condition: unknown, message: string, code?: string): asserts condition {
  if (!condition) throw new WorkflowError(message, code);
}

export function object(value: unknown): Record<string, unknown> {
  requireThat(value !== null && typeof value === 'object' && !Array.isArray(value), '请提交有效的对象。');
  return value as Record<string, unknown>;
}

export function id(value: unknown) {
  requireThat(typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,95}$/i.test(value)
    && !['constructor', 'prototype'].includes(value), '标识无效。');
  return value;
}

export function text(value: unknown, max = 120, allowEmpty = false) {
  requireThat(typeof value === 'string' && value.length <= max && (allowEmpty || !!value.trim()), '文本字段无效。');
  return value.trim();
}

function items<T>(value: unknown, limit: number, parse: (item: Record<string, unknown>) => T) {
  requireThat(Array.isArray(value) && value.length <= limit, '流程元素数量超过限制。');
  return value.map(item => parse(object(item)));
}

function oneOf<T extends string>(value: unknown, choices: readonly T[]): T {
  const match = choices.find(choice => choice === value);
  requireThat(match, '存在不支持的流程元素或操作。');
  return match;
}

const portIds = ['forward', 'top', 'back', 'lower-left', 'lower-right', 'input', 'return', 'top-input'] as const;

export function parseDefinition(input: unknown): Definition {
  const value = object(input);
  requireThat(value.version === 1, '流程版本格式无效。');
  const nodes = items(value.nodes, 60, item => {
    const kind = oneOf(item.kind, ['start', 'task', 'decision', 'approval', 'group', 'lane', 'end'] as const);
    const title = text(item.title);
    let candidateIds: string[] | undefined;
    if (item.candidateIds !== undefined) {
      requireThat(kind === 'approval' && Array.isArray(item.candidateIds) && item.candidateIds.length <= 100,
        `「${title}」的审核候选人配置无效，最多可选 100 位。`);
      candidateIds = item.candidateIds.map(id);
      requireThat(new Set(candidateIds).size === candidateIds.length, `「${title}」的审核候选人重复。`);
    }
    return { id: id(item.id), kind, title, owner: text(item.owner, 80, true), formId: item.formId === '' ? '' : id(item.formId),
      ...(item.parentId === undefined ? {} : { parentId: id(item.parentId) }),
      ...(candidateIds ? { candidateIds } : {}) };
  });
  const forms = items(value.forms, 12, item => ({
    id: id(item.id), name: text(item.name), fields: items(item.fields, 24, field => {
      const mode = oneOf(field.mode, ['read', 'record', 'write'] as const);
      const type = oneOf(field.type, ['short', 'long', 'choice', 'reference'] as const);
      requireThat(typeof field.required === 'boolean', '必填设置无效。');
      requireThat(type !== 'reference' || mode === 'read', '样品引用仅可只读展示。');
      return {
        id: id(field.id), label: text(field.label), type, mode, required: field.required,
        target: mode === 'write' ? oneOf(field.target, ['packaging', 'description'] as const) : '',
        options: items(field.options, 24, option => ({ id: id(option.id), label: text(option.label) })),
      };
    }),
  }));
  const transitions = items(value.transitions, 160, item => {
    const rule = item.condition === undefined ? undefined : object(item.condition);
    requireThat(item.fallback === undefined || typeof item.fallback === 'boolean', '默认去向设置无效。');
    requireThat(item.rework === undefined || typeof item.rework === 'boolean', '退回设置无效。');
    return {
      id: id(item.id), from: id(item.from), to: id(item.to), title: text(item.title),
      port: oneOf(item.port, portIds),
      ...(item.targetPort === undefined ? {} : { targetPort: oneOf(item.targetPort, portIds) }),
      ...(rule ? { condition: {
        fieldId: typeof rule.fieldId === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(rule.fieldId) ? rule.fieldId : id(rule.fieldId), operator: oneOf(rule.operator, ['equals', 'notEquals', 'empty'] as const),
        value: text(rule.value, 96, true),
      } } : {}),
      ...(item.fallback ? { fallback: true } : {}),
      ...(item.rework ? { rework: true } : {}),
    };
  });
  const portableForms = value.portableForms === undefined ? undefined : items(value.portableForms, 60, entry => {
    try {
      return { nodeId: id(entry.nodeId), schema: parseSchema(entry.schema), ...(entry.datasetId === undefined ? {} : { datasetId: id(entry.datasetId) }) };
    } catch (error) {
      throw new WorkflowError(error instanceof Error ? error.message : '关联表单无效。');
    }
  });
  const positions = object(value.layout);
  const layout = Object.fromEntries(nodes.map(node => {
    const point = object(positions[node.id]);
    const { x, y } = point;
    requireThat(typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 20000
      && typeof y === 'number' && Number.isFinite(y) && Math.abs(y) <= 20000, '画布坐标无效。');
    return [node.id, { x, y }] as const;
  }));
  return { version: 1, nodes, transitions, forms, layout, ...(portableForms ? { portableForms } : {}) };
}

function unique(entities: { id: string }[]) {
  requireThat(new Set(entities.map(entity => entity.id)).size === entities.length, '节点、表单、字段或连线标识重复。');
}

function matchesCondition(rule: RouteCondition, actual: string) {
  if (rule.operator === 'empty') return !actual;
  if (rule.operator === 'equals') return Boolean(actual) && actual === rule.value;
  return Boolean(actual) && actual !== rule.value;
}

function forwardReach(start: string, transitions: Route[], blocked?: string) {
  const reached = new Set<string>();
  function visit(nodeId: string) {
    if (reached.has(nodeId) || nodeId === blocked) return;
    reached.add(nodeId);
    transitions.filter(edge => edge.from === nodeId && !edge.rework).forEach(edge => visit(edge.to));
  }
  visit(start);
  return reached;
}

export function validatePublished(definition: Definition) {
  const { nodes, transitions, forms } = definition;
  const map = new Map(nodes.map(node => [node.id, node]));
  unique(nodes);
  unique(forms);
  unique(transitions);
  const bindings = definition.portableForms ?? [];
  for (const node of nodes) {
    const group = bindings.filter(binding => binding.nodeId === node.id);
    if (group.length < 2) continue;
    requireThat(group.every(binding => binding.datasetId), '绑定多张表单时需要为每张表单指定数据集。');
    requireThat(new Set(group.map(binding => binding.datasetId)).size === group.length, '同一节点的数据集不能重复。');
    const fields = group.flatMap(binding => binding.schema.fields);
    requireThat(new Set(fields.map(field => field.key)).size === fields.length, '同一节点的表单字段键不能重复。');
    // Validate the exact composed schema that the mini-program will render.
    parseSchema(nodeForm(definition, node));
  }
  const datasets = new Map<string, string>();
  for (const binding of bindings) {
    if (!binding.datasetId) continue;
    const signature = JSON.stringify(binding.schema);
    requireThat(!datasets.has(binding.datasetId) || datasets.get(binding.datasetId) === signature, '同一流程版本的数据集需要使用同一份表单定义。');
    datasets.set(binding.datasetId, signature);
  }
  for (const { nodeId, schema } of bindings) {
    const node = map.get(nodeId);
    requireThat(node && ['task', 'decision', 'lane'].includes(node.kind) && !node.formId, '发布表单仅可关联办理节点，且不能与原表单同时使用。');
    const fields = schema.fields.flatMap(field => field.type === 'repeat' ? [field, ...field.columns] : [field]);
    requireThat(schema.fields.length && fields.every(field => field.key !== 'action'), '发布表单需要字段，action 是系统保留键。');
    requireThat(fields.every(field => field.type !== 'file'), '当前业务发布不支持附件字段。');
  }
  const starts = nodes.filter(node => node.kind === 'start');
  requireThat(starts.length === 1, '流程需要一个开始节点。');
  forms.forEach(form => {
    unique(form.fields);
    const writes = form.fields.filter(field => field.mode === 'write');
    requireThat(new Set(writes.map(field => field.target)).size === writes.length, '同一表单不能重复写回同一字段。');
    form.fields.forEach(field => {
      unique(field.options);
      requireThat(field.id !== 'action' && (field.type !== 'choice' || field.options.length > 0), '字段标识或选项无效。');
    });
  });

  transitions.forEach(edge => {
    const from = map.get(edge.from);
    const target = map.get(edge.to);
    requireThat(from && target && from.id !== target.id && from.kind !== 'end' && from.kind !== 'lane'
      && target.kind !== 'start' && target.kind !== 'lane', `「${edge.title}」的连接无效。`);
    requireThat(!edge.fallback || !edge.condition, '默认去向不能配置匹配条件。');
    requireThat(!edge.rework || from.kind === 'decision' || from.kind === 'task', '退回必须由人工节点发起。');
    const rule = edge.condition;
    requireThat(rule?.fieldId !== 'action' || rule.operator === 'equals', '办理选项仅支持等于条件。');
    requireThat(!edge.rework || (rule?.fieldId === 'action' && rule.operator === 'equals') ||
      (!rule && transitions.filter(candidate => candidate.from === edge.from).length === 1), '有多个出口时，退回连线需要绑定办理选项。');
    if (rule && rule.fieldId !== 'action') {
      const field = forms.find(form => form.id === from.formId)?.fields.find(entry => entry.id === rule.fieldId);
      const portable = bindings.filter(binding => binding.nodeId === from.id).flatMap(binding => binding.schema.fields).find(entry => entry.key === rule.fieldId);
      const allowedPortable = portable && (portable.type === 'select' || portable.type === 'radio')
        && (rule.operator === 'empty' ? !portable.required : portable.options?.some(entry => entry.value === rule.value));
      requireThat(allowedPortable || (field && field.type === 'choice' && field.mode !== 'read'
        && (rule.operator === 'empty' ? !field.required : field.options.some(entry => entry.id === rule.value))), '分支引用了无效的表单选项。');
    }
  });

  nodes.forEach(node => {
    const outgoing = transitions.filter(edge => edge.from === node.id);
    const lanes = nodes.filter(lane => lane.parentId === node.id);
    const form = forms.find(entry => entry.id === node.formId);
    requireThat(!node.formId || form && ['task', 'decision', 'lane'].includes(node.kind), '节点的表单绑定无效。');
    requireThat(node.kind === 'lane' ? map.get(node.parentId ?? '')?.kind === 'group' : !node.parentId, '并行子任务归属无效。');
    requireThat(node.kind !== 'group' || (lanes.length > 0 && outgoing.length === 1 && !outgoing[0].condition && !outgoing[0].rework), '并行组需要子任务及一个汇合出口。');
    if (node.kind === 'approval') {
      requireThat(node.candidateIds?.length, `「${node.title}」至少需要一位审核候选人。`);
      requireThat(outgoing.length === 1 && !outgoing[0].condition && !outgoing[0].rework && !outgoing[0].fallback,
        `「${node.title}」需要一条直接流转的审核通过出口。`);
    }
    requireThat(node.kind === 'end' || node.kind === 'lane' || outgoing.length > 0, `「${node.title}」缺少出口。`);
    requireThat(outgoing.filter(edge => edge.fallback).length <= 1, '每个节点至多有一个默认去向。');
    requireThat(node.kind !== 'decision' || outgoing.every(edge => edge.fallback || edge.condition), '决策节点需要配置每条出口条件。');
    requireThat(outgoing.length <= 1 || outgoing.every(edge => edge.fallback || edge.condition), '多出口节点不能使用无条件连线。');
    const rules = outgoing.flatMap(edge => edge.condition ? [edge.condition] : []);
    const manual = rules.filter(rule => rule.fieldId === 'action');
    if (manual.length) {
      requireThat(manual.length === outgoing.length, `「${node.title}」使用办理按钮时，每条出口都要配置为办理按钮。`);
      requireThat(manual.every(rule => rule.value) && new Set(manual.map(rule => rule.value)).size === manual.length,
        `「${node.title}」的办理选项不能留空或重复。`);
    } else if (rules.length) {
      requireThat(outgoing.some(edge => edge.fallback), '表单条件节点需要默认去向。');
      const fieldId = rules[0].fieldId;
      requireThat(rules.every(rule => rule.fieldId === fieldId), `「${node.title}」的表单分支应使用同一个字段。`);
      const portable = bindings.filter(binding => binding.nodeId === node.id).flatMap(binding => binding.schema.fields).find(field => field.key === fieldId);
      const choices = portable?.type === 'select' || portable?.type === 'radio' ? portable.options?.map(choice => choice.value)
        : form?.fields.find(field => field.id === fieldId)?.options.map(choice => choice.id);
      requireThat(['', ...(choices ?? [])].every(value => rules.filter(rule => matchesCondition(rule, value)).length <= 1),
        `「${node.title}」的表单分支条件重叠。`);
    }
  });

  const reached = forwardReach(starts[0].id, transitions);
  for (const edge of transitions) {
    if (edge.rework && map.get(edge.to)?.kind === 'group') {
      requireThat(reached.has(edge.to) && !forwardReach(starts[0].id, transitions, edge.to).has(edge.from),
        `「${edge.title}」须退回办理此节点之前已完成的并行组。`);
    }
  }
  requireThat(nodes.every(node => node.kind === 'lane' || reached.has(node.id))
    && nodes.some(node => node.kind === 'end' && reached.has(node.id)), '存在不可达节点或缺少可达的结束节点。');
  const stack = new Set<string>();
  const checked = new Set<string>();
  const checkCycle = (key: string) => {
    requireThat(!stack.has(key), '自动连线不能构成回路。');
    if (checked.has(key)) return;
    stack.add(key);
    transitions.filter(edge => edge.from === key && !edge.rework).forEach(edge => checkCycle(edge.to));
    stack.delete(key);
    checked.add(key);
  };
  nodes.forEach(node => checkCycle(node.id));
}

export function nodeForm(definition: Definition, node: Node): FormSchema | null {
  const bindings = definition.portableForms?.filter(binding => binding.nodeId === node.id) ?? [];
  if (bindings.length === 1) return bindings[0].schema;
  if (bindings.length > 1) return {
    schemaVersion: 1, id: node.id, title: node.title, description: '',
    fields: bindings.flatMap((binding, index) => binding.schema.fields.map((field, position) => ({
      ...field, id: `binding-${index}-${position}`,
    }))),
  };
  const legacy = definition.forms.find(form => form.id === node.formId);
  if (!legacy) return null;
  return {
    schemaVersion: 1, id: legacy.id.slice(0, 64), title: legacy.name.slice(0, 80), description: '',
    fields: legacy.fields.filter(field => field.mode !== 'read').map((field, index) => ({
      id: `field-${index + 1}`, key: `field_${index + 1}`, label: field.label.slice(0, 80),
      type: field.type === 'choice' ? 'select' : field.type === 'long' ? 'textarea' : 'text',
      required: field.required, width: 'full',
      ...(field.type === 'choice' ? { options: field.options.map((option, index) => ({ label: option.label.slice(0, 80), value: `option-${index + 1}` })) } : {}),
    })),
  };
}

export function nodeActions(definition: Definition, nodeId: string) {
  return definition.transitions.filter(edge => edge.from === nodeId).flatMap(edge => {
    const rule = edge.condition;
    if (rule?.fieldId === 'action' && rule.operator === 'equals') return [{ edge, value: rule.value, usesAction: true }];
    if (edge.rework && !rule) return [{ edge, value: `return-${edge.id}`, usesAction: false }];
    return [];
  });
}

export function runtimeValues(definition: Definition, node: Node, argument: Record<string, unknown>) {
  const schema = nodeForm(definition, node);
  requireThat((argument.formId ?? '') === (schema?.id ?? ''), '表单已变化，请刷新后重试。', 'WORKFLOW_CONFLICT');
  const values = object(argument.values ?? {});
  requireThat(!Object.hasOwn(values, 'action'), '请使用节点的办理选项。');
  const actionOptions = nodeActions(definition, node.parentId ?? node.id);
  const selected = actionOptions.find(option => option.value === argument.selectedAction);
  requireThat(actionOptions.length ? selected : argument.selectedAction === undefined, '请选择有效的办理选项。');
  const action = selected?.usesAction ? selected.value : undefined;
  const bound = definition.portableForms?.some(binding => binding.nodeId === node.id);
  if (bound) return { ...values, ...(action === undefined ? {} : { action }) };
  const legacy = definition.forms.find(form => form.id === node.formId)?.fields.filter(field => field.mode !== 'read') ?? [];
  requireThat(Object.keys(values).every(key => schema?.fields.some(field => field.key === key)), '提交包含未授权字段。');
  const entries = legacy.flatMap((field, index) => {
    const key = `field_${index + 1}`;
    if (!Object.hasOwn(values, key)) return [];
    if (field.type !== 'choice') return [[field.id, values[key]] as const];
    const option = field.options.find((_, optionIndex) => `option-${optionIndex + 1}` === values[key]);
    requireThat(option, '表单选项不存在。');
    return [[field.id, option.id] as const];
  });
  return { ...Object.fromEntries(entries), ...(action === undefined ? {} : { action }) };
}

export function collectValues(definition: Definition, node: Node, input: unknown) {
  const values = object(input);
  const bindings = definition.portableForms?.filter(binding => binding.nodeId === node.id) ?? [];
  const schema = bindings.length ? nodeForm(definition, node) : null;
  if (schema) {
    requireThat(Object.keys(values).every(key => key === 'action' || schema.fields.some(field => field.key === key)), '提交包含未授权字段。');
    const checked = buildFormSubmission(schema, values);
    requireThat(checked.submission, checked.errors ? Object.values(checked.errors)[0] : '表单值无效。');
    const records = checked.submission.values;
    const route: Record<string, string> = Object.fromEntries(Object.entries(records).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    if (values.action !== undefined) route.action = text(values.action, 96, true);
    const datasetRows = bindings.flatMap(binding => binding.datasetId ? [{
      datasetId: binding.datasetId, formId: binding.schema.id,
      values: Object.fromEntries(binding.schema.fields.filter(field => Object.hasOwn(records, field.key))
        .map(field => [field.key, records[field.key]])),
    }] : []);
    return { values: route, records, datasetRows, writes: {} as Record<string, string> };
  }
  const fields = definition.forms.find(form => form.id === node.formId)?.fields.filter(field => field.mode !== 'read') ?? [];
  requireThat(Object.keys(values).every(key => key === 'action' || fields.some(field => field.id === key)), '提交包含未授权字段。');
  const result: Record<string, string> = Object.create(null);
  const records: BusinessValues = Object.create(null);
  const writes: Record<string, string> = Object.create(null);
  if (values.action !== undefined) result.action = text(values.action, 96, true);
  for (const field of fields) {
    const supplied = Object.hasOwn(values, field.id);
    const value = supplied ? text(values[field.id], 1000, true) : '';
    requireThat(!field.required || value, `请填写「${field.label}」。`);
    requireThat(field.type !== 'choice' || !value || field.options.some(option => option.id === value), '表单选项不存在。');
    if (!supplied) continue;
    result[field.id] = value;
    if (field.mode === 'write') writes[field.target] = value;
    else records[field.id] = value;
  }
  return { values: result, records, writes };
}

export function chooseRoute(definition: Definition, nodeId: string, values: Record<string, string>) {
  const outgoing = definition.transitions.filter(edge => edge.from === nodeId);
  return outgoing.find(edge => {
    if (edge.fallback) return false;
    if (!edge.condition) return true;
    return matchesCondition(edge.condition, values[edge.condition.fieldId] ?? '');
  }) ?? outgoing.find(edge => edge.fallback);
}
