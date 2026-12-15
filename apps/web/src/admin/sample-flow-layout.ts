import type { SampleFlow, SampleFlowNode } from './model.ts';

export interface FlowLayoutNode extends SampleFlowNode {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface FlowLayout {
  width: number;
  height: number;
  nodes: FlowLayoutNode[];
  edges: { from: FlowLayoutNode; to: FlowLayoutNode; rework: boolean }[];
}

export function layoutSampleFlow(flow: SampleFlow): FlowLayout {
  const depths = new Map(flow.nodes.map((node) => [node.key, 0]));
  const transitions = flow.transitions.filter((edge) => !edge.rework);
  for (let pass = 0; pass < flow.nodes.length; pass++) {
    let changed = false;
    for (const edge of transitions) {
      const from = depths.get(edge.from),
        to = depths.get(edge.to);
      if (from === undefined || to === undefined || to >= from + 1) continue;
      depths.set(edge.to, from + 1);
      changed = true;
    }
    if (!changed) break;
  }
  const groups = new Map<number, string[]>();
  for (const node of flow.nodes) {
    const depth = depths.get(node.key) ?? 0;
    const group = groups.get(depth) ?? [];
    group.push(node.key);
    groups.set(depth, group);
  }
  const maxDepth = Math.max(0, ...groups.keys());
  const nodes = flow.nodes.map((node) => {
    const depth = depths.get(node.key) ?? 0;
    const lane = groups.get(depth)?.indexOf(node.key) ?? 0;
    return { ...node, x: 24 + depth * 230, y: 24 + lane * 96, width: 190, height: 64 };
  });
  const positioned = new Map(nodes.map((node) => [node.key, node]));
  return {
    width: Math.max(880, 48 + (maxDepth + 1) * 230),
    height: Math.max(
      150,
      48 + Math.max(1, ...[...groups.values()].map((group) => group.length)) * 96,
    ),
    nodes,
    edges: flow.transitions.flatMap((edge) => {
      const from = positioned.get(edge.from),
        to = positioned.get(edge.to);
      return from && to ? [{ from, to, rework: Boolean(edge.rework) }] : [];
    }),
  };
}
