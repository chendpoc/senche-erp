import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Graph, Shape } from '@antv/x6';
import { ArrowRight, Maximize, Maximize2, Minimize, Minus, Plus } from 'lucide-react';
import { flowNodes, nodeHeight, nodeWidth, type NodePresentation } from './flow';
import { diagramLinkState, diagramNodeView, edgeId, linkProblem, nodeHorizontalLimits, type Diagram, type DiagramNode } from './diagram';
import type { Sample } from './sample';

const icons: Record<string, string> = {
  'file-plus': 'M6 21h12a2 2 0 0 0 2-2V8l-6-6H6a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2ZM14 2v6h6m-8 3v6m-3-3h6',
  'package-open': 'M12 22 3 17v-7l9-5 9 5v7l-9 5Zm0-9 9-5m-9 5L3 8m9 5v9M3 8l4-4 9 5 4-4m1 3-4-4',
  warehouse: 'M3 21V8l9-5 9 5v13H3Zm5 0V11h8v10M8 15h8m-8 3h8',
  'git-branch': 'M6 9v6m4 3h2a6 6 0 0 0 6-6V9M9 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm0 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm12-12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  'shield-check': 'M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Zm-4-10 3 3 5-5',
  calculator: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm1 5h8m-7 5h.01M15 12h.01M9 16h.01M15 16h.01',
  layers: 'm12 2 10 5-10 5L2 7l10-5Zm10 10-10 5-10-5m20 5-10 5-10-5',
  check: 'M20 7 9 18l-5-5',
  archive: 'M4 9v12h16V9M3 4h18v5H3Zm6 9h6',
  flag: 'M5 22V3m0 1c4-3 8 3 14 0v12c-6 3-10-3-14 0',
};

const svgNamespace = 'http://www.w3.org/2000/svg';

function iconElement(pathData: string) {
  const icon = document.createElementNS(svgNamespace, 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svgNamespace, 'path');
  path.setAttribute('d', pathData);
  icon.append(path);
  return icon;
}

const nodeActionIcons = {
  edit: 'm14 6 4 4M4 20l4-1L20 7l-4-4L4 15l-1 5z',
  delete: 'M3 6h18M9 6V3h6v3m4 0-1 15H6L5 6m5 4v7m4-7v7',
  cancel: 'm6 6 12 12M18 6 6 18',
  commit: 'm5 12 4 4L19 6',
};

function nodeAction(action: keyof typeof nodeActionIcons, label: string, id: string) {
  const button = document.createElement('button');
  button.type = action === 'commit' ? 'submit' : 'button';
  button.dataset.nodeAction = action;
  button.dataset.nodeId = id;
  button.setAttribute('aria-label', label);
  button.title = label;
  button.append(iconElement(nodeActionIcons[action]));
  return button;
}

function nodeActions(...buttons: HTMLButtonElement[]) {
  const bar = document.createElement('div');
  bar.className = 'flow-node-actions';
  bar.append(...buttons);
  for (const type of ['mousedown', 'touchstart']) bar.addEventListener(type, (event) => event.stopPropagation());
  return bar;
}

function inlineFields(id: string, { title, sub }: NodePresentation) {
  const form = document.createElement('form');
  form.className = 'flow-node is-selected flow-node-inputs';
  form.dataset.step = id;
  const name = document.createElement('input');
  name.name = 'title';
  name.value = title;
  name.required = true;
  name.pattern = '.*\\S.*';
  name.maxLength = 80;
  name.setAttribute('aria-label', '节点名称');
  const summary = document.createElement('input');
  summary.name = 'subtitle';
  summary.value = sub;
  summary.maxLength = 160;
  summary.placeholder = '节点说明';
  summary.setAttribute('aria-label', '节点说明');
  form.append(name, summary, nodeActions(nodeAction('commit', '确认节点文字', id), nodeAction('cancel', '取消文字编辑', id)));
  for (const type of ['mousedown', 'touchstart']) form.addEventListener(type, (event) => event.stopPropagation());
  return form;
}

function nodeElement(kind: string, value: string) {
  const element = document.createElement('span');
  element.className = kind;
  element.textContent = value;
  return element;
}

