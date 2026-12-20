import { defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Graph, Shape } from '@antv/x6';
import type { ConfigNode, ConfigTransition } from '../config-model.ts';
import { actionLabels, layoutWorkflow, nodeKindLabels } from '../config-model.ts';

export type CanvasNodeState = 'completed' | 'current' | 'pending';
export type X6Node = ConfigNode & { formName?: string; state?: CanvasNodeState; issue?: boolean };
const roleLabels = {
  owner: '负责人',
  role: '角色',
  department_head: '部门主管',
  user: '指定成员',
  category_role: '按品类分派',
} as const;
const stateLabels = { completed: '已完成', current: '当前阶段', pending: '未到达' } as const;

function card(node: Graph.Node) {
  const data = node.getData<X6Node>(),
    button = document.createElement('button');
  button.type = 'button';
  button.dataset.flowNode = node.id;
  button.className = `x6-node-card ${data.state ?? 'pending'}${data.issue ? ' has-issue' : ''}`;
  button.setAttribute(
    'aria-label',
    `${data.title}，${data.state ? stateLabels[data.state] : '配置节点'}`,
  );
  button.setAttribute('aria-pressed', String(Boolean(data.issue)));
  const title = document.createElement('strong');
  title.textContent = data.title;
  const role = document.createElement('span');
  role.className = 'x6-node-role';
  role.textContent = roleLabels[data.assignee_policy.kind];
  const form = document.createElement('span');
  form.className = 'x6-node-form';
  form.textContent = data.formName || '未挂载表单';
  const actions = document.createElement('span');
  actions.className = 'x6-node-actions';
  for (const action of data.allowed_actions) {
    const badge = document.createElement('small');
    badge.textContent = actionLabels[action];
    actions.append(badge);
  }
  const state = document.createElement('em');
  state.textContent = data.state ? stateLabels[data.state] : nodeKindLabels[data.kind];
  button.append(title, role, form, actions, state);
  return button;
}
let registered = false;
function register() {
  if (registered) return;
  Shape.HTML.register({
    shape: 'senche-flow-card',
    width: 230,
    height: 132,
    effect: ['data'],
    html: card,
  });
  registered = true;
}
const portMarkup = [
  { tagName: 'circle', selector: 'portHit' },
  { tagName: 'circle', selector: 'portBody' },
];
const ports = {
  groups: {
    in: {
      position: 'left',
      markup: portMarkup,
      attrs: {
        portHit: { r: 13, magnet: 'passive', class: 'x6-port-hit' },
        portBody: { r: 6, class: 'x6-port', pointerEvents: 'none' },
      },
    },
    out: {
      position: 'right',
      markup: portMarkup,
      attrs: {
        portHit: { r: 13, magnet: true, class: 'x6-port-hit' },
        portBody: { r: 6, class: 'x6-port', pointerEvents: 'none' },
      },
    },
  },
  items: [
    { id: 'in', group: 'in' },
    { id: 'out', group: 'out' },
  ],
};

