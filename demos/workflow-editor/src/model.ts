import { arrangeChain } from './chain-layout.ts';

export type NodeKind = 'start' | 'task' | 'decision' | 'group' | 'lane' | 'end';
export type FieldType = 'short' | 'long' | 'choice' | 'reference';
export type FieldMode = 'read' | 'record' | 'write';
export type Comparison = 'equals' | 'notEquals' | 'empty';
export type Point = { x: number; y: number };

export interface WorkflowNode {
  id: string;
  kind: NodeKind;
  title: string;
  owner: string;
  formId: string;
  parentId?: string;
}

export interface Transition {
  id: string;
  from: string;
  to: string;
  port: string;
  targetPort?: string;
  title: string;
  condition?: { fieldId: string; operator: Comparison; value: string };
  fallback?: boolean;
  rework?: boolean;
}

export interface Option {
  id: string;
  label: string;
}

export interface FormField {
  id: string;
  label: string;
  type: FieldType;
  mode: FieldMode;
  required: boolean;
  target: string;
  options: Option[];
}

export interface FormDefinition {
  id: string;
  name: string;
  fields: FormField[];
}

export interface Draft {
  version: 1;
  nodes: WorkflowNode[];
  transitions: Transition[];
  forms: FormDefinition[];
  layout: Record<string, Point>;
}

export const nodeKinds: Record<NodeKind, string> = {
  start: '开始', task: '人工办理', decision: '人工决策', group: '并行任务组', lane: '并行任务', end: '结束',
};

export const actions: Option[] = [
  { id: 'keep', label: '留样' }, { id: 'go', label: '确定推进' }, { id: 'drop', label: '淘汰' },
  { id: 'approve', label: '复核通过' }, { id: 'revise', label: '退回指定项' },
];

export const formTargets = [
  { id: 'packaging', label: '包装备注' }, { id: 'description', label: '样品说明' },
];

export function seedDraft(): Draft {
  const condition = (fieldId: string, value: string) => ({ fieldId, value, operator: 'equals' as const });
  const draft: Draft = {
    version: 1,
    nodes: [
      { id: 'pricing', kind: 'start', title: '初筛核价', owner: '核价组', formId: '' },
      { id: 'meeting', kind: 'decision', title: '产品会决策', owner: '产品会登记岗', formId: 'meeting-form' },
      { id: 'keep', kind: 'task', title: '留样待复议', owner: '样品管理', formId: '' },
      { id: 'work', kind: 'group', title: '四岗完善', owner: '协调岗', formId: '' },
      { id: 'bom', kind: 'lane', title: 'BOM 核价', owner: '核价组', parentId: 'work', formId: '' },
      { id: 'quality', kind: 'lane', title: '品控', owner: '品控组', parentId: 'work', formId: '' },
      { id: 'design', kind: 'lane', title: '设计', owner: '设计组', parentId: 'work', formId: '' },
      { id: 'buyer', kind: 'lane', title: '买手资料', owner: '责任买手', parentId: 'work', formId: '' },
      { id: 'review', kind: 'decision', title: '总办复核', owner: '总办', formId: '' },
      { id: 'drop', kind: 'end', title: '淘汰结案', owner: '产品会登记岗', formId: '' },
      { id: 'missing', kind: 'task', title: '补充会议结论', owner: '产品会登记岗', formId: '' },
      { id: 'order', kind: 'end', title: '待下单决策', owner: '赵总', formId: '' },
    ],
    transitions: [
      { id: 'to-meeting', from: 'pricing', to: 'meeting', port: 'forward', title: '提交结论' },
      { id: 'to-keep', from: 'meeting', to: 'keep', port: 'top', title: '留样', condition: condition('decision', 'keep') },
      { id: 'to-work', from: 'meeting', to: 'work', port: 'forward', title: '确定推进', condition: condition('decision', 'go') },
      { id: 'to-drop', from: 'meeting', to: 'drop', port: 'lower-left', title: '淘汰', condition: condition('decision', 'drop') },
      { id: 'to-missing', from: 'meeting', to: 'missing', port: 'lower-right', title: '默认去向', fallback: true },
      { id: 'recall', from: 'keep', to: 'meeting', port: 'back', title: '发起复议', rework: true },
      { id: 'fill', from: 'missing', to: 'meeting', port: 'back', title: '重新决策', rework: true },
      { id: 'join', from: 'work', to: 'review', port: 'forward', title: '必需成果齐备' },
      { id: 'rework', from: 'review', to: 'work', port: 'back', targetPort: 'return', title: '定向退回', condition: condition('action', 'revise'), rework: true },
      { id: 'approve', from: 'review', to: 'order', port: 'lower-right', targetPort: 'top-input', title: '复核通过', condition: condition('action', 'approve') },
    ],
    forms: [{
      id: 'meeting-form', name: '产品会决策表',
      fields: [
        { id: 'sample', label: '样品批次', type: 'reference', mode: 'read', required: false, options: [], target: '' },
        { id: 'decision', label: '会议结论', type: 'choice', mode: 'record', required: true, options: actions.slice(0, 3), target: '' },
        { id: 'opinion', label: '会议意见', type: 'long', mode: 'record', required: false, options: [], target: '' },
        { id: 'packaging', label: '包装备注', type: 'long', mode: 'write', required: false, options: [], target: 'packaging' },
      ],
    }],
    layout: {
      bom: { x: 13, y: 68 }, quality: { x: 13, y: 115 },
      design: { x: 13, y: 162 }, buyer: { x: 13, y: 209 },
    },
  };
  return { ...draft, layout: arrangeChain(draft).layout };
}