function focusBorder() {
  const border = document.createElementNS(svgNamespace, 'svg');
  border.setAttribute('class', 'flow-node-border');
  border.setAttribute('viewBox', `0 0 ${nodeWidth} ${nodeHeight}`);
  border.setAttribute('aria-hidden', 'true');
  border.setAttribute('focusable', 'false');
  for (const kind of ['track', 'runner']) {
    const outline = document.createElementNS(svgNamespace, 'rect');
    outline.setAttribute('class', `flow-border-${kind}`);
    outline.setAttribute('x', '2');
    outline.setAttribute('y', '2');
    outline.setAttribute('width', String(nodeWidth - 4));
    outline.setAttribute('height', String(nodeHeight - 4));
    outline.setAttribute('rx', '6');
    outline.setAttribute('pathLength', '100');
    border.append(outline);
  }
  return border;
}

Shape.HTML.register({
  shape: 'senche-sample-step',
  width: nodeWidth,
  height: nodeHeight,
  effect: ['data'],
  html(node) {
    const data = node.getData<NodePresentation & { selected: boolean; editing: boolean; editingText: boolean }>();
    if (data.editingText) return inlineFields(node.id, data);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `flow-node ${data.tone}${data.selected ? ' is-selected' : ''}`;
    button.setAttribute('aria-pressed', String(data.selected));
    button.setAttribute('aria-label', `${data.title} · ${data.status}`);
    button.dataset.step = node.id;

    const header = document.createElement('span');
    header.className = 'flow-node-head';
    header.append(iconElement(icons[data.icon]), nodeElement('flow-node-status', data.status));
    button.append(header, nodeElement('flow-node-name', data.title), nodeElement('flow-node-sub', data.sub), focusBorder());
    if (!data.editing || !data.selected) return button;
    const card = document.createElement('div');
    card.className = 'flow-node-with-actions';
    card.append(button, nodeActions(nodeAction('edit', '编辑节点文字', node.id), nodeAction('delete', '删除节点', node.id)));
    return card;
  },
});

const laneLabels = [
  { id: 'inbound-lane', title: '入库线', caption: '实物与货架', x: 201, y: 0 },
  { id: 'review-lane', title: '审核线', caption: '创建后立即启动', x: 201, y: 134 },
  { id: 'product-lane', title: '产品决策', caption: '同一阶段的三种结果', x: 805, y: 82 },
  { id: 'order-lane', title: '订货阶段', caption: '样品详情与订货进度', x: 1170, y: 82 },
];

const portMarkup = [{ tagName: 'circle', selector: 'portHit' }, { tagName: 'circle', selector: 'portBody' }];
const nodePorts = {
  groups: {
    in: { position: 'left', markup: portMarkup, attrs: {
      portHit: { r: 15, magnet: 'passive', class: 'flow-port-hit', 'aria-label': '输入端口' },
      portBody: { r: 8, class: 'flow-port flow-port-in', pointerEvents: 'none' },
    } },
    out: { position: 'right', markup: portMarkup, attrs: {
      portHit: { r: 15, magnet: true, class: 'flow-port-hit flow-port-hit-out', 'aria-label': '输出端口' },
      portBody: { r: 8, class: 'flow-port flow-port-out', pointerEvents: 'none' },
    } },
  },
  items: [{ id: 'in', group: 'in' }, { id: 'out', group: 'out' }],
};
const hiddenNodePorts = { groups: nodePorts.groups, items: [] };

function fit(graph: Graph) {
  graph.zoomToFit({ padding: 18, minScale: 0.2, maxScale: 1.16, preserveAspectRatio: true });
}

type CanvasProps = {
  sample?: Sample;
  diagram: Diagram;
  editing: boolean;
  selected?: string;
  selectedEdge?: string;
  inlineNode?: string;
  connectingRework: boolean;
  tools: ReactNode;
  onSelect: (node: string) => void;
  onSelectEdge: (edge: string) => void;
  onMove: (node: string, point: { x: number; y: number }) => void;
  onEditText: (node: string) => void;
  onCancelText: () => void;
  onCommitText: (node: string, title: string, subtitle: string) => void;
  onConnect: (from: string, to: string, rework: boolean) => void;
  onDeleteNode: (node: string) => void;
  onDeleteEdge: (edge: string) => void;
};

