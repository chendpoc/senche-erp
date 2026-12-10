import { defineComponent, onMounted, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import { download, request } from '../../request/admin-api.ts';
import type { Page } from '../model.ts';
import PageHeader from '../components/page-header.ts';
import DataTable from '../components/data-table.ts';

interface AuditRow {
  id: string;
  actorId?: string;
  actorName?: string;
  action: string;
  objectId?: string;
  detail: Record<string, unknown>;
  createdAt: string;
}
const columns = [
  { title: '时间', dataIndex: 'createdAt', key: 'createdAt', width: 190 },
  { title: '操作人', key: 'actor', width: 160 },
  { title: '动作', dataIndex: 'action', key: 'action', width: 190 },
  { title: '对象', dataIndex: 'objectId', key: 'objectId', width: 220 },
  { title: '变更详情', key: 'detail' },
];
export default defineComponent({
  components: { PageHeader, DataTable },
  setup() {
    const rows = ref<AuditRow[]>([]),
      loading = ref(false),
      hasMore = ref(false),
      page = ref(1);
    const filters = reactive({ actorId: '', action: '', objectId: '', from: '', to: '' });
    function params() {
      return {
        ...filters,
        from: filters.from ? new Date(filters.from).toISOString() : undefined,
        to: filters.to ? new Date(filters.to).toISOString() : undefined,
      };
    }
    async function load() {
      loading.value = true;
      try {
        const data = await request<Page<AuditRow>>('audit', {
          params: { ...params(), page: page.value, pageSize: 50 },
        });
        rows.value = data.rows;
        hasMore.value = Boolean(data.hasMore);
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '日志加载失败');
      } finally {
        loading.value = false;
      }
    }
    async function exportRows() {
      try {
        await download('audit/export', { ...params(), limit: 5000 }, '审计日志.xlsx');
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '导出失败');
      }
    }
    onMounted(load);
    return { columns, rows, loading, hasMore, page, filters, load, exportRows };
  },
  template: `
    <div class="page-stack">
      <page-header kicker="AUDIT TRAIL" title="操作日志" description="谁在何时修改了哪条记录、哪些字段，均可筛选与导出。">
        <a-button @click="exportRows">导出日志</a-button>
      </page-header>
      <a-card :bordered="false" class="filter-card">
        <a-form layout="inline" class="audit-filters">
          <a-form-item label="操作人"><a-input v-model:value="filters.actorId" placeholder="操作人 ID" /></a-form-item>
          <a-form-item label="动作"><a-input v-model:value="filters.action" placeholder="如 samples.update" /></a-form-item>
          <a-form-item label="对象"><a-input v-model:value="filters.objectId" placeholder="对象 ID" /></a-form-item>
          <a-form-item label="开始时间"><a-input v-model:value="filters.from" type="datetime-local" aria-label="开始时间" /></a-form-item>
          <a-form-item label="结束时间"><a-input v-model:value="filters.to" type="datetime-local" aria-label="结束时间" /></a-form-item>
          <a-form-item><a-button type="primary" @click="page = 1; load()">查询</a-button></a-form-item>
        </a-form>
      </a-card>
      <data-table title="审计记录" :columns="columns" :rows="rows" :loading="loading">
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'actor'">{{ record.actorName || record.actorId || '系统' }}</template>
          <template v-else-if="column.key === 'detail'"><code class="audit-detail">{{ JSON.stringify(record.detail) }}</code></template>
        </template>
        <template #footer>
          <div class="pagination-row"><a-button :disabled="page === 1" @click="page--; load()">上一页</a-button><span>第 {{ page }} 页</span><a-button :disabled="!hasMore" @click="page++; load()">下一页</a-button></div>
        </template>
      </data-table>
    </div>`,
});
