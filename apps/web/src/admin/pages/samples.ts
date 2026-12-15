import { samplePages } from '../sample-pages.ts';
import { computed, defineComponent, onMounted, reactive, ref } from 'vue';
import { message, Modal } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import type { Option, Page, Sample } from '../model.ts';
import { statusColor, statusLabel } from '../model.ts';
import SampleEditor from './sample-editor.ts';
import PageHeader from '../components/page-header.ts';
import DataTable from '../components/data-table.ts';

export default defineComponent({
  components: { SampleEditor, PageHeader, DataTable },
  setup() {
    const rows = ref<Sample[]>([]),
      shelves = ref<Option[]>([]),
      categories = ref<Option[]>([]),
      suppliers = ref<Option[]>([]),
      users = ref<Option[]>([]);
    const loading = ref(false),
      pool = ref(false),
      editing = ref<Sample>(),
      creating = ref(false),
      editorKey = ref(0);
    const selectedKeys = ref<string[]>([]),
      reassignVisible = ref(false);
    const filters = reactive({
      categoryId: undefined,
      supplierId: undefined,
      fromUserId: '',
      toUserId: '',
    });
    const can = session.can;
    const selectedRows = computed(() =>
      rows.value.filter((row) => selectedKeys.value.includes(row.id)),
    );
    const columns = computed(() => [
      ...(can(permissionCode.sampleRecordReassign)
        ? [{ title: '选择', key: 'select', width: 48 }]
        : []),
      { title: '样品', key: 'sample', width: 260 },
      { title: '货位', key: 'shelf', width: 140 },
      { title: '状态', key: 'status', width: 110 },
      { title: '标签', key: 'tags', width: 220 },
      { title: '核实', key: 'verified', width: 100 },
      { title: '操作', key: 'actions', width: 170, fixed: 'right' as const },
    ]);
    async function options() {
      [shelves.value, categories.value, suppliers.value] = await Promise.all([
        request<{ rows: Option[] }>('master/shelves/lookup').then((data) => data.rows),
        request<{ rows: Option[] }>('master/categories/lookup').then((data) => data.rows),
        request<{ rows: Option[] }>('master/suppliers/lookup').then((data) => data.rows),
      ]);
      if (can(permissionCode.sysUserManage))
        users.value = (
          await request<Page<Option>>('rbac/users', { params: { pageSize: 200 } })
        ).rows;
    }
    let revision = 0;
    async function load() {
      const current = ++revision;
      loading.value = true;
      try {
        const path = pool.value ? 'samples/pool' : 'samples';
        const { categoryId, supplierId } = filters;
        const data = await samplePages((page, pageSize) =>
          request<Page<Sample>>(path, { params: { categoryId, supplierId, page, pageSize } }),
        );
        if (current !== revision) return;
        rows.value = data;
        selectedKeys.value = [];
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '样品加载失败');
      } finally {
        if (current === revision) loading.value = false;
      }
    }
    function edit(row: Sample) {
      editing.value = row;
      editorKey.value++;
    }
    function saved() {
      creating.value = false;
      editing.value = undefined;
      return load();
    }
    async function transition(row: Sample, action: 'archive' | 'restart') {
      Modal.confirm({
        title: action === 'archive' ? '归档样品？' : '重新启用选品？',
        content: row.name,
        async onOk() {
          await request(`samples/${row.id}/${action}`, {
            method: 'POST',
            body: { version: row.version },
          });
          message.success('已更新');
          await load();
        },
      });
    }
    function toggle(id: string) {
      selectedKeys.value = selectedKeys.value.includes(id)
        ? selectedKeys.value.filter((key) => key !== id)
        : [...selectedKeys.value, id];
    }
    async function reassign() {
      if (selectedRows.value.length > 200) {
        return message.warning('每次最多转派 200 条，请分批选择');
      }
      if (!selectedRows.value.length) return message.warning('请选择需要转派的样品');
      try {
        await request('samples/reassign', {
          method: 'POST',
          body: {
            fromUserId: filters.fromUserId,
            toUserId: filters.toUserId,
            samples: selectedRows.value.map((row) => ({ id: row.id, version: row.version })),
          },
        });
        message.success('现负责人已更新');
        reassignVisible.value = false;
        await load();
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '转派失败');
      }
    }
    onMounted(async () => {
      await options();
      await load();
    });
    return {
      permissionCode,
      columns,
      rows,
      shelves,
      categories,
      suppliers,
      users,
      loading,
      pool,
      editing,
      creating,
      editorKey,
      selectedKeys,
      reassignVisible,
      filters,
      selectedRows,
      can,
      statusColor,
      statusLabel,
      load,
      edit,
      saved,
      transition,
      reassign,
      toggle,
      userOptions: computed(() => users.value.map((row) => ({ value: row.id, label: row.name }))),
    };
  },
  template: `
    <div class="page-stack">
      <page-header kicker="SAMPLE REGISTER" title="样品台账" description="资料、货位、状态、标签与人工核实共用同一份主档。">
        <a-button v-if="can(permissionCode.sampleRecordReassign)" @click="reassignVisible = true">批量转派</a-button>
        <a-button v-if="can(permissionCode.sampleRecordCreate)" type="primary" @click="creating = true">新建样品</a-button>
      </page-header>
      <a-card :bordered="false" class="filter-card">
        <a-form layout="inline">
          <a-form-item label="品类"><a-select v-model:value="filters.categoryId" allow-clear placeholder="全部品类" :options="categories.map(row => ({ value: row.id, label: row.name }))" @change="load" /></a-form-item>
          <a-form-item label="供应商"><a-select v-model:value="filters.supplierId" allow-clear placeholder="全部供应商" :options="suppliers.map(row => ({ value: row.id, label: row.name }))" @change="load" /></a-form-item>
          <a-form-item v-if="can(permissionCode.sampleRecordDelete)" label="资源范围"><a-radio-group v-model:value="pool" @change="load"><a-radio-button :value="false">在库样品</a-radio-button><a-radio-button :value="true">产品库资源池</a-radio-button></a-radio-group></a-form-item>
          <a-form-item><a-button @click="load">刷新</a-button></a-form-item>
        </a-form>
      </a-card>
      <data-table :pagination="{ pageSize: 50 }" title="样品列表" description="状态变更与人工核实会同时写入操作日志。" :columns="columns" :rows="rows" :loading="loading">
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'select'"><input type="checkbox" :checked="selectedKeys.includes(record.id)" @change="toggle(record.id)" :aria-label="'选择' + record.name" /></template>
          <template v-else-if="column.key === 'sample'"><div class="sample-name">{{ record.name }}</div><code>{{ record.productCode || record.code }}</code></template>
          <template v-else-if="column.key === 'shelf'">{{ shelves.find(item => item.id === record.shelfId)?.name || '未分配' }}</template>
          <template v-else-if="column.key === 'status'"><a-tag :color="statusColor[record.inventoryStatus || record.status]">{{ statusLabel[record.inventoryStatus || record.status] || record.status }}</a-tag><div v-if="record.receivedQuantity != null">实收 {{ record.receivedQuantity }} · 待入库 {{ record.pendingInboundQuantity }} · 已入库 {{ record.stockedQuantity }}</div><span v-if="record.status === 'sealed'">已封存</span></template>
          <template v-else-if="column.key === 'tags'"><a-tag v-for="tag in record.tags" :key="tag">{{ tag }}</a-tag><span v-if="!record.tags.length">—</span></template>
          <template v-else-if="column.key === 'verified'"><a-tag :color="record.verified ? 'green' : 'default'">{{ record.verified ? '已核实' : '未核实' }}</a-tag></template>
          <template v-else-if="column.key === 'actions'" class="table-actions">
            <a-button v-if="can(permissionCode.sampleRecordUpdate)" type="link" @click="edit(record)">编辑</a-button>
            <a-button v-if="can(permissionCode.sampleRecordDelete) && !pool" type="link" danger @click="transition(record, 'archive')">归档</a-button>
            <a-button v-if="can(permissionCode.sampleRecordDelete) && pool" type="link" @click="transition(record, 'restart')">重新启用</a-button>
          </template>
        </template>
      </data-table>
      <sample-editor v-if="editing || creating" :key="editorKey" :sample="editing" :shelves="shelves" :categories="categories" :suppliers="suppliers" @saved="saved" @close="editing = undefined; creating = false" />
      <a-modal v-model:open="reassignVisible" title="批量转派现负责人" @ok="reassign">
        <p>已选择 {{ selectedRows.length }} 条样品。原提报人保持不变，仅调整现负责人。</p>
        <a-form layout="vertical">
          <a-form-item label="原负责人"><a-select v-model:value="filters.fromUserId" :options="userOptions" placeholder="请选择离职或已撤权买手" /></a-form-item>
          <a-form-item label="新负责人"><a-select v-model:value="filters.toUserId" :options="userOptions" placeholder="请选择新负责人" /></a-form-item>
        </a-form>
      </a-modal>
    </div>`,
});
