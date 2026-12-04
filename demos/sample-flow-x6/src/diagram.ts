import { flowNodes, isFlowNode, links, nodeWidth, orderLinks, positions, type FlowNode, type NodePresentation } from './flow.ts';
import { demoSamples, type Sample } from './sample.ts';
import { nodeBindingStorageKey, parseNodeBindings } from './form-designer/library.ts';

export const workflowKinds = {
  start: '开始', task: '办理', approval: '任一人审核', decision: '决策', group: '并行组', lane: '并行任务', end: '结束', reference: '仅作图示',
} as const;
export type WorkflowKind = keyof typeof workflowKinds;
export type LinkRoute = 'always' | 'action' | 'choice' | 'empty' | 'fallback' | 'reference';
export type DiagramNode = {
  id: string; x: number; y: number; title?: string; subtitle?: string; kind?: WorkflowKind; parentId?: string; candidateIds?: string[];
};
export type DiagramLink = { from: string; to: string; label?: string; route?: LinkRoute; field?: string; value?: string; rework?: boolean };

const linkRoutes: readonly LinkRoute[] = ['always', 'action', 'choice', 'empty', 'fallback', 'reference'];
export type Diagram = { nodes: DiagramNode[]; links: DiagramLink[] };

const storageKey = 'senche.sample-flow.diagram.v1';
const templateRevision = 3;
const minimumGap = nodeWidth + 8;
const reference = flowNodes(demoSamples[0]);
const retiredOrderNodes = new Map([
  ['orderReview', { title: '专人审核', sub: '审核合同和价格' }],
  ['orderSend', { title: '待下单', sub: '责任买手发出订货单' }],
  ['orderHistory', { title: '已下单', sub: '订货历史与通知' }],
]);
const retiredOrderLinks = new Set(['orderDraft-orderReview', 'orderReview-orderSend', 'orderSend-orderHistory']);
const previousOrderTitles = new Map([['orderPrepare', '完善五类资料'], ['orderDraft', '新增订货记录']]);

export const edgeId = ({ from, to }: DiagramLink) => `${from}-${to}`;

export const defaultDiagram: Diagram = {
  nodes: Object.entries(positions).map(([id, [x, y]]) => ({ id, x, y })),
  links: links.map(([from, to]) => ({ from, to })),
};

export function extendOrderDiagram(diagram: Diagram): Diagram {
  if (!diagram.nodes.some(node => node.id === 'confirmed') || diagram.nodes.some(node => node.id === 'orderPrepare')) return diagram;
  const right = Math.max(...diagram.nodes.map(node => node.x));
  const shift = Math.max(0, right + minimumGap - positions.orderPrepare[0]);
  const orderNodes = new Set<string>(orderLinks.map(([, to]) => to));
  return {
    nodes: [...diagram.nodes, ...defaultDiagram.nodes.filter(node => orderNodes.has(node.id))
      .map(node => ({ ...node, x: node.x + shift }))],
    links: [...diagram.links, ...orderLinks.map(([from, to]) => ({ from, to }))],
  };
}

export function nodeTitle(node: DiagramNode) {
  return node.title?.trim() || (isFlowNode(node.id) ? reference[node.id].title : retiredOrderNodes.get(node.id)?.title ?? '未命名节点');
}

export function nodeSubtitle(node: DiagramNode) {
  return node.subtitle ?? (isFlowNode(node.id) ? reference[node.id].sub : retiredOrderNodes.get(node.id)?.sub ?? '');
}

export function diagramNodeView(node: DiagramNode, states: Record<FlowNode, NodePresentation> | undefined, editing: boolean): NodePresentation {
  const base = isFlowNode(node.id) ? reference[node.id] : undefined;
  const state = !editing && isFlowNode(node.id) ? states?.[node.id] : undefined;
  return {
    title: nodeTitle(node),
    sub: nodeSubtitle(node),
    icon: base?.icon ?? 'layers',
    status: state?.status ?? (editing && node.kind ? workflowKinds[node.kind] : base ? '节点' : '自定义'),
    tone: state?.tone ?? 'waiting',
  };
}

