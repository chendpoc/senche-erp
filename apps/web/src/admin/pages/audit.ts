import { defineComponent, onMounted, reactive, ref } from 'vue';
import { permissionCode } from '@senche/constants';
import { formatSampleTime } from '../sample-format.ts';
import { session } from '../session.ts';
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
  { title: '操作', key: 'detail', fixed: 'right' as const, width: 110 },
];
export default defineComponent({
  components: { PageHeader, DataTable },
  setup() {
    const rows = ref<AuditRow[]>([]),
      loading = ref(false),
      hasMore = ref(false),
      page = ref(1);
    const detail = ref<AuditRow>();
    const modules = Object.entries({
      samples: '样品',
      inbound: '收样与入库',
      master: '主数据',
      member: '成员邀请',
      auth: '认证',
      rbac: '权限',
      excel: 'Excel',
      workflow: '流程',
      uploads: '附件',
    }).map(([value, label]) => ({ value, label }));
    const defaults = {
      module: '',
      actorId: '',
      action: '',
      objectId: '',
      from: '',
      to: '',
    };
    const filters = reactive({ ...defaults });
    function params() {
      return {
        ...filters,
        from: filters.from ? new Date(filters.from).toISOString() : undefined,
        to: filters.to ? new Date(filters.to).toISOString() : undefined,
      };
    }
    const error = ref('');
    let revision = 0;
    let lastFilters = '';
    async function load(target = 1) {
      const current = ++revision;
      const query = params();
      const key = JSON.stringify(query);
      page.value = key === lastFilters ? target : 1;
      lastFilters = key;
      loading.value = true;
      error.value = '';
      rows.value = [];
      hasMore.value = false;
      detail.value = undefined;
      try {
        const data = await request<Page<AuditRow>>('audit', {
          params: { ...query, page: page.value, pageSize: 50 },
        });
        if (current !== revision) return;
        rows.value = data.rows;
        hasMore.value = Boolean(data.hasMore);
      } catch (cause) {
        if (current !== revision) return;
        error.value = cause instanceof Error && cause.message ? cause.message : '日志加载失败';
      } finally {
        if (current === revision) loading.value = false;
      }
    }
    function reset() {
      Object.assign(filters, defaults);
      return load();
    }
    async function exportRows() {
      try {
        await download('audit/export', { ...params(), limit: 5000 }, '审计日志.xlsx');
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '导出失败');
      }
    }
    onMounted(load);
    return {
      detail,
      modules,
      canExport: session.can(permissionCode.auditLogExport),
      columns,
      rows,
      loading,
      hasMore,
      page,
      filters,
      load,
      exportRows,
      reset,
      error,
      formatSampleTime,
    };
  },
  template: `
    <div class="page-stack">
      <page-header kicker="AUDIT TRAIL" title="操作审计日志">
        <a-button @click="load(page)">刷新</a-button><a-button v-if="canExport" @click="exportRows">导出日志</a-button>
      </page-header>
      <a-card :bordered="false" class="filter-card">
        <a-form layout="inline" class="audit-filters" @submit.prevent="load()">
          <a-form-item label="模块"><a-select v-model:value="filters.module" :options="modules" allow-clear placeholder="全部模块" /></a-form-item>
          <a-form-item label="操作人"><a-input v-model:value="filters.actorId" placeholder="操作人 ID" /></a-form-item>
          <a-form-item label="动作"><a-input v-model:value="filters.action" placeholder="如 samples.update" /></a-form-item>
          <a-form-item label="对象"><a-input v-model:value="filters.objectId" placeholder="对象 ID" /></a-form-item>
          <a-form-item label="开始时间"><a-input v-model:value="filters.from" type="datetime-local" aria-label="开始时间" /></a-form-item>
          <a-form-item label="结束时间"><a-input v-model:value="filters.to" type="datetime-local" aria-label="结束时间" /></a-form-item>
          <a-form-item class="filter-actions"><a-space><a-button type="primary" html-type="submit">查询</a-button><a-button html-type="button" @click="reset">清除筛选</a-button></a-space></a-form-item>
        </a-form>
      </a-card>
      <a-alert v-if="error" type="error" show-icon :message="error">
        <template #action><a-button size="small" @click="load(page)">重试</a-button></template>
      </a-alert>
      <data-table v-else :scroll="{x: 890}" title="审计记录" :columns="columns" :rows="rows" :loading="loading">
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'createdAt'">{{ formatSampleTime(record.createdAt) }}</template>
          <template v-else-if="column.key === 'actor'">{{ record.actorName || record.actorId || '—' }}</template>
          <template v-else-if="column.key === 'detail'"><a-button type="link" @click="detail=record">查看详情</a-button></template>
        </template>
        <template #footer>
          <div class="pagination-row"><a-button :disabled="loading || page === 1" @click="load(page - 1)">上一页</a-button><span>第 {{ page }} 页</span><a-button :disabled="loading || !hasMore" @click="load(page + 1)">下一页</a-button></div>
        </template>
      </data-table>
      <a-drawer :open="!!detail" title="操作详情" :width="520" @close="detail=undefined">
        <template v-if="detail">
          <a-descriptions bordered :column="1" size="small">
            <a-descriptions-item label="操作时间">{{ formatSampleTime(detail.createdAt) }}</a-descriptions-item>
            <a-descriptions-item label="操作人">{{ detail.actorName || detail.actorId || '—' }}</a-descriptions-item>
            <a-descriptions-item label="动作">{{ detail.action }}</a-descriptions-item>
            <a-descriptions-item label="业务对象">{{ detail.objectId || '—' }}</a-descriptions-item>
          </a-descriptions>
          <a-divider>变更记录</a-divider>
          <a-empty v-if="!Object.keys(detail.detail).length" description="暂无可见变更明细"/>
          <div v-for="(value,key) in detail.detail" :key="key">
            <strong>{{ key==='before' ? '变更前' : key==='after' ? '变更后' : key }}</strong>
            <pre style="white-space:pre-wrap;overflow-wrap:anywhere">{{ typeof value==='object' ? JSON.stringify(value,null,2) : value }}</pre>
          </div>
        </template>
      </a-drawer>
    </div>`,
});
