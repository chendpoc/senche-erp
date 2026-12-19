import { computed, defineComponent, nextTick, ref, watch } from 'vue';
import {
  VueFlow,
  Handle,
  Position,
  MarkerType,
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
} from '@vue-flow/core';
import '@vue-flow/core/dist/style.css';
import '@vue-flow/core/dist/theme-default.css';
import './flow-canvas.css';
import type { ConfigTransition } from '../config-model.ts';
import { diagram, type Card } from '../flow-structure.ts';

export default defineComponent({
  components: { VueFlow, Handle, BaseEdge, EdgeLabelRenderer },
  props: {
    nodes: { type: Array as () => Card[], required: true },
    transitions: { type: Array as () => ConfigTransition[], required: true },
    completedNodes: Array as () => string[],
    readonly: Boolean,
    editable: Boolean,
    selected: String,
  },
  emits: ['select', 'insert', 'add-node'],
  setup(props, { emit, expose }) {
    const view = ref<InstanceType<typeof VueFlow>>();
    const menu = ref<{ x: number; y: number; index: number } | null>(null);
    const scene = computed(() => diagram(props, props.readonly));
    function onContextMenu(event: MouseEvent) {
      menu.value = null;
      if (!props.editable) return;
      const host = event.currentTarget as HTMLElement;
      const rect = host.getBoundingClientRect();
      const buttons = [...host.querySelectorAll<HTMLElement>('.sc-insert[data-edge-index]')];
      if (!buttons.length) return;
      let best = buttons[0],
        distance = Infinity;
      for (const button of buttons) {
        const box = button.getBoundingClientRect();
        const delta =
          (box.left + box.width / 2 - event.clientX) ** 2 +
          (box.top + box.height / 2 - event.clientY) ** 2;
        if (delta < distance) {
          distance = delta;
          best = button;
        }
      }
      menu.value = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
        index: Number(best.dataset.edgeIndex),
      };
    }
    function addNode(special: boolean) {
      const index = menu.value?.index;
      menu.value = null;
      if (index === undefined || !Number.isFinite(index)) return;
      emit('add-node', index, special);
    }
    const edges = computed(() =>
      scene.value.edges.map((e) => ({
        ...e,
        markerEnd: MarkerType.ArrowClosed,
        type: e.data.insert && props.editable ? 'insert' : 'smoothstep',
      })),
    );
    const active = computed(() => scene.value.hidden.get(props.selected ?? '') ?? props.selected);
    function fit() {
      view.value?.fitView({ padding: 0.08, maxZoom: 1 });
    }
    function locate(key: string) {
      const node = scene.value.nodes.find((n) => n.id === (scene.value.hidden.get(key) ?? key));
      if (!node) return;
      const axis = scene.value.nodes.find((n) => n.id === 'N5_PRODUCT_MEETING');
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const width = view.value?.dimensions.width ?? 0;
          const x = width >= 860 && axis ? axis.position.x : node.position.x;
          view.value?.setCenter(x + 118, node.position.y + 38, {
            zoom: 1,
            duration: 240,
          });
        }),
      );
    }
    watch(
      () => props.nodes.length,
      () => nextTick(fit),
    );
    expose({ fit, locate });
    const states: Record<string, string> = {
      completed: '已完成',
      current: '当前阶段',
      pending: '未到达',
    };
    function caption(n: Card) {
      const status =
        n.node_key === 'END_KEEP'
          ? '挂起'
          : n.node_key === 'N4_PRE_PRICING'
            ? '通过后解锁普通扫码'
            : n.node_key === 'N4_CONFIRM_MEETING'
              ? '资料缺失仅提醒'
              : n.node_key === 'N5_PRODUCT_MEETING'
                ? '按评审结论分流'
                : n.kind === 'end'
                  ? '流程结束'
                  : n.formName || '未关联表单';
      if (props.readonly)
        return [
          states[n.state ?? ''],
          n.node_key === 'END_KEEP' && n.state === 'current'
            ? '挂起'
            : n.kind === 'parallel_fork'
              ? n.formName
              : '',
        ]
          .filter(Boolean)
          .join(' · ');
      return status;
    }
    return {
      view,
      scene,
      edges,
      menu,
      onContextMenu,
      addNode,
      Position,
      active,
      fit,
      caption,
      path: getSmoothStepPath,
      select: (key: string) => {
        if (!props.readonly) emit('select', key);
      },
    };
  },
  template: `
    <div class="sc-flow" :class="{'sc-flow-read':readonly}" @contextmenu.prevent="onContextMenu">
      <vue-flow ref="view" :nodes="scene.nodes" :edges="edges" :nodes-draggable="false" :nodes-connectable="false" :elements-selectable="false"
        :delete-key-code="null" :min-zoom="0.18" :max-zoom="1.8" fit-view-on-init>
        <template #node-step="{data,id}">
          <handle :position="Position.Left" type="target"/>
          <button type="button" :disabled="readonly" class="sc-step" :class="[data.state,{chosen:id===active,invalid:data.issue}]" @click="select(id)">
            <strong :title="data.title">{{data.title}}</strong>
            <span :title="caption(data)">{{caption(data)}}</span>
            <small v-if="!readonly&&['N1_SUBMIT','N2_WAREHOUSE_IN'].includes(id)">系统固定</small>
            <small v-if="data.issue" class="sc-warning">待完善</small>
          </button>
          <handle :position="Position.Right" type="source"/>
        </template>
        <template #edge-insert="edge">
          <base-edge :path="path(edge)[0]" :marker-end="edge.markerEnd"/>
          <edge-label-renderer>
            <span v-if="edge.label" class="sc-edge-label" :style="{transform:'translate(-50%, -100%) translate('+path(edge)[1]+'px,'+(path(edge)[2]-20)+'px)'}">{{edge.label}}</span>
            <button type="button" class="sc-insert nodrag nopan" :data-edge-index="edge.data.index" aria-label="插入步骤" :style="{transform:'translate(-50%, -50%) translate('+path(edge)[1]+'px,'+path(edge)[2]+'px)'}" @click="$emit('insert',edge.data.index)">+</button>
          </edge-label-renderer>
        </template>
      </vue-flow>
      <div v-if="menu" class="sc-menu-mask" @click="menu=null" @contextmenu.prevent="menu=null"></div>
      <div v-if="menu" class="sc-context-menu" :style="{left:menu.x+'px', top:menu.y+'px'}" role="menu" aria-label="画布操作">
        <div class="sc-context-title">在此添加节点</div>
        <button type="button" role="menuitem" @click="addNode(false)">办理步骤</button>
        <button type="button" role="menuitem" @click="addNode(true)">专项填报</button>
      </div>
      <a-space class="sc-controls" :size="4">
        <a-button aria-label="缩小" @click="view.zoomOut()">−</a-button>
        <a-button aria-label="放大" @click="view.zoomIn()">+</a-button>
        <a-button @click="fit">适配画布</a-button>
        <a-button v-if="!readonly" @click="view.setViewport({x:0,y:0,zoom:1});view.fitView({nodes:[scene.nodes[0].id],maxZoom:1})">回到起点</a-button>
      </a-space>
    </div>`,
});