export function diagramLinkState(link: DiagramLink, states: Record<FlowNode, NodePresentation> | undefined, sample?: Sample) {
  const { from, to } = link;
  if (!isFlowNode(from) || !isFlowNode(to) || !links.some(([source, target]) => source === from && target === to) || !sample || !states) {
    return { reached: false, flowing: false };
  }
  const decisions = sample.product?.decisions ?? [];
  const chosen = from === 'decision' ? decisions[0]?.outcome === to : from === 'retained' ? decisions[1]?.outcome === to : undefined;
  const reached = chosen ?? (states[from].tone !== 'waiting' && states[to].tone !== 'waiting');
  return { reached, flowing: reached && states[to].tone === 'active' };
}

export function linkProblem(diagram: Diagram, from: string, to: string, rework = false) {
  const start = diagram.nodes.find((node) => node.id === from);
  const end = diagram.nodes.find((node) => node.id === to);
  if (!start || !end) return '请选择画布上的节点。';
  if (start === end) return '请选择另一个节点作为终点。';
  if (rework ? start.x - end.x < minimumGap : end.x - start.x < minimumGap) {
    return rework ? '请选择左侧有足够间距的退回节点。' : '请连接到右侧有足够间距的节点。';
  }
  if (diagram.links.some((link) => link.from === from && link.to === to)) return '这条连线已存在。';
  return '';
}

export function editNode(diagram: Diagram, id: string, text: Pick<DiagramNode, 'title' | 'subtitle'>): Diagram {
  return { ...diagram, nodes: diagram.nodes.map((node) => node.id === id ? { ...node, ...text } : node) };
}

export function setNodeKind(diagram: Diagram, id: string, kind: WorkflowKind | undefined): Diagram {
  return { ...diagram, nodes: diagram.nodes.map(node => {
    if (node.id === id) return { ...node, kind, parentId: kind === 'lane' ? node.parentId : undefined,
      candidateIds: kind === 'approval' ? node.candidateIds : undefined };
    return node.parentId === id && kind !== 'group' ? { ...node, parentId: undefined } : node;
  }) };
}

export function removeNode(diagram: Diagram, id: string): Diagram {
  return {
    nodes: diagram.nodes.filter((node) => node.id !== id)
      .map((node) => node.parentId === id ? { ...node, parentId: undefined } : node),
    links: diagram.links.filter((link) => link.from !== id && link.to !== id),
  };
}

export function nodeHorizontalLimits(diagram: Diagram, id: string) {
  const fromLeft = diagram.links.map(link => link.rework ? [link.to, link.from] : [link.from, link.to]);
  const min = Math.max(-Infinity, ...fromLeft.filter(([, right]) => right === id)
    .map(([left]) => diagram.nodes.find((node) => node.id === left)!.x + minimumGap));
  const max = Math.min(Infinity, ...fromLeft.filter(([left]) => left === id)
    .map(([, right]) => diagram.nodes.find((node) => node.id === right)!.x - minimumGap));
  return { min, max };
}

export function placeNode(diagram: Diagram, id: string, point: { x: number; y: number }): Diagram {
  const { min, max } = nodeHorizontalLimits(diagram, id);
  const x = Math.min(max, Math.max(min, Math.round(point.x)));
  return { ...diagram, nodes: diagram.nodes.map((node) => node.id === id ? { ...node, x, y: Math.round(point.y) } : node) };
}

