import { defineComponent, type PropType } from 'vue';
import type { ColumnType } from 'ant-design-vue/es/table';

export default defineComponent({
  props: {
    title: { type: String, default: '' },
    description: { type: String, default: '' },
    columns: { type: Array as PropType<ColumnType[]>, required: true },
    rows: { type: Array as PropType<object[]>, required: true },
    loading: { type: Boolean, default: false },
    rowKey: {
      type: [String, Function] as PropType<string | ((record: Record<string, unknown>) => string)>,
      default: 'id',
    },
    pagination: {
      type: [Boolean, Object] as PropType<boolean | Record<string, unknown>>,
      default: false,
    },
    scroll: {
      type: Object as PropType<{ x?: string | number; y?: string | number }>,
      default: undefined,
    },
  },
  template: `
    <a-card :bordered="false" class="data-card">
      <div v-if="title || description || $slots.actions" class="data-card-toolbar">
        <div><h3 v-if="title">{{ title }}</h3><p v-if="description">{{ description }}</p></div>
        <a-space v-if="$slots.actions" wrap><slot name="actions" /></a-space>
      </div>
      <a-table
        :columns="columns"
        :data-source="rows"
        :loading="loading"
        :row-key="rowKey"
        :pagination="pagination"
        :scroll="scroll"
        size="middle"
      >
        <template #bodyCell="slotData"><slot name="bodyCell" v-bind="slotData" /></template>
      </a-table>
      <div v-if="$slots.footer" class="data-card-footer"><slot name="footer" /></div>
    </a-card>`,
});
