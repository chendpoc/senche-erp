import { nextTick, computed, defineComponent, onMounted, onUnmounted, ref } from 'vue';
import { message, Modal } from 'ant-design-vue';
import { request } from '../../request/admin-api.ts';
import {
  actionLabels,
  type PublishedForm,
  type ValidationIssue,
  type WorkflowDraft,
} from '../config-model.ts';
import {
  members,
  transitionLabel,
  insertStep,
  deleteStep,
  supportsBatchFields,
  validateStructure,
} from '../flow-structure.ts';
import FlowCanvas from './flow-canvas.ts';
import ConfigFormPreview from './config-form-preview.ts';

const roles = [
  { value: 'warehouse_manager', label: '管理员' },
  { value: 'internal_buyer', label: '内部买手' },
];
export default defineComponent({
  components: { FlowCanvas, ConfigFormPreview },
  props: {
    draft: { type: Object as () => WorkflowDraft, required: true },
    forms: { type: Array as () => PublishedForm[], required: true },
    roleCounts: { type: Object as () => Record<string, number>, default: () => ({}) },
    version: { type: Number, required: true },
    inFlight: Number,
    canPublish: Boolean,
    dirty: Boolean,
    busy: Boolean,
    save: { type: Function, required: true },
  },
  emits: ['publish', 'refresh'],
  setup(props, { emit }) {
    const canvas = ref(),
      editable = ref(false),
      edit = ref<WorkflowDraft>(),
      editBase = ref<WorkflowDraft>(),
      selected = ref(''),
      active = ref(''),
      tab = ref('forms');
    const categories = ref<{ id: string; name: string }[]>([]),
      issues = ref<ValidationIssue[]>([]),
      insertAt = ref<number>(),
      previewId = ref('');
    const group = computed(() => edit.value?.nodes.find((n) => n.node_key === selected.value));
    const rows = computed(() =>
      group.value?.kind === 'parallel_fork' ? members(edit.value!, selected.value) : [],
    );
    const current = computed(() => edit.value?.nodes.find((n) => n.node_key === active.value));
    const formsById = computed(() => new Map(props.forms.map((f) => [f.id, f])));
    const options = computed(() =>
      props.forms.map((f) => ({
        value: f.id,
        label:
          f.name +
          ' · V' +
          f.number +
          (props.forms.some((other) => other.schemaId === f.schemaId && other.number > f.number)
            ? ''
            : '（最新）'),
      })),
    );
    const batchSlots = [
      {
        key: 'receipt_form_version_id',
        title: '收样登记',
        fixed: '实收件数、到货状态、运单、备注、附件',
      },
      { key: 'inspection_form_version_id', title: '寄样质检', fixed: '质检结果、原因、附件' },
    ];
    const batchOptions = computed(() =>
      options.value.filter((o) => supportsBatchFields(formsById.value.get(o.value)!)),
    );
    function addBinding(id: string) {
      const node = current.value;
      if (!node || !id) return;
      (node.form_bindings ??= []).push({
        scope: 'sample',
        title: formsById.value.get(id)!.name,
        form_version_id: id,
        role_id: 'internal_buyer',
        required: true,
      });
    }
    const bindingOptions = computed(() =>
      options.value.filter((o) => {
        const n = current.value;
        return (
          n &&
          n.form_version_id !== o.value &&
          n.receipt_form_version_id !== o.value &&
          n.inspection_form_version_id !== o.value &&
          formsById.value
            .get(o.value)
            ?.snapshot.fields.every(
              (f) =>
                !f.conditional_rules?.length &&
                !('computed' in f && f.computed) &&
                f.storage_target.startsWith('extra:'),
            ) &&
          !Object.values(n.category_forms ?? {}).includes(o.value) &&
          !n.form_bindings?.some((b) => b.form_version_id === o.value)
        );
      }),
    );
    const preview = computed(() =>
      formsById.value.get(previewId.value || current.value?.form_version_id || ''),
    );
    const fields = computed(
      () =>
        preview.value?.snapshot.fields.filter(
          (f) =>
            current.value?.node_key.startsWith('node_') ||
            Object.hasOwn(current.value?.field_permissions ?? {}, f.field_key),
        ) ?? [],
    );
    const nodes = computed(() =>
      props.draft.nodes.map((n) => ({
        ...n,
        formName: formsById.value.get(n.form_version_id ?? '')?.name,
        issue: issues.value.some((i) => i.nodeKey === n.node_key),
      })),
    );
    const outgoing = computed(() => {
      const node = current.value;
      if (!node || !edit.value) return [];
      const graph = edit.value;
      const join =
        group.value?.kind === 'parallel_fork'
          ? graph.nodes.find(
              (n) =>
                n.kind === 'parallel_join' &&
                graph.transitions.some((e) => e.from === node.node_key && e.to === n.node_key),
            )
          : undefined;
      return graph.transitions
        .filter((edge) => edge.from === node.node_key || edge.from === join?.node_key)
        .map((edge) => ({
          edge,
          label: transitionLabel(
            edge,
            graph.nodes.find((n) => n.node_key === edge.from),
          ),
          target: graph.nodes.find((n) => n.node_key === edge.to)?.title ?? edge.to,
          type: edge.rework
            ? '退回'
            : edge.from === join?.node_key
              ? '齐套后流转'
              : edge.when || (edge.fallback && node.kind === 'decision')
                ? '条件分流'
                : node.kind === 'parallel_fork'
                  ? '自动分派'
                  : '继续办理',
        }));
    });
    const shownTransitions = computed(() =>
      props.draft.transitions.map((edge) => {
        const pending = edit.value?.transitions.find(
          (item) => item.from === edge.from && item.to === edge.to,
        );
        return pending ? { ...edge, label: pending.label } : edge;
      }),
    );
    function setLabel(edge: WorkflowDraft['transitions'][number], label: string) {
      if (label.trim()) edge.label = label;
      else delete edge.label;
    }
    function refresh() {
      emit('refresh');
    }
    onMounted(() => {
      window.addEventListener('focus', refresh);
      request<{ rows: { id: string; name: string }[] }>('master/categories/lookup')
        .then((data) => (categories.value = data.rows))
        .catch(() => message.warning('品类读取失败，请稍后重新打开'));
    });
    onUnmounted(() => window.removeEventListener('focus', refresh));
    function choose(key: string) {
      if (props.busy) return;
      if (active.value && key && active.value !== key && editBase.value && rows.value.length)
        edit.value = JSON.parse(JSON.stringify(editBase.value));
      active.value = key;
      previewId.value = '';
    }
    function close() {
      edit.value = undefined;
      editBase.value = undefined;
      selected.value = '';
      choose('');
    }
    function open(key: string, d = JSON.parse(JSON.stringify(props.draft)) as WorkflowDraft) {
      if (props.busy) return;
      if (edit.value && selected.value === key) return;
      selected.value = key;
      active.value = '';
      edit.value = d;
      editBase.value = JSON.parse(JSON.stringify(d));
      tab.value = 'forms';
      choose(
        rows.value.find((n) => !n.form_version_id)?.node_key ?? rows.value[0]?.node_key ?? key,
      );
      nextTick(() => canvas.value?.locate(key));
    }
    function locate(key: string) {
      const fork = props.draft.nodes.find(
        (n) =>
          n.kind === 'parallel_fork' &&
          members(props.draft, n.node_key).some((t) => t.node_key === key),
      );
      if (props.busy) return;
      open(fork?.node_key ?? key);
      choose(key);
    }
    function add(special: boolean) {
      const d = JSON.parse(JSON.stringify(props.draft)) as WorkflowDraft;
      const key = insertStep(d, insertAt.value!, special);
      insertAt.value = undefined;
      open(key, d);
    }
    function addNodeAt(index: number, special: boolean) {
      try {
        const d = JSON.parse(JSON.stringify(props.draft)) as WorkflowDraft;
        const key = insertStep(d, index, special);
        open(key, d);
        message.success('已添加步骤，请在右侧填写后保存草稿');
      } catch (error) {
        message.warning(error instanceof Error ? error.message : '此处不能新增步骤');
      }
    }
    async function save(remove = false) {
      if (!edit.value || props.busy) return;
      const next = JSON.parse(JSON.stringify(edit.value)) as WorkflowDraft;
      if (remove) deleteStep(next, selected.value);
      if (next.nodes.some((n) => !n.title.trim())) return message.warning('请填写步骤名称');
      if (next.nodes.some((n) => Object.values(n.category_forms ?? {}).includes('')))
        return message.warning('请选择类别对应的表单');
      if (next.nodes.some((n) => n.form_bindings?.some((b) => !b.title.trim())))
        return message.warning('请填写关联表单名称');
      if (await props.save(next)) {
        const key = selected.value;
        close();
        issues.value = [];
        if (!remove) canvas.value?.locate(key);
      }
    }
    function publish() {
      issues.value = validateStructure(props.draft, props.forms, props.roleCounts);
      const issue = issues.value[0];
      if (issue) {
        if (issue.nodeKey) locate(issue.nodeKey);
        return;
      }
      Modal.confirm({
        title: '发布流程 v' + (props.version + 1) + '？',
        content:
          '在途样品' +
          (props.inFlight === undefined ? '' : '（' + props.inFlight + ' 个）') +
          '继续使用原版本，新样品使用新版。',
        okText: '发布流程',
        cancelText: '取消',
        onOk: () => emit('publish'),
      });
    }
    function bind(id: string) {
      const n = current.value!;
      n.form_version_id = id || null;
      previewId.value = '';
      if (n.node_key.startsWith('node_')) {
        n.field_permissions = Object.fromEntries(
          (formsById.value.get(id)?.snapshot.fields ?? []).map((f) => [
            f.field_key,
            f.storage_target === 'extra:' + f.field_key && f.field_key.startsWith('field_')
              ? 'editable'
              : 'readonly',
          ]),
        );
      }
    }
    function setMode(byCategory: boolean) {
      if (byCategory) current.value!.category_forms = {};
      else delete current.value!.category_forms;
      previewId.value = '';
    }
    function addCategory(id: string) {
      current.value!.category_forms![id] = '';
    }
    return {
      canvas,
      fit: () => canvas.value?.fit(),
      editable,
      edit,
      selected,
      active,
      tab,
      issues,
      insertAt,
      previewId,
      group,
      rows,
      current,
      nodes,
      formsById,
      options,
      batchSlots,
      batchOptions,
      bindingOptions,
      addBinding,
      preview,
      fields,
      outgoing,
      shownTransitions,
      setLabel,
      actionLabels,
      roles,
      categories,
      choose,
      close,
      open,
      locate,
      add,
      addNodeAt,
      save,
      publish,
      bind,
      setMode,
      addCategory,
    };
  },
  template: `
  <a-space wrap style="margin-bottom:12px">
    <a href="#/forms" target="_blank" rel="noopener">① 表单管理 ↗</a> → <strong>② 流程设计</strong>
    <a-tag color="green">v{{version}} · 已发布</a-tag><span v-if="dirty">有未发布改动</span>
    <a-switch v-model:checked="editable" :disabled="!!edit||busy" /> 编辑流程结构
    <a-button v-if="canPublish" type="primary" :disabled="!!edit||busy" @click="publish">发布流程</a-button>
  </a-space>
  <a-alert v-if="issues.length" type="error" show-icon>
    <template #message>发布前请完善以下配置
      <a-button v-for="i in issues" :key="i.message" type="link" @click="locate(i.nodeKey)">{{i.message}}</a-button>
    </template>
  </a-alert>
  <div :class="{'sc-workflow':edit}">
    <flow-canvas ref="canvas" :nodes="nodes" :transitions="shownTransitions" :editable="editable&&!edit&&!busy" :selected="selected" @select="open" @insert="insertAt=$event" @add-node="addNodeAt"/>
    <aside class="sc-config" v-if="group&&current">
      <h3>{{group.title}}</h3>
      <a-input v-if="group.node_key.startsWith('node_')" v-model:value="group.title" :maxlength="128"/>
      <a-tabs v-model:activeKey="tab">
        <a-tab-pane key="forms" :tab="rows.length?'各专项表单':'关联表单'">
          <button v-for="r in rows" :key="r.node_key" class="sc-row" :class="{chosen:r.node_key===active}" @click="choose(r.node_key)">
            <a-badge :status="r.form_version_id?'success':'warning'"/> {{r.title}}
            <span :class="{missing:!r.form_version_id}">{{formsById.get(r.form_version_id)?.name||'未关联表单'}}</span>
          </button>
          <template v-if="rows.length"><a-divider/><a-input v-if="active.startsWith('node_')" v-model:value="current.title" :maxlength="128"/><h4 v-else>{{current.title}}</h4></template>
          <template v-if="current.kind!=='end'&&!['END_KEEP','N4_CONFIRM_MEETING','N1_SUBMIT','N2_WAREHOUSE_IN'].includes(active)">
            <a-radio-group :value="!!current.category_forms" @change="setMode($event.target.value)" style="margin:12px 0">
              <a-radio :value="false">统一表单</a-radio><a-radio :value="true">按样品类别匹配</a-radio>
            </a-radio-group>
            <template v-if="current.category_forms">
              <div v-for="(id,cat) in current.category_forms" :key="cat">
                {{categories.find(c=>c.id===cat)?.name||'失效类别'}}
                <a-button type="link" @click="previewId=id">预览</a-button>
                <a-button type="link" danger @click="delete current.category_forms[cat];previewId=''">移除</a-button>
                <a-select v-model:value="current.category_forms[cat]" :options="options" show-search option-filter-prop="label" @change="previewId=$event"/>
              </div>
              <a-select placeholder="添加品类" :value="null" :options="categories.filter(c=>!(c.id in current.category_forms)).map(c=>({value:c.id,label:c.name}))" @change="addCategory"/>
              其他类别通用 <a-button type="link" @click="previewId=''">预览</a-button>
            </template>
            <a-select :value="current.form_version_id" :options="options" placeholder="请选择已发布表单" show-search option-filter-prop="label" allow-clear @change="bind"/>
            <config-form-preview v-if="preview" :form="preview" :fields="fields" />
          </template>
          <template v-else-if="active==='N2_WAREHOUSE_IN'">
            <section v-for="slot in batchSlots" :key="slot.key">
              <h4>{{slot.title}}</h4><p>{{slot.fixed}}</p>
              <a-select v-model:value="current[slot.key]" :options="batchOptions" placeholder="添加填空项（选填）" show-search option-filter-prop="label" allow-clear/>
              <config-form-preview v-if="formsById.has(current[slot.key])" :form="formsById.get(current[slot.key])" :fields="formsById.get(current[slot.key]).snapshot.fields" />
            </section>
          </template>
          <a-tag v-else>系统固定（不可删）</a-tag>
          <template v-if="current.allowed_actions.length && !['N1_SUBMIT','N6B_PRICING_BOM','N6C_QC_AUDIT'].includes(active)">
            <a-divider>关联表单</a-divider>
            <a href="#/forms" target="_blank" rel="noopener">管理表单 ↗</a>
            <a-card v-for="(binding,i) in current.form_bindings" :key="binding.form_version_id" size="small" :title="formsById.get(binding.form_version_id)?.name || '表单已失效'">
              <template #extra><a-button type="link" danger @click="current.form_bindings.splice(i,1)">移除</a-button></template>
              <a-input v-model:value="binding.title" :maxlength="128" placeholder="表单名称"/>
              <a-select v-model:value="binding.role_id" :options="roles" placeholder="填写角色"/>
              <a-checkbox v-model:checked="binding.required">必填</a-checkbox>
              <a-collapse v-if="formsById.has(binding.form_version_id)" ghost><a-collapse-panel key="preview" header="表单预览"><config-form-preview :form="formsById.get(binding.form_version_id)" :fields="formsById.get(binding.form_version_id).snapshot.fields" /></a-collapse-panel></a-collapse>
            </a-card>
            <a-select :value="null" :options="bindingOptions" placeholder="添加已发布表单" @change="addBinding" show-search option-filter-prop="label"/>
          </template>
        </a-tab-pane>
        <a-tab-pane key="rules" :tab="rows.length?'流转与规则':'办理与动作'">
          <template v-if="rows.length">
            <a-radio-group :value="active" @change="choose($event.target.value)">
              <a-radio-button v-for="r in rows" :key="r.node_key" :value="r.node_key">{{r.title}}</a-radio-button>
            </a-radio-group>
          </template>
          <p v-if="group.node_key==='SELECTED_FORK'">五项齐套后进入排期。管理员可填写原因跳过未完成且未判失败的专项。退回时仅重开指定项。</p>
          <p v-else-if="rows.length">各专项提交后继续办理。</p>
          <p v-else-if="active==='END_KEEP'">管理员可在原样品转定品或转淘汰。</p>
          <p v-else-if="active==='N8_CEO_APPROVE'">管理员可批准、退回修改或不批准。批准后结束选品。</p>
          <a-table v-if="outgoing.length" :data-source="outgoing" :pagination="false" size="small" :row-key="r=>r.edge.from+'-'+r.edge.to">
            <a-table-column title="动作名称" key="name"><template #default="{record}"><a-input :value="record.edge.label" :placeholder="record.label" :maxlength="128" @update:value="value=>setLabel(record.edge,value)" /></template></a-table-column>
            <a-table-column title="动作类型" data-index="type" />
            <a-table-column title="流向" data-index="target" />
          </a-table>
          <a-list v-if="current.allowed_actions.some(a=>a==='supplement'||a==='update')" size="small" :data-source="current.allowed_actions.filter(a=>a==='supplement'||a==='update')">
            <template #renderItem="{item}"><a-list-item>{{actionLabels[item]}}<a-tag>当前节点</a-tag></a-list-item></template>
          </a-list>
          <a-empty v-if="!outgoing.length&&!current.allowed_actions.length" description="流程结束" />
        </a-tab-pane>
      </a-tabs>
      <template v-if="current.assignee_policy.kind==='role'">
        <a-select v-if="active.startsWith('node_')" v-model:value="current.assignee_policy.id" :options="roles"/>
        <p>{{roles.find(r=>r.value===current.assignee_policy.id)?.label}}办理 · 在职 {{roleCounts[current.assignee_policy.id]??'—'}} 人</p>
      </template>
      <footer>
        <a-popconfirm v-if="editable&&selected.startsWith('node_')&&draft.nodes.some(n=>n.node_key===selected)" title="删除本步骤并连接前后节点？" @confirm="save(true)"><a-button danger :disabled="busy">删除步骤</a-button></a-popconfirm>
        <a-button :disabled="busy" @click="close">取消</a-button><a-button type="primary" :loading="busy" @click="save()">保存草稿</a-button>
      </footer>
    </aside>
  </div>
  <a-modal :open="insertAt!==undefined" title="插入步骤" :footer="null" @cancel="insertAt=undefined"><a-space>
    <a-button @click="add(false)">办理</a-button><a-button @click="add(true)">专项填报</a-button>
  </a-space></a-modal>`,
});
