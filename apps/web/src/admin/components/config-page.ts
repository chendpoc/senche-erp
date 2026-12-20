import { computed, defineComponent, onMounted, ref } from 'vue';
import { message } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import type { ConfigNode, PublishedForm, WorkflowDraft } from '../config-model.ts';
import { createField, createWorkflowDraft } from '../config-model.ts';
import DataTable from './data-table.ts';
import PageHeader from './page-header.ts';
import FormDesigner from './form-designer.ts';
import SelectionDesigner from './selection-designer.ts';
import WorkflowDesigner from './workflow-designer.ts';

interface Definition {
  id: string;
  name: string;
  version: number;
  state: string;
  updated_at?: string;
}
interface Detail {
  roleCounts?: Record<string, number>;
  hasDraftChanges?: boolean;
  inFlight?: number;
  name: string;
  version: number;
  draft: WorkflowDraft & { fields?: ReturnType<typeof createField>[] };
  versions: { number: number; id: string; date: string }[];
}
const columns = [
  { title: '名称', key: 'name' },
  { title: '状态', key: 'state', width: 110 },
  { title: '修订号', dataIndex: 'version', width: 90 },
  { title: '最近更新', key: 'updated', width: 190 },
  { title: '操作', key: 'actions', fixed: 'right' as const, width: 230 },
];

