import { computed, defineComponent, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { message, Modal } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import type { Option, Page } from '../model.ts';
import PageHeader from '../components/page-header.ts';
import DataTable from '../components/data-table.ts';

const entities = {
  categories: {
    title: '品类树',
    permission: permissionCode.warehouseCategoryManage,
    fields: ['name', 'parentId', 'codePrefix', 'inboundForms'],
  },
  shelves: {
    title: '货架库位',
    permission: permissionCode.warehouseShelfManage,
    fields: ['code', 'name', 'area', 'enabled'],
  },
  suppliers: {
    title: '供应商主档',
    permission: permissionCode.warehouseSupplierManage,
    fields: ['name', 'creditCode', 'factoryAddress', 'contactName', 'riskStatus'],
  },
} as const;
type Entity = keyof typeof entities;
export function masterEntityFromPath(path: string): Entity {
  const value = path.split('/')[2];
  return Object.hasOwn(entities, value) ? (value as Entity) : 'categories';
}
const fieldLabels: Record<string, string> = {
  name: '名称',
  parentId: '上级品类',
  codePrefix: '编码前缀',
  inboundForms: '入库前须补齐的资料',
  code: '货架编码',
  area: '所属区域',
  enabled: '启用状态',
  creditCode: '统一社会信用代码',
  factoryAddress: '工厂地址',
  contactName: '联系人',
  riskStatus: '风险状态',
};
export default defineComponent({
  components: { PageHeader, DataTable },
  setup() {
    const route = useRoute(),
      router = useRouter();
    const rows = ref<Option[]>([]),
      categories = ref<Option[]>([]),
      loading = ref(false),
      visible = ref(false),
      editing = ref<Option>();
    const entity = ref<Entity>('categories');
    const form = reactive({
      id: '',
      name: '',
      parentId: undefined,
      codePrefix: '',
      inboundForms: [] as string[],
      code: '',
      area: '',
      enabled: true,
      creditCode: '',
      factoryAddress: '',
      contactName: '',
      riskStatus: 'normal',
    });
    const config = () => entities[entity.value];
    const columns = computed(() => [
      { title: '名称', key: 'name', width: 260 },
      ...(entity.value === 'categories'
        ? [{ title: '编码前缀', key: 'codePrefix', width: 150 }]
        : []),
      ...(entity.value === 'shelves' ? [{ title: '区域', key: 'area', width: 180 }] : []),
      ...(entity.value === 'suppliers'
        ? [
            { title: '联系人', key: 'contactName', width: 160 },
            { title: '风险状态', key: 'riskStatus', width: 120 },
          ]
        : []),
      { title: '版本', key: 'version', width: 80 },
      ...(can(config().permission)
        ? [{ title: '操作', key: 'actions', width: 140, fixed: 'right' as const }]
        : []),
    ]);
    const can = session.can;
    async function load() {
      loading.value = true;
      try {
        rows.value = (
          await request<Page<Option>>('master/' + entity.value, { params: { pageSize: 200 } })
        ).rows;
        if (entity.value === 'categories') categories.value = rows.value;
        else if (!categories.value.length)
          categories.value = (await request<{ rows: Option[] }>('master/categories/lookup')).rows;
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '主数据加载失败');
      } finally {
        loading.value = false;
      }
    }
    watch(
      () => masterEntityFromPath(route.path),
      (value) => {
        entity.value = value;
        document.title = config().title + ' · 森澈物料 ERP';
        load();
      },
      { immediate: true },
    );
    function edit(row?: Option) {
      editing.value = row;
      Object.assign(form, {
        id: row?.id ?? '',
        name: row?.name ?? '',
        parentId: row?.parentId,
        codePrefix: row?.codePrefix ?? '',
        inboundForms: Array.isArray(row?.inboundForms) ? [...row.inboundForms] : [],
        code: row?.code ?? '',
        area: row?.area ?? '',
        enabled: row?.enabled ?? true,
        creditCode: row?.creditCode ?? '',
        factoryAddress: row?.factoryAddress ?? '',
        contactName: row?.contactName ?? '',
        riskStatus: row?.riskStatus ?? 'normal',
      });
      visible.value = true;
    }
    async function save() {
      try {
        const body = Object.fromEntries(
          config()
            .fields.map((key) => [key, form[key]])
            .filter(([, value]) => value !== undefined && value !== ''),
        );
        if (editing.value)
          await request(`master/${entity.value}/${editing.value.id}`, {
            method: 'PATCH',
            body: { ...body, version: editing.value.version },
          });
        else
          await request('master/' + entity.value, {
            method: 'POST',
            body: { ...body, ...(form.id ? { id: form.id } : {}) },
          });
        message.success('已保存');
        visible.value = false;
        await load();
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '保存失败');
      }
    }
    function remove(row: Option) {
      Modal.confirm({
        title: '确认删除这条主数据？',
        content: row.name,
        async onOk() {
          await request(`master/${entity.value}/${row.id}`, {
            method: 'DELETE',
            body: { version: row.version },
          });
          message.success('已删除');
          await load();
        },
      });
    }
    return {
      rows,
      categories,
      loading,
      visible,
      editing,
      entity,
      form,
      config,
      columns,
      fieldLabels,
      edit,
      save,
      remove,
      router,
      can,
      entities,
    };
  },
  template: `
    <div class="page-stack">
      <page-header :kicker="'MASTER DATA'" :title="config().title" description="主档变更会同步用于样品编辑、入库和台账导出。">
        <a-space wrap>
          <a-radio-group v-model:value="entity" @change="router.push('/master/' + entity)"><a-radio-button v-for="(item, key) in entities" :key="key" :value="key">{{ item.title }}</a-radio-button></a-radio-group>
          <a-button v-if="can(config().permission)" type="primary" @click="edit()">新增</a-button>
        </a-space>
      </page-header>
      <data-table :title="config().title" :columns="columns" :rows="rows" :loading="loading">
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'name'"><strong>{{ record.name }}</strong><div v-if="record.code" class="cell-code">{{ record.code }}</div></template>
          <template v-else-if="column.key === 'codePrefix'">{{ record.codePrefix }}</template>
          <template v-else-if="column.key === 'area'">{{ record.area }}</template>
          <template v-else-if="column.key === 'contactName'">{{ record.contactName }}</template>
          <template v-else-if="column.key === 'riskStatus'">{{ record.riskStatus }}</template>
          <template v-else-if="column.key === 'version'">{{ record.version }}</template>
          <template v-else-if="column.key === 'actions'" class="table-actions"><a-button type="link" @click="edit(record)">编辑</a-button><a-button type="link" danger @click="remove(record)">删除</a-button></template>
        </template>
      </data-table>
      <a-modal v-model:open="visible" :title="(editing ? '编辑' : '新增') + config().title" @ok="save">
        <a-form layout="vertical">
          <a-form-item v-if="!editing" label="记录 ID（可选）"><a-input v-model:value="form.id" placeholder="留空则由服务端生成" /></a-form-item>
          <template v-for="field in config().fields" :key="field">
            <a-form-item :label="fieldLabels[field]">
              <a-select v-if="field === 'parentId'" v-model:value="form.parentId" allow-clear :options="categories.filter(row => row.id !== form.id).map(row => ({ value: row.id, label: row.name }))" />
              <a-select v-else-if="field === 'inboundForms'" v-model:value="form.inboundForms" mode="multiple" allow-clear
                placeholder="可多选，留空仅校验基本入库条件"
                :options="[{ value: 'supplier', label: '供应商关联' }, { value: 'spec', label: '规格参数' }, { value: 'price', label: '参考价格' }, { value: 'photo', label: '产品图片' }, { value: 'credentials', label: '资质附件' }]" />
              <a-select v-else-if="field === 'riskStatus'" v-model:value="form.riskStatus" :options="[{ value: 'normal', label: '正常' }, { value: 'risky', label: '风险' }, { value: 'blacklisted', label: '黑名单' }]" />
              <a-checkbox v-else-if="field === 'enabled'" v-model:checked="form[field]">允许入库和编辑选择</a-checkbox>
              <a-input v-else v-model:value="form[field]" />
            </a-form-item>
          </template>
        </a-form>
      </a-modal>
    </div>`,
});
