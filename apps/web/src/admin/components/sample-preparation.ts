import { preparationLabel } from '@senche/constants';
import { computed, defineComponent, onMounted, ref } from 'vue';
import { message } from 'ant-design-vue';
import { download, request, uploadAttachment } from '../../request/admin-api.ts';

const kinds = { bom: '买手报价', design: '设计', risk: '风控审核' } as const;
const results = { pending: '待审核', passed: '已通过', rejected: '未通过' };
type Kind = keyof typeof kinds;
interface PreparationField {
  field_key: string;
  label: string;
  type: string;
  value?: unknown;
  required?: boolean;
  validation?: { options?: string[]; min?: number; max?: number };
}
interface Definition {
  kind: Kind;
  formVersionId: string;
  fields: PreparationField[];
}
interface Revision {
  kind: Kind;
  revision: number;
  content: string;
  formVersionId?: string;
  values?: Record<string, unknown>;
  fields?: PreparationField[];
  actorId: string;
  at: string;
  result: keyof typeof results;
}
interface Preparation {
  status: Parameters<typeof preparationLabel>[0];
  canSelect: boolean;
  canDecide: boolean;
  canEdit: boolean;
  canReview: boolean;
  canReady: boolean;
  forms: Revision[];
  definitions: Definition[];
  events: { action: string; actorId: string; at: string }[];
}
const actions: Record<string, string> = {
  select: '初筛通过',
  ready: '确认上会',
  reselect: '退回初筛',
  eliminate: '淘汰',
  submit: '提交表单',
  review: '审核表单',
};