export function configPage(domain: 'form' | 'workflow') {
  const form = domain === 'form',
    title = form ? '表单' : '流程',
    api = 'config/' + domain + '/';
  return defineComponent({
    components: { PageHeader, DataTable, FormDesigner, WorkflowDesigner, SelectionDesigner },
    setup() {
      const rows = ref<Definition[]>([]),
        busy = ref(false),
        keyword = ref(''),
        selected = ref<Definition>(),
        detail = ref<Detail>(),
        forms = ref<PublishedForm[]>([]),
        designer = ref(),
        formNodes = ref<ConfigNode[]>([]);
      const closing = ref(false);
      let original = '';
      function snapshot(data: Detail) {
        return JSON.stringify([data.name, data.draft]);
      }
      function requestClose() {
        if (!detail.value || busy.value || closing.value) return;
        if (snapshot(detail.value) === original) detail.value = undefined;
        else closing.value = true;
      }
      const filtered = computed(() =>
        rows.value.filter((row) => row.name.includes(keyword.value.trim())),
      );
      const canPublish = () => session.can(permissionCode.workflowDefPublish);
      async function perform(work: () => Promise<void>) {
        if (busy.value) return;
        busy.value = true;
        try {
          await work();
        } catch (error) {
          message.error(error instanceof Error ? error.message : '操作失败');
        } finally {
          busy.value = false;
        }
      }
      async function load() {
        rows.value = await request<Definition[]>(api + 'list');
      }
      const refresh = () => perform(load);
      const selection = computed(() => !form && selected.value?.id === 'standard-sample-v21');
      onMounted(async () => {
        await refresh();
        const target = new URLSearchParams(location.hash.split('?')[1]).get('edit');
        const row = rows.value.find((r) => r.id === target);
        if (form && row) await open(row);
      });
      async function refreshForms() {
        const current = detail.value;
        try {
          const available = await request<PublishedForm[]>(api + 'options');
          if (current === detail.value) forms.value = available;
        } catch {
          message.warning('表单列表刷新失败');
        }
      }
      async function save(draft: WorkflowDraft) {
        const data = detail.value,
          row = selected.value;
        if (!data || !row || busy.value) return false;
        let saved = false;
        await perform(async () => {
          const result = await request<{ version: number }>(api + 'save', {
            method: 'POST',
            body: { id: row.id, expectedVersion: data.version, name: data.name, draft },
          });
          data.version = row.version = result.version;
          data.draft = draft;
          data.hasDraftChanges = true;
          saved = true;
          message.success('已保存草稿');
        });
        return saved;
      }
      function open(record?: Definition) {
        return perform(async () => {
          const row = record ?? { id: crypto.randomUUID(), name: '', state: 'draft', version: 0 },
            [data, available] = await Promise.all([
              record
                ? request<Detail>(api + 'detail', { params: { id: row.id } })
                : {
                    name: '',
                    version: 0,
                    versions: [],
                    draft: form
                      ? { fields: [createField('short_text', [])] }
                      : createWorkflowDraft(),
                  },
              form ? [] : request<PublishedForm[]>(api + 'options'),
            ]);
          formNodes.value = [];
          if (form && row.id === 'standard-sample-form') {
            const workflow = await request<Detail>('config/workflow/detail', {
              params: { id: 'standard-sample-v21' },
            }).catch(() => undefined);
            formNodes.value = workflow?.draft.nodes ?? [];
          }
          selected.value = row;
          original = snapshot(data);
          detail.value = data;
          forms.value = available;
        });
      }
      function change(op: 'save' | 'publish' | 'archive', record: Definition) {
        if (op === 'publish' && !form && !detail.value) return open(record);
        if (op === 'publish' && !form && !selection.value && !designer.value?.check()) return;
        return perform(async () => {
          const data =
            op === 'save' || (op === 'publish' && !!detail.value)
              ? detail.value
              : op === 'publish'
                ? await request<Detail>(api + 'detail', { params: { id: record.id } })
                : undefined;
          await request(api + op, {
            method: 'POST',
            body: {
              id: record.id,
              expectedVersion: data?.version ?? record.version,
              draft: data?.draft,
              name: op === 'save' ? data?.name : undefined,
            },
          });
          message.success({ save: '已保存草稿', publish: '已发布新版本', archive: '已归档' }[op]);
          detail.value = undefined;
          closing.value = false;
          await load();
        });
      }
      return {
        form,
        title,
        rows: filtered,
        columns,
        busy,
        keyword,
        selected,
        detail,
        forms,
        designer,
        formNodes,
        selection,
        save,
        refreshForms,
        canPublish,
        refresh,
        open,
        closing,
        requestClose,
        change,
      };
    },
    template: `
    <div class="page-stack">
      <page-header kicker="CONFIGURATION" :title="form?'表单管理':'流程配置'">
        <a-button type="primary" @click="open()">+ 新增{{title}}</a-button>
        <a-input-search v-model:value="keyword" allow-clear placeholder="按名称筛选" style="width:200px"/>
        <a-button @click="refresh" :loading="busy">刷新</a-button>
      </page-header>
      <data-table :columns="columns" :rows="rows" :loading="busy" :pagination="{pageSize:15}" :scroll="{x:850}">
        <template #bodyCell="{column,record}">
          <a-button type="link" v-if="column.key==='name'" @click="open(record)">{{record.name}}</a-button>
          <a-tag v-else-if="column.key==='state'" :color="record.state==='active'?'green':'default'">{{({active:'已发布',draft:'草稿',archived:'已归档'})[record.state]}}</a-tag>
          <template v-else-if="column.key==='updated'">{{record.updated_at ? new Date(record.updated_at).toLocaleString() : '—'}}</template>
          <a-space v-else-if="column.key==='actions'">
            <a-button type="link" @click="open(record)">{{record.state==='archived'?'查看历史':'编辑草稿'}}</a-button>
            <template v-if="canPublish() && record.state!=='archived'">
              <a-popconfirm v-if="form" title="确认发布当前已保存的草稿？" @confirm="change('publish',record)"><a-button type="link">发布</a-button></a-popconfirm>
              <a-popconfirm title="归档后将停止新绑定，确认继续？" @confirm="change('archive',record)"><a-button type="link">归档</a-button></a-popconfirm>
            </template>
          </a-space>
        </template>
      </data-table>
      <a-drawer v-if="detail&&selection&&selected.state!=='archived'" open width="100vw" :title="detail.name" :closable="!busy" :mask-closable="false" :keyboard="false" @close="designer?.requestClose(()=>detail=undefined)">
        <selection-designer ref="designer" :draft="detail.draft" :forms="forms" :role-counts="detail.roleCounts" :version="detail.versions[0]?.number??0" :in-flight="detail.inFlight"
          :dirty="detail.hasDraftChanges" :busy="busy" :can-publish="canPublish()" :save="save" @refresh="refreshForms" @publish="change('publish',selected)"/>
      </a-drawer>
      <a-drawer v-else-if="detail" open :width="'min(1280px,96vw)'" :title="title+'详情'"  :closable="!busy" :keyboard="!closing" @close="requestClose" :body-style="form ? {padding:'12px 20px',display:'flex',flexDirection:'column'} : undefined">
        <template #extra v-if="selected.state!=='archived'">
          <a-space><a-tag>{{ selected.state==='active' ? '已发布' : '草稿' }}</a-tag>
            <a-button :loading="busy" :disabled="!detail.name.trim()" @click="change('save',selected)">保存草稿</a-button>
            <a-popconfirm v-if="canPublish()" title="确认将当前编辑内容发布为新版本？" ok-text="确认发布" @confirm="change('publish',selected)">
              <a-button type="primary" :loading="busy" :disabled="!detail.name.trim() || !detail.version || detail.name !== selected.name" :title="!detail.version || detail.name !== selected.name ? '请先保存草稿' : undefined">发布生效</a-button>
            </a-popconfirm></a-space>
        </template>
        <div class="config-version-bar">
          <a-input v-if="selected.state!=='archived'" v-model:value="detail.name" :placeholder="title+'名称'" style="width:280px" />
          <a-space v-if="detail.versions.length" class="config-versions">已发布版本
          <a-tag v-for="v in detail.versions" :key="v.id">V{{v.number}} · {{new Date(v.date).toLocaleDateString()}}</a-tag>
          </a-space>
        </div>
        <template v-if="selected.state!=='archived'">
          <form-designer v-if="form" :key="selected.id" :nodes="formNodes" :fields="detail.draft.fields || []" @update:fields="detail.draft.fields=$event" />
          <workflow-designer v-else ref="designer" v-model="detail.draft" :forms="forms" />
        </template>
      </a-drawer>
      <a-modal v-if="detail && closing" open title="有未保存的修改" :closable="!busy" :keyboard="!busy" :mask-closable="!busy" @cancel="closing=false">
        关闭前要保存「{{detail.name || title}}」的修改吗？
        <template #footer>
          <a-button :disabled="busy" @click="closing=false">继续编辑</a-button>
          <a-button danger :disabled="busy" @click="closing=false; detail=undefined">放弃修改</a-button>
          <a-button type="primary" :disabled="!detail.name.trim()" :loading="busy" @click="change('save',selected)">保存草稿</a-button>
        </template>
      </a-modal>
    </div>`,
  });
}