export const exampleValues: Record<string, string> = {
  sample: 'SY-0248 · 随行杯 500mL · 初样',
  decision: 'go', opinion: '杯盖结构保持，包装需复核。', packaging: '外盒改为牛皮纸，保留条码位。',
};

export function getConditionFields(draft: Draft, node: WorkflowNode) {
  const choices = draft.forms.find(form => form.id === node.formId)?.fields
    .filter(field => field.type === 'choice') ?? [];
  return [{ id: 'action', label: '办理动作', options: actions }, ...choices];
}

export function matchTransition(draft: Draft, node: WorkflowNode, values: Record<string, string>) {
  const routes = draft.transitions.filter(edge => edge.from === node.id);
  return routes.find(edge => {
    if (edge.fallback) return false;
    const rule = edge.condition;
    if (!rule) return true;
    if (!getConditionFields(draft, node).some(field => field.id === rule.fieldId)) return false;
    const actual = values[rule.fieldId]?.trim() ?? '';
    if (rule.operator === 'empty') return !actual;
    return !!actual && (rule.operator === 'equals' ? actual === rule.value : actual !== rule.value);
  }) ?? routes.find(edge => edge.fallback);
}

export function checkDraft(draft: Draft) {
  const issues: string[] = [];
  const nodes = new Map(draft.nodes.map(node => [node.id, node]));
  const starts = draft.nodes.filter(node => node.kind === 'start');
  const ends = draft.nodes.filter(node => node.kind === 'end');
  if (starts.length !== 1) issues.push('流程需要一个明确的开始节点。');
  if (!ends.length) issues.push('流程需要至少一个结束节点。');
  const visited = new Set<string>();
  const visit = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    draft.transitions.filter(edge => edge.from === id).forEach(edge => visit(edge.to));
  };
  starts.forEach(node => visit(node.id));
  if (ends.length && !ends.some(node => visited.has(node.id))) issues.push('没有可达的结束节点。');
  const ancestors = new Set<string>();
  const checked = new Set<string>();
  const hasUnmarkedLoop = (id: string): boolean => {
    if (ancestors.has(id)) return true;
    if (checked.has(id)) return false;
    ancestors.add(id);
    const loop = draft.transitions.filter(edge => edge.from === id && !edge.rework).some(edge => hasUnmarkedLoop(edge.to));
    ancestors.delete(id);
    checked.add(id);
    return loop;
  };
  if (draft.nodes.some(node => hasUnmarkedLoop(node.id))) issues.push('流程存在回路。需要回到前序节点时，请标记为人工退回。');
  draft.nodes.forEach(node => {
    const outgoing = draft.transitions.filter(edge => edge.from === node.id);
    if (node.kind !== 'lane' && !visited.has(node.id)) issues.push(`「${node.title}」尚未连到流程。`);
    if (node.kind === 'end' && outgoing.length) issues.push(`「${node.title}」是结束节点，不能有出口。`);
    if (node.kind !== 'end' && node.kind !== 'lane' && !outgoing.length) issues.push(`「${node.title}」尚未设置出口。`);
    if (node.kind === 'decision' && outgoing.filter(edge => edge.fallback).length > 1) {
      issues.push(`「${node.title}」只能设置一个默认去向。`);
    }
    if (node.kind === 'decision' && outgoing.some(edge => !edge.fallback && !edge.condition)) {
      issues.push(`「${node.title}」存在未配置条件的出口。`);
    }
    if (node.kind === 'decision' && outgoing.some(edge => edge.condition && edge.condition.fieldId !== 'action')
      && !outgoing.some(edge => edge.fallback)) issues.push(`「${node.title}」使用表单分支，需要设置默认去向。`);
  });
  draft.transitions.forEach(edge => {
    const source = nodes.get(edge.from);
    if (!source || !nodes.has(edge.to)) {
      issues.push(`连线「${edge.title}」缺少起止节点。`);
      return;
    }
    const rule = edge.condition;
    if (!edge.fallback && rule) {
      const field = getConditionFields(draft, source).find(item => item.id === rule.fieldId);
      if (!field || (rule.operator !== 'empty' && !field.options.some(option => option.id === rule.value))) {
        issues.push(`连线「${edge.title}」引用了不可用的条件字段或选项。`);
      }
    }
  });
  return issues;
}

export const storageKey = 'senche-workflow-editor-demo-v1';

export function readDraft(): Draft {
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const draft = JSON.parse(raw);
      if (draft?.version === 1 && Array.isArray(draft.nodes) && Array.isArray(draft.forms)
        && Array.isArray(draft.transitions) && draft.layout) return draft as Draft;
    }
  } catch (error) {
    console.info('无法读取本地原型草稿', error);
  }
  return seedDraft();
}