export function makeNode(diagram: Diagram, selected?: DiagramNode): DiagramNode {
  return {
    id: `custom-${crypto.randomUUID()}`, title: '新建节点', subtitle: '',
    x: diagram.nodes.length ? Math.max(...diagram.nodes.map((node) => node.x)) + 197 : 4,
    y: selected?.y ?? 150,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function readNode(value: unknown): DiagramNode {
  if (!isRecord(value) || typeof value.id !== 'string'
    || (!isFlowNode(value.id) && !retiredOrderNodes.has(value.id) && !/^custom-[a-f0-9-]{36}$/.test(value.id))
    || typeof value.x !== 'number' || !Number.isFinite(value.x) || typeof value.y !== 'number' || !Number.isFinite(value.y)
    || (value.title !== undefined && (typeof value.title !== 'string' || !value.title.trim() || value.title.length > 80))
    || (value.subtitle !== undefined && (typeof value.subtitle !== 'string' || value.subtitle.length > 160))
    || (value.kind !== undefined && (typeof value.kind !== 'string' || !Object.hasOwn(workflowKinds, value.kind)))
    || (value.parentId !== undefined && (typeof value.parentId !== 'string' || value.kind !== 'lane'))) {
    throw new Error('节点需要有效的位置和名称。');
  }
  const candidateIds = value.candidateIds;
  if (candidateIds !== undefined && (value.kind !== 'approval' || !Array.isArray(candidateIds) || candidateIds.length > 100
    || candidateIds.some(candidate => typeof candidate !== 'string' || !/^[a-z0-9][a-z0-9-]{0,95}$/i.test(candidate)
      || ['constructor', 'prototype'].includes(candidate)) || new Set(candidateIds).size !== candidateIds.length)) {
    throw new Error('审核候选人配置无效。');
  }
  return { id: value.id, x: value.x, y: value.y, title: value.title, subtitle: value.subtitle,
    ...(value.kind ? { kind: value.kind as WorkflowKind } : {}), ...(value.parentId ? { parentId: value.parentId } : {}),
    ...(candidateIds === undefined ? {} : { candidateIds: [...candidateIds] }) };
}

export function readDiagram(value: unknown): Diagram {
  if (!isRecord(value) || !Array.isArray(value.nodes) || !Array.isArray(value.links)) throw new Error('无效的画布配置。');
  const nodes = value.nodes.map(readNode);
  if (new Set(nodes.map((node) => node.id)).size !== nodes.length) throw new Error('画布中存在重复节点。');
  const diagram: Diagram = { nodes, links: [] };
  for (const link of value.links) {
    if (!isRecord(link) || typeof link.from !== 'string' || typeof link.to !== 'string'
      || (link.label !== undefined && (typeof link.label !== 'string' || link.label.length > 80))
      || (link.route !== undefined && !linkRoutes.some(route => route === link.route))
      || (link.field !== undefined && (typeof link.field !== 'string' || link.field.length > 64))
      || (link.value !== undefined && (typeof link.value !== 'string' || link.value.length > 96))
      || (link.rework !== undefined && typeof link.rework !== 'boolean')) throw new Error('无效的连线配置。');
    const problem = linkProblem(diagram, link.from, link.to, link.rework);
    if (problem) throw new Error(problem);
    diagram.links.push({ from: link.from, to: link.to, ...(link.label ? { label: link.label } : {}),
      ...(link.route ? { route: link.route as LinkRoute } : {}), ...(link.field ? { field: link.field } : {}),
      ...(link.value ? { value: link.value } : {}), ...(link.rework ? { rework: true } : {}) });
  }
  return diagram;
}

export function readSavedDiagram(raw: unknown, bindings: Record<string, string> = {}): Diagram {
  const diagram = readDiagram(raw);
  const revision = isRecord(raw) ? raw.templateRevision : undefined;
  if (revision === templateRevision) return diagram;

  const customEndpoints = new Set(diagram.links
    .filter(link => !retiredOrderLinks.has(edgeId(link)))
    .flatMap(({ from, to }) => [from, to]));
  const nodes = diagram.nodes
    .filter(node => !retiredOrderNodes.has(node.id) || node.title !== undefined || node.subtitle !== undefined
      || customEndpoints.has(node.id) || Boolean(bindings[node.id]))
    .map(node => node.title && node.title.trim() === previousOrderTitles.get(node.id) ? { ...node, title: undefined } : node);
  const remainingIds = new Set(nodes.map(node => node.id));
  const migrated = {
    nodes,
    links: diagram.links.filter(link => !retiredOrderLinks.has(edgeId(link)) && remainingIds.has(link.from) && remainingIds.has(link.to)),
  };
  return revision === 2 ? migrated : extendOrderDiagram(migrated);
}

export function loadDiagram() {
  try {
    const saved = localStorage.getItem(storageKey);
    if (!saved) return defaultDiagram;
    let bindings: Record<string, string> = {};
    try {
      bindings = parseNodeBindings(localStorage.getItem(nodeBindingStorageKey));
    } catch {
      // An unreadable form binding should leave the saved canvas usable.
    }
    return readSavedDiagram(JSON.parse(saved), bindings);
  } catch {
    return defaultDiagram;
  }
}

export function saveDiagram(diagram: Diagram) {
  const valid = readDiagram(diagram);
  try {
    localStorage.setItem(storageKey, JSON.stringify({ ...valid, templateRevision }));
  } catch {
    throw new Error('浏览器无法保存流程图，请检查剩余存储空间。');
  }
}
