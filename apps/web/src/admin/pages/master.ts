import { defineComponent, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { message, Modal } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import type { Option, Page } from '../model.ts';

const entities = {
  categories: {
    title: '品类树',
    permission: permissionCode.warehouseCategoryManage,
    fields: ['name', 'parentId', 'codePrefix', 'isFood'],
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
const fieldLabels: Record<string, string> = {
  name: '名称',
  parentId: '上级品类',
  codePrefix: '编码前缀',
  isFood: '食品类',
  code: '货架编码',
  area: '所属区域',
  enabled: '启用状态',
  creditCode: '统一社会信用代码',
  factoryAddress: '工厂地址',
  contactName: '联系人',
  riskStatus: '风险状态',
};
export default defineComponent({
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
      isFood: false,
      code: '',
      area: '',
      enabled: true,
      creditCode: '',
      factoryAddress: '',
      contactName: '',
      riskStatus: 'normal',
    });
    const config = () => entities[entity.value];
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
      () => route.params.entity,
      (value) => {
        if (!Object.hasOwn(entities, value as Entity)) return;
        entity.value = value as Entity;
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
        isFood: row?.isFood ?? false,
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
      fieldLabels,
      edit,
      save,
      remove,
      router,
      can: session.can,
      entities,
    };
  },
  template: `
    <div class="page-stack">
      <section class="page-heading"><div><span class="section-kicker">MASTER DATA</span><h2>{{ config().title }}</h2><p>主档变更会同步用于样品编辑、入库和台账导出。</p></div>
        <a-space><a-radio-group v-model:value="entity" @change="router.push('/master/' + entity)"><a-radio-button v-for="(item, key) in entities" :key="key" :value="key">{{ item.title }}</a-radio-button></a-radio-group>
          <a-button v-if="can(config().permission)" type="primary" @click="edit()">新增</a-button></a-space>
      </section>
      <section class="ledger-panel">
        <table class="data-table">
          <thead><tr><th>名称</th><th v-if="entity === 'categories'">编码前缀</th><th v-if="entity === 'categories'">食品类</th><th v-if="entity === 'shelves'">区域</th><th v-if="entity === 'suppliers'">联系人</th><th v-if="entity === 'suppliers'">风险状态</th><th>版本</th><th v-if="can(config().permission)">操作</th></tr></thead>
          <tbody>
            <tr v-if="loading"><td colspan="8">正在加载…</td></tr>
            <tr v-for="row in rows" :key="row.id">
              <td><strong>{{ row.name }}</strong><div v-if="row.code" class="cell-code">{{ row.code }}</div></td>
              <td v-if="entity === 'categories'">{{ row.codePrefix }}</td>
              <td v-if="entity === 'categories'"><a-tag :color="row.isFood ? 'orange' : 'default'">{{ row.isFood ? '食品' : '非食品' }}</a-tag></td>
              <td v-if="entity === 'shelves'">{{ row.area }}</td>
              <td v-if="entity === 'suppliers'">{{ row.contactName }}</td>
              <td v-if="entity === 'suppliers'">{{ row.riskStatus }}</td>
              <td>{{ row.version }}</td>
              <td v-if="can(config().permission)" class="table-actions"><a-button type="link" @click="edit(row)">编辑</a-button><a-button type="link" danger @click="remove(row)">删除</a-button></td>
            </tr>
            <tr v-if="!loading && !rows.length"><td colspan="8">暂无主数据</td></tr>
          </tbody>
        </table>
      </section>
      <a-modal v-model:open="visible" :title="(editing ? '编辑' : '新增') + config().title" @ok="save">
        <a-form layout="vertical">
          <a-form-item v-if="!editing" label="记录 ID（可选）"><a-input v-model:value="form.id" placeholder="留空则由服务端生成" /></a-form-item>
          <template v-for="field in config().fields" :key="field">
            <a-form-item :label="fieldLabels[field]">
              <a-select v-if="field === 'parentId'" v-model:value="form.parentId" allow-clear :options="categories.filter(row => row.id !== form.id).map(row => ({ value: row.id, label: row.name }))" />
              <a-select v-else-if="field === 'riskStatus'" v-model:value="form.riskStatus" :options="[{ value: 'normal', label: '正常' }, { value: 'risky', label: '风险' }, { value: 'blacklisted', label: '黑名单' }]" />
              <a-checkbox v-else-if="field === 'isFood' || field === 'enabled'" v-model:checked="form[field]">{{ field === 'isFood' ? '入库时需登记保质期' : '允许入库和编辑选择' }}</a-checkbox>
              <a-input v-else v-model:value="form[field]" />
            </a-form-item>
          </template>
        </a-form>
      </a-modal>
    </div>`,
});