function vertices(from: DiagramNode, to: DiagramNode, rework?: boolean) {
  const center = nodeHeight / 2;
  if (rework) {
    const right = from.x + nodeWidth + 22;
    const left = to.x - 22;
    const bottom = Math.max(from.y, to.y) + nodeHeight + 40;
    return [{ x: right, y: from.y + center }, { x: right, y: bottom },
      { x: left, y: bottom }, { x: left, y: to.y + center }];
  }
  if (from.y === to.y) return [];
  const start = from.x + nodeWidth;
  const midpoint = (to.x - start) / 2;
  const bend = start + (from.id === 'decision' ? Math.min(23, midpoint) : midpoint);
  return [{ x: bend, y: from.y + center }, { x: bend, y: to.y + center }];
}

export function FlowCanvas(props: CanvasProps) {
  const { sample, diagram, editing, selected, selectedEdge, inlineNode, connectingRework, tools } = props;
  const panel = useRef<HTMLElement>(null);
  const mount = useRef<HTMLDivElement>(null);
  const instance = useRef<Graph | null>(null);
  const [zoom, setZoom] = useState(100);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const fullscreen = nativeFullscreen || expanded;
  const latest = useRef(props);
  const previousNodeCount = useRef(-1);
  useLayoutEffect(() => { latest.current = props; });

  useEffect(() => {
    const syncFullscreen = () => setNativeFullscreen(document.fullscreenElement === panel.current);
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, []);

  useEffect(() => {
    if (!fullscreen) return;
    const inactive: HTMLElement[] = [];
    if (expanded) {
      for (let child = panel.current; child && child !== document.body; child = child.parentElement) {
        for (const sibling of Array.from(child.parentElement?.children ?? [])) {
          if (!(sibling instanceof HTMLElement) || sibling === child || sibling.inert) continue;
          sibling.inert = true;
          inactive.push(sibling);
        }
      }
    }
    function exitOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (expanded) setExpanded(false);
      else if (document.fullscreenElement === panel.current) void document.exitFullscreen().catch(() => undefined);
    }
    window.addEventListener('keydown', exitOnEscape);
    return () => {
      window.removeEventListener('keydown', exitOnEscape);
      for (const sibling of inactive) sibling.inert = false;
    };
  }, [expanded, fullscreen]);

  async function toggleFullscreen() {
    const element = panel.current;
    if (!element) return;
    if (expanded) {
      setExpanded(false);
      return;
    }
    if (document.fullscreenElement === element) {
      await document.exitFullscreen().catch(() => setNativeFullscreen(document.fullscreenElement === element));
      return;
    }
    try {
      await element.requestFullscreen();
    } catch {
      if (panel.current === element) setExpanded(true);
    }
  }

  useLayoutEffect(() => {
    const container = mount.current!;
    // X6 sets explicit pixel dimensions on its host. Observe the outer layout.
    const stage = container.parentElement!;
    const graph = new Graph({
      container,
      panning: true,
      interacting: (view) => ({
        nodeMovable: latest.current.editing && latest.current.inlineNode !== view.cell.id
          && latest.current.diagram.nodes.some((node) => node.id === view.cell.id),
        edgeMovable: false, arrowheadMovable: false, magnetConnectable: latest.current.editing,
      }),
      translating: {
        restrict: (view) => {
          if (!view) return null;
          const { min, max } = nodeHorizontalLimits(latest.current.diagram, view.cell.id);
          if (!Number.isFinite(min) && !Number.isFinite(max)) return null;
          // X6 takes a finite rectangle, even though only the X axis is constrained here.
          const extent = 1_000_000_000;
          const x = Number.isFinite(min) ? min : -extent;
          const right = Number.isFinite(max) ? max : extent;
          return { x, y: -extent, width: right - x + nodeWidth, height: extent * 2 };
        },
      },
      connecting: {
        allowBlank: false, allowNode: true, allowEdge: false, allowLoop: false, allowMulti: false,
        snap: { radius: 42, anchor: 'bbox' }, highlight: true,
        validateMagnet: ({ magnet }) => latest.current.editing && magnet.classList.contains('flow-port-hit-out'),
        validateConnection: ({ sourceCell, targetCell, sourcePort, targetPort }) =>
          Boolean(latest.current.editing && sourceCell && targetCell && sourcePort === 'out' && (!targetPort || targetPort === 'in')
            && !linkProblem(latest.current.diagram, sourceCell.id, targetCell.id, latest.current.connectingRework)),
        createEdge() {
          return this.createEdge({
            attrs: { line: { stroke: '#1a9677', strokeWidth: 2, strokeDasharray: '5 3', targetMarker: 'classic' } },
          });
        },
      },
      mousewheel: { enabled: true, modifiers: ['ctrl', 'meta'] },
      scaling: { min: 0.2, max: 1.65 },
      background: { color: 'transparent' },
    });
    instance.current = graph;
    for (const label of laneLabels) {
      graph.addNode({
        id: label.id, shape: 'rect', x: label.x, y: label.y, width: 158, height: 25, zIndex: 1,
        markup: [{ tagName: 'text', selector: 'title' }, { tagName: 'text', selector: 'caption' }],
        attrs: {
          title: { text: label.title, refX: 0, refY: 0, x: 0, y: 16, fill: '#36564b', fontSize: 12, fontWeight: 700, textAnchor: 'start', pointerEvents: 'none' },
          caption: { text: label.caption, refX: 0, refY: 0, x: label.title.length * 12 + 10, y: 16, fill: '#63776f', fontSize: 10, textAnchor: 'start', pointerEvents: 'none' },
        },
      });
    }
    const focusNode = (id: string) => {
      requestAnimationFrame(() => container.querySelector<HTMLButtonElement>(`button[data-step="${id}"]`)?.focus({ preventScroll: true }));
    };
    const select = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const action = event.target.closest<HTMLButtonElement>('[data-node-action]');
      if (action && latest.current.editing) {
        const { nodeId, nodeAction } = action.dataset;
        if (!nodeId) return;
        if (nodeAction === 'edit') latest.current.onEditText(nodeId);
        if (nodeAction === 'delete') latest.current.onDeleteNode(nodeId);
        if (nodeAction === 'cancel') {
          latest.current.onCancelText();
          focusNode(nodeId);
        }
        return;
      }
      const id = event.target.closest<HTMLButtonElement>('button[data-step]')?.dataset.step;
      if (!id) return;
      latest.current.onSelect(id);
      if (latest.current.editing || event.detail === 0) focusNode(id);
    };
    const editByClick = (event: MouseEvent) => {
      if (!latest.current.editing || !(event.target instanceof Element)) return;
      const id = event.target.closest<HTMLButtonElement>('button[data-step]')?.dataset.step;
      if (id) latest.current.onEditText(id);
    };
    const commitText = (event: SubmitEvent) => {
      const form = event.target;
      if (!latest.current.editing || !(form instanceof HTMLFormElement) || !form.matches('.flow-node-inputs')) return;
      event.preventDefault();
      const id = form.dataset.step;
      if (!id) return;
      const fields = new FormData(form);
      const title = String(fields.get('title')).trim();
      if (!title) return;
      latest.current.onCommitText(id, title, String(fields.get('subtitle')).trim());
      focusNode(id);
    };
    const onKey = (event: KeyboardEvent) => {
      const current = latest.current;
      if (!current.editing || !(event.target instanceof Element)) return;
      if (event.key === 'Escape' && current.inlineNode) {
        event.preventDefault();
        current.onCancelText();
        focusNode(current.inlineNode);
      } else if (event.key === 'Delete' && !event.target.closest('input, textarea, select, [contenteditable]')) {
        event.preventDefault();
        if (current.selectedEdge) current.onDeleteEdge(current.selectedEdge);
        else if (current.selected) current.onDeleteNode(current.selected);
      }
    };
    container.addEventListener('click', select);
    container.addEventListener('dblclick', editByClick);
    container.addEventListener('submit', commitText);
    container.addEventListener('keydown', onKey);
    graph.on('edge:click', ({ edge }) => {
      if (latest.current.editing) {
        latest.current.onSelectEdge(edge.id);
        container.focus({ preventScroll: true });
      }
    });
    graph.on('edge:connected', ({ edge, isNew }) => {
      if (!isNew) return;
      const from = edge.getSourceCellId();
      const to = edge.getTargetCellId();
      const rework = latest.current.connectingRework;
      queueMicrotask(() => {
        graph.removeCell(edge);
        if (from && to && latest.current.editing) latest.current.onConnect(from, to, rework);
      });
    });
    graph.on('node:moved', ({ node }) => {
      if (latest.current.editing) latest.current.onMove(node.id, node.position());
    });
    graph.on('scale', ({ sx }) => setZoom(Math.round(sx * 100)));
    const resize = new ResizeObserver(() => {
      graph.resize(stage.clientWidth, stage.clientHeight);
      fit(graph);
    });
    resize.observe(stage);
    return () => {
      resize.disconnect();
      container.removeEventListener('click', select);
      container.removeEventListener('dblclick', editByClick);
      container.removeEventListener('submit', commitText);
      container.removeEventListener('keydown', onKey);
      graph.dispose();
      instance.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const graph = instance.current;
    if (!graph) return;
    const states = sample ? flowNodes(sample) : undefined;
    const nodes = new Map(diagram.nodes.map((node) => [node.id, node]));
    const edges = new Set(diagram.links.map(edgeId));
    graph.removeCells(graph.getEdges().filter((edge) => !edges.has(edge.id)));
    graph.removeCells(graph.getNodes().filter((node) => node.shape === 'senche-sample-step' && !nodes.has(node.id)));

    for (const node of diagram.nodes) {
      const data = {
        ...diagramNodeView(node, states, editing),
        selected: node.id === selected,
        editing,
        editingText: editing && inlineNode === node.id,
      };
      const cell = graph.getCellById(node.id);
      if (cell?.isNode()) {
        cell.position(node.x, node.y);
        const hasPorts = cell.getPorts().length > 0;
        if (editing && !hasPorts) cell.addPorts(nodePorts.items);
        if (!editing && hasPorts) cell.removePorts();
        cell.setData(data);
      } else {
        graph.addNode({ id: node.id, x: node.x, y: node.y, shape: 'senche-sample-step', zIndex: 3, data, ports: editing ? nodePorts : hiddenNodePorts });
      }
    }

    for (const link of diagram.links) {
      const id = edgeId(link);
      const from = nodes.get(link.from)!;
      const to = nodes.get(link.to)!;
      const route = vertices(from, to, link.rework);
      const existing = graph.getCellById(id);
      const edge = existing?.isEdge() ? existing : graph.addEdge({
        id,
        source: { cell: from.id, anchor: 'right' },
        target: { cell: to.id, anchor: 'left' },
        connector: { name: 'rounded', args: { radius: 8 } },
        markup: [
          { tagName: 'path', selector: 'hit', className: 'flow-edge-hit' },
          { tagName: 'path', selector: 'line' },
          { tagName: 'path', selector: 'trail', className: 'flow-edge-trail' },
        ],
        attrs: {
          hit: { connection: true, fill: 'none', stroke: 'transparent', strokeWidth: 13 },
          line: { connection: true, fill: 'none', pointerEvents: 'none', targetMarker: { name: 'classic', size: 7 } },
          trail: { connection: true, fill: 'none', pointerEvents: 'none' },
        },
      });
      const { reached, flowing } = editing ? { reached: true, flowing: false } : diagramLinkState(link, states, sample);
      const highlighted = editing && id === selectedEdge;
      const label = link.label?.trim() || (link.rework ? '退回' : '');
      if (highlighted && !edge.hasTools()) {
        edge.addTools({
          name: 'button',
          args: {
            distance: 0.5,
            markup: [
              { tagName: 'circle', attrs: { r: 12, fill: '#fff1ef', stroke: '#bb655b', cursor: 'pointer', 'data-delete-link': id } },
              { tagName: 'path', attrs: { d: 'M -3 -3 3 3 M -3 3 3 -3', fill: 'none', stroke: '#963c29', 'stroke-width': 2, 'pointer-events': 'none' } },
              { tagName: 'title', textContent: '删除连线' },
            ],
            onClick: () => latest.current.onDeleteEdge(id),
          },
        });
      } else if (!highlighted && edge.hasTools()) {
        edge.removeTools();
      }
      edge.setVertices(route);
      edge.setLabels(label ? [{ position: 0.32, attrs: { label: { text: label, fill: '#36564b', fontSize: 11 } } }] : []);
      edge.setZIndex(highlighted || flowing ? 2 : reached ? 1 : 0);
      edge.attr({
        hit: { pointerEvents: editing ? 'stroke' : 'none' },
        line: {
          stroke: highlighted || flowing ? '#087e64' : link.rework ? '#a87141' : reached ? '#629381' : '#a5b8b0',
          strokeWidth: highlighted ? 3 : flowing ? 2 : 1.55,
          strokeDasharray: reached && !link.rework && link.route !== 'reference' ? 'none' : '4 4',
        },
        trail: { display: flowing ? 'inline' : 'none' },
      });
    }
    if (previousNodeCount.current !== diagram.nodes.length) {
      previousNodeCount.current = diagram.nodes.length;
      fit(graph);
    }
  }, [sample, diagram, editing, selected, selectedEdge, inlineNode]);

  useLayoutEffect(() => {
    if (!inlineNode) return;
    const frame = requestAnimationFrame(() => {
      const input = mount.current?.querySelector<HTMLInputElement>('.flow-node-inputs [name=title]');
      input?.focus({ preventScroll: true });
      input?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [inlineNode]);

  return <section ref={panel} className={`canvas-panel${editing ? ' is-editing' : ''}${expanded ? ' is-expanded' : ''}`}
    aria-label="样品流转图" role={expanded ? 'dialog' : undefined} aria-modal={expanded || undefined}
    onClickCapture={(event) => {
      if (!inlineNode || !(event.target instanceof Element) || !event.target.closest('[data-flow-preview]')) return;
      const form = mount.current?.querySelector<HTMLFormElement>('.flow-node-inputs');
      if (!form) return;
      if (form.reportValidity()) form.requestSubmit();
      else event.stopPropagation();
    }}>
    <div className="canvas-heading">
      <div><h2>样品流转</h2><p>{connectingRework ? '从当前节点右端口拖向左侧节点，建立退回线路。'
        : editing ? '从右端口拖到目标卡片即可连线。' : '提交后，入库与审核分别推进。'}</p></div>
      <div className="diagram-tools">{tools}</div>
    </div>
    <div className={`canvas-stage${!editing && zoom < 60 ? ' is-overview' : ''}`}>
      <div className="graph-host" ref={mount} tabIndex={editing ? 0 : undefined} />
      {!diagram.nodes.length && <p className="diagram-empty">画布暂无节点</p>}
    </div>
    <div className="canvas-footer">
      {editing ? <span className="diagram-edit-tip">{inlineNode ? '回车确认 · Esc 取消' : '从左至右连线 · 拖动保留相邻节点间距 · Delete 删除'}</span> : <>
        <span><i className="legend-active" />当前节点</span><span><i className="legend-done" />已完成</span><span><i className="legend-waiting" />未到达</span>
      </>}
      <div className="canvas-tools">
        <button type="button" aria-label="缩小" onClick={() => instance.current?.zoom(-0.15)}><Minus size={16} /></button>
        <span aria-live="polite">{zoom}%</span>
        <button type="button" aria-label="放大" onClick={() => instance.current?.zoom(0.15)}><Plus size={16} /></button>
        <button type="button" aria-label="适应画布" onClick={() => { if (instance.current) fit(instance.current); }}><Maximize2 size={15} /></button>
        <button type="button" aria-label={fullscreen ? '退出全屏' : '全屏画布'} title={fullscreen ? '退出全屏' : '全屏画布'}
          aria-pressed={fullscreen} onClick={toggleFullscreen}>{fullscreen ? <Minimize size={16} /> : <Maximize size={16} />}</button>
      </div>
    </div>
  </section>;
}
