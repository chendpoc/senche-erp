import { flowNodes, isFlowNode, links, nodeWidth, orderLinks, positions, type FlowNode, type NodePresentation } from './flow.ts';
import { demoSamples, type Sample } from './sample.ts';
import { nodeBindingStorageKey, parseNodeBindings } from './form-designer/library.ts';

export type DiagramNode = { id: string; x: number; y: number; title?: string; subtitle?: string };
export type DiagramLink = { from: string; to: string };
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
    status: state?.status ?? (base ? '节点' : '自定义'),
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

export function linkProblem(diagram: Diagram, from: string, to: string) {
  const start = diagram.nodes.find((node) => node.id === from);
  const end = diagram.nodes.find((node) => node.id === to);
  if (!start || !end) return '请选择画布上的节点。';
  if (start === end) return '请选择另一个节点作为终点。';
  if (end.x - start.x < minimumGap) return '请连接到右侧有足够间距的节点。';
  if (diagram.links.some((link) => link.from === from && link.to === to)) return '这条连线已存在。';
  return '';
}

export function editNode(diagram: Diagram, id: string, text: Pick<DiagramNode, 'title' | 'subtitle'>): Diagram {
  return { ...diagram, nodes: diagram.nodes.map((node) => node.id === id ? { ...node, ...text } : node) };
}

export function removeNode(diagram: Diagram, id: string): Diagram {
  return {
    nodes: diagram.nodes.filter((node) => node.id !== id),
    links: diagram.links.filter((link) => link.from !== id && link.to !== id),
  };
}

export function nodeHorizontalLimits(diagram: Diagram, id: string) {
  const min = Math.max(-Infinity, ...diagram.links.filter((link) => link.to === id)
    .map((link) => diagram.nodes.find((node) => node.id === link.from)!.x + minimumGap));
  const max = Math.min(Infinity, ...diagram.links.filter((link) => link.from === id)
    .map((link) => diagram.nodes.find((node) => node.id === link.to)!.x - minimumGap));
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
    || (value.subtitle !== undefined && (typeof value.subtitle !== 'string' || value.subtitle.length > 160))) {
    throw new Error('节点需要有效的位置和名称。');
  }
  return { id: value.id, x: value.x, y: value.y, title: value.title, subtitle: value.subtitle };
}

export function readDiagram(value: unknown): Diagram {
  if (!isRecord(value) || !Array.isArray(value.nodes) || !Array.isArray(value.links)) throw new Error('无效的画布配置。');
  const nodes = value.nodes.map(readNode);
  if (new Set(nodes.map((node) => node.id)).size !== nodes.length) throw new Error('画布中存在重复节点。');
  const diagram: Diagram = { nodes, links: [] };
  for (const link of value.links) {
    if (!isRecord(link) || typeof link.from !== 'string' || typeof link.to !== 'string') throw new Error('无效的连线配置。');
    const problem = linkProblem(diagram, link.from, link.to);
    if (problem) throw new Error(problem);
    diagram.links.push({ from: link.from, to: link.to });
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
