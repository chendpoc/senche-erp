import { computed, defineComponent, nextTick, ref, watch } from 'vue';
import type { ConfigField, ConfigNode } from '../config-model.ts';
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
  props: {
    fields: { type: Array as () => ConfigField[], required: true },
    nodes: { type: Array as () => ConfigNode[], default: () => [] },
  },
  emits: ['update:fields'],
  setup(props, { emit }) {
    const selectedKey = ref(''),
      dragIndex = ref<number>();
    const search = ref(''),
      page = ref(1),
      group = ref('');
    const pageSize = 10;
    const sectionQuery = ref('');
    const fieldList = ref<HTMLElement>();
    watch([page, group, search], () => fieldList.value?.scrollTo(0, 0));
    const groups = computed(() => {
      const items = props.nodes
        .filter((node) => node.form_version_id?.startsWith('standard-sample-form/'))
        .map((node) => ({
          key: node.node_key,
          label: node.title,
          keys: props.fields
            .filter((field) => {
              const permission = node.field_permissions[field.field_key];
              return permission && permission !== 'hidden';
            })
            .map((field) => field.field_key),
        }))
        .filter((item) => item.keys.length);
      // Schedule fields are shared by all five post-selection specialists and
      // the executive office. Give them one configuration entry.
      const specialists = items.filter((item) => /^N6[A-E]_/.test(item.key));
      const office = items.find((item) => item.key === 'N7_EXEC_OFFICE');
      const schedule =
        specialists.length === 5 && office
          ? office.keys.filter((key) => specialists.every((item) => item.keys.includes(key)))
          : [];
      if (schedule.length) {
        for (const item of [...specialists, office!])
          item.keys = item.keys.filter((key) => !schedule.includes(key));
        items.splice(items.indexOf(office!), 0, {
          key: 'shared_schedule',
          label: '共享排期',
          keys: schedule,
        });
      }
      const unbound = props.fields.filter(
        (field) => !items.some((item) => item.keys.includes(field.field_key)),
      );
      if (items.length && unbound.length)
        items.push({
          key: 'unbound',
          label: '未绑定',
          keys: unbound.map((field) => field.field_key),
        });
      return items;
    });
    watch(
      groups,
      (items) => {
        if (!items.some((item) => item.key === group.value) && group.value !== 'all')
          group.value = items[0]?.key ?? 'all';
      },
      { immediate: true },
    );
    const filteredFields = computed(() => {
      const keyword = search.value.trim().toLowerCase();
      const keys = groups.value.find((item) => item.key === group.value)?.keys;
      return props.fields
        .map((field, index) => ({ field, index }))
        .filter(({ field }) =>
          keyword
            ? field.label.toLowerCase().includes(keyword) ||
              field.field_key.toLowerCase().includes(keyword)
            : !keys || keys.includes(field.field_key),
        );
    });
    const visibleFields = computed(() =>
      filteredFields.value.slice((page.value - 1) * pageSize, page.value * pageSize),
    );
    watch([group, search], () => {
      page.value = 1;
    });
    watch(filteredFields, (fields) => {
      if (page.value > Math.max(1, Math.ceil(fields.length / pageSize)))
        page.value = Math.max(1, Math.ceil(fields.length / pageSize));
    });
    function switchGroup(key: string) {
      search.value = '';
      group.value = key;
      selectedKey.value = '';
    }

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
      search.value = '';
      group.value = 'all';
      update(fields);
      void nextTick(() => {
        page.value = Math.ceil(((index ?? fields.length - 1) + 1) / pageSize);
      });
    }
    function neighbor(index: number, offset: number) {
      const position = filteredFields.value.findIndex((item) => item.index === index);
      return filteredFields.value[position + offset]?.index;
    }
    function move(index: number, target: number | undefined) {
      if (
        target === undefined ||
        target === index ||
        index < 0 ||
        target < 0 ||
        target >= props.fields.length
      )
        return;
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
      if ('op' in values) {
        const value = current.when.value;
        if (current.when.op === 'in')
          current.when.value = Array.isArray(value) ? value : value ? [value] : [];
        else if (Array.isArray(value)) current.when.value = value[0] ?? '';
      }
      update([...props.fields]);
    }
    return {
      library,
      fieldList,
      sectionQuery,
      sections: computed(() =>
        groups.value.filter((item) => item.label.includes(sectionQuery.value.trim())),
      ),
      groups,
      group,
      search,
      page,
      pageSize,
      filteredFields,
      visibleFields,
      switchGroup,
      references,
      operators,
      fieldTypeLabels,
      selectedKey,
      selected,
      otherFields,
      dragIndex,
      add,
      move,
      neighbor,
      remove,
      patch,
      validation,
      conditional,
      conditionalRule,
    };
  },
  template: `
    <div class="config-three-column form-designer">
      <aside class="config-palette form-section-list" aria-label="表单环节">
        <h3>业务环节</h3>
        <a-input v-if="groups.length>6" v-model:value="sectionQuery" allow-clear placeholder="查找环节" />
        <div class="form-section-items">
        <button v-for="item in sections" :key="item.key" type="button" class="form-section-button" :class="{'is-selected':group===item.key && !search}" @click="switchGroup(item.key)">
          <span>{{item.label}}</span><span>{{item.keys.length}}</span>
        </button>
        <button type="button" class="form-section-button" :class="{'is-selected':group==='all' && !search}" @click="switchGroup('all')"><span>全部字段</span><span>{{fields.length}}</span></button>
        </div>
      </aside>
      <section class="config-design-canvas form-field-list" aria-label="表单字段">
        <div class="config-canvas-heading">
          <h3>{{search ? '搜索结果' : (groups.find(item=>item.key===group)?.label || '全部字段')}} <span class="form-count">{{filteredFields.length}}</span></h3>
          <a-dropdown :trigger="['click']">
            <a-button type="primary">新增字段</a-button>
            <template #overlay><a-menu @click="({key})=>add(key)"><a-menu-item v-for="type in library" :key="type">{{fieldTypeLabels[type]}}</a-menu-item></a-menu></template>
          </a-dropdown>
        </div>
        <div class="field-tools">
        <a-input-search v-model:value="search" allow-clear placeholder="搜索全部字段" class="form-field-search" />
        <a-pagination v-if="filteredFields.length>pageSize" v-model:current="page" :total="filteredFields.length" :page-size="pageSize" :show-size-changer="false" size="small" class="form-field-pagination" />
        </div>
        <div class="field-scroll" ref="fieldList">
        <a-empty v-if="!filteredFields.length" description="暂无字段" />
        <article v-for="({field,index}) in visibleFields" :key="field.field_key" class="form-field-row" :class="{'is-selected':selectedKey===field.field_key}"
          draggable="true" @dragstart="dragIndex=index" @dragover.prevent @drop.prevent="dragIndex!==undefined && move(dragIndex,index)">
          <button type="button" class="form-field-name" @click="selectedKey=field.field_key">
            <span>{{field.label}}<span v-if="field.validation?.required" class="required-mark">*</span></span>
            <small>{{fieldTypeLabels[field.type]}}</small>
          </button>
          <a-space size="small"><a-button type="text" aria-label="上移字段" :disabled="neighbor(index,-1)===undefined" @click="move(index,neighbor(index,-1))">↑</a-button>
            <a-button type="text" aria-label="下移字段" :disabled="neighbor(index,1)===undefined" @click="move(index,neighbor(index,1))">↓</a-button>
            <a-popconfirm title="删除此字段？" @confirm="remove(field.field_key)"><a-button type="text" danger aria-label="删除字段">删除</a-button></a-popconfirm>
          </a-space>
        </article>
        </div>
      </section>
      <aside class="config-inspector" aria-label="字段属性">
        <h3>字段属性</h3>
        <a-empty v-if="!selected" description="选择字段进行配置" />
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
            <a-form-item v-if="selected.conditional_rules[0].when.op!=='empty'" label="目标值"><a-select v-if="selected.conditional_rules[0].when.op==='in'" mode="tags" :value="selected.conditional_rules[0].when.value" @change="value=>conditionalRule(selected,{value})" />
              <a-input v-else :value="selected.conditional_rules[0].when.value" @update:value="value=>conditionalRule(selected,{value})" /></a-form-item>
          </template>
        </a-form>
      </aside>
    </div>`,
});
