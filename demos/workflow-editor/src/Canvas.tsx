import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Background, BaseEdge, Controls, EdgeLabelRenderer, Handle, MarkerType, Position,
  ReactFlow, getSmoothStepPath, useUpdateNodeInternals,
} from '@xyflow/react';
import type { Connection, Edge, EdgeProps, Node, NodeProps, OnNodesChange, ReactFlowInstance } from '@xyflow/react';
import { arrangeChain } from './chain-layout';
import { nodeKinds } from './model';
import type { Draft, Point, Transition, WorkflowNode } from './model';

export type Selection = { kind: 'node' | 'edge'; id: string };
type CanvasNode = Node<{
  node: WorkflowNode; formName: string; lanes: string[]; step?: number; collapsed: boolean; toggle: () => void;
}, 'workflow'>;
type CanvasEdge = Edge<{ route: Transition; main: boolean; targetGroup: boolean; pick: () => void }, 'transition'>;

function NodeCard({ id, data, selected }: NodeProps<CanvasNode>) {
  const { node, formName, lanes, step, collapsed, toggle } = data;
  const updateNode = useUpdateNodeInternals();
  useEffect(() => updateNode(id), [id, collapsed, updateNode]);
  return (
    <article data-node={node.id} data-step={step} className={`node-card node-${node.kind}${selected ? ' selected' : ''}`}>
      {node.kind !== 'start' && node.kind !== 'lane' && (
        <>
          <Handle type="target" position={Position.Left} id="input" style={node.kind === 'group' ? { top: 42.5 } : undefined} />
          <Handle type="target" position={Position.Bottom} id="return" style={{ left: '78%' }} />
          <Handle type="target" position={Position.Top} id="top-input" style={{ left: '63%' }} />
        </>
      )}
      {node.kind !== 'end' && node.kind !== 'lane' && (
        <>
          <Handle type="source" position={Position.Right} id="forward" style={{ top: node.kind === 'group' ? 42.5 : '50%' }} />
          <Handle type="source" position={Position.Top} id="top" style={{ left: '72%' }} />
          <Handle type="source" position={Position.Left} id="back" style={{ top: '75%' }} />
          <Handle type="source" position={Position.Bottom} id="lower-left" style={{ left: '25%' }} />
          <Handle type="source" position={Position.Bottom} id="lower-right" style={{ left: '63%' }} />
        </>
      )}
      <div className="node-top">
        <span className="node-kind">{nodeKinds[node.kind]}</span>
        {node.kind === 'group' && (
          <button className="group-toggle nodrag nopan" aria-expanded={!collapsed}
            aria-label={collapsed ? '展开四岗任务' : '折叠四岗任务'}
            onClick={event => { event.stopPropagation(); toggle(); }}>
            {collapsed ? '展开' : '折叠'}
          </button>
        )}
      </div>
      {step && <span className="chain-step" aria-label={`主链第 ${step} 步`}>{String(step).padStart(2, '0')}</span>}
      <div className="node-title">{node.title || '未命名节点'}</div>
      {node.kind === 'group' && collapsed ? (
        <div className="node-lanes">{lanes.map((label, index) => <span key={index}>{label}</span>)}</div>
      ) : node.kind !== 'group' && (
        <div className="node-detail">{formName ? `挂表 · ${formName}` : node.owner || '待分派'}</div>
      )}
    </article>
  );
}

