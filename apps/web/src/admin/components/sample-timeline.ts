import { defineComponent } from 'vue';
import type { SampleTimelineEvent } from '../model.ts';
import { formatSampleTime, sampleActionLabel, sampleEventSummary } from '../sample-format.ts';

export default defineComponent({
  props: { events: { type: Array as () => SampleTimelineEvent[], required: true } },
  setup() {
    function color(event: SampleTimelineEvent) {
      if (event.action.includes('reject')) return 'red';
      if (event.action.includes('confirm') || event.action.includes('approve')) return 'green';
      return 'blue';
    }
    return { color, formatSampleTime, sampleActionLabel, sampleEventSummary };
  },
  template: `
    <a-empty v-if="!events.length" description="暂无操作记录" />
    <a-timeline v-else class="sample-status-timeline">
      <a-timeline-item v-for="event in events" :key="event.id" :color="color(event)">
        <div class="timeline-event-heading">
          <a-tag :color="color(event)">{{ sampleActionLabel(event.action) }}</a-tag>
          <span v-if="event.nodeTitle || event.nodeKey">{{ event.nodeTitle || event.nodeKey }}</span>
        </div>
        <time :datetime="event.at">{{ formatSampleTime(event.at) }}</time>
        <div class="timeline-actor">操作人：{{ event.actorName || '系统' }}</div>
        <p class="timeline-summary">{{ sampleEventSummary(event) }}</p>
      </a-timeline-item>
    </a-timeline>`,
});
