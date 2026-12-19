import { computed, defineComponent, ref } from 'vue';
import { message } from 'ant-design-vue';
import type { ConfigField, ConfigNode, PublishedForm, WorkflowDraft } from '../config-model.ts';
import {
  actionLabels,
  createNode,
  layoutWorkflow,
  nodeKindLabels,
  permissionLabels,
  removeNode,
  validateWorkflow,
  type ValidationIssue,
} from '../config-model.ts';
import X6FlowCanvas from './x6-flow-canvas.ts';
import ConfigFormPreview from './config-form-preview.ts';

const nodeLibrary: ConfigNode['kind'][] = ['start', 'task', 'decision', 'end'];
const roleOptions = [
  { value: 'owner', label: '样品负责人' },
  { value: 'warehouse_operator', label: '仓管' },
  { value: 'sample_manager', label: '样品管理员' },
  { value: 'quality_control', label: '品控' },
  { value: 'pricing_food', label: '食品核价' },
  { value: 'pricing_nonfood', label: '非食品核价' },
  { value: 'internal_buyer', label: '内部买手' },
  { value: 'external_buyer', label: '外部买手' },
  { value: 'product_design', label: '产品设计' },
  { value: 'logistics', label: '仓配' },
  { value: 'executive_office', label: '总办' },
];
const permissionOptions = Object.entries(permissionLabels).map(([value, label]) => ({
  value,
  label,
}));
const conditionOperators = [
  { value: 'equals', label: '等于' },
  { value: 'notEquals', label: '不等于' },
  { value: 'in', label: '包含' },
  { value: 'empty', label: '为空' },
];

