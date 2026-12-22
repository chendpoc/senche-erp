import { dossier, type List } from '../dossier.ts';
import { computed, defineComponent, onMounted, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { fileBase64, request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import PageHeader from '../components/page-header.ts';
import DataTable from '../components/data-table.ts';

interface PreviewRow {
  rowNumber: number;
  status: string;
  errors: string[];
  warnings: string[];
  field_diffs: unknown[];
}
interface PreviewResult {
  jobId: string;
  status: string;
  total: number;
  passed: number;
  failed: number;
  committed?: number;
  receiptUrl: string;
  rows: PreviewRow[];
  hasMore: boolean;
}
const columns = [
  { title: '原始行', dataIndex: 'rowNumber', key: 'rowNumber', width: 100 },
  { title: '状态', key: 'status', width: 120 },
  { title: '字段变更', key: 'diffs' },
  { title: '错误', key: 'errors' },
  { title: '警告', key: 'warnings' },
];
export default defineComponent({
  components: { PageHeader, DataTable },
  setup() {
    const canImport = computed(() => session.can(permissionCode.sampleImportXlsx));
    const canExport = computed(() => session.can(permissionCode.sampleExportXlsx));
    const history = ref<object[]>([]);
    const historyColumns = [
      { title: '时间', key: 'time', width: 200 },
      { title: '操作人', dataIndex: 'actor' },
      { title: '操作', key: 'action' },
      { title: '行数', dataIndex: 'total' },
      { title: '失败', dataIndex: 'failed' },
      { title: '回执', key: 'job' },
    ];
    async function loadHistory() {
      try {
        history.value = await request<object[]>('excel/history');
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '历史记录读取失败');
      }
    }
    onMounted(loadHistory);
    const sampleIds = ref<string[]>([]),
      busy = ref(false),
      preview = ref<PreviewResult>(),
      commitMode = ref<'atomic' | 'partial'>('atomic');
    const importState = reactive({ fileName: '' });
    const options = ref<{ label: string; value: string }[]>([]);
    let searchId = 0;
    async function search(q: string) {
      const id = ++searchId;
      options.value = [];
      try {
        const { rows } = await dossier<List>('_', 'list', { q: q.trim() });
        if (id === searchId)
          options.value = rows.map((r) => ({ value: r.id, label: r.name + ' · ' + r.code }));
      } catch {
        if (id === searchId) message.error('样品查询失败，请重试');
      }
    }
    async function exportFile(kind: 'ledger' | 'template') {
      busy.value = true;
      try {
        const result = await request<{ url: string; fileName: string }>('excel/export', {
          method: 'POST',
          body: { kind, sampleIds: sampleIds.value.length ? sampleIds.value : undefined },
        });
        const link = document.createElement('a');
        link.href = result.url;
        link.download = result.fileName;
        link.click();
        void loadHistory();
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '导出失败');
      } finally {
        busy.value = false;
      }
    }
    async function selectFile(event: Event) {
      const file = (event.target as HTMLInputElement).files?.[0];
      if (!file || busy.value) return;
      busy.value = true;
      preview.value = undefined;
      try {
        importState.fileName = file.name;
        const contentBase64 = await fileBase64(file);
        preview.value = await request<PreviewResult>('excel/preview', {
          method: 'POST',
          body: { contentBase64 },
        });
        message.success(preview.value.status === 'committed' ? '此文件已导入' : '预检完成');
        void loadHistory();
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '预检失败');
      }
      busy.value = false;
      (event.target as HTMLInputElement).value = '';
    }
    async function commit() {
      if (!preview.value || busy.value || preview.value.status === 'committed') return;
      busy.value = true;
      try {
        const result = await request<PreviewResult>('excel/commit', {
          method: 'POST',
          body: { jobId: preview.value.jobId, commitMode: commitMode.value },
        });
        preview.value = { ...preview.value, ...result };
        if (result.failed) message.warning('部分行未导入，请核对失败数量');
        else message.success('导入完成');
        void loadHistory();
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '提交失败');
      } finally {
        busy.value = false;
      }
    }
    async function receipt(jobId: string, templateId: string) {
      busy.value = true;
      try {
        const result = await request<PreviewResult>('excel/workflow', {
          method: 'POST',
          body: { action: 'excel.getJob', input: { jobId, templateId } },
        });
        const link = document.createElement('a');
        link.href = result.receiptUrl;
        link.download = '回执.xlsx';
        link.click();
      } catch (error) {
        message.error(error instanceof Error ? error.message : '回执下载失败');
      } finally {
        busy.value = false;
      }
    }
    return {
      canImport,
      canExport,
      history,
      historyColumns,
      loadHistory,
      receipt,
      sampleIds,
      options,
      search,
      busy,
      preview,
      commitMode,
      importState,
      exportFile,
      selectFile,
      commit,
      columns,
    };
  },
  template: `
    <div class="page-stack">
      <page-header title="Excel 台账" />
      <a-tabs>
        <a-tab-pane key="transfer" tab="导入导出">
      <div class="excel-transfer-grid">
        <a-card v-if="canImport || canExport" :bordered="false" class="work-card">
          <h3>下载工作簿</h3>
          <a-form layout="vertical"><a-form-item label="样品">
            <a-select show-search mode="multiple" v-model:value="sampleIds" :options="options" :filter-option="false" allow-clear placeholder="搜索样品名或编码" @focus="search('')" @search="search"/>
          </a-form-item></a-form>
          <a-space wrap class="panel-actions">
            <a-button v-if="canExport" type="primary" :loading="busy" @click="exportFile('ledger')">导出台账 XLSX</a-button>
            <a-button v-if="canImport" :disabled="busy || !sampleIds.length" @click="exportFile('template')">下载模板</a-button>
          </a-space>

        </a-card>
        <a-card v-if="canImport" :bordered="false" class="work-card">
          <h3>上传并导入</h3>
          <a-button :disabled="busy" @click="$refs.importFile.click()" :loading="busy">选择 Excel 文件</a-button><input ref="importFile" hidden type="file" accept=".xlsx" @change="selectFile" />
          <span v-if="importState.fileName" class="field-hint">{{ importState.fileName }}</span>
          <template v-if="preview">
            <a-descriptions size="small" :column="3" class="preview-summary"><a-descriptions-item label="总行数">{{ preview.total }}</a-descriptions-item><a-descriptions-item label="通过">{{ preview.passed }}</a-descriptions-item><a-descriptions-item label="失败">{{ preview.failed }}</a-descriptions-item></a-descriptions>
            <a :href="preview.receiptUrl" download="预检回执.xlsx" rel="noreferrer">下载预检回执</a>
            <p v-if="preview.status==='committed'">实际提交 {{preview.committed}} 行，失败 {{preview.failed}} 行</p>
            <div v-else class="commit-row"><a-radio-group v-model:value="commitMode"><a-radio-button value="atomic">整批提交</a-radio-button><a-radio-button value="partial">跳过错误行</a-radio-button></a-radio-group><a-button type="primary" :loading="busy" :disabled="!preview.passed || (commitMode==='atomic' && preview.failed>0)" @click="commit">确认导入</a-button></div>
          </template>
        </a-card>
      </div>
      <data-table v-if="preview" :title="preview.hasMore ? '预检结果（前 50 行，完整结果见回执）' : '预检结果'" :columns="columns" :rows="preview.rows" row-key="rowNumber">
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'status'"><a-tag :color="record.errors.length ? 'red' : 'green'">{{record.errors.length ? '需修正' : preview.status === 'committed' ? '已导入' : '已通过'}}</a-tag></template>
          <template v-else-if="column.key === 'diffs'">
            <div v-for="diff in record.field_diffs" :key="diff.field ?? diff.field_key">{{diff.field ?? diff.field_key}} · {{diff.before ?? diff.old_value ?? '空'}} → {{diff.after ?? diff.new_value ?? '空'}}</div>
          </template>
          <template v-else-if="column.key === 'errors'">{{ record.errors.includes('READONLY_COLUMN_TAMPERED') ? '请恢复只读列的原值' : record.errors.join(' / ') || '—' }}</template>
          <template v-else-if="column.key === 'warnings'">{{ record.warnings.join(' / ') || '—' }}</template>
        </template>
      </data-table>
          </a-tab-pane>
        <a-tab-pane key="history" tab="操作记录">
          <data-table :rows="history" :columns="historyColumns" :pagination="{pageSize:10}">
            <template #actions><a-button @click="loadHistory">刷新</a-button></template>
            <template #bodyCell="{column,record}">
              <template v-if="column.key==='action'">{{({'excel.exportTemplate':'下载模板','excel.ledger':'导出台账','excel.preview':'导入预检','excel.commit':'确认导入','excel.previewImport':'导入预检','excel.commitImport':'确认导入','excel.books.preview':'导入预检','excel.books.commit':'确认导入'})[record.action] || record.action}}</template>
              <template v-else-if="column.key==='job'">
                <a-button type="link" v-if="record.hasReceipt && canImport" @click="receipt(record.object_id,record.template_id)">下载回执</a-button>
                <span v-else>—</span>
              </template>
              <template v-else-if="column.key==='time'">{{new Date(record.created_at).toLocaleString()}}</template>
            </template>
          </data-table>
        </a-tab-pane>
      </a-tabs>
    </div>`,
});
