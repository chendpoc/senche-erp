import { computed, defineComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { message, Modal } from 'ant-design-vue';
import { request } from '../../request/admin-api.ts';
import {
  actionLabels,
  workflowRoles as roles,
  type ConfigNode,
  type ConfigTransition,
  type PublishedForm,
  type ValidationIssue,
  type WorkflowDraft,
} from '../config-model.ts';
import {
  setStepKind,
  canInsert,
  members,
  transitionLabel,
  insertStep,
  deleteStep,
  selectionRows,
  supportsBatchFields,
  validateStructure,
} from '../flow-structure.ts';
import { informationTabOptions } from '@senche/utils/sample-information';
import FlowCanvas from './flow-canvas.ts';
import ConfigFormPreview from './config-form-preview.ts';
import './selection-designer.css';

const fixedForms = ['END_KEEP', 'N4_CONFIRM_MEETING', 'N1_SUBMIT', 'N2_WAREHOUSE_IN'];
const batchSlots = [
  {
    key: 'receipt_form_version_id' as const,
    title: '收样登记',
    fixed: '实收件数、到货状态、运单、备注、附件',
  },
  { key: 'inspection_form_version_id' as const, title: '寄样质检', fixed: '质检结果、原因、附件' },
];
const copy = (draft: WorkflowDraft): WorkflowDraft => JSON.parse(JSON.stringify(draft));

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
  setup(props, { emit, expose }) {
    const edit = ref(copy(props.draft));
    const canvas = ref(),
      previewOpen = ref(false);
    const formsOpen = ref<string[]>([]),
      rulesOpen = ref<string[]>([]);
    const previewIds = ref<Record<string, string>>({});
    const categories = ref<{ id: string; name: string }[]>([]);
    const issues = ref<ValidationIssue[]>([]);
    const added = ref('');
    const deleted = ref<{ before: WorkflowDraft; after: string }>();
    const rows = computed(() => selectionRows(edit.value));
    const unsaved = computed(() => JSON.stringify(edit.value) !== JSON.stringify(props.draft));
    const canUndo = computed(
      () => !!deleted.value && JSON.stringify(edit.value) === deleted.value.after,
    );
    watch(
      () => props.draft,
      (draft) => {
        edit.value = copy(draft);
        deleted.value = undefined;
        issues.value = [];
      },
    );

    const formsById = computed(() => new Map(props.forms.map((form) => [form.id, form])));
    const options = computed(() =>
      props.forms.map((form) => ({
        value: form.id,
        label:
          form.name +
          ' · V' +
          form.number +
          (props.forms.some(
            (other) => other.schemaId === form.schemaId && other.number > form.number,
          )
            ? ''
            : '（最新）'),
      })),
    );
    const batchOptions = computed(() =>
      options.value.filter((option) => supportsBatchFields(formsById.value.get(option.value)!)),
    );
    const canvasNodes = computed(() =>
      edit.value.nodes.map((node) => ({
        ...node,
        formName: formsById.value.get(node.form_version_id ?? '')?.name,
        issue: issues.value.some((issue) => issue.nodeKey === node.node_key),
      })),
    );
    function isCustom(node: ConfigNode) {
      return node.node_key.startsWith('node_');
    }
    function hasMainForm(node: ConfigNode) {
      return node.allowed_actions.length > 0 && !fixedForms.includes(node.node_key);
    }
    function canBindExtra(node: ConfigNode) {
      return (
        node.allowed_actions.length > 0 &&
        !['N1_SUBMIT', 'N6B_PRICING_BOM', 'N6C_QC_AUDIT'].includes(node.node_key)
      );
    }
    function roleLabel(node: ConfigNode) {
      if (!node.allowed_actions.length) return '—';
      if (node.assignee_policy.kind === 'owner') return '买手本人';
      return roles.find((role) => role.value === node.assignee_policy.id)?.label ?? '系统指定';
    }
    function formLabel(node: ConfigNode) {
      const form = formsById.value.get(node.form_version_id ?? '');
      return form ? form.name + ' · V' + form.number : '系统办理';
    }
    function groupProgress(node: ConfigNode) {
      const children = members(edit.value, node.node_key);
      return (
        '已关联 ' +
        children.filter(
          (child) => child.form_version_id && formsById.value.has(child.form_version_id),
        ).length +
        '/' +
        children.length +
        ' 项'
      );
    }
    function outgoing(node: ConfigNode) {
      return edit.value.transitions.filter((edge) => edge.from === node.node_key);
    }
    function targetTitle(edge: ConfigTransition) {
      return edit.value.nodes.find((node) => node.node_key === edge.to)?.title ?? edge.to;
    }
    function routeType(edge: ConfigTransition, node: ConfigNode) {
      return edge.rework
        ? '退回'
        : node.kind === 'parallel_join'
          ? '齐套后流转'
          : edge.when || edge.fallback
            ? '条件分流'
            : node.kind === 'parallel_fork'
              ? '自动分派'
              : '继续办理';
    }
    function insertionIndex(node: ConfigNode) {
      return edit.value.transitions.findIndex(
        (edge, index) => edge.from === node.node_key && canInsert(edit.value, index),
      );
    }
    function toggle(list: string[], key: string) {
      const index = list.indexOf(key);
      if (index < 0) list.push(key);
      else list.splice(index, 1);
    }
    function setLabel(edge: ConfigTransition, label: string) {
      if (label.trim()) edge.label = label;
      else delete edge.label;
    }
    function bind(node: ConfigNode, id: string) {
      node.form_version_id = id || null;
      delete previewIds.value[node.node_key];
      if (isCustom(node)) {
        node.field_permissions = Object.fromEntries(
          (formsById.value.get(id)?.snapshot.fields ?? []).map((field) => [
            field.field_key,
            field.storage_target === 'extra:' + field.field_key &&
            field.field_key.startsWith('field_')
              ? 'editable'
              : 'readonly',
          ]),
        );
      }
    }
    function setCategoryMode(node: ConfigNode, enabled: boolean) {
      if (enabled) node.category_forms = {};
      else delete node.category_forms;
      delete previewIds.value[node.node_key];
    }
    function addCategory(node: ConfigNode, id: string) {
      if (id && node.category_forms) node.category_forms[id] = '';
    }
    function categoryOptions(node: ConfigNode) {
      return categories.value
        .filter((category) => !(category.id in (node.category_forms ?? {})))
        .map((category) => ({ value: category.id, label: category.name }));
    }
    function preview(node: ConfigNode) {
      return formsById.value.get(previewIds.value[node.node_key] || node.form_version_id || '');
    }
    function previewFields(node: ConfigNode) {
      return (
        preview(node)?.snapshot.fields.filter(
          (field) => isCustom(node) || Object.hasOwn(node.field_permissions, field.field_key),
        ) ?? []
      );
    }
    function bindingOptions(node: ConfigNode) {
      return options.value.filter((option) => {
        const id = option.value;
        return (
          node.form_version_id !== id &&
          node.receipt_form_version_id !== id &&
          node.inspection_form_version_id !== id &&
          formsById.value
            .get(id)
            ?.snapshot.fields.every(
              (field) =>
                !field.conditional_rules?.length &&
                !('computed' in field && field.computed) &&
                field.storage_target.startsWith('extra:'),
            ) &&
          !Object.values(node.category_forms ?? {}).includes(id) &&
          !node.form_bindings?.some((binding) => binding.form_version_id === id)
        );
      });
    }
    function addBinding(node: ConfigNode, id: string) {
      const form = formsById.value.get(id);
      if (!form) return;
      (node.form_bindings ??= []).push({
        scope: 'sample',
        title: form.name,
        form_version_id: id,
        role_id: 'internal_buyer',
        required: true,
      });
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

    function locate(key: string | undefined, focusName = false) {
      if (!key) return;
      const node = edit.value.nodes.find((item) => item.node_key === key);
      if (node && !focusName && !formsOpen.value.includes(key)) formsOpen.value.push(key);
      nextTick(() => {
        const row = document.getElementById('selection-row-' + key);
        row?.scrollIntoView({ block: 'nearest' });
        if (focusName) {
          const input = row?.querySelector<HTMLInputElement>('input');
          input?.focus();
          input?.select();
        }
      });
    }
    function add(index: number, special: boolean) {
      if (props.busy) return;
      try {
        const key = insertStep(edit.value, index, special);
        added.value = key;
        locate(key, true);
      } catch (error) {
        message.warning(error instanceof Error ? error.message : '此处不能新增步骤');
      }
    }
    function remove(key: string) {
      if (props.busy) return;
      const before = copy(edit.value),
        next = copy(edit.value);
      try {
        deleteStep(next, key);
        edit.value = next;
        deleted.value = { before, after: JSON.stringify(next) };
        issues.value = [];
      } catch (error) {
        message.warning(error instanceof Error ? error.message : '无法删除步骤');
      }
    }
    function undo() {
      if (canUndo.value && deleted.value) edit.value = deleted.value.before;
      deleted.value = undefined;
    }
    function checkDraft() {
      const incomplete = edit.value.nodes.find(
        (node) =>
          !node.title.trim() ||
          Object.values(node.category_forms ?? {}).includes('') ||
          node.form_bindings?.some((binding) => !binding.title.trim()),
      );
      if (!incomplete) return true;
      message.warning('请完善「' + incomplete.title + '」的名称或表单配置');
      locate(incomplete.node_key, !incomplete.title.trim());
      return false;
    }
    async function save() {
      if (props.busy || !checkDraft()) return false;
      if (!unsaved.value) return true;
      const saved = await props.save(copy(edit.value));
      if (saved) {
        added.value = '';
        deleted.value = undefined;
        issues.value = [];
      }
      return saved;
    }
    function publish() {
      if (props.busy || !checkDraft()) return;
      issues.value = validateStructure(edit.value, props.forms, props.roleCounts);
      if (issues.value.length) {
        locate(issues.value[0].nodeKey);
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
        onOk: async () => {
          if (!(await save())) throw new Error('草稿未保存');
          emit('publish');
        },
      });
    }
    function requestClose(close: () => void) {
      if (props.busy) return;
      if (!unsaved.value) return close();
      Modal.confirm({
        title: '放弃未保存的修改？',
        okText: '放弃修改',
        cancelText: '继续编辑',
        onOk: close,
      });
    }
    expose({ requestClose });
    return {
      edit,
      setStepKind,
      informationTabOptions,
      stepKinds: [
        { value: 'task', label: '资料填写' },
        { value: 'approval', label: '审核' },
      ],
      rows,
      canvas,
      canvasNodes,
      previewOpen,
      formsOpen,
      rulesOpen,
      previewIds,
      categories,
      issues,
      added,
      unsaved,
      canUndo,
      roles,
      batchSlots,
      batchOptions,
      options,
      formsById,
      actionLabels,
      isCustom,
      hasMainForm,
      canBindExtra,
      roleLabel,
      formLabel,
      groupProgress,
      outgoing,
      targetTitle,
      returnTitle(node: ConfigNode) {
        const edge = outgoing(node).find((e) => e.rework);
        return edge ? targetTitle(edge) : '请选择前置步骤';
      },
      routeType,
      insertionIndex,
      transitionLabel,
      toggle,
      setLabel,
      bind,
      setCategoryMode,
      addCategory,
      categoryOptions,
      preview,
      previewFields,
      bindingOptions,
      addBinding,
      locate,
      add,
      remove,
      undo,
      save,
      publish,
    };
  },
  template: `
  <section class="selection-editor">
    <div class="selection-toolbar">
      <a-space wrap>
        <a-tag color="green">V{{version}} · 已发布</a-tag>
        <span v-if="unsaved">有未保存修改</span><span v-else-if="dirty">有未发布改动</span>
        <a href="#/forms" target="_blank" rel="noopener">表单管理 ↗</a>
      </a-space>
      <a-space wrap>
        <a-button v-if="canUndo" :disabled="busy" @click="undo">撤销删除</a-button>
        <a-button @click="previewOpen=true">查看流程</a-button>
        <a-button :loading="busy" :disabled="!unsaved" @click="save">保存草稿</a-button>
        <a-button v-if="canPublish" type="primary" :disabled="busy" @click="publish">发布流程</a-button>
      </a-space>
    </div>
    <a-alert v-if="issues.length" type="error" show-icon>
      <template #message>发布前请完善以下配置
        <a-button v-for="i in issues" :key="i.message" type="link" @click="locate(i.nodeKey)">{{i.message}}</a-button>
      </template>
    </a-alert>
    <div class="selection-list">
      <div class="selection-table">
        <div class="selection-grid selection-head"><span>业务步骤</span><span>办理角色</span><span>办理表单</span><span>完成后</span><span></span></div>
        <template v-for="(row,index) in rows" :key="row.node.node_key">
          <div v-if="row.branch" class="selection-branch" :style="{'--step-depth':row.depth}">{{row.branch}}</div>
          <div :id="'selection-row-'+row.node.node_key" class="selection-grid selection-row"
            :class="{'selection-added':added===row.node.node_key,'selection-group':row.node.kind==='parallel_fork','selection-invalid':issues.some(i=>i.nodeKey===row.node.node_key)}">
            <div class="selection-name" :style="{'--step-depth':row.depth}">
              <span class="selection-number">{{index+1}}</span>
              <a-input v-if="isCustom(row.node) && row.node.kind!=='parallel_join'" v-model:value="row.node.title" :maxlength="128" :disabled="busy" placeholder="步骤名称" aria-label="步骤名称" />
              <div v-else><strong>{{row.node.title}}</strong><small v-if="row.node.kind==='parallel_fork'">并行填报</small><small v-else-if="row.node.kind==='parallel_join'">齐套</small></div>
            </div>
            <div class="selection-role">
              <a-select v-if="isCustom(row.node)&&row.node.kind!=='approval'&&row.node.assignee_policy.kind==='role'&&row.node.allowed_actions.length" v-model:value="row.node.assignee_policy.id" :options="roles" :disabled="busy" aria-label="办理角色"/>
              <span v-else>{{roleLabel(row.node)}}</span>
              <small v-if="row.node.assignee_policy.kind==='role'&&row.node.allowed_actions.length" :class="{'selection-role-empty':roleCounts[row.node.assignee_policy.id]===0}">在职 {{roleCounts[row.node.assignee_policy.id]??'—'}} 人</small>
            </div>
            <div class="selection-form-cell">
              <template v-if="hasMainForm(row.node)">
                <a-select :value="row.node.form_version_id||undefined" :status="!row.node.form_version_id||!formsById.has(row.node.form_version_id)?'warning':undefined" :options="options" show-search option-filter-prop="label" allow-clear placeholder="选择已发布表单" :disabled="busy" aria-label="办理表单" @change="id=>bind(row.node,id)" />
                <a-button type="link" size="small" @click="toggle(formsOpen,row.node.node_key)">{{formsOpen.includes(row.node.node_key)?'收起':'配置'}}</a-button>
              </template>
              <span v-else-if="row.node.kind==='parallel_fork'">{{groupProgress(row.node)}}</span>
              <template v-else-if="row.node.allowed_actions.length">
                <span>{{formLabel(row.node)}}</span>
                <a-button v-if="row.node.form_version_id||row.node.node_key==='N2_WAREHOUSE_IN'||canBindExtra(row.node)" type="link" size="small" @click="toggle(formsOpen,row.node.node_key)">{{formsOpen.includes(row.node.node_key)?'收起':'配置'}}</a-button>
              </template>
              <span v-else>—</span>
              <small v-if="row.node.category_forms&&Object.keys(row.node.category_forms).length" class="selection-category-count">已按 {{Object.keys(row.node.category_forms).length}} 个品类匹配</small>
              <small v-if="row.node.form_bindings?.length" class="selection-category-count">{{row.node.form_bindings.length}} 张附表</small>
            </div>
            <div class="selection-routes">
              <template v-if="outgoing(row.node).length===1">
                <span class="selection-target">→ {{targetTitle(outgoing(row.node)[0])}}</span>
                <a-button type="link" size="small" @click="toggle(rulesOpen,row.node.node_key)">{{rulesOpen.includes(row.node.node_key)?'收起':'流转'}}</a-button>
              </template>
              <a-button v-else-if="outgoing(row.node).length" type="link" @click="toggle(rulesOpen,row.node.node_key)">{{outgoing(row.node).length}} 条流转规则 {{rulesOpen.includes(row.node.node_key)?'⌃':'⌄'}}</a-button>
              <span v-else>流程结束</span>
            </div>
            <a-button v-if="isCustom(row.node)&&!row.group&&row.node.kind!=='parallel_join'" type="link" danger size="small" :disabled="busy" @click="remove(row.node.node_key)">删除</a-button>
              <div class="selection-step-options" v-if="isCustom(row.node)&&row.node.allowed_actions.length">
                <label v-if="!row.group">办理类型
                  <a-select :value="row.node.kind" :options="stepKinds" :disabled="busy" aria-label="办理类型" @change="kind=>setStepKind(edit,row.node,kind)"/>
                </label>
                <label>资料归属
                  <a-select :value="row.node.information_tab||'basic'" :options="informationTabOptions" :disabled="busy" aria-label="资料归属" @change="tab=>row.node.information_tab=tab"/>
                </label>
                <span v-if="row.node.kind==='approval'">退回至 {{returnTitle(row.node)}}</span>
              </div>
          </div>
          <div v-if="formsOpen.includes(row.node.node_key)" class="selection-details">
            <div class="selection-detail-heading"><strong>表单配置</strong>
              <a-checkbox v-if="hasMainForm(row.node)" :checked="!!row.node.category_forms" :disabled="busy" @change="e=>setCategoryMode(row.node,e.target.checked)">按品类配置不同表单</a-checkbox>
              <a-button type="link" size="small" @click="toggle(formsOpen,row.node.node_key)">收起</a-button>
            </div>
            <template v-if="row.node.category_forms">
              <p>其他类别使用当前行的通用表单</p>
              <div class="selection-category" v-for="(id,cat) in row.node.category_forms" :key="cat">
                <span>{{categories.find(c=>c.id===cat)?.name||'失效类别'}}</span>
                <a-select v-model:value="row.node.category_forms[cat]" :options="options" show-search option-filter-prop="label" :disabled="busy" placeholder="选择表单" @change="id=>previewIds[row.node.node_key]=id"/>
                <a-button type="link" size="small" @click="previewIds[row.node.node_key]=id">预览</a-button>
                <a-button type="link" danger size="small" :disabled="busy" @click="delete row.node.category_forms[cat];delete previewIds[row.node.node_key]">移除</a-button>
              </div>
              <a-space wrap><a-select placeholder="添加品类" :value="null" :options="categoryOptions(row.node)" :disabled="busy" style="width:220px" @change="id=>addCategory(row.node,id)"/>
                <a-button type="link" @click="delete previewIds[row.node.node_key]">预览通用表单</a-button></a-space>
            </template>
            <config-form-preview v-if="preview(row.node)&&row.node.node_key!=='N2_WAREHOUSE_IN'" :form="preview(row.node)" :fields="previewFields(row.node)"/>
            <div v-if="row.node.node_key==='N2_WAREHOUSE_IN'" class="selection-batch-forms">
              <section v-for="slot in batchSlots" :key="slot.key">
                <h4>{{slot.title}}</h4><p>{{slot.fixed}}</p>
                <a-select v-model:value="row.node[slot.key]" :options="batchOptions" placeholder="添加填空项（选填）" show-search option-filter-prop="label" allow-clear :disabled="busy"/>
                <config-form-preview v-if="formsById.has(row.node[slot.key])" :form="formsById.get(row.node[slot.key])" :fields="formsById.get(row.node[slot.key]).snapshot.fields"/>
              </section>
            </div>
            <template v-if="canBindExtra(row.node)">
              <a-divider>关联表单</a-divider>
              <a-card v-for="(binding,i) in row.node.form_bindings" :key="binding.form_version_id" size="small" :title="formsById.get(binding.form_version_id)?.name||'表单已失效'">
                <template #extra><a-button type="link" danger :disabled="busy" @click="row.node.form_bindings.splice(i,1)">移除</a-button></template>
                <a-space wrap><a-input v-model:value="binding.title" :maxlength="128" placeholder="表单名称" :disabled="busy"/>
                <a-select v-model:value="binding.role_id" :options="roles" placeholder="填写角色" :disabled="busy" style="width:150px"/>
                <a-checkbox v-model:checked="binding.required" :disabled="busy">必填</a-checkbox></a-space>
                <a-collapse v-if="formsById.has(binding.form_version_id)" ghost><a-collapse-panel key="preview" header="表单预览"><config-form-preview :form="formsById.get(binding.form_version_id)" :fields="formsById.get(binding.form_version_id).snapshot.fields"/></a-collapse-panel></a-collapse>
              </a-card>
              <a-select :value="null" :options="bindingOptions(row.node)" placeholder="添加已发布表单" @change="id=>addBinding(row.node,id)" show-search option-filter-prop="label" :disabled="busy" style="width:min(400px,100%)"/>
            </template>
          </div>
          <div v-if="rulesOpen.includes(row.node.node_key)" class="selection-details">
            <div class="selection-detail-heading"><strong>流转规则</strong><a-button type="link" size="small" @click="toggle(rulesOpen,row.node.node_key)">收起</a-button></div>
            <p v-if="row.node.node_key==='SELECTED_FORK'">五项齐套后进入排期。管理员可填写原因跳过未完成且未判失败的专项。退回时仅重开指定项。</p>
            <p v-else-if="row.node.node_key==='END_KEEP'">管理员可在原样品转定品或转淘汰。</p>
            <p v-else-if="row.node.node_key==='N8_CEO_APPROVE'">管理员可批准、退回修改或不批准。批准后结束选品。</p>
            <div v-for="edge in outgoing(row.node)" :key="edge.from+'-'+edge.to" class="selection-rule">
              <span>{{routeType(edge,row.node)}}</span>
              <a-input :value="edge.label" :placeholder="transitionLabel(edge,row.node)" :maxlength="128" :disabled="busy" aria-label="动作名称" @update:value="value=>setLabel(edge,value)"/>
              <span>→ {{targetTitle(edge)}}</span>
            </div>
            <div v-for="action in row.node.allowed_actions.filter(a=>a==='supplement'||a==='update')" :key="action" class="selection-rule">
              <span>{{actionLabels[action]}}</span><span>—</span><span>当前节点</span>
            </div>
          </div>
          <div v-if="insertionIndex(row.node)!==-1" class="selection-insert" :style="{'--step-depth':row.depth}">
            <a-button type="link" size="small" :disabled="busy" @click="add(insertionIndex(row.node),false)">＋ 新增步骤</a-button>
            <a-button type="link" size="small" :disabled="busy" @click="add(insertionIndex(row.node),true)">＋ 专项填报</a-button>
          </div>
        </template>
      </div>
    </div>
    <a-modal v-model:open="previewOpen" title="流程预览" width="min(1240px,96vw)" :footer="null" @after-open-change="opened=>opened&&canvas?.fit()">
      <flow-canvas ref="canvas" :nodes="canvasNodes" :transitions="edit.transitions" :editable="false"/>
    </a-modal>
  </section>`,
});