export default defineComponent({
  props: {
    nodes: { type: Array as () => X6Node[], required: true },
    transitions: { type: Array as () => ConfigTransition[], required: true },
    readonly: { type: Boolean, default: false },
    selectedKey: { type: String, default: '' },
    selectedEdgeIndex: { type: Number, default: -1 },
  },
  emits: [
    'select:node',
    'select:edge',
    'move:node',
    'connect',
    'remove:node',
    'remove:edge',
    'add:node',
  ],
  setup(props, { emit, expose }) {
    const container = ref<HTMLDivElement>();
    const menu = ref<{ x: number; y: number; point: { x: number; y: number } } | null>(null);
    const kinds: ConfigNode['kind'][] = ['task', 'decision', 'end'];
    let graph: Graph | undefined;
    function openMenu(event: MouseEvent) {
      menu.value = null;
      if (props.readonly || !graph || !container.value) return;
      const rect = container.value.getBoundingClientRect();
      menu.value = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
        point: graph.clientToLocal(event.clientX, event.clientY),
      };
    }
    function addNode(kind: ConfigNode['kind']) {
      const target = menu.value?.point;
      menu.value = null;
      if (target) emit('add:node', kind, target);
    }
    function normalized() {
      return props.nodes.every((node) => node.layout)
        ? props.nodes
        : layoutWorkflow({ nodes: props.nodes, transitions: props.transitions }).nodes;
    }
    function sync() {
      if (!graph) return;
      const nodes = normalized(),
        ids = new Set(nodes.map((node) => node.node_key));
      for (const cell of graph.getNodes()) {
        if (!ids.has(cell.id)) graph.removeCell(cell);
      }
      for (const node of nodes) {
        const data = { ...node, issue: node.issue || node.node_key === props.selectedKey },
          existing = graph.getCellById(node.node_key);
        if (existing?.isNode()) {
          existing.position(node.layout?.x ?? 40, node.layout?.y ?? 40);
          existing.setData(data);
        } else {
          graph.addNode({
            id: node.node_key,
            shape: 'senche-flow-card',
            x: node.layout?.x ?? 40,
            y: node.layout?.y ?? 40,
            data,
            ports: props.readonly ? { groups: ports.groups, items: [] } : ports,
          });
        }
      }
      const edgeIds = new Set(props.transitions.map((_, index) => `flow-edge-${index}`));
      for (const cell of graph.getEdges()) {
        if (!edgeIds.has(cell.id)) graph.removeCell(cell);
      }
      props.transitions.forEach((edge, index) => {
        const selected = index === props.selectedEdgeIndex,
          id = `flow-edge-${index}`,
          source = { cell: edge.from, anchor: 'right' as const },
          target = { cell: edge.to, anchor: 'left' as const },
          labels = edge.label
            ? [{ attrs: { text: { text: edge.label, fill: '#595959', fontSize: 12 } } }]
            : [],
          attrs = {
            line: {
              stroke: edge.rework ? '#fa8c16' : selected ? '#1677ff' : '#a3b1c6',
              strokeWidth: selected ? 2.5 : 1.5,
              strokeDasharray: edge.rework ? '6 4' : undefined,
              targetMarker: 'classic',
            },
          },
          existing = graph.getCellById(id);
        if (existing?.isEdge()) {
          existing.setSource(source);
          existing.setTarget(target);
          existing.setConnector('rounded', { radius: 8 });
          existing.setLabels(labels);
          existing.setAttrs(attrs);
        } else {
          graph!.addEdge({
            id,
            source,
            target,
            connector: { name: 'rounded', args: { radius: 8 } },
            labels,
            attrs,
          });
        }
      });
    }
    function fit() {
      graph?.zoomToFit({ padding: 24, minScale: 0.2, maxScale: 1.2, preserveAspectRatio: true });
      graph?.centerContent();
    }
    function focusStart() {
      if (!graph) return;
      const start = props.nodes.find((node) => node.kind === 'start') ?? props.nodes[0];
      if (!start) return;
      const cell = graph.getCellById(start.node_key);
      if (!cell) return;
      graph.zoomTo(1);
      const { x, y } = cell.getBBox();
      graph.translate(24 - x, 52 - y);
    }
    function highlight(key: string) {
      if (!graph) return;
      for (const node of graph.getNodes()) {
        const data = node.getData<X6Node>();
        node.setData({ ...data, issue: node.id === key });
      }
      const target = graph.getCellById(key);
      if (target) graph.centerCell(target);
    }
    onMounted(async () => {
      register();
      await nextTick();
      graph = new Graph({
        container: container.value!,
        panning: true,
        mousewheel: { enabled: true, modifiers: ['ctrl', 'meta'] },
        scaling: { min: 0.2, max: 1.6 },
        interacting: () => ({
          nodeMovable: !props.readonly,
          edgeMovable: false,
          arrowheadMovable: false,
          magnetConnectable: !props.readonly,
        }),
        connecting: {
          allowBlank: false,
          allowNode: true,
          allowEdge: false,
          allowLoop: false,
          allowMulti: false,
          snap: { radius: 36 },
          highlight: true,
          validateConnection: ({ sourceCell, targetCell }) =>
            !props.readonly && Boolean(sourceCell && targetCell && sourceCell.id !== targetCell.id),
        },
      });
      graph.on('node:moved', ({ node }) => emit('move:node', node.id, node.position()));
      graph.on('edge:connected', ({ edge, isNew }) => {
        if (!isNew || edge.id.startsWith('flow-edge-')) return;
        const from = edge.getSourceCellId(),
          to = edge.getTargetCellId();
        queueMicrotask(() => {
          graph?.removeCell(edge);
          if (from && to) emit('connect', from, to);
        });
      });
      graph.on('edge:click', ({ edge }) => {
        if (!props.readonly) emit('select:edge', Number(edge.id.replace('flow-edge-', '')));
      });
      container.value!.addEventListener('click', (event) => {
        if (props.readonly || !(event.target instanceof Element)) return;
        const key =
          event.target.closest<HTMLButtonElement>('button[data-flow-node]')?.dataset.flowNode;
        if (key) emit('select:node', key);
      });
      container.value!.addEventListener('keydown', (event) => {
        if (props.readonly || event.key !== 'Delete') return;
        if (props.selectedEdgeIndex >= 0) emit('remove:edge', props.selectedEdgeIndex);
        else if (props.selectedKey) emit('remove:node', props.selectedKey);
      });
      sync();
      if (props.readonly) fit();
      else focusStart();
    });
    watch(
      () => [props.nodes, props.transitions, props.selectedKey, props.selectedEdgeIndex],
      sync,
      {
        deep: true,
      },
    );
    onBeforeUnmount(() => graph?.dispose());
    expose({ fit, highlight, sync });
    return { container, fit, focusStart, menu, kinds, openMenu, addNode, nodeKindLabels };
  },
  template: `
    <div class="x6-canvas-shell" :class="{'is-readonly':readonly}" @contextmenu.prevent="openMenu">
      <div ref="container" class="x6-canvas" tabindex="0" role="region" aria-label="流程配置画布，可使用鼠标拖拽和连接节点"></div>
      <div v-if="menu" class="sc-menu-mask" @click="menu=null" @contextmenu.prevent="menu=null"></div>
      <div v-if="menu" class="sc-context-menu" :style="{left:menu.x+'px', top:menu.y+'px'}" role="menu" aria-label="画布操作">
        <div class="sc-context-title">在此添加节点</div>
        <button v-for="kind in kinds" :key="kind" type="button" role="menuitem" @click="addNode(kind)">{{ nodeKindLabels[kind] }}</button>
      </div>
      <a-space class="x6-fit-button"><a-button v-if="!readonly" size="small" @click="focusStart">回到起点</a-button><a-button size="small" @click="fit">适配画布</a-button></a-space>
    </div>`,
});
