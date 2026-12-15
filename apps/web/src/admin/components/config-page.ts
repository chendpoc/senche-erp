import { computed, defineComponent, onMounted, ref } from 'vue';
import { message } from 'ant-design-vue';
import { flowNodeKindLabels, permissionCode } from '@senche/constants';
import { request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import DataTable from './data-table.ts';
import PageHeader from './page-header.ts';

interface Definition {
  id: string;
  name: string;
  version: number;
  state: string;
}
interface Field {
  field_key: string;
  label: string;
  type: string;
  storage_target: string;
  excel_column_key: string;
  validation?: Record<string, unknown>;
}
interface Node {
  node_key: string;
  title: string;
  kind: string;
  stage_code: string;
  assignee_policy: { kind: string };
  allowed_actions: string[];
  form_version_id?: string;
  form_bindings?: {
    scope: 'sample';
    title: string;
    role_id: string;
    required: boolean;
    form_version_id: string;
  }[];
  field_permissions: Record<string, string>;
  role_permissions?: Record<string, Record<string, string>>;
}
interface Draft {
  fields?: Field[];
  nodes?: Node[];
  transitions?: { from: string; to: string; when?: unknown }[];
}
interface Detail {
  name: string;
  version: number;
  draft: Draft;
  versions: { number: number; id: string; date: string }[];
}
interface PublishedForm {
  name: string;
  number: number;
  id: string;
  snapshot: { fields: Field[] };
}

const options = (map: Record<string, string>) =>
  Object.entries(map).map(([value, label]) => ({ value, label }));
const columns = [
  { title: '名称', key: 'name' },
  { title: '状态', key: 'state', width: 110 },
  { title: '修订号', dataIndex: 'version', width: 90 },
  { title: '最近更新', key: 'updated', width: 190 },
  { title: '操作', key: 'actions', fixed: 'right' as const, width: 230 },
];
const types = options({
  short_text: '短文本',
  long_text: '长文本',
  number: '数值',
  decimal: '小数',
  date: '日期',
  select: '单选',
  multi_select: '多选',
  image: '图片',
  file: '附件',
  reference: '关联',
});
const actions = options({
  submit: '提交',
  supplement: '补录',
  update: '修改',
  approve: '通过',
  reject: '退回',
});
const modes = options({
  hidden: '隐藏',
  readonly: '只读',
  editable: '可编辑',
  fill_once: '仅首次填写',
  supplement_only: '仅补录空位',
});
const policies = options({
  owner: '负责人',
  role: '角色',
  department_head: '部门主管',
  user: '指定用户',
  category_role: '按品类分派',
});
const node = (id: string, title: string, kind: string): Node => ({
  node_key: id,
  title,
  stage_code: id,
  kind,
  assignee_policy: { kind: 'owner' },
  allowed_actions: kind === 'task' ? ['submit'] : [],
  field_permissions: {},
});
const field = (key: string): Field => ({
  field_key: key,
  label: '新字段',
  type: 'short_text',
  excel_column_key: key,
  storage_target: 'extra:' + key,
});
const json = (data: unknown) => JSON.stringify(data, null, 2);

export function configPage(domain: 'form' | 'workflow') {
  const form = domain === 'form',
    title = form ? '表单' : '流程',
    api = 'config/' + domain + '/';
  return defineComponent({
    components: { PageHeader, DataTable },
    setup() {
      const rows = ref<Definition[]>([]),
        busy = ref(false),
        keyword = ref(''),
        selected = ref<Definition>(),
        detail = ref<Detail>(),
        index = ref(0),
        forms = ref<PublishedForm[]>([]),
        role = ref(''),
        history = ref(''),
        raw = ref('');
      const filtered = computed(() =>
        rows.value.filter((r) => r.name.includes(keyword.value.trim())),
      );
      const draft = computed(() => detail.value?.draft);
      const fields = computed(() => draft.value?.fields ?? []);
      const nodes = computed(() => draft.value?.nodes ?? []);
      const current = computed(() => nodes.value[index.value]);
      const fieldList = computed(
        () =>
          forms.value.find((f) => f.id === current.value?.form_version_id)?.snapshot.fields ?? [],
      );
      const nodeOptions = computed(() =>
        nodes.value.map((n) => ({ value: n.node_key, label: n.title })),
      );
      const formOptions = computed(() =>
        forms.value.map((f) => ({ value: f.id, label: f.name + ' · V' + f.number })),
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
      onMounted(refresh);
      function open(record?: Definition) {
        return perform(async () => {
          const row = record ?? { id: crypto.randomUUID(), name: '', state: 'draft', version: 0 };
          const [data, available] = await Promise.all([
            record
              ? request<Detail>(api + 'detail', { params: { id: row.id } })
              : {
                  name: '',
                  version: 0,
                  versions: [],
                  draft: form
                    ? { fields: [field('field1')] }
                    : {
                        nodes: [
                          node('start', '开始', 'start'),
                          node('task', '办理', 'task'),
                          node('end', '结束', 'end'),
                        ],
                        transitions: [
                          { from: 'start', to: 'task' },
                          { from: 'task', to: 'end' },
                        ],
                      },
                },
            form ? [] : request<PublishedForm[]>(api + 'options'),
          ]);
          selected.value = row;
          detail.value = data;
          forms.value = available;
          index.value = 0;
          role.value = '';
          raw.value = '';
        });
      }
      function changeType(type: string) {
        const f = fields.value[index.value];
        if (!['select', 'multi_select'].includes(type) && f.validation) delete f.validation.options;
        if (type !== 'reference') Reflect.deleteProperty(f, 'reference');
      }
      function add() {
        if (form) {
          fields.value.push(field('field' + (fields.value.length + 1)));
          index.value = fields.value.length - 1;
        } else {
          nodes.value.push(node('node' + (nodes.value.length + 1), '新节点', 'task'));
          index.value = nodes.value.length - 1;
        }
      }
      function renameNode(key: string) {
        const old = current.value.node_key;
        if (nodes.value.some((n) => n !== current.value && n.node_key === key))
          return message.warning('节点标识重复');
        for (const edge of draft.value?.transitions ?? []) {
          if (edge.from === old) edge.from = key;
          if (edge.to === old) edge.to = key;
        }
        current.value.node_key = key;
      }
      function remove() {
        if (current.value && draft.value) {
          const id = current.value.node_key;
          draft.value.transitions = draft.value.transitions?.filter(
            (e) => e.from !== id && e.to !== id,
          );
        }
        const items = form ? fields.value : nodes.value;
        items.splice(index.value, 1);
        index.value = Math.max(0, index.value - 1);
      }
      function addBoundForm() {
        (current.value.form_bindings ??= []).push({
          scope: 'sample',
          title: '',
          role_id: '',
          required: false,
          form_version_id: '',
        });
      }
      function setMode(key: string, mode: string) {
        const n = current.value,
          roleId = (role.value ?? '').trim();
        if (['constructor', 'prototype', '__proto__'].includes(roleId))
          return message.error('角色 ID 无效');
        const permissions = roleId
          ? ((n.role_permissions ??= {})[roleId] ??= {})
          : n.field_permissions;
        if (mode) permissions[key] = mode;
        else delete permissions[key];
      }
      function applyRaw() {
        try {
          const value = JSON.parse(raw.value);
          if (
            form
              ? !Array.isArray(value.fields)
              : !Array.isArray(value.nodes) || !Array.isArray(value.transitions)
          )
            throw Error();
          detail.value!.draft = value;
          index.value = 0;
          raw.value = '';
        } catch {
          message.error('请检查 JSON 结构');
        }
      }
      function change(op: 'save' | 'publish' | 'archive', record: Definition) {
        return perform(async () => {
          const data =
            op === 'save'
              ? detail.value
              : op === 'publish'
                ? await request<Detail>(api + 'detail', { params: { id: record.id } })
                : undefined;
          await request(api + op, {
            method: 'POST',
            body: {
              id: record.id,
              expectedVersion: op === 'save' ? data?.version : record.version,
              draft: data?.draft,
              name: op === 'save' ? data?.name : undefined,
            },
          });
          message.success({ save: '已保存草稿', publish: '已冻结新版本', archive: '已归档' }[op]);
          detail.value = undefined;
          await load();
        });
      }
      function snapshot(id: string) {
        return perform(async () => {
          history.value = json(await request(api + 'get', { params: { id } }));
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
        index,
        forms,
        role,
        history,
        raw,
        draft,
        fields,
        nodes,
        current,
        fieldList,
        nodeOptions,
        formOptions,
        canPublish,
        refresh,
        open,
        changeType,
        add,
        renameNode,
        remove,
        addBoundForm,
        setMode,
        applyRaw,
        change,
        snapshot,
        json,
        types,
        actions,
        modes,
        policies,
        kinds: options(flowNodeKindLabels),
      };
    },
    template: `
    <div class="page-stack">
      <page-header kicker="CONFIGURATION" :title="form?'表单管理':'流程配置'" description="保存草稿不影响线上办理。发布生成独立版本，历史版本保持只读。">
        <a-button type="primary" @click="open()">+ 新增{{title}}</a-button>
        <a-input-search v-model:value="keyword" allow-clear placeholder="按名称筛选" style="width:200px"/>
        <a-button @click="refresh" :loading="busy">刷新</a-button>
      </page-header>
      <data-table :columns="columns" :rows="rows" :loading="busy" :pagination="{pageSize:15}" :scroll="{x:850}">
        <template #bodyCell="{column,record}">
          <a-button type="link" v-if="column.key==='name'" @click="open(record)">{{record.name}}</a-button>
          <a-tag v-else-if="column.key==='state'" :color="record.state==='active'?'green':'default'">{{({active:'已发布',draft:'草稿',archived:'已归档'})[record.state]}}</a-tag>
          <template v-else-if="column.key==='updated'">{{new Date(record.updated_at).toLocaleString()}}</template>
          <a-space v-else-if="column.key==='actions'">
            <a-button type="link" @click="open(record)">{{record.state==='archived'?'查看历史':'编辑草稿'}}</a-button>
            <template v-if="canPublish() && record.state!=='archived'">
              <a-popconfirm title="确认发布当前已保存的草稿？" @confirm="change('publish',record)"><a-button type="link">发布</a-button></a-popconfirm>
              <a-popconfirm title="归档后将停止新绑定，确认继续？" @confirm="change('archive',record)"><a-button type="link">归档</a-button></a-popconfirm>
            </template>
          </a-space>
        </template>
      </data-table>
      <a-drawer v-if="detail" open :width="'min(1060px,96vw)'" :title="title+'详情'" @close="detail=undefined">
        <template #extra v-if="selected.state!=='archived'">
          <a-button type="primary" :loading="busy" :disabled="!!raw || !detail.name.trim()" @click="change('save',selected)">保存草稿</a-button>
        </template>
        <a-space wrap v-if="detail.versions.length">已发布版本
          <a-button type="link" v-for="v in detail.versions" :key="v.id" @click="snapshot(v.id)">V{{v.number}} · {{new Date(v.date).toLocaleDateString()}} · {{v.id}}</a-button>
        </a-space>
        <template v-if="selected.state!=='archived'">
          <a-divider/>
          <div v-if="raw">
            <p>高级配置可编辑条件规则、退回线、计算字段及品类分派。应用后保存草稿。</p>
            <a-textarea v-model:value="raw" :rows="22"/>
            <a-space><a-button @click="applyRaw">应用配置</a-button><a-button @click="raw=''">取消</a-button></a-space>
          </div>
          <template v-else>
            <a-space><a-input v-model:value="detail.name" :placeholder="title+'名称'" style="width:320px"/>
              <a-button @click="add">添加{{form?'字段':'节点'}}</a-button>
              <a-button @click="raw=json(draft)">高级配置 JSON</a-button>
            </a-space>
            <div style="display:grid;grid-template-columns:220px 1fr;gap:24px;margin-top:20px">
              <div style="max-height:62vh;overflow:auto">
                <a-button v-for="(item,i) in (form?fields:nodes)" :key="i" block style="text-align:left;overflow:hidden" :type="i===index?'primary':'text'" @click="index=i;role=''">{{i+1}}. {{form?item.label:item.title}}</a-button>
              </div>
              <a-form layout="vertical" :key="index">
                <template v-if="form && fields[index]">
                  <a-form-item label="字段名称"><a-input v-model:value="fields[index].label"/></a-form-item>
                  <a-form-item label="字段标识 / 存储位置 / Excel 列标识"><a-space><a-input v-model:value="fields[index].field_key"/><a-input v-model:value="fields[index].storage_target"/><a-input v-model:value="fields[index].excel_column_key"/></a-space></a-form-item>
                  <a-form-item label="字段类型"><a-select v-model:value="fields[index].type" :options="types" @change="changeType"/></a-form-item>
                  <a-form-item v-if="fields[index].type==='reference'" label="关联目标"><a-select v-model:value="fields[index].reference" :options="[{value:'biz_category',label:'分类'},{value:'biz_shelf',label:'货架'},{value:'sys_user',label:'成员'}]"/></a-form-item>
                  <a-form-item v-if="['select','multi_select'].includes(fields[index].type)" label="可选值（回车添加）"><a-select mode="tags" :value="fields[index].validation?.options || []" @change="v=>fields[index].validation={...fields[index].validation,options:v}"/></a-form-item>
                  <a-checkbox :checked="fields[index].validation?.required" @change="e=>fields[index].validation={...fields[index].validation,required:e.target.checked}">必填</a-checkbox>
                  <a-divider/>
                  <p>条件规则（高级配置中编辑）</p><pre>{{json(fields[index].conditional_rules || [])}}</pre>
                </template>
                <template v-if="current">
                  <a-form-item label="节点名称 / 标识 / 阶段"><a-space><a-input v-model:value="current.title"/><a-input :value="current.node_key" @update:value="renameNode"/><a-input v-model:value="current.stage_code"/></a-space></a-form-item>
                  <a-form-item label="类型"><a-select v-model:value="current.kind" :options="kinds"/></a-form-item>
                  <a-form-item label="办理人"><a-space><a-select style="width:180px" v-model:value="current.assignee_policy.kind" :options="policies"/><a-input v-if="['role','user','department_head'].includes(current.assignee_policy.kind)" v-model:value="current.assignee_policy.id" placeholder="角色 / 用户 / 部门 ID"/></a-space></a-form-item>
                  <a-form-item label="允许动作"><a-checkbox-group v-model:value="current.allowed_actions" :options="actions"/></a-form-item>
                  <a-form-item label="流向"><div v-for="(edge,i) in draft.transitions" :key="i">
                    <a-space v-if="edge.from===current.node_key"><a-select v-model:value="edge.to" style="width:220px" :options="nodeOptions"/><a-checkbox v-model:checked="edge.rework">退回</a-checkbox><a-checkbox v-model:checked="edge.fallback">默认</a-checkbox><a-button type="link" @click="draft.transitions.splice(i,1)">移除</a-button></a-space>
                    <pre v-if="edge.from===current.node_key && edge.when">{{json(edge.when)}}</pre>
                  </div><a-button type="link" @click="draft.transitions.push({from:current.node_key,to:''})">+ 新增流向</a-button></a-form-item>
                  <a-form-item label="已发布表单"><a-select allow-clear v-model:value="current.form_version_id" :options="formOptions"/></a-form-item>
                  <a-form-item label="样品附表（独立提交，按角色共享）">
                    <div v-for="(b,i) in current.form_bindings" :key="i">
                      <a-space wrap>
                        <a-input v-model:value="b.title" placeholder="附表名称"/>
                        <a-select style="width:200px" v-model:value="b.form_version_id" :options="formOptions"/>
                        <a-input v-model:value="b.role_id" placeholder="负责角色 ID"/>
                        <a-checkbox v-model:checked="b.required">必填</a-checkbox>
                        <a-button type="link" @click="current.form_bindings.splice(i,1)">移除</a-button>
                      </a-space>
                    </div>
                    <a-button type="link" @click="addBoundForm">+ 添加样品附表</a-button>
                    <div>仅用于共享样品字段，角色内可见。供应商风控请在供应商档案办理。</div>
                  </a-form-item>
                  <template v-if="fieldList.length">
                    <a-form-item label="字段权限（角色 ID 留空编辑默认权限）"><a-auto-complete allow-clear v-model:value="role" :options="Object.keys(current.role_permissions || {}).map(value=>({value}))" placeholder="默认权限"/></a-form-item>
                    <div v-for="f in fieldList" :key="f.field_key" style="display:flex;justify-content:space-between;margin-bottom:6px">
                      <span>{{f.label}}</span><a-select style="width:160px" allow-clear :placeholder="role?'继承默认':'未授权'" :value="(role?current.role_permissions?.[role]:current.field_permissions)?.[f.field_key]" @change="v=>setMode(f.field_key,v)" :options="modes"/>
                    </div>
                  </template>
                </template>
                <a-button danger @click="remove" :disabled="(form?fields:nodes).length<=1">删除当前{{form?'字段':'节点'}}</a-button>
              </a-form>
            </div>
          </template>
        </template>
      </a-drawer>
      <a-modal :open="!!history" title="冻结版本 · 只读" :footer="null" width="76vw" @cancel="history=''"><a-textarea readonly :rows="24" :value="history"/></a-modal>
    </div>`,
  });
}
