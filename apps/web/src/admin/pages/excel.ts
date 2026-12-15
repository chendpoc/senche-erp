import { watch, defineComponent, onMounted, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { fileBase64, request } from '../../request/admin-api.ts';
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
    const importState = reactive({ fileName: '' });
    function ids() {
      return sampleIds.value
        .split(/[，,\n]/)
        .map((id) => id.trim())
        .filter(Boolean);
    }
    async function exportFile(kind: 'ledger' | 'template') {
      busy.value = true;
      try {
        type Download = { url: string; fileName: string };
        const result =
          kind === 'template' && templates.chosen.value
            ? await workflowExcel<Download>('exportTemplate', {
                templateId: templates.templateId.value,
                nodeKey: templates.nodeKey.value,
                sampleIds: templates.chosen.value.mode === 'batch_create' ? [] : ids(),
              })
            : await request<Download>('excel/export', {
                method: 'POST',
                body: { kind, sampleIds: ids().length ? ids() : undefined },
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
        preview.value = templates.templateId.value
          ? await workflowExcel<PreviewResult>('previewImport', {
              templateId: templates.templateId.value,
              contentBase64,
            })
          : await request<PreviewResult>('excel/preview', {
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
    async function receipt(jobId: string, templateId: string) {
      busy.value = true;
      try {
        const result = await workflowExcel<PreviewResult>('getJob', { jobId, templateId });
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
    }
    watch(() => templates.chosen.value?.version, resetPreview);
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
      <page-header title="Excel 管理" />
      <a-space wrap>
        <span>工作簿</span><a-select v-model:value="templateId" style="width:300px" :options="templateOptions" :disabled="busy||saving" @change="resetPreview"/>
        <a-select v-if="chosen && nodeOptions.length>1" style="width:240px" v-model:value="nodeKey" :options="nodeOptions" allow-clear placeholder="按当前流程节点导出"/>
        <span v-if="chosen">{{chosen.workflow_name}}</span><a-tag v-if="chosen">{{chosen.enabled?'启用':'停用'}}</a-tag>
        <a-button v-if="manage && chosen" @click="edit" :disabled="busy">管理模板</a-button>
      </a-space>
      <sample-template-source v-if="manage && !shared" />
      <a-drawer v-if="editing" open width="780" title="管理模板" @close="editing=undefined">
        <template #extra><a-space><a-button @click="configure(true)" :loading="saving">{{editing.enabled?'停用':'启用'}}</a-button><a-button type="primary" :loading="saving" @click="configure(false)">保存新版本</a-button></a-space></template>
        <a-form layout="vertical">
          <a-form-item label="名称"><a-input v-model:value="editing.name"/></a-form-item>
          <a-form-item label="流程版本 ID"><a-input v-model:value="editing.workflow_version_id"/></a-form-item>
          <a-form-item label="目标节点标识"><a-input v-model:value="editing.target_node_key"/></a-form-item>
          <a-form-item :label="editing.uploaded?'更新模板':'上传模板'"><input type="file" accept=".xlsx" :disabled="saving" @change="selectSource"/><div>{{editing.layout_type==='list_table'?'使用当前模板更新表头和列宽':'使用当前模板更新列宽'}}</div></a-form-item>
          <template v-if="editing.layout_type==='list_table'">
          <a-space v-for="c in editing.columns_json" :key="c.column_key" style="display:flex;margin-bottom:8px">
            <span>{{c.col_index}}</span><a-input v-model:value="c.header_label" placeholder="列名"/>
            <a-input v-model:value="c.field_key" :disabled="c.is_key_column" placeholder="字段标识"/>
            <a-checkbox v-model:checked="c.is_editable" :disabled="c.is_key_column">可填写</a-checkbox>
          </a-space>
          </template>
        </a-form>
      </a-drawer>
      <div class="two-column">
        <a-card :bordered="false" class="work-card">
          <div class="panel-heading"><span>01</span><div><h3>导出台账与模板</h3></div></div>
          <a-textarea v-model:value="sampleIds" :rows="5" :placeholder="chosen?.layout_type==='structured_form'?'填写一个样品 ID':'样品 ID，多个用逗号或换行分隔，导出台账可留空'" />
          <a-space wrap class="panel-actions">
            <a-button v-if="can(permissionCode.sampleExportXlsx)" type="primary" :loading="busy" @click="exportFile('ledger')">导出台账 XLSX</a-button>
            <a-button v-if="chosen?can([permissionCode.excelTemplateDownload,permissionCode.sampleExportXlsx]):can(permissionCode.sampleImportXlsx)" :disabled="busy || chosen?.enabled===false || (!sampleIds.trim() && chosen?.mode!=='batch_create')" @click="exportFile('template')">下载模板</a-button>
          </a-space>

        </a-card>
        <a-card :bordered="false" class="work-card">
          <div class="panel-heading"><span>02</span><div><h3>预检并导入</h3></div></div>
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
            <div v-else class="commit-row"><a-radio-group v-model:value="commitMode"><a-radio-button value="atomic">整批提交</a-radio-button><a-radio-button value="partial">跳过错误行</a-radio-button></a-radio-group><a-button type="primary" :loading="busy" :disabled="!preview.passed || (commitMode==='atomic' && preview.failed>0)" @click="commit">确认导入</a-button></div>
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
      <data-table title="我的导入导出记录" :rows="history" :columns="historyColumns" :pagination="{pageSize:10}">
        <template #actions><a-button @click="loadHistory">刷新</a-button></template>
        <template #bodyCell="{column,record}">
          <template v-if="column.key==='action'">{{({'excel.exportTemplate':'下载模板','excel.ledger':'导出台账','excel.preview':'导入预检','excel.commit':'确认导入','excel.previewImport':'导入预检','excel.commitImport':'确认导入'})[record.action]}}</template>
          <template v-else-if="column.key==='job'">
            <a-button type="link" v-if="record.hasReceipt && can(permissionCode.sampleImportXlsx)" @click="receipt(record.object_id,record.template_id)">下载回执 · {{record.object_id}}</a-button>
            <span v-else>{{record.object_id || '—'}}</span>
          </template>
          <template v-else-if="column.key==='time'">{{new Date(record.created_at).toLocaleString()}}</template>
        </template>
      </data-table>
    </div>`,
});
