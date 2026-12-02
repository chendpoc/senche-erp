import { progress, type Sample } from './sample.ts';
import { confirmationGroups, confirmationProgress, productPhase, type Outcome } from './product.ts';
import { orderProgress, orderReady } from './orders.ts';

export type ProductNode = 'decision' | Outcome;
export const isFlowNode = (node: string): node is FlowNode => Object.hasOwn(positions, node);
export type FlowNode = 'created' | 'inbound' | 'received' | 'review' | 'quality' | 'pricing' | 'orderPrepare' | 'orderDraft' | ProductNode;
export const isProductNode = (node: FlowNode): node is ProductNode =>
  node === 'decision' || node === 'retained' || node === 'confirmed' || node === 'eliminated';
export type Tone = 'done' | 'active' | 'waiting';
export type NodePresentation = { title: string; sub: string; icon: string; status: string; tone: Tone };
export const nodeWidth = 148;
export const nodeHeight = 78;

export const positions: Record<FlowNode, [number, number]> = {
  created: [4, 150],
  inbound: [201, 39],
  received: [398, 39],
  review: [201, 230],
  quality: [398, 169],
  pricing: [398, 290],
  decision: [610, 230],
  retained: [805, 230],
  confirmed: [1004, 126],
  eliminated: [1004, 330],
  orderPrepare: [1170, 126],
  orderDraft: [1336, 126],
};

export const orderLinks: [FlowNode, FlowNode][] = [
  ['confirmed', 'orderPrepare'], ['orderPrepare', 'orderDraft'],
];

export const links: [FlowNode, FlowNode][] = [
  ['created', 'inbound'], ['inbound', 'received'], ['created', 'review'],
  ['review', 'quality'], ['review', 'pricing'], ['quality', 'decision'], ['pricing', 'decision'],
  ['decision', 'retained'], ['decision', 'confirmed'], ['decision', 'eliminated'],
  ['retained', 'confirmed'], ['retained', 'eliminated'],
  ...orderLinks,
];

export function orderingStep(sample: Sample): FlowNode {
  return orderReady(sample) ? 'orderDraft' : 'orderPrepare';
}

export function flowNodes(sample: Sample): Record<FlowNode, NodePresentation> {
  const { received, quality, pricing, ready } = progress(sample);
  const phase = productPhase(sample);
  const retained = sample.product?.decisions.some((entry) => entry.outcome === 'retained');
  const orderable = orderReady(sample);
  const { placed, inProgress } = orderProgress(sample);
  return {
    created: { title: '提交样品', sub: '小程序 · 已生成样品码', icon: 'file-plus', status: '已完成', tone: 'done' },
    inbound: { title: '待入库', sub: '物流与货架 · 管理员', icon: 'package-open', status: received ? '已办理' : '待处理', tone: received ? 'done' : 'active' },
    received: { title: '已入库', sub: '实收记录', icon: 'warehouse', status: received ? '已完成' : '未到达', tone: received ? 'done' : 'waiting' },
    review: { title: '样品审核', sub: '品控和核价并行', icon: 'git-branch', status: ready ? '已完成' : '审核中', tone: ready ? 'done' : 'active' },
    quality: {
      title: '品控资质审核', sub: '品控报告 · 品控专员', icon: 'shield-check',
      status: quality ? '已完成' : (sample.quality?.qualification ?? 'not_started') === 'not_started' ? '待处理' : '进行中',
      tone: quality ? 'done' : 'active',
    },
    pricing: {
      title: '核价', sub: '市场与核定报价 · 管理员', icon: 'calculator',
      status: pricing ? '已完成' : sample.pricing ? '进行中' : '待处理',
      tone: pricing ? 'done' : 'active',
    },
    decision: { title: '待产品决策', sub: '留样 / 确认 / 淘汰', icon: 'flag',
      status: phase === 'reviewing' ? '未到达' : phase === 'pending' ? '待处理' : '已决策',
      tone: phase === 'reviewing' ? 'waiting' : phase === 'pending' ? 'active' : 'done' },
    retained: { title: '留样', sub: '核价 / 品控 / 设计', icon: 'layers',
      status: phase === 'retained' ? '补充中' : retained ? '已办理' : '未到达',
      tone: phase === 'retained' ? 'active' : retained ? 'done' : 'waiting' },
    confirmed: { title: '确认', sub: '产品会决策', icon: 'check',
      status: phase === 'confirmed' ? '已确认' : '未到达', tone: phase === 'confirmed' ? 'done' : 'waiting' },
    eliminated: { title: '淘汰', sub: '结论与原因留档', icon: 'archive',
      status: phase === 'eliminated' ? '已淘汰' : '未到达', tone: phase === 'eliminated' ? 'active' : 'waiting' },
    orderPrepare: { title: '完善详细信息', sub: '提交样品详细信息', icon: 'file-plus',
      status: phase === 'confirmed' ? `${confirmationProgress(sample)}/${confirmationGroups.length} 已完成` : '未到达',
      tone: orderable ? 'done' : phase === 'confirmed' ? 'active' : 'waiting' },
    orderDraft: { title: '订货', sub: '首订与补订进度', icon: 'archive',
      status: !orderable ? '未到达' : inProgress ? '订货中' : placed ? '已下单' : '可订货',
      tone: !orderable ? 'waiting' : placed && !inProgress ? 'done' : 'active' },
  };
}
