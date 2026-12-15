import { defineComponent, onMounted, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { download, fileBase64, request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import PageHeader from '../components/page-header.ts';
import { useTemplates, workflowExcel } from '../components/excel-templates.ts';
import SampleTemplateSource from '../components/sample-template-source.ts';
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
  components: { PageHeader, DataTable, SampleTemplateSource },
  setup() {
    const templates = useTemplates();
    const history = ref<object[]>([]);
    const historyColumns = [
      { title: '时间', key: 'time', width: 200 },
      { title: '操作人', dataIndex: 'actor' },
      { title: '操作', key: 'action' },
      { title: '行数', dataIndex: 'total' },
      { title: '失败', dataIndex: 'failed' },
      { title: '作业 ID / 模板', key: 'job' },
    ];
    async function loadHistory() {
      try {
        history.value = await request<object[]>('excel/history');
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '历史记录读取失败');
      }
    }
    onMounted(loadHistory);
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
        if (kind === 'template' && templates.chosen.value) {
          const result = await workflowExcel<{ fileName: string; url: string }>('exportTemplate', {
            templateId: templates.templateId.value,
            nodeKey: templates.nodeKey.value,
            sampleIds: templates.chosen.value.mode === 'batch_create' ? [] : ids(),
          });
          const link = document.createElement('a');
          link.href = result.url;
          link.download = result.fileName;
          link.click();
          void loadHistory();
          return;
        }
        await download(
          'excel/' + kind,
          kind === 'template'
            ? { sampleIds: ids() }
            : { sampleIds: ids().length ? ids() : undefined },
          kind + '.xlsx',
        );
        if (kind === 'ledger') void loadHistory();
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
        importState.contentBase64 = await fileBase64(file);
        preview.value = templates.templateId.value
          ? await workflowExcel<PreviewResult>('previewImport', {
              templateId: templates.templateId.value,
              contentBase64: importState.contentBase64,
            })
          : await request<PreviewResult>('excel/preview', {
              method: 'POST',
              body: { contentBase64: importState.contentBase64 },
            });
        message.success('预检完成，请核对结果后提交');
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
        const result = templates.templateId.value
          ? await workflowExcel<PreviewResult>('commitImport', {
              jobId: preview.value.jobId,
              commitMode: commitMode.value,
            })
          : await request<PreviewResult>('excel/commit', {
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
    async function receipt(jobId: string) {
      busy.value = true;
      try {
        const result = await workflowExcel<PreviewResult>('getJob', { jobId });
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
    function resetPreview() {
      templates.resetTemplate();
      preview.value = undefined;
      importState.fileName = '';
      importState.contentBase64 = '';
    }
    return {
      ...templates,
      receipt,
      resetPreview,
      history,
      historyColumns,
      loadHistory,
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
      <a-alert v-if="shared" type="info" message="共享网关支持基础台账。流程工作簿的配置与办理需要直连 PostgreSQL。" />
      <a-space v-else wrap>
        <span>工作簿</span><a-select v-model:value="templateId" style="width:300px" :options="templateOptions" :disabled="busy||saving" @change="resetPreview"/>
        <a-select v-if="chosen && nodeOptions.length>1" style="width:240px" v-model:value="nodeKey" :options="nodeOptions" allow-clear placeholder="按当前流程节点导出"/>
        <a-button v-if="manage && chosen" @click="edit" :disabled="busy">配置模板</a-button>
      </a-space>
      <sample-template-source v-if="manage && !shared" />
      <a-drawer v-if="editing" open width="780" title="配置受保护模板" @close="editing=undefined">
        <template #extra><a-space><a-button @click="configure(true)" :loading="saving">{{editing.enabled?'停用':'启用'}}</a-button><a-button type="primary" :loading="saving" @click="configure(false)">保存新版本</a-button></a-space></template>
        <a-form layout="vertical">
          <a-form-item label="名称"><a-input v-model:value="editing.name"/></a-form-item>
          <a-form-item label="流程版本 ID"><a-input v-model:value="editing.workflow_version_id"/></a-form-item>
          <a-form-item label="目标节点标识"><a-input v-model:value="editing.target_node_key"/></a-form-item>
          <p>主键、表头和公式受保护。导出时按节点与角色进一步限制可填列。</p>
          <a-space v-for="c in editing.columns_json" :key="c.column_key" style="display:flex;margin-bottom:8px">
            <span>{{c.col_index}}</span><a-input v-model:value="c.header_label" placeholder="列名"/>
            <a-input v-model:value="c.field_key" :disabled="c.is_key_column" placeholder="字段标识"/>
            <a-checkbox v-model:checked="c.is_editable" :disabled="c.is_key_column">可填写</a-checkbox>
          </a-space>
        </a-form>
      </a-drawer>
      <div class="two-column">
        <a-card :bordered="false" class="work-card">
          <div class="panel-heading"><span>01</span><div><h3>导出台账与模板</h3><p>台账留空导出全部。建档模板无需样品 ID，BOM 工作簿仅支持单个样品。</p></div></div>
          <a-textarea v-model:value="sampleIds" :rows="5" placeholder="可选：样品 ID，多个用逗号或换行分隔" />
          <a-space wrap class="panel-actions">
            <a-button v-if="can(permissionCode.sampleExportXlsx)" type="primary" :loading="busy" @click="exportFile('ledger')">导出台账 XLSX</a-button>
            <a-button v-if="chosen?can([permissionCode.excelTemplateDownload,permissionCode.sampleExportXlsx]):can(permissionCode.sampleImportXlsx)" :disabled="busy || chosen?.enabled===false || (!sampleIds.trim() && chosen?.mode!=='batch_create')" @click="exportFile('template')">下载受保护模板</a-button>
          </a-space>
          <p class="field-hint">导出沿用数据权限和盲审边界，原提报人缺证据时不会用现负责人兜底。</p>
        </a-card>
        <a-card :bordered="false" class="work-card">
          <div class="panel-heading"><span>02</span><div><h3>预检并导入</h3><p>只读列篡改、版本冲突和非法引用会在提交前拦截。</p></div></div>
          <div v-if="chosen?.mode==='batch_create' && can(permissionCode.sampleImportXlsx) && fileFields.length">
            <p>新样品附件 · 上传后将标识填入模板对应列，24 小时内提交。</p>
            <a-select v-model:value="attachmentField" :options="fileFields" style="width:240px" placeholder="选择附件字段" @change="attachmentId=''"/>
            <input type="file" :disabled="!attachmentField || saving" @change="uploadAttachment"/>
            <a-typography-paragraph v-if="attachmentId" copyable>{{attachmentId}}</a-typography-paragraph>
            <a-divider/>
          </div>
          <input v-if="can(permissionCode.sampleImportXlsx)" :disabled="busy||chosen?.enabled===false" type="file" accept=".xlsx" @change="selectFile" />
          <span v-else>当前账号没有导入权限</span>
          <span v-if="importState.fileName" class="field-hint">{{ importState.fileName }}</span>
          <template v-if="preview">
            <a-descriptions size="small" :column="3" class="preview-summary"><a-descriptions-item label="总行数">{{ preview.total }}</a-descriptions-item><a-descriptions-item label="通过">{{ preview.passed }}</a-descriptions-item><a-descriptions-item label="失败">{{ preview.failed }}</a-descriptions-item></a-descriptions>
            <a :href="preview.receiptUrl" download="预检回执.xlsx" rel="noreferrer">下载预检回执</a>
            <p v-if="preview.status==='committed'">实际提交 {{preview.committed}} 行，失败 {{preview.failed}} 行</p>
            <div v-else class="commit-row"><a-radio-group v-model:value="commitMode"><a-radio-button value="atomic">整批提交</a-radio-button><a-radio-button value="partial">跳过错误行</a-radio-button></a-radio-group><a-button type="primary" :loading="busy" :disabled="!preview.passed || (commitMode==='atomic' && preview.failed>0)" @click="commit">正式提交</a-button></div>
          </template>
        </a-card>
      </div>
      <data-table v-if="preview" :title="preview.hasMore ? '预检结果（前 50 行，完整结果见回执）' : '预检结果'" :columns="columns" :rows="preview.rows" row-key="rowNumber">
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'status'"><a-tag :color="record.errors.length ? 'red' : 'green'">{{ record.status }}</a-tag></template>
          <template v-else-if="column.key === 'diffs'">
            <div v-for="diff in record.field_diffs" :key="diff.field ?? diff.field_key">{{diff.field ?? diff.field_key}} · {{diff.before ?? diff.old_value ?? '空'}} → {{diff.after ?? diff.new_value ?? '空'}}</div>
          </template>
          <template v-else-if="column.key === 'errors'">{{ record.errors.join(' / ') || '—' }}</template>
          <template v-else-if="column.key === 'warnings'">{{ record.warnings.join(' / ') || '—' }}</template>
        </template>
      </data-table>
      <data-table title="我的导入导出记录" description="最近 100 次操作" :rows="history" :columns="historyColumns" :pagination="{pageSize:10}">
        <template #actions><a-button @click="loadHistory">刷新</a-button></template>
        <template #bodyCell="{column,record}">
          <template v-if="column.key==='action'">{{({'excel.exportTemplate':'下载流程模板','excel.ledger':'导出台账','excel.previewImport':'导入预检','excel.commitImport':'确认导入'})[record.action]}}</template>
          <template v-else-if="column.key==='job'">
            <a-button type="link" v-if="record.template_id && record.template_id!=='buyer_basics_v1' && !shared && can(permissionCode.sampleImportXlsx)" @click="receipt(record.object_id)">下载回执 · {{record.object_id}}</a-button>
            <span v-else>{{record.object_id || '—'}}</span>
          </template>
          <template v-else-if="column.key==='time'">{{new Date(record.created_at).toLocaleString()}}</template>
        </template>
      </data-table>
    </div>`,
});
