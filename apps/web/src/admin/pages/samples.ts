import { computed, defineComponent, onMounted, reactive, ref } from 'vue';
import { message, Modal } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import type { Option, Page, Sample } from '../model.ts';
import { statusColor, statusLabel } from '../model.ts';
import SampleEditor from './sample-editor.ts';

export default defineComponent({
  components: { SampleEditor },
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
    async function load() {
      loading.value = true;
      try {
        const data = await request<Page<Sample>>(pool.value ? 'samples/pool' : 'samples', {
          params: { ...filters, pageSize: 200 },
        });
        rows.value = data.rows;
        selectedKeys.value = [];
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '样品加载失败');
      } finally {
        loading.value = false;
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
      <section class="page-heading">
        <div><span class="section-kicker">SAMPLE REGISTER</span><h2>样品台账</h2><p>资料、货位、状态、标签与人工核实共用同一份主档。</p></div>
        <a-space>
          <a-button v-if="can(permissionCode.sampleRecordReassign)" @click="reassignVisible = true">批量转派</a-button>
          <a-button v-if="can(permissionCode.sampleRecordCreate)" type="primary" @click="creating = true">新建样品</a-button>
        </a-space>
      </section>
      <section class="filter-bar">
        <a-select v-model:value="filters.categoryId" allow-clear placeholder="全部品类" :options="categories.map(row => ({ value: row.id, label: row.name }))" @change="load" />
        <a-select v-model:value="filters.supplierId" allow-clear placeholder="全部供应商" :options="suppliers.map(row => ({ value: row.id, label: row.name }))" @change="load" />
        <a-radio-group v-if="can(permissionCode.sampleRecordDelete)" v-model:value="pool" @change="load"><a-radio-button :value="false">在库样品</a-radio-button><a-radio-button :value="true">产品库资源池</a-radio-button></a-radio-group>
        <a-button @click="load">刷新</a-button>
      </section>
      <section class="ledger-panel">
        <table class="data-table">
          <thead><tr><th v-if="can(permissionCode.sampleRecordReassign)"></th><th>样品</th><th>货位</th><th>状态</th><th>标签</th><th>核实</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-if="loading"><td colspan="7">正在加载…</td></tr>
            <tr v-for="row in rows" :key="row.id">
              <td v-if="can(permissionCode.sampleRecordReassign)"><input type="checkbox" :checked="selectedKeys.includes(row.id)" @change="toggle(row.id)" :aria-label="'选择' + row.name" /></td>
              <td><div class="sample-name">{{ row.name }}</div><code>{{ row.productCode || row.code }}</code></td>
              <td>{{ shelves.find(item => item.id === row.shelfId)?.name || '未分配' }}</td>
              <td><a-tag :color="statusColor[row.status]">{{ statusLabel[row.status] || row.status }}</a-tag></td>
              <td><a-tag v-for="tag in row.tags" :key="tag">{{ tag }}</a-tag><span v-if="!row.tags.length">—</span></td>
              <td><a-tag :color="row.verified ? 'green' : 'default'">{{ row.verified ? '已核实' : '未核实' }}</a-tag></td>
              <td class="table-actions">
                <a-button v-if="can(permissionCode.sampleRecordUpdate)" type="link" @click="edit(row)">编辑</a-button>
                <a-button v-if="can(permissionCode.sampleRecordDelete) && !pool" type="link" danger @click="transition(row, 'archive')">归档</a-button>
                <a-button v-if="can(permissionCode.sampleRecordDelete) && pool" type="link" @click="transition(row, 'restart')">重新启用</a-button>
              </td>
            </tr>
            <tr v-if="!loading && !rows.length"><td colspan="7">暂无样品</td></tr>
          </tbody>
        </table>
      </section>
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
