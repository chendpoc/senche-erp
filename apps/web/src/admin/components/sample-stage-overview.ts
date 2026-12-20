import { computed, defineComponent, onBeforeUnmount, ref, watch } from 'vue';
import { message } from 'ant-design-vue';
import {
  expandedForms,
  stageSections,
  type ReviewField,
  type ReviewForm,
  type ReviewStage,
  type StageOverview,
} from '@senche/utils/workflow-stage';
import { ApiError, download, request } from '../../request/admin-api.ts';
import { formatSampleTime } from '../sample-format.ts';
import './sample-stage-overview.css';

const StageFields = defineComponent({
  props: { rows: { type: Array as () => ReviewField[], required: true } },
  emits: ['file'],
  template: `
    <dl v-if="rows.length" class="stage-fields">
      <div v-for="field in rows" :key="field.id">
        <dt>{{ field.label }}</dt>
        <dd :class="{ 'stage-missing': field.missing }">{{ field.value }}
          <a-button v-for="file in field.files" :key="file.id" type="link" size="small" @click="$emit('file',file.id)">
            {{ file.label }}
          </a-button>
        </dd>
      </div>
    </dl>`,
});

export default defineComponent({
  name: 'SampleStageOverview',
  components: { StageFields },
  props: {
    overview: { type: Object as () => StageOverview, required: true },
    busy: Boolean,
  },
  emits: ['handle', 'refresh'],
  setup(props, { emit }) {
    const sections = computed(() => stageSections(props.overview));
    const opened = ref(''),
      pending = ref(false),
      problem = ref(''),
      forms = ref<ReviewForm[]>([]);
    let generation = 0;
    function reset() {
      generation++;
      opened.value = '';
      pending.value = false;
      problem.value = '';
      forms.value = [];
    }
    watch(() => props.overview, reset);
    onBeforeUnmount(reset);
    function expired(error: unknown) {
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
        reset();
        emit('refresh');
        return true;
      }
      return false;
    }
    async function toggle(stage: ReviewStage) {
      const close = opened.value === stage.id;
      reset();
      if (close) return;
      opened.value = stage.id;
      if (!stage.hasDetails) return;
      const token = generation;
      const overview = props.overview;
      pending.value = true;
      try {
        const result = await request<{ overview?: StageOverview } | null>(
          'samples/' + encodeURIComponent(overview.id) + '/workflow',
          { params: { overview: 1, stageKey: stage.id } },
        );
        if (token === generation) forms.value = expandedForms(overview, stage.id, result?.overview);
      } catch (error) {
        if (token === generation && !expired(error))
          problem.value = error instanceof Error ? error.message : '资料加载失败';
      } finally {
        if (token === generation) pending.value = false;
      }
    }
    async function openFile(key: string) {
      const token = generation;
      try {
        await download(
          'samples/' + encodeURIComponent(props.overview.id) + '/workflow/attachment',
          { key, stageKey: opened.value },
          '附件',
        );
      } catch (error) {
        if (token === generation && !expired(error))
          message.error(error instanceof Error ? error.message : '附件下载失败');
      }
    }
    const color: Record<string, string> = {
      completed: 'green',
      active: 'blue',
      needs_rework: 'orange',
      returned: 'orange',
    };
    return { sections, opened, pending, problem, forms, toggle, openFile, color, formatSampleTime };
  },
  template: `
    <section class="sample-stages" aria-label="全流程">
      <div class="stage-summary">
        <strong>{{overview.summary}}</strong>
        <span v-if="overview.blind">盲审中，部分资料已隐藏</span>
      </div>
      <section v-for="group in sections" :key="group.title">
        <h4>{{group.title}} · {{group.rows.length}}</h4>
        <article v-for="n in group.rows" :key="n.id" :class="{'stage-open':opened===n.id}">
          <div class="stage-heading">
            <button type="button" :aria-expanded="opened===n.id" :disabled="busy" @click="toggle(n)">
              <span class="stage-arrow" aria-hidden="true">{{opened===n.id ? '⌄' : '›'}}</span>
              <span class="stage-title">{{n.title}}<small v-if="n.rounds>1">第 {{n.rounds}} 轮</small></span>
              <span class="stage-owner" v-if="n.assignee">{{n.assignee}}</span>
              <span class="stage-missing" v-if="n.missing.length">{{n.missing.length}} 项待补</span>
              <a-tag :color="color[n.status]">{{n.statusLabel}}</a-tag>
            </button>
            <a-button v-if="n.actionable" type="link" size="small" :disabled="busy" @click="$emit('handle',n.id)">去办理</a-button>
          </div>
          <div v-if="opened===n.id" class="stage-detail">
            <div class="stage-missing" v-if="n.missing.length">{{n.missing.join('、')}}</div>
            <a-spin v-if="pending" size="small" />
            <a-alert v-else-if="problem" type="warning" :message="problem">
              <template #action><a-button size="small" @click="$emit('refresh')">刷新流程</a-button></template>
            </a-alert>
            <template v-else>
              <section v-for="(form,index) in forms" :key="index">
                <h4 v-if="form.status">{{form.title}} · {{form.status}}</h4>
                <stage-fields :rows="form.fields" @file="openFile" />
                <details v-if="form.history.length" class="stage-history" :open="!form.fields.length">
                  <summary>办理记录 · {{form.history.length}}</summary>
                  <div v-for="event in form.history" :key="event.id">
                    <strong>第 {{event.round}} 轮 · {{event.action}}</strong>
                    <span>{{event.actor}} {{formatSampleTime(event.at)}} {{event.source}}</span>
                    <p v-if="event.note">{{event.note}}</p>
                    <p v-if="event.targets?.length">退回至 {{event.targets.join('、')}}</p>
                    <stage-fields :rows="event.fields" @file="openFile" />
                  </div>
                </details>
                <div v-else-if="!form.fields.length" class="stage-empty">暂无可查看的记录</div>
              </section>
              <div v-if="!forms.length" class="stage-empty">{{n.statusLabel}}</div>
            </template>
            <div class="stage-next" v-if="n.next.length">流转方向　{{n.next.join('　/　')}}</div>
          </div>
        </article>
      </section>
    </section>`,
});
