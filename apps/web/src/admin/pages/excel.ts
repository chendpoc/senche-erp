import { defineComponent, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { download, fileBase64, request } from '../../request/admin-api.ts';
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
  receiptUrl: string;
  rows: PreviewRow[];
  hasMore: boolean;
}
const columns = [
  { title: '原始行', dataIndex: 'rowNumber', key: 'rowNumber', width: 100 },
  { title: '状态', key: 'status', width: 120 },
  { title: '错误', key: 'errors' },
  { title: '警告', key: 'warnings' },
];
export default defineComponent({
  components: { PageHeader, DataTable },
  setup() {
    const sampleIds = ref(''),
      busy = ref(false),
      preview = ref<PreviewResult>(),
      commitMode = ref<'atomic' | 'partial'>('atomic');
    const importState = reactive({ fileName: '', contentBase64: '' });
    function ids() {
      return sampleIds.value
        .split(/[，,\n]/)
        .map((id) => id.trim())
        .filter(Boolean);
    }
    async function exportFile(kind: 'ledger' | 'template') {
      busy.value = true;
      try {
        await download(
          'excel/' + kind,
          kind === 'template'
            ? { sampleIds: ids() }
            : { sampleIds: ids().length ? ids() : undefined },
          kind + '.xlsx',
        );
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '导出失败');
      } finally {
        busy.value = false;
      }
    }
    async function selectFile(event: Event) {
      const file = (event.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        importState.fileName = file.name;
        importState.contentBase64 = await fileBase64(file);
        preview.value = await request<PreviewResult>('excel/preview', {
          method: 'POST',
          body: { contentBase64: importState.contentBase64 },
        });
        message.success('预检完成，请核对结果后提交');
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '预检失败');
      }
      (event.target as HTMLInputElement).value = '';
    }
    async function commit() {
      if (!preview.value) return;
      try {
        const result = await request<PreviewResult>('excel/commit', {
          method: 'POST',
          body: { jobId: preview.value.jobId, commitMode: commitMode.value },
        });
        preview.value = { ...preview.value, ...result };
        message.success('导入已提交');
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '提交失败');
      }
    }
    return {
      permissionCode,
      columns,
      sampleIds,
      busy,
      preview,
      commitMode,
      importState,
      can: session.can,
      exportFile,
      selectFile,
      commit,
    };
  },
  template: `
    <div class="page-stack">
      <page-header kicker="PROTECTED WORKBOOK" title="台账导入导出" description="固定字段、签名模板、预检回执和两阶段事务提交。" />
      <div class="two-column">
        <a-card :bordered="false" class="work-card">
          <div class="panel-heading"><span>01</span><div><h3>导出台账与模板</h3><p>样品 ID 可留空导出全部；下载模板时需指定样品。</p></div></div>
          <a-textarea v-model:value="sampleIds" :rows="5" placeholder="可选：样品 ID，多个用逗号或换行分隔" />
          <a-space wrap class="panel-actions">
            <a-button v-if="can(permissionCode.sampleExportXlsx)" type="primary" :loading="busy" @click="exportFile('ledger')">导出台账 XLSX</a-button>
            <a-button v-if="can(permissionCode.sampleImportXlsx)" :disabled="!sampleIds.trim()" @click="exportFile('template')">下载受保护模板</a-button>
          </a-space>
          <p class="field-hint">导出沿用数据权限和盲审边界，原提报人缺证据时不会用现负责人兜底。</p>
        </a-card>
        <a-card :bordered="false" class="work-card">
          <div class="panel-heading"><span>02</span><div><h3>预检并导入</h3><p>只读列篡改、版本冲突和非法引用会在提交前拦截。</p></div></div>
          <input type="file" accept=".xlsx" @change="selectFile" />
          <span v-if="importState.fileName" class="field-hint">{{ importState.fileName }}</span>
          <template v-if="preview">
            <a-descriptions size="small" :column="3" class="preview-summary"><a-descriptions-item label="总行数">{{ preview.total }}</a-descriptions-item><a-descriptions-item label="通过">{{ preview.passed }}</a-descriptions-item><a-descriptions-item label="失败">{{ preview.failed }}</a-descriptions-item></a-descriptions>
            <a :href="preview.receiptUrl" target="_blank" rel="noreferrer">下载预检回执</a>
            <div class="commit-row"><a-radio-group v-model:value="commitMode"><a-radio-button value="atomic">整批提交</a-radio-button><a-radio-button value="partial">跳过错误行</a-radio-button></a-radio-group><a-button type="primary" @click="commit">正式提交</a-button></div>
          </template>
        </a-card>
      </div>
      <data-table v-if="preview" title="预检结果" :columns="columns" :rows="preview.rows" row-key="rowNumber">
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'status'"><a-tag :color="record.errors.length ? 'red' : 'green'">{{ record.status }}</a-tag></template>
          <template v-else-if="column.key === 'errors'">{{ record.errors.join(' / ') || '—' }}</template>
          <template v-else-if="column.key === 'warnings'">{{ record.warnings.join(' / ') || '—' }}</template>
        </template>
      </data-table>
    </div>`,
});
