import { computed, defineComponent, ref } from 'vue';
import type { ConfigField } from '../config-model.ts';
import { createField, fieldTypeLabels } from '../config-model.ts';

const library: ConfigField['type'][] = [
  'short_text',
  'long_text',
  'number',
  'decimal',
  'date',
  'select',
  'multi_select',
  'image',
  'file',
  'reference',
];
const references = [
  { value: 'biz_supplier', label: '供应商' },
  { value: 'biz_shelf', label: '货架' },
  { value: 'biz_category', label: '品类' },
  { value: 'sys_user', label: '成员' },
];
const operators = [
  { value: 'equals', label: '等于' },
  { value: 'notEquals', label: '不等于' },
  { value: 'in', label: '包含' },
  { value: 'empty', label: '为空' },
];

export default defineComponent({
  props: { fields: { type: Array as () => ConfigField[], required: true } },
  emits: ['update:fields'],
  setup(props, { emit }) {
    const selectedKey = ref(''),
      dragIndex = ref<number>();
    const selected = computed(() =>
      props.fields.find((field) => field.field_key === selectedKey.value),
    );
    const otherFields = computed(() =>
      props.fields
        .filter((field) => field.field_key !== selectedKey.value)
        .map((field) => ({ value: field.field_key, label: field.label })),
    );
    function update(fields: ConfigField[]) {
      emit('update:fields', fields);
    }
    function add(type: ConfigField['type'], index?: number) {
      const field = createField(type, props.fields),
        fields = [...props.fields];
      fields.splice(index ?? fields.length, 0, field);
      selectedKey.value = field.field_key;
      update(fields);
    }
    function move(index: number, offset: number) {
      const target = index + offset;
      if (target < 0 || target >= props.fields.length) return;
      const fields = [...props.fields],
        [field] = fields.splice(index, 1);
      fields.splice(target, 0, field);
      update(fields);
    }
    function remove(key: string) {
      selectedKey.value = '';
      update(props.fields.filter((field) => field.field_key !== key));
    }
    function patch(field: ConfigField, values: Record<string, unknown>) {
      Object.assign(field, values);
      update([...props.fields]);
    }
    function validation(field: ConfigField, values: Record<string, unknown>) {
      field.validation = { ...field.validation, ...values };
      update([...props.fields]);
    }
    function conditional(field: ConfigField, enabled: boolean) {
      if (!enabled) {
        delete field.conditional_rules;
      } else {
        const other = otherFields.value[0]?.value;
        field.conditional_rules = [
          { when: { field: other, op: 'equals', value: '' }, visible: true },
        ];
      }
      update([...props.fields]);
    }
    function conditionalRule(field: ConfigField, values: Record<string, unknown>) {
      const current = field.conditional_rules?.[0];
      if (!current) return;
      Object.assign(current.when, values);
      update([...props.fields]);
    }
    return {
      library,
      references,
      operators,
      fieldTypeLabels,
      selectedKey,
      selected,
      otherFields,
      dragIndex,
      add,
      move,
      remove,
      patch,
      validation,
      conditional,
      conditionalRule,
    };
  },
  template: `
    <div class="config-three-column form-designer">
      <aside class="config-palette" aria-label="表单控件库">
        <h3>控件库</h3>
        <button v-for="type in library" :key="type" type="button" class="config-palette-item" draggable="true"
          @click="add(type)" @dragstart="event => event.dataTransfer?.setData('text/plain', type)">
          {{ fieldTypeLabels[type] }}
        </button>
      </aside>
      <section class="config-design-canvas" aria-label="表单搭建画布" @dragover.prevent @drop.prevent="event => add(event.dataTransfer?.getData('text/plain'), fields.length)">
        <div class="config-canvas-heading"><h3>表单填写预览</h3><a-tag>{{ fields.length }} 个字段</a-tag></div>
        <a-empty v-if="!fields.length" description="从左侧选择控件开始搭建" />
        <article v-for="(field,index) in fields" :key="field.field_key" class="design-field-card" :class="{'is-selected':selectedKey===field.field_key}"
          draggable="true" @dragstart="dragIndex=index" @dragover.prevent @drop.prevent="move(dragIndex,index)">
          <div class="design-field-toolbar">
            <button type="button" class="design-field-name" @click="selectedKey=field.field_key">{{ field.label }}<small>{{ fieldTypeLabels[field.type] }}</small></button>
            <a-space size="small"><a-button type="text" aria-label="上移字段" :disabled="index===0" @click="move(index,-1)">↑</a-button>
              <a-button type="text" aria-label="下移字段" :disabled="index===fields.length-1" @click="move(index,1)">↓</a-button>
              <a-button type="text" danger aria-label="删除字段" @click="remove(field.field_key)">删除</a-button></a-space>
          </div>
          <div class="design-field-preview" @click="selectedKey=field.field_key">
            <label>{{ field.label }}<span v-if="field.validation?.required" class="required-mark">*</span></label>
            <a-input v-if="['short_text','reference'].includes(field.type)" :placeholder="field.validation?.placeholder || '请输入'" />
            <a-textarea v-else-if="field.type==='long_text'" :placeholder="field.validation?.placeholder || '请输入'" :rows="2" />
            <a-input-number v-else-if="['number','decimal'].includes(field.type)" :placeholder="field.validation?.placeholder || '请输入'" style="width:100%" />
            <a-input v-else-if="field.type==='date'" type="date" />
            <a-select v-else-if="['select','multi_select'].includes(field.type)" :mode="field.type==='multi_select'?'multiple':undefined"
              :placeholder="field.validation?.placeholder || '请选择'" :options="(field.validation?.options || []).map(value=>({value,label:value}))" />
            <a-button v-else disabled>{{field.type==='image'?'添加图片':'添加附件'}}</a-button>
          </div>
        </article>
      </section>
      <aside class="config-inspector" aria-label="字段属性">
        <h3>字段属性</h3>
        <a-empty v-if="!selected" description="选中画布中的字段进行配置" />
        <a-form v-else layout="vertical">
          <a-form-item label="字段中文名称" required><a-input v-model:value="selected.label" @update:value="patch(selected,{})" /></a-form-item>
          <a-form-item label="填写提示"><a-input :value="selected.validation?.placeholder" placeholder="显示在输入框内" @update:value="value=>validation(selected,{placeholder:value})" /></a-form-item>
          <a-form-item><a-checkbox :checked="selected.validation?.required" @change="event=>validation(selected,{required:event.target.checked})">必填</a-checkbox></a-form-item>
          <a-form-item v-if="selected.type==='reference'" label="关联业务对象"><a-select v-model:value="selected.reference" :options="references" @update:value="patch(selected,{})" /></a-form-item>
          <a-form-item v-if="['select','multi_select'].includes(selected.type)" label="下拉选项（回车添加）">
            <a-select mode="tags" :value="selected.validation?.options || []" @change="values=>validation(selected,{options:values})" />
          </a-form-item>
          <a-form-item label="条件显示">
            <a-checkbox :checked="Boolean(selected.conditional_rules?.length)" @change="event=>conditional(selected,event.target.checked)">满足条件时显示此字段</a-checkbox>
          </a-form-item>
          <template v-if="selected.conditional_rules?.length">
            <a-form-item label="当字段"><a-select :value="selected.conditional_rules[0].when.field" :options="otherFields" @change="value=>conditionalRule(selected,{field:value})" /></a-form-item>
            <a-form-item label="比较方式"><a-select :value="selected.conditional_rules[0].when.op" :options="operators" @change="value=>conditionalRule(selected,{op:value})" /></a-form-item>
            <a-form-item v-if="selected.conditional_rules[0].when.op!=='empty'" label="目标值"><a-input :value="selected.conditional_rules[0].when.value" @update:value="value=>conditionalRule(selected,{value})" /></a-form-item>
          </template>
        </a-form>
      </aside>
    </div>`,
});
