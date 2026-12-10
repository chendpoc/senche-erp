import type { Draft, Point } from './model-types.ts';

export function arrangeChain(draft: Draft) {
  const nodes = draft.nodes.filter(node => !node.parentId);
  const byId = new Map(nodes.map(node => [node.id, node]));
  const start = nodes.find(node => node.kind === 'start');
  const incoming = new Map(nodes.map(node => [node.id, 0]));
  const outgoing = new Map<string, Draft['transitions']>();

  for (const edge of draft.transitions) {
    if (edge.rework || !byId.has(edge.from) || !byId.has(edge.to)) continue;
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
    const edges = outgoing.get(edge.from) ?? [];
    edges.push(edge);
    outgoing.set(edge.from, edges);
  }

  const queue = nodes.filter(node => incoming.get(node.id) === 0).map(node => node.id);
  const column = new Map<string, number>(start ? [[start.id, 0]] : []);
  const predecessor = new Map<string, Draft['transitions'][number]>();
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    const depth = column.get(current);
    for (const edge of outgoing.get(current) ?? []) {
      if (depth !== undefined && depth + 1 > (column.get(edge.to) ?? -1)) {
        column.set(edge.to, depth + 1);
        predecessor.set(edge.to, edge);
      }
      const pending = (incoming.get(edge.to) ?? 0) - 1;
      incoming.set(edge.to, pending);
      if (pending === 0) queue.push(edge.to);
    }
  }

  const finished = new Set(queue);
  const reachable = nodes.filter(node => finished.has(node.id) && column.has(node.id));
  const terminals = reachable.filter(node => node.kind === 'end');
  const endpoint = (terminals.length ? terminals : reachable).reduce<string | undefined>((best, node) =>
    !best || (column.get(node.id) ?? 0) > (column.get(best) ?? 0) ? node.id : best, start?.id);
  const path: string[] = [];
  const mainEdges = new Set<string>();
  let cursor = endpoint;
  while (cursor && !path.includes(cursor)) {
    path.unshift(cursor);
    const edge = predecessor.get(cursor);
    if (edge) mainEdges.add(edge.id);
    cursor = edge?.from;
  }
  const steps = new Map(path.map((nodeId, index) => [nodeId, index + 1]));

  const layout: Record<string, Point> = { ...draft.layout };
  const branchRows = new Map<number, number>();
  const mainY = 150;
  const columnWidth = 302;
  const reserveBelow = nodes.some(node => node.kind === 'group') ? 316 : 156;
  const unplacedColumn = Math.max(0, ...reachable.map(node => column.get(node.id) ?? 0)) + 1;
  for (const node of nodes) {
    const depth = finished.has(node.id) ? column.get(node.id) ?? unplacedColumn : unplacedColumn;
    if (steps.has(node.id)) {
      layout[node.id] = { x: depth * columnWidth, y: mainY };
      continue;
    }
    const row = branchRows.get(depth) ?? 0;
    branchRows.set(depth, row + 1);
    layout[node.id] = { x: depth * columnWidth, y: row === 0 && depth < unplacedColumn ? 0 : mainY + reserveBelow + Math.max(0, row - (depth < unplacedColumn ? 1 : 0)) * 128 };
  }
  return { layout, steps, mainEdges };
}