export default defineComponent({
  props: { selectionStage: String, sampleId: { type: String, required: true } },
  setup(props) {
    const state = ref<Preparation>(),
      busy = ref(false),
      error = ref('');
    const kind = ref<Kind>('bom'),
      draft = ref<Record<string, unknown>>({});
    const definition = computed(() => {
      const form = state.value?.definitions.find((item) => item.kind === kind.value);
      if (form?.formVersionId !== 'preparation-bom/1') return form;
      return {
        ...form,
        fields: form.fields.filter((field) => field.field_key !== 'buyer_bom_lines'),
      };
    });
    const history = computed(() =>
      (state.value?.forms ?? [])
        .filter((item) => item.kind === kind.value)
        .sort((a, b) => b.revision - a.revision),
    );
    const missing = computed(() =>
      (definition.value?.fields ?? []).filter(
        (field) =>
          field.required &&
          (draft.value[field.field_key] == null ||
            String(draft.value[field.field_key]).trim() === ''),
      ),
    );
    function riskBlocker(item: Revision) {
      if (item.kind !== 'risk') return '';
      return item.values?.supplier_risk_free === 'yes' ? '' : '请确认供应商无风险';
    }
    function choose(value: Kind) {
      kind.value = value;
      const previous = history.value[0]?.values ?? {};
      draft.value = Object.fromEntries(
        (definition.value?.fields ?? [])
          .filter((field) => Object.hasOwn(previous, field.field_key))
          .map((field) => [field.field_key, previous[field.field_key]]),
      );
    }
    async function load() {
      state.value = await request<Preparation>('inbound/preparation', {
        params: { sampleId: props.sampleId },
      });
      choose(kind.value);
    }
    async function refresh() {
      error.value = '';
      try {
        await load();
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : '读取准备状态失败';
      }
    }
    async function write(action: string, fields: Record<string, unknown> = {}) {
      if (busy.value) return;
      busy.value = true;
      try {
        await request('inbound/preparation', {
          method: 'POST',
          body: { sampleId: props.sampleId, action, ...fields },
        });
        await refresh();
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '操作失败');
      } finally {
        busy.value = false;
      }
    }
    async function upload(file: File, key: string) {
      busy.value = true;
      try {
        draft.value[key] = await uploadAttachment(file, props.sampleId);
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '上传失败');
      } finally {
        busy.value = false;
      }
      return false;
    }
    async function open(fileId: string) {
      try {
        await download('attachments/download', { key: fileId }, '附件');
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '附件下载失败');
      }
    }
    onMounted(refresh);
    return {
      state,
      preparationLabel,
      kinds,
      results,
      actions,
      kind,
      draft,
      definition,
      history,
      missing,
      riskBlocker,
      choose,
      write,
      busy,
      error,
      refresh,
      upload,
      open,
    };
  },
  template: `<a-card title="选品进度">
    <a-alert v-if="error" type="error" :message="error"><template #action><a-button @click="refresh">重试</a-button></template></a-alert>
    <template v-else-if="state">
      <a-alert v-if="selectionStage==='N4_CONFIRM_MEETING' && !state.canReady" type="warning" message="会前资料尚未齐全，仍可确认上会" />
      <a-space v-if="!selectionStage" wrap><a-tag>{{preparationLabel(state.status, state.canReady)}}</a-tag>
        <a-button v-if="state.canSelect" :disabled="busy" @click="write('select')">初筛通过</a-button>
        <template v-if="state.canDecide && state.status==='preparing'">
          <a-button type="primary" :disabled="busy || !state.canReady" @click="write('ready')">确认上会</a-button>
          <a-button :disabled="busy" @click="write('reselect')">退回初筛</a-button>
          <a-popconfirm title="确认淘汰此样品？" @confirm="write('eliminate')"><a-button danger :disabled="busy">淘汰</a-button></a-popconfirm>
        </template>
      </a-space>
      <template v-if="state.status!=='unselected'">
        <a-tabs v-if="state.definitions.length > 1" :active-key="kind" @change="choose"><a-tab-pane v-for="item in state.definitions" :key="item.kind" :tab="kinds[item.kind]" /></a-tabs>
        <a-form v-if="state.status==='preparing' && state.canEdit && definition" :model="draft" layout="vertical" @finish="write('submit',{kind,formVersionId:definition.formVersionId,values:draft,revision:history[0]?.revision ?? 0})">
          <a-form-item v-for="field in definition.fields" :key="field.field_key" :label="field.label" :required="field.required">
            <a-select v-if="field.type==='select' || field.type==='multi_select'" v-model:value="draft[field.field_key]" allow-clear :mode="field.type==='multi_select'?'multiple':undefined" :options="(field.validation?.options ?? []).map(value=>({value,label:value}))" />
            <a-input-number v-else-if="field.type==='number' || field.type==='decimal'" v-model:value="draft[field.field_key]" :min="field.validation?.min" :max="field.validation?.max" />
            <a-textarea v-else-if="field.type==='long_text'" v-model:value="draft[field.field_key]" :rows="3" />
            <a-space v-else-if="field.type==='file'"><a-upload accept=".pdf,.xls,.xlsx,.doc,.docx,.jpg,.jpeg,.png" :show-upload-list="false" :before-upload="file=>upload(file,field.field_key)"><a-button :disabled="busy">{{draft[field.field_key]?'更换附件':'选择附件'}}</a-button></a-upload><a-button v-if="draft[field.field_key]" type="link" @click="open(draft[field.field_key])">查看附件</a-button><a-button v-if="draft[field.field_key]" type="link" @click="draft[field.field_key]=null">移除</a-button></a-space>
            <a-input v-else v-model:value="draft[field.field_key]" :type="field.type==='date'?'date':'text'" />
          </a-form-item>
          <a-alert v-if="missing.length" type="info" :message="'请填写'+missing.map(f=>f.label).join('、')" /><a-button :disabled="busy || !!missing.length" html-type="submit">提交本表</a-button>
        </a-form>
        <a-list :data-source="history" :locale="{emptyText:'暂无可见版本'}">
          <template #renderItem="{item}"><a-list-item><div>
            <strong>版本 {{item.revision}} · {{results[item.result]}}</strong>
            <p>{{item.actorId}} · {{item.at}}</p><dl v-if="item.formVersionId"><template v-for="field in item.fields" :key="field.field_key"><dt>{{field.label}}</dt><dd style="white-space:pre-wrap"><a-button v-if="field.type==='file' && field.value" type="link" @click="open(field.value)">查看附件</a-button><template v-else>{{Array.isArray(field.value)?field.value.join('、'):(field.value ?? '—')}}</template></dd></template></dl>
            <p v-else style="white-space:pre-wrap">{{item.content}}</p>
            <a-space v-if="state.status==='preparing' && state.canReview && item.revision===history[0]?.revision && item.result==='pending'">
              <a-alert v-if="riskBlocker(item)" type="warning" :message="riskBlocker(item)" /><a-button :disabled="busy || !!riskBlocker(item)" @click="write('review',{kind,revision:item.revision,result:'passed'})">审核通过</a-button>
              <a-button :disabled="busy" @click="write('review',{kind,revision:item.revision,result:'rejected'})">审核不通过</a-button>
            </a-space>
          </div></a-list-item></template>
        </a-list>
        <p v-for="(event,index) in state.events" :key="index">{{actions[event.action] || event.action}} · {{event.actorId}} · {{event.at}}</p>
      </template>
    </template>
  </a-card>`,
});
