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
import {
  informationField,
  informationGroupTitle,
  primaryInformationTab,
} from '../sample-information-tabs.ts';
import './sample-stage-overview.css';

const StageFields = defineComponent({
  props: { rows: { type: Array as () => ReviewField[], required: true } },
  emits: ['file'],
  template: `
    <a-descriptions v-if="rows.length" bordered size="small" :column="{xs:1,sm:1,md:2}">
      <a-descriptions-item v-for="field in rows" :key="field.id" :label="field.label">
        <span :class="{ 'stage-missing': field.missing }">{{field.value}}</span>
        <a-button v-for="file in field.files" :key="file.id" type="link" size="small" @click="$emit('file',file.id)">
          {{file.label}}
        </a-button>
      </a-descriptions-item>
    </a-descriptions>`,
});

export default defineComponent({
  name: 'SampleStageOverview',
  components: { StageFields },
  props: {
    overview: { type: Object as () => StageOverview, required: true },
    busy: Boolean,
    compact: Boolean,
    fieldTab: String,
    groupTitle: String,
  },
  emits: ['handle', 'refresh'],
  setup(props, { emit }) {
    const sections = computed(() =>
      props.compact
        ? [{ title: '资料', rows: props.overview.infos.filter((stage) => stage.display) }]
        : stageSections(props.overview),
    );
    const opened = ref(''),
      pending = ref(false),
      problem = ref(''),
      forms = ref<ReviewForm[]>([]),
      historyPage = ref(1),
      hasMoreHistory = ref(false);
    let generation = 0;
    function reset() {
      generation++;
      opened.value = '';
      pending.value = false;
      problem.value = '';
      forms.value = [];
      historyPage.value = 1;
      hasMoreHistory.value = false;
    }
    watch(
      () => props.overview,
      () => {
        const previous = opened.value;
        reset();
        if (props.compact) openFirst(previous);
      },
    );
    onBeforeUnmount(reset);
    function expired(error: unknown) {
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
        reset();
        emit('refresh');
        return true;
      }
      return false;
    }
    async function toggle(stage: ReviewStage, page?: number) {
      const close = opened.value === stage.id && !page;
      reset();
      if (close) return;
      opened.value = stage.id;
      historyPage.value = page ?? 1;
      if (!stage.hasDetails) return;
      const token = generation;
      const overview = props.overview;
      pending.value = true;
      try {
        const result = await request<{ overview?: StageOverview } | null>(
          'samples/' + encodeURIComponent(overview.id) + '/workflow',
          { params: { overview: 1, stageKey: stage.id, historyPage: historyPage.value } },
        );
        if (token !== generation) return;
        forms.value = expandedForms(overview, stage.id, result?.overview, historyPage.value);
        hasMoreHistory.value = !!result?.overview?.hasMoreHistory;
      } catch (error) {
        if (token === generation && !expired(error))
          problem.value = error instanceof Error ? error.message : '资料加载失败';
      } finally {
        if (token === generation) pending.value = false;
      }
    }
    function openFirst(previous = '') {
      const rows = props.overview.infos.filter((stage) => stage.display && stage.hasDetails);
      const stage = rows.find((node) => node.id === previous) ?? rows[0];
      if (stage) void toggle(stage);
    }
    if (props.compact) openFirst();
    async function openFile(key: string) {
      const token = generation;
      try {
        await download(
          'samples/' + encodeURIComponent(props.overview.id) + '/workflow/attachment',
          { key, stageKey: opened.value, historyPage: historyPage.value },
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
    return {
      sections,
      opened,
      pending,
      problem,
      forms,
      visibleForms(node: ReviewStage) {
        return forms.value.filter(
          (form) =>
            !props.fieldTab ||
            !form.status ||
            props.fieldTab === primaryInformationTab(node.id, props.overview),
        );
      },
      informationGroupTitle,
      visibleFields(form: ReviewForm, node: ReviewStage) {
        return props.fieldTab && !form.status
          ? form.fields.filter((f) => informationField(props.fieldTab!, node.id, f.id))
          : form.fields;
      },
      historyPage,
      hasMoreHistory,
      toggle,
      openFile,
      color,
      formatSampleTime,
    };
  },
  template: `
    <section class="sample-stages" :class="{'information-stage':compact}" :aria-label="compact ? '业务资料' : '全流程'">
      <div v-if="!compact" class="stage-summary">
        <div>
          <strong>{{overview.summary}}</strong>
          <div v-if="overview.nextStep">{{overview.nextStep}}</div>
        </div>
        <span v-if="overview.blind">盲审中，部分资料已隐藏</span>
      </div>
      <section v-for="group in sections" :key="group.title">
        <h4 v-if="!compact">{{group.title}} · {{group.rows.length}}</h4>
        <article v-for="n in group.rows" :key="n.id" :class="{'stage-open':opened===n.id}">
          <div class="stage-heading">
            <button v-if="!compact" type="button" :aria-expanded="opened===n.id" :disabled="busy" @click="toggle(n)">
              <span class="stage-arrow" aria-hidden="true">{{opened===n.id ? '⌄' : '›'}}</span>
              <span class="stage-title">{{n.title}}<small v-if="n.rounds>1">第 {{n.rounds}} 轮</small></span>
              <span class="stage-owner" v-if="n.assignee">{{n.assignee}}</span>
              <span class="stage-missing" v-if="n.missing.length">{{n.missing.length}} 项待补</span>
              <a-tag :color="color[n.status]">{{n.statusLabel}}</a-tag>
            </button>
            <template v-else>
              <strong class="stage-title">{{groupTitle || informationGroupTitle(fieldTab,n.id,n.title)}}</strong>
              <a-tag :color="color[n.status]">{{n.statusLabel}}</a-tag>
            </template>
            <a-button v-if="n.actionable" type="link" size="small" :disabled="busy" @click="$emit('handle',n.id)">{{compact?'填写':'去办理'}}</a-button>
          </div>
          <div v-if="compact || opened===n.id" class="stage-detail">
            <div class="stage-missing" v-if="!compact && n.missing.length">{{n.missing.join('、')}}</div>
            <a-spin v-if="pending" size="small" />
            <a-alert v-else-if="problem" type="warning" :message="problem">
              <template #action><a-button size="small" @click="$emit('refresh')">刷新流程</a-button></template>
            </a-alert>
            <template v-else>
              <div v-if="historyPage > 1 || hasMoreHistory" class="stage-pager">
                <span>办理记录 · 第 {{historyPage}} 页</span>
                <a-button size="small" :disabled="historyPage<=1 || busy" @click="toggle(n,historyPage-1)">上一页</a-button>
                <a-button size="small" :disabled="!hasMoreHistory || busy" @click="toggle(n,historyPage+1)">下一页</a-button>
              </div>
              <section v-for="(form,index) in visibleForms(n)" :key="index">
                <h4 v-if="form.status">{{form.title}} · {{form.status}}</h4>
                <stage-fields :rows="visibleFields(form,n)" @file="openFile" />
                <details v-if="form.history.length" class="stage-history" :open="!form.fields.length || historyPage > 1">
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
              <div v-if="!visibleForms(n).length" class="stage-empty">{{n.statusLabel}}</div>
            </template>
            <div class="stage-next" v-if="!compact && n.next.length">流转方向　{{n.next.join('　/　')}}</div>
            <div v-if="!compact && overview.definitionNumber" class="stage-next">适用流程　第 {{overview.definitionNumber}} 版</div>
          </div>
        </article>
      </section>
    </section>`,
});
