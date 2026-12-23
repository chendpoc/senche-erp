import { defineComponent, ref, type PropType } from 'vue';
import { Dropdown, Menu, Radio, message } from 'ant-design-vue';
import { DownOutlined } from '@ant-design/icons-vue';
import { downloadWorkbook } from '../excel-download.ts';

type Scope = 'selected' | 'filtered' | 'all';
export default defineComponent({
  components: {
    ADropdown: Dropdown,
    AMenu: Menu,
    AMenuItem: Menu.Item,
    ARadioGroup: Radio.Group,
    ARadio: Radio,
    DownOutlined,
  },
  props: {
    sampleId: String,
    selected: { type: Array as PropType<string[]>, default: () => [] },
    filters: Object,
    total: Number,
    disabled: Boolean,
  },
  setup(props) {
    const busy = ref(false),
      scope = ref<Scope>(),
      format = ref<'xlsx' | 'zip'>('xlsx'),
      title = ref('');
    function choose(key: Scope) {
      if (busy.value || props.disabled) return;
      scope.value = key;
      title.value = props.sampleId
        ? '导出档案'
        : key === 'all'
          ? '导出全部样品'
          : key === 'filtered'
            ? '导出筛选结果（' + props.total + ' 件）'
            : '导出已选样品（' + props.selected.length + ' 件）';
      format.value = 'xlsx';
    }
    async function submit() {
      if (!scope.value || busy.value || props.disabled) return;
      const ids = props.sampleId ? [props.sampleId] : props.selected;
      if (
        (scope.value === 'selected' && !ids.length) ||
        (scope.value === 'filtered' && (!props.filters || !props.total))
      )
        return;
      busy.value = true;
      try {
        await downloadWorkbook({
          kind: 'archive',
          scope: scope.value,
          format: format.value,
          sampleIds: scope.value === 'selected' ? ids : undefined,
          filters: scope.value === 'filtered' ? props.filters : undefined,
        });
        scope.value = undefined;
      } catch (e) {
        message.error(e instanceof Error ? e.message : '导出失败，请重试');
      } finally {
        busy.value = false;
      }
    }
    return { busy, scope, format, title, choose, submit };
  },
  template: `
 <a-button v-if="sampleId" :disabled="disabled" @click="choose('selected')">导出档案</a-button>
 <a-dropdown v-else :trigger="['click']" :disabled="disabled">
  <a-button :disabled="disabled">导出样品 <down-outlined/></a-button>
  <template #overlay><a-menu @click="e=>choose(e.key)">
   <a-menu-item key="selected" :disabled="!selected.length">导出已选样品（{{selected.length}}）</a-menu-item>
   <a-menu-item key="filtered" :disabled="!total">导出筛选结果（{{total}}）</a-menu-item>
   <a-menu-item key="all">导出全部样品</a-menu-item>
  </a-menu></template>
 </a-dropdown>
 <a-modal :open="!!scope" :title="title" :width="420" ok-text="导出" cancel-text="取消" :confirm-loading="busy" :closable="!busy" :mask-closable="!busy" :cancel-button-props="{disabled:busy}" @cancel="!busy&&(scope=undefined)" @ok="submit">
  <a-radio-group v-model:value="format" :disabled="busy">
   <a-space direction="vertical" size="middle">
    <a-radio value="xlsx">Excel 台账（含图片和附件链接）</a-radio>
    <a-radio value="zip">完整档案 ZIP（含台账和原始附件）</a-radio>
   </a-space>
  </a-radio-group>
 </a-modal>`,
});
