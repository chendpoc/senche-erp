type FlowCanvasNode = {
  id: string;
  title: string;
  kind: string;
  x: number;
  y: number;
};

type FlowCanvasEdge = {
  id: string;
  from: string;
  to: string;
  label: string;
  rework: boolean;
};

const flowNodeTones: Record<string, { fill: string; stroke: string }> = {
  start: { fill: '#e7f5ec', stroke: '#26744d' },
  approval: { fill: '#fff4df', stroke: '#9a6a18' },
  decision: { fill: '#eef1fb', stroke: '#596aa7' },
  parallel_fork: { fill: '#eef1fb', stroke: '#596aa7' },
  parallel_join: { fill: '#eef1fb', stroke: '#596aa7' },
  end: { fill: '#f1f3f2', stroke: '#68746e' },
};
const flowTaskTone = { fill: '#ffffff', stroke: '#4b7867' };

function flowCanvasModels(draft: Design['draft']) {
  const defaults = SencheWeb.flowCanvasDefaults;
  const finite = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const nodes: FlowCanvasNode[] = draft.nodes.map((node, index) => {
    const layout = node.layout as { x?: unknown; y?: unknown } | undefined;
    return {
      id: node.node_key,
      title: node.title,
      kind: node.kind,
      x: finite(layout?.x, defaults.originX + (index % defaults.columns) * defaults.columnWidth),
      y: finite(
        layout?.y,
        defaults.originY + Math.floor(index / defaults.columns) * defaults.rowHeight,
      ),
    };
  });
  const edges: FlowCanvasEdge[] = draft.transitions.map((edge, index) => ({
    id: 'flow-edge-' + index,
    from: edge.from,
    to: edge.to,
    label: edge.rework ? '退回' : edge.fallback ? '默认' : edge.when ? '条件' : '',
    rework: edge.rework === true,
  }));
  return { nodes, edges };
}

async function saveFlowCanvas(change: (draft: Design['draft']) => void) {
  const design = selected();
  if (!design) return;
  const draft = structuredClone(design.draft);
  change(draft);
  await flowApi.workflowSaveDraft([
    { definitionId: design.id, name: design.name, expectedVersion: design.version, draft },
  ]);
  await renderDesign();
}

let flowGraph: InstanceType<typeof SencheX6.Graph> | undefined;

function renderFlowCanvas(design?: Design) {
  flowGraph?.dispose();
  flowGraph = undefined;
  const container = document.getElementById('flow-canvas');
  if (!design || tab !== 'design' || !container) return;
  const defaults = SencheWeb.flowCanvasDefaults;
  container.style.height = defaults.viewportHeight + 'px';
  const model = flowCanvasModels(design.draft);
  const graph = new SencheX6.Graph({
    container,
    autoResize: container,
    grid: true,
    panning: true,
    mousewheel: { enabled: true, modifiers: ['ctrl', 'meta'] },
    connecting: {
      snap: true,
      allowBlank: false,
      allowLoop: false,
      allowNode: false,
      allowEdge: false,
      allowPort: true,
      allowMulti: true,
      highlight: true,
      connector: 'rounded',
      router: 'orth',
    },
    interacting: {
      nodeMovable: true,
      edgeMovable: false,
      arrowheadMovable: false,
      vertexMovable: false,
      vertexAddable: false,
      vertexDeletable: false,
    },
  });
  flowGraph = graph;
  for (const item of model.nodes) {
    const tone = flowNodeTones[item.kind] ?? flowTaskTone;
    graph.addNode({
      id: item.id,
      x: item.x,
      y: item.y,
      width: defaults.width,
      height: defaults.height,
      label: item.title,
      attrs: {
        body: {
          fill: tone.fill,
          stroke: tone.stroke,
          strokeWidth: item.id === selectedNode ? 2.5 : 1.5,
          rx: 8,
          ry: 8,
        },
        label: {
          fill: '#203b32',
          fontSize: 14,
          fontWeight: 600,
          textWrap: { width: -12, ellipsis: true },
        },
      },
      ports: {
        groups: {
          input: {
            position: 'left',
            attrs: { circle: { r: 5, magnet: true, fill: '#fff', stroke: tone.stroke } },
          },
          output: {
            position: 'right',
            attrs: { circle: { r: 5, magnet: true, fill: '#fff', stroke: tone.stroke } },
          },
        },
        items: [
          { id: 'input', group: 'input' },
          { id: 'output', group: 'output' },
        ],
      },
    });
  }
  for (const item of model.edges) {
    if (!graph.getCellById(item.from) || !graph.getCellById(item.to)) continue;
    graph.addEdge({
      id: item.id,
      source: { cell: item.from, port: 'output' },
      target: { cell: item.to, port: 'input' },
      labels: item.label
        ? [{ attrs: { label: { text: item.label, fill: '#526a60', fontSize: 12 } } }]
        : [],
      attrs: {
        line: {
          stroke: item.rework ? '#a65c52' : '#6b8177',
          strokeDasharray: item.rework ? '5 4' : undefined,
          targetMarker: { name: 'classic', size: 8 },
        },
      },
    });
  }
  graph.on('node:click', ({ node }) => {
    void clickDesign('flow3-node', node.id);
  });
  graph.on('node:moved', ({ node }) => {
    const point = node.position();
    void task(() =>
      saveFlowCanvas((draft) => {
        const item = draft.nodes.find((candidate) => candidate.node_key === node.id);
        if (item) item.layout = point;
      }),
    );
  });
  graph.on('edge:connected', ({ edge, isNew }) => {
    if (!isNew) return;
    const from = edge.getSourceCellId();
    const to = edge.getTargetCellId();
    if (!from || !to || from === to) return;
    void task(() =>
      saveFlowCanvas((draft) => {
        draft.transitions.push({ from, to });
      }),
    );
  });
  graph.zoomToFit({ padding: 24, maxScale: 1 });
}