export default defineComponent({
  components: { X6FlowCanvas, ConfigFormPreview },
  props: {
    modelValue: { type: Object as () => WorkflowDraft, required: true },
    forms: { type: Array as () => PublishedForm[], required: true },
  },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    const selectedKey = ref(''),
      selectedEdgeIndex = ref(-1),
      issues = ref<ValidationIssue[]>([]),
      previewOpen = ref(false),
      history = ref<string[]>([]);
    const current = computed(() =>
      props.modelValue.nodes.find((node) => node.node_key === selectedKey.value),
    );
    const currentEdge = computed(() => props.modelValue.transitions[selectedEdgeIndex.value]);
    const formOptions = computed(() =>
      props.forms.map((form) => ({ value: form.id, label: `${form.name} · V${form.number}` })),
    );
    const currentForm = computed(() =>
      props.forms.find((form) => form.id === current.value?.form_version_id),
    );
    const canvasNodes = computed(() =>
      props.modelValue.nodes.map((node) => ({
        ...node,
        formName: props.forms.find((form) => form.id === node.form_version_id)?.name,
      })),
    );
    const selectedRoles = computed(() =>
      current.value?.assignee_policy.kind === 'role'
        ? Object.keys(current.value.assignee_policy.routes ?? {}).length
          ? Object.keys(current.value.assignee_policy.routes ?? {})
          : [current.value.assignee_policy.id]
        : [],
    );
    const previewForm = computed(() => currentForm.value?.snapshot.fields ?? []);
    const nodeOptions = computed(() =>
      props.modelValue.nodes.map((node) => ({ value: node.node_key, label: node.title })),
    );
    const previousOptions = computed(() =>
      props.modelValue.nodes
        .filter((node) => (node.layout?.x ?? 0) < (current.value?.layout?.x ?? 0))
        .map((node) => ({ value: node.node_key, label: node.title })),
    );
    const actionOptions = computed(() => {
      const actions =
        current.value?.kind === 'task'
          ? ['submit', 'supplement', 'update']
          : current.value?.kind === 'decision' || current.value?.kind === 'approval'
            ? ['approve', 'reject']
            : [];
      return actions.map((value) => ({
        value,
        label: actionLabels[value as keyof typeof actionLabels],
      }));
    });
    const edgeFields = computed(() => {
      const source = props.modelValue.nodes.find(
          (node) => node.node_key === currentEdge.value?.from,
        ),
        form = props.forms.find((item) => item.id === source?.form_version_id);
      return (form?.snapshot.fields ?? []).map((field) => ({
        value: field.field_key,
        label: field.label,
      }));
    });
    function update() {
      history.value.push(JSON.stringify(props.modelValue));
      if (history.value.length > 30) history.value.shift();
      emit('update:modelValue', props.modelValue);
    }
    function undo() {
      const previous = history.value.pop();
      if (!previous) return;
      const draft = JSON.parse(previous) as WorkflowDraft;
      emit('update:modelValue', draft);
    }
    function selectNode(key: string) {
      selectedKey.value = key;
      selectedEdgeIndex.value = -1;
    }
    function selectEdge(index: number) {
      selectedEdgeIndex.value = index;
      selectedKey.value = '';
    }
    function add(kind: ConfigNode['kind']) {
      const node = createNode(kind, props.modelValue.nodes);
      props.modelValue.nodes.push(node);
      selectedKey.value = node.node_key;
      selectedEdgeIndex.value = -1;
      update();
    }
    function addAt(kind: ConfigNode['kind'], point: { x: number; y: number }) {
      const node = createNode(kind, props.modelValue.nodes);
      node.layout = {
        x: Math.max(0, Math.round(point.x - 115)),
        y: Math.max(0, Math.round(point.y - 66)),
      };
      props.modelValue.nodes.push(node);
      selectedKey.value = node.node_key;
      selectedEdgeIndex.value = -1;
      update();
    }
    function remove(key: string) {
      const draft = removeNode(props.modelValue, key);
      props.modelValue.nodes = draft.nodes;
      props.modelValue.transitions = draft.transitions;
      selectedKey.value = '';
      update();
    }
    function connect(from: string, to: string) {
      if (
        props.modelValue.transitions.some(
          (edge) => edge.from === from && edge.to === to && !edge.rework,
        )
      )
        return message.warning('这条流向已经存在');
      props.modelValue.transitions.push({ from, to, fallback: true });
      selectEdge(props.modelValue.transitions.length - 1);
      update();
    }
    function removeEdge(index: number) {
      props.modelValue.transitions.splice(index, 1);
      selectedEdgeIndex.value = -1;
      update();
    }
    function move(key: string, point: { x: number; y: number }) {
      const node = props.modelValue.nodes.find((item) => item.node_key === key);
      if (!node) return;
      node.layout = point;
      update();
    }
    function autoLayout() {
      const draft = layoutWorkflow(props.modelValue);
      props.modelValue.nodes = draft.nodes;
      update();
    }
    function assignee(kind: string) {
      if (!current.value) return;
      if (kind === 'owner') current.value.assignee_policy = { kind: 'owner' };
      else if (kind === 'department_head')
        current.value.assignee_policy = { kind: 'department_head' };
      else if (kind === 'role') roles(['quality_control']);
      else current.value.assignee_policy = { kind: 'role', id: kind };
      update();
    }
    function roles(values: string[]) {
      if (!current.value) return;
      if (!values.length) return message.warning('请至少选择一个负责角色');
      current.value.assignee_policy = {
        kind: 'role',
        id: values[0],
        routes: Object.fromEntries(values.map((role) => [role, role])),
      };
      update();
    }
    function attachForm() {
      if (!current.value) return;
      current.value.field_permissions = {};
      update();
    }
    function addBoundForm() {
      if (!current.value) return;
      (current.value.form_bindings ??= []).push({
        scope: 'sample',
        title: '',
        role_id: '',
        required: false,
        form_version_id: props.forms[0]?.id ?? '',
      });
      update();
    }
    function removeBoundForm(index: number) {
      current.value?.form_bindings?.splice(index, 1);
      update();
    }
    function blind(checked: boolean) {
      const node = current.value;
      if (!node) return;
      if (!selectedRoles.value.length) return message.warning('请先选择负责角色，再设置盲审');
      for (const role of selectedRoles.value) {
        const permissions = ((node.role_permissions ??= {})[role] ??= {});
        for (const field of ['owner_id', 'owner_name', 'buyer_phone'])
          if (checked) permissions[field] = 'hidden';
          else delete permissions[field];
      }
      update();
    }
    function setFieldMode(field: ConfigField, mode: string) {
      if (!current.value) return;
      if (mode) current.value.field_permissions[field.field_key] = mode as never;
      else delete current.value.field_permissions[field.field_key];
      update();
    }
    function rework(checked: boolean) {
      const node = current.value;
      if (!node) return;
      if (checked) {
        if (!node.allowed_actions.includes('reject')) node.allowed_actions.push('reject');
        if (!previousOptions.value.length) return message.warning('没有可退回的前置节点');
        if (
          !props.modelValue.transitions.some((edge) => edge.rework && edge.from === node.node_key)
        )
          props.modelValue.transitions.push({
            from: node.node_key,
            to: previousOptions.value[0].value,
            rework: true,
          });
      } else {
        node.allowed_actions = node.allowed_actions.filter((action) => action !== 'reject');
        props.modelValue.transitions = props.modelValue.transitions.filter(
          (edge) => !(edge.rework && edge.from === node.node_key),
        );
      }
      update();
    }
    function conditional(checked: boolean) {
      const edge = currentEdge.value;
      if (!edge) return;
      if (checked) {
        delete edge.fallback;
        edge.when = { field: edgeFields.value[0]?.value, op: 'equals', value: '' };
      } else {
        delete edge.when;
        edge.fallback = true;
      }
      update();
    }
    function edgeCondition(values: Record<string, unknown>) {
      if (!currentEdge.value?.when) return;
      Object.assign(currentEdge.value.when, values);
      update();
    }
    function check() {
      issues.value = validateWorkflow(props.modelValue, props.forms);
      if (issues.value.length) {
        const first = issues.value.find((issue) => issue.nodeKey);
        if (first?.nodeKey) selectNode(first.nodeKey);
        message.warning(issues.value[0].message);
        return false;
      }
      message.success('流程检查通过');
      return true;
    }
    return {
      nodeLibrary,
      roleOptions,
      permissionOptions,
      conditionOperators,
      selectedKey,
      selectedEdgeIndex,
      issues,
      previewOpen,
      history,
      current,
      currentEdge,
      canvasNodes,
      selectedRoles,
      formOptions,
      currentForm,
      previewForm,
      nodeOptions,
      previousOptions,
      actionOptions,
      edgeFields,
      nodeKindLabels,
      selectNode,
      selectEdge,
      add,
      addAt,
      remove,
      connect,
      removeEdge,
      move,
      autoLayout,
      assignee,
      roles,
      attachForm,
      addBoundForm,
      removeBoundForm,
      blind,
      setFieldMode,
      rework,
      conditional,
      edgeCondition,
      check,
      undo,
    };
  },
  template: `
    <div class="workflow-designer">
      <div class="workflow-toolbar">
        <a-space wrap><a-button @click="autoLayout">自动排版</a-button><a-button @click="check">校验流程</a-button>
          <a-button :disabled="!history.length" @click="undo">撤销</a-button></a-space>
      </div>
      <a-alert v-if="issues.length" type="error" show-icon class="workflow-issues" message="请先处理以下问题">
        <template #description><div v-for="issue in issues" :key="issue.message">{{ issue.message }}</div></template>
      </a-alert>
      <div class="config-three-column workflow-three-column">
        <aside class="config-palette" aria-label="流程节点库"><h3>节点库</h3><p>点选或拖拽添加</p>
          <button v-for="kind in nodeLibrary" :key="kind" type="button" class="config-palette-item" draggable="true"
            @click="add(kind)" @dragstart="event=>event.dataTransfer?.setData('text/plain',kind)">{{ nodeKindLabels[kind] }}</button>
        </aside>
        <div class="workflow-canvas-drop" @dragover.prevent @drop.prevent="event=>add(event.dataTransfer?.getData('text/plain'))">
          <x6-flow-canvas :nodes="canvasNodes" :transitions="modelValue.transitions" :selected-key="selectedKey" :selected-edge-index="selectedEdgeIndex"
            @select:node="selectNode" @select:edge="selectEdge" @move:node="move" @connect="connect" @remove:node="remove" @remove:edge="removeEdge" @add:node="addAt" />
        </div>
        <aside class="config-inspector" aria-label="流程属性配置">
          <a-empty v-if="!current && !currentEdge" description="选中节点或连线进行配置" />
          <a-form v-else-if="current" layout="vertical">
            <h3>节点配置</h3>
            <a-form-item label="节点中文名称" required><a-input v-model:value="current.title" @update:value="update" /></a-form-item>
            <a-form-item v-if="current.assignee_policy.kind==='role'" label="负责角色（可多选）"><a-select mode="multiple" :value="selectedRoles"
              :options="roleOptions.filter(option=>!['owner','department_head'].includes(option.value))" @change="roles" /></a-form-item>
            <a-form-item v-else label="负责方式"><a-select :value="current.assignee_policy.kind"
              :options="[...roleOptions.filter(option=>['owner','department_head'].includes(option.value)),{value:'role',label:'指定角色（多选）'}]" @change="assignee" /></a-form-item>
            <a-form-item><a-checkbox :checked="Boolean(current.role_permissions?.[current.assignee_policy.id]?.owner_id === 'hidden')" @change="event=>blind(event.target.checked)">隐藏买手信息（盲审）</a-checkbox></a-form-item>
            <a-form-item label="挂载表单">
              <a-space><a-select v-model:value="current.form_version_id" allow-clear :options="formOptions" placeholder="选择已发布表单" @update:value="attachForm" />
                <a-button :disabled="!currentForm" @click="previewOpen=true">预览</a-button></a-space>
            </a-form-item>
            <a-form-item v-if="current.allowed_actions.length" label="样品附表（独立提交，按角色共享）">
              <div v-for="(binding,index) in current.form_bindings" :key="index" class="workflow-bound-form">
                <a-input v-model:value="binding.title" placeholder="附表名称" @update:value="update" />
                <a-select v-model:value="binding.form_version_id" :options="formOptions" placeholder="选择已发布表单" @update:value="update" />
                <a-select v-model:value="binding.role_id" :options="roleOptions.filter(option=>!['owner','department_head','external_buyer'].includes(option.value))" placeholder="负责角色" @update:value="update" />
                <a-space><a-checkbox v-model:checked="binding.required" @update:checked="update">必填</a-checkbox><a-button type="link" danger @click="removeBoundForm(index)">移除</a-button></a-space>
              </div>
              <a-button type="link" @click="addBoundForm">+ 添加样品附表</a-button>
              <div class="config-help">仅用于共享样品字段，角色内可见。供应商风控请在供应商档案办理。</div>
            </a-form-item>
            <template v-if="previewForm.length">
              <a-form-item label="字段权限"><div v-for="field in previewForm" :key="field.field_key" class="workflow-permission-row">
                <span>{{ field.label }}</span><a-select style="width:145px" allow-clear placeholder="选择权限" :value="current.field_permissions[field.field_key]"
                  :options="permissionOptions" @change="value=>setFieldMode(field,value)" />
              </div></a-form-item>
            </template>
            <a-form-item label="允许动作"><a-checkbox-group v-model:value="current.allowed_actions" :options="actionOptions" @update:value="update" /></a-form-item>
            <template v-if="['approval','decision'].includes(current.kind)">
              <a-form-item><a-checkbox :checked="current.allowed_actions.includes('reject')" @change="event=>rework(event.target.checked)">允许退回</a-checkbox></a-form-item>
              <a-form-item v-if="current.allowed_actions.includes('reject')" label="退回目标">
                <a-select :value="modelValue.transitions.find(edge=>edge.rework && edge.from===current.node_key)?.to"
                  :options="previousOptions" @change="value=>{const edge=modelValue.transitions.find(edge=>edge.rework && edge.from===current.node_key);if(edge){edge.to=value;update()}}" />
              </a-form-item>
            </template>
          </a-form>
          <a-form v-else layout="vertical">
            <h3>流向配置</h3>
            <a-form-item label="流向名称"><a-input v-model:value="currentEdge.label" placeholder="例如：定品通过" @update:value="update" /></a-form-item>
            <a-form-item><a-checkbox :checked="Boolean(currentEdge.when)" @change="event=>conditional(event.target.checked)">按条件流转</a-checkbox></a-form-item>
            <template v-if="currentEdge.when">
              <a-form-item label="当表单字段"><a-select :value="currentEdge.when.field" :options="edgeFields" @change="value=>edgeCondition({field:value})" /></a-form-item>
              <a-form-item label="比较方式"><a-select :value="currentEdge.when.op" :options="conditionOperators" @change="value=>edgeCondition({op:value})" /></a-form-item>
              <a-form-item v-if="currentEdge.when.op!=='empty'" label="目标值"><a-input :value="currentEdge.when.value" @update:value="value=>edgeCondition({value})" /></a-form-item>
            </template>
            <a-button danger @click="removeEdge(selectedEdgeIndex)">删除流向</a-button>
          </a-form>
        </aside>
      </div>
      <a-modal v-model:open="previewOpen" title="表单预览" :footer="null" width="720px" :body-style="{ maxHeight: '70vh', overflow: 'auto' }">
        <config-form-preview v-if="currentForm" :form="currentForm" :fields="previewForm" />
        <a-empty v-else description="暂无可预览的表单" />
      </a-modal>
    </div>`,
});