function RouteEdge(props: EdgeProps<CanvasEdge>) {
  if (!props.data) return null;
  const { route, main, targetGroup, pick } = props.data;
  const { sourceX, sourceY, targetX, targetY } = props;
  let [path, labelX, labelY] = getSmoothStepPath({ ...props, borderRadius: 11, offset: 22 });
  // Preserve a visible lane for the product-review return line below the forward link.
  if (route.rework && targetGroup && props.sourceHandleId === 'back' && props.targetHandleId === 'return') {
    const bend = Math.max(sourceY, targetY) + 50;
    path = `M ${sourceX} ${sourceY} H ${sourceX - 28} V ${bend} H ${targetX} V ${targetY}`;
    labelX = (sourceX + targetX) / 2;
    labelY = bend;
  }
  return (
    <>
      <BaseEdge id={props.id} path={path} markerEnd={props.markerEnd} style={props.style} />
      <EdgeLabelRenderer>
        <button className={`edge-label nodrag nopan${props.selected ? ' selected' : ''}`}
          data-variant={route.rework ? 'return' : route.condition?.value === 'keep' ? 'hold' : route.condition?.value === 'drop' ? 'stop' : main ? 'advance' : 'neutral'}
          style={{ transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)` }}
          aria-label={`连线：${route.title}`} onClick={pick}>
          {route.title}
        </button>
      </EdgeLabelRenderer>
    </>
  );
}

const nodeTypes = { workflow: NodeCard };
const edgeTypes = { transition: RouteEdge };

export function WorkflowCanvas({ draft, selection, choose, connect, move, collapsed, toggle }: {
  draft: Draft;
  selection: Selection;
  choose: (selection: Selection) => void;
  connect: (source: string, target: string, port: string, targetPort?: string) => void;
  move: (positions: Record<string, Point>) => void;
  collapsed: ReadonlySet<string>;
  toggle: (id: string) => void;
}) {
  const [dragLayout, setDragLayout] = useState<Record<string, Point>>({});
  const chain = useMemo(() => arrangeChain(draft), [draft]);
  const flow = useRef<ReactFlowInstance<CanvasNode, CanvasEdge> | null>(null);
  const previousCount = useRef(draft.nodes.length);
  useEffect(() => {
    const addedNode = draft.nodes.length > previousCount.current;
    previousCount.current = draft.nodes.length;
    if (addedNode) {
      const frame = requestAnimationFrame(() => { void flow.current?.fitView({ padding: 34, maxZoom: 1 }); });
      return () => cancelAnimationFrame(frame);
    }
  }, [draft.nodes.length]);
  const nodes = useMemo<CanvasNode[]>(() => draft.nodes.map(node => ({
    id: node.id,
    type: 'workflow',
    data: {
      node,
      formName: draft.forms.find(form => form.id === node.formId)?.name ?? '',
      lanes: node.kind === 'group' ? draft.nodes.filter(lane => lane.parentId === node.id).map(lane => lane.title) : [],
      step: chain.steps.get(node.id),
      collapsed: collapsed.has(node.id), toggle: () => toggle(node.id),
    },
    width: node.kind === 'group' ? 217 : node.kind === 'lane' ? 191 : 174,
    height: node.kind === 'group'
      ? (collapsed.has(node.id) ? 134 : Math.max(139, ...draft.nodes.filter(lane => lane.parentId === node.id).map(lane => (draft.layout[lane.id]?.y ?? 0) + 49)))
      : node.kind === 'lane' ? 40 : 85,
    ariaLabel: node.title,
    position: dragLayout[node.id] ?? draft.layout[node.id] ?? { x: 10, y: 10 },
    selected: selection.kind === 'node' && selection.id === node.id,
    ...(node.parentId ? { parentId: node.parentId, extent: 'parent' as const, hidden: collapsed.has(node.parentId) } : {}),
    draggable: node.kind !== 'lane',
  })), [draft, selection, dragLayout, collapsed, toggle, chain]);
  const edges = useMemo<CanvasEdge[]>(() => draft.transitions.map(route => {
    const selected = selection.kind === 'edge' && selection.id === route.id;
    const main = chain.mainEdges.has(route.id);
    const targetGroup = draft.nodes.some(node => node.id === route.to && node.kind === 'group');
    const color = selected || main ? '#177659' : '#829a8d';
    return {
      id: route.id, type: 'transition', source: route.from, target: route.to,
      sourceHandle: main ? 'forward' : route.port,
      targetHandle: main ? 'input' : route.targetPort ?? 'input',
      data: { route, main, targetGroup, pick: () => choose({ kind: 'edge', id: route.id }) }, selected,
      style: { stroke: color, strokeWidth: selected || main ? 2.3 : 1.55, strokeDasharray: route.rework ? '5 4' : undefined },
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 13, height: 13 },
      ariaLabel: route.title,
    };
  }), [draft.transitions, draft.nodes, selection, choose, chain]);

  const handleChanges: OnNodesChange<CanvasNode> = changes => {
    const dragging: Record<string, Point> = {};
    const finished: Record<string, Point> = {};
    for (const change of changes.toArray()) {
      if (change.type === 'select' && change.selected) choose({ kind: 'node', id: change.id });
      if (change.type !== 'position' || !change.position) continue;
      (change.dragging ? dragging : finished)[change.id] = change.position;
    }
    if (Object.keys(dragging).length) setDragLayout(previous => ({ ...previous, ...dragging }));
    if (Object.keys(finished).length) {
      setDragLayout(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => !(id in finished))));
      move(finished);
    }
  };

  const canConnect = ({ source, target, sourceHandle }: Connection | CanvasEdge) =>
    source !== target && !draft.transitions.some(edge => edge.from === source && edge.to === target && edge.port === (sourceHandle ?? 'forward'));

  return (
    <div className="flow-canvas">
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
        fitView fitViewOptions={{ padding: 34, maxZoom: 1 }} minZoom={0.26} maxZoom={1.8}
        onInit={instance => { flow.current = instance; }}
        deleteKeyCode={null} multiSelectionKeyCode={null}
        onNodesChange={handleChanges}
        onNodeClick={(_, node) => choose({ kind: 'node', id: node.id })}
        onEdgeClick={(_, edge) => choose({ kind: 'edge', id: edge.id })}
        onEdgesChange={changes => {
          changes.toArray().forEach(change => {
            if (change.type === 'select' && change.selected) choose({ kind: 'edge', id: change.id });
          });
        }}
        isValidConnection={canConnect}
        onConnect={event => connect(event.source, event.target, event.sourceHandle ?? 'forward', event.targetHandle ?? undefined)}>
        <Background gap={18} size={1.2} color="#c6d7ca" />
        <Controls showInteractive={false} position="bottom-left" />
      </ReactFlow>
      <div className="canvas-legend"><span className="legend-main">绿色 · 主链</span><span>灰色 · 分支</span><span>虚线 · 人工退回</span></div>
    </div>
  );
}
