import { computed, defineComponent } from 'vue';
import type { SampleTimelineEvent } from '../model.ts';
import { formatSampleTime, sampleTimelineAction, sampleEventSummary } from '../sample-format.ts';

export default defineComponent({
  props: { events: { type: Array as () => SampleTimelineEvent[], required: true } },
  setup(props) {
    const rows = computed(() =>
      props.events.map((event) => ({
        ...event,
        ...sampleTimelineAction(event),
        summary: sampleEventSummary(event),
      })),
    );
    return { rows, formatSampleTime };
  },
  template: `
    <a-empty v-if="!events.length" description="暂无操作记录" />
    <a-timeline v-else class="sample-status-timeline">
      <a-timeline-item v-for="event in rows" :key="event.id" :color="event.color">
        <div class="timeline-event-heading">
          <a-tag :color="event.color">{{ event.label }}</a-tag>
          <span v-if="event.nodeTitle || event.nodeKey">{{ event.nodeTitle || event.nodeKey }}</span>
        </div>
        <time :datetime="event.at">{{ formatSampleTime(event.at) }}</time>
        <div class="timeline-actor">操作人：{{ event.actorName || '系统' }}</div>
        <p v-if="event.summary" class="timeline-summary">{{ event.summary }}</p>
      </a-timeline-item>
    </a-timeline>`,
});
