import { defineComponent, onMounted, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import { download, request } from '../../request/admin-api.ts';
import type { Page } from '../model.ts';

interface AuditRow {
  id: string;
  actorId?: string;
  actorName?: string;
  action: string;
  objectId?: string;
  detail: Record<string, unknown>;
  createdAt: string;
}
export default defineComponent({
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
    return { rows, loading, hasMore, page, filters, load, exportRows };
  },
  template: `
    <div class="page-stack">
      <section class="page-heading"><div><span class="section-kicker">AUDIT TRAIL</span><h2>操作日志</h2><p>谁在何时修改了哪条记录、哪些字段，均可筛选与导出。</p></div><a-button @click="exportRows">导出日志</a-button></section>
      <section class="filter-bar audit-filters">
        <a-input v-model:value="filters.actorId" placeholder="操作人 ID" />
        <a-input v-model:value="filters.action" placeholder="动作，如 samples.update" />
        <a-input v-model:value="filters.objectId" placeholder="对象 ID" />
        <a-input v-model:value="filters.from" type="datetime-local" aria-label="开始时间" />
        <a-input v-model:value="filters.to" type="datetime-local" aria-label="结束时间" />
        <a-button type="primary" @click="page = 1; load()">查询</a-button>
      </section>
      <section class="ledger-panel">
        <table class="data-table">
          <thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>变更详情</th></tr></thead>
          <tbody>
            <tr v-if="loading"><td colspan="5">正在加载…</td></tr>
            <tr v-for="row in rows" :key="row.id">
              <td>{{ row.createdAt }}</td><td>{{ row.actorName || row.actorId || '系统' }}</td>
              <td>{{ row.action }}</td><td>{{ row.objectId }}</td>
              <td><code class="audit-detail">{{ JSON.stringify(row.detail) }}</code></td>
            </tr>
            <tr v-if="!loading && !rows.length"><td colspan="5">暂无日志</td></tr>
          </tbody>
        </table>
        <div class="pagination-row"><a-button :disabled="page === 1" @click="page--; load()">上一页</a-button><span>第 {{ page }} 页</span><a-button :disabled="!hasMore" @click="page++; load()">下一页</a-button></div>
      </section>
    </div>`,
});
