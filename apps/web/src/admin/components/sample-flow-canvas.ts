import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { SampleFlow } from '../model.ts';
import { layoutSampleFlow } from '../sample-flow-layout.ts';

const stateColors = { completed: '#52c41a', current: '#1677ff', pending: '#bfbfbf' };
const stateLabels = { completed: '已完成', current: '当前阶段', pending: '未到达' };

export default defineComponent({
  props: { flow: { type: Object as () => SampleFlow, required: true } },
  setup(props) {
    const canvas = ref<HTMLCanvasElement>(),
      viewport = ref<HTMLDivElement>();
    const layout = computed(() => layoutSampleFlow(props.flow));
    let observer: ResizeObserver | undefined;
    function arrow(
      context: CanvasRenderingContext2D,
      from: { x: number; y: number },
      to: { x: number; y: number },
      color: string,
    ) {
      const angle = Math.atan2(to.y - from.y, to.x - from.x);
      context.fillStyle = color;
      context.beginPath();
      context.moveTo(to.x, to.y);
      context.lineTo(
        to.x - 9 * Math.cos(angle - Math.PI / 6),
        to.y - 9 * Math.sin(angle - Math.PI / 6),
      );
      context.lineTo(
        to.x - 9 * Math.cos(angle + Math.PI / 6),
        to.y - 9 * Math.sin(angle + Math.PI / 6),
      );
      context.closePath();
      context.fill();
    }
    function draw() {
      const element = canvas.value;
      if (!element) return;
      const ratio = window.devicePixelRatio || 1,
        graph = layout.value;
      element.width = graph.width * ratio;
      element.height = graph.height * ratio;
      element.style.width = graph.width + 'px';
      element.style.height = graph.height + 'px';
      const context = element.getContext('2d');
      if (!context) return;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, graph.width, graph.height);
      context.lineWidth = 1.5;
      for (const edge of graph.edges) {
        const start = { x: edge.from.x + edge.from.width, y: edge.from.y + edge.from.height / 2 },
          end = { x: edge.to.x, y: edge.to.y + edge.to.height / 2 };
        const color = edge.rework
          ? '#fa8c16'
          : edge.to.state === 'completed'
            ? '#91caff'
            : '#d9d9d9';
        context.strokeStyle = color;
        context.setLineDash(edge.rework ? [6, 4] : []);
        context.beginPath();
        context.moveTo(start.x, start.y);
        context.bezierCurveTo(start.x + 32, start.y, end.x - 32, end.y, end.x, end.y);
        context.stroke();
        arrow(context, { x: end.x - 20, y: end.y }, end, color);
      }
      context.setLineDash([]);
      for (const node of graph.nodes) {
        const color = stateColors[node.state];
        context.fillStyle =
          node.state === 'current' ? '#e6f4ff' : node.state === 'completed' ? '#f6ffed' : '#fafafa';
        context.strokeStyle = color;
        context.lineWidth = node.state === 'current' ? 2.5 : 1.5;
        context.beginPath();
        context.roundRect(node.x, node.y, node.width, node.height, 8);
        context.fill();
        context.stroke();
        context.fillStyle = color;
        context.beginPath();
        context.roundRect(node.x, node.y, 6, node.height, [8, 0, 0, 8]);
        context.fill();
        context.fillStyle = '#262626';
        context.font = '600 14px "PingFang SC", "Microsoft YaHei", sans-serif';
        let title = node.title;
        while (title.length > 2 && context.measureText(title).width > node.width - 30)
          title = title.slice(0, -1);
        if (title !== node.title) title = title.slice(0, -1) + '…';
        context.fillText(title, node.x + 16, node.y + 26);
        context.fillStyle = color;
        context.font = '12px "PingFang SC", "Microsoft YaHei", sans-serif';
        context.fillText(stateLabels[node.state], node.x + 16, node.y + 48);
      }
    }
    function focusStage() {
      draw();
      const node = layout.value.nodes.find((n) => n.state === 'current');
      if (!node || !viewport.value) return;
      const box = viewport.value;
      box.scrollLeft = node.x - (box.clientWidth - node.width) / 2;
      box.scrollTop = node.y - 24;
    }
    onMounted(async () => {
      await nextTick();
      focusStage();
      if (viewport.value) {
        observer = new ResizeObserver(draw);
        observer.observe(viewport.value);
      }
    });
    watch(
      () => props.flow,
      () => nextTick(focusStage),
      { deep: true },
    );
    onBeforeUnmount(() => observer?.disconnect());
    return {
      canvas,
      viewport,
      description: computed(() =>
        props.flow.nodes.map((node) => `${node.title}：${stateLabels[node.state]}`).join('；'),
      ),
    };
  },
  template: `
    <div ref="viewport" class="flow-canvas-scroll" tabindex="0" role="region" aria-label="只读状态节点流程图，可滚动">
      <canvas ref="canvas" role="img" :aria-label="description"></canvas>
    </div>`,
});
