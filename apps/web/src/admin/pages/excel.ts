import { computed, watch, defineComponent, onMounted, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { fileBase64, request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import PageHeader from '../components/page-header.ts';
import {
  useTemplates,
  workflowExcel,
  type WorkbookTemplate,
} from '../components/excel-templates.ts';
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
interface SheetPreview {
  layout: 'list_table' | 'structured_form';
  sheet: string;
  columns: { label: string; editable: boolean }[];
  rows: string[][];
  inputs: boolean[][];
  merges: string[];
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
    const canImport = computed(() => session.can(permissionCode.sampleImportXlsx));
    const canExport = computed(() => session.can(permissionCode.sampleExportXlsx));
    const canDownload = computed(() =>
      templates.chosen.value
        ? session.can([permissionCode.excelTemplateDownload, permissionCode.sampleExportXlsx])
        : canImport.value,
    );
    const sourceOpen = ref(false),
      keyword = ref(''),
      detailOpen = ref(false),
      detailTab = ref('details'),
      sheetPreview = ref<SheetPreview>(),
      sheetLoading = ref(false);
    async function loadSheet() {
      if (!templates.templateId.value) return;
      sheetLoading.value = true;
      sheetPreview.value = undefined;
      try {
        sheetPreview.value = await workflowExcel<SheetPreview>('templatePreview', {
          templateId: templates.templateId.value,
        });
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '表格预览加载失败');
      } finally {
        sheetLoading.value = false;
      }
    }
    watch(detailTab, (tab) => {
      if (tab === 'sheet') void loadSheet();
    });
    const sheetGrid = computed(() => {
      const sheet = sheetPreview.value;
      if (!sheet || sheet.layout !== 'structured_form' || !sheet.rows.length) return undefined;
      const colNumber = (letters: string) =>
        [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
      const parseRef = (ref: string) => {
        const match = /^([A-Z]+)(\d+)$/.exec(ref);
        if (!match) return undefined;
        return [Number(match[2]) - 1, colNumber(match[1]!)] as [number, number];
      };
      const covered = new Set<string>();
      const spans = new Map<string, [number, number]>();
      for (const merge of sheet.merges ?? []) {
        const [start, end] = merge.split(':');
        const from = start ? parseRef(start) : undefined;
        const to = end ? parseRef(end) : undefined;
        if (!from || !to) continue;
        spans.set(from[0] + ',' + from[1], [to[0] - from[0] + 1, to[1] - from[1] + 1]);
        for (let r = from[0]; r <= to[0]; r++)
          for (let c = from[1]; c <= to[1]; c++)
            if (r !== from[0] || c !== from[1]) covered.add(r + ',' + c);
      }
      return { covered, spans };
    });
    const modeLabels: Record<string, string> = {
      batch_create: '批量建档',
      batch_update: '批量更新',
      batch_supplement: '批量补录',
    };
    const templateColumns = [
      { title: '模板名称', key: 'name', width: 220 },
      { title: '关联流程', key: 'workflow', width: 180 },
      { title: '办理节点', key: 'node' },
      { title: '版本', key: 'version', width: 90 },
      { title: '状态', key: 'status', width: 90 },
      { title: '操作', key: 'actions', fixed: 'right', width: 160 },
    ];
    const mappingColumns = [
      { title: '列序', dataIndex: 'col_index', width: 70 },
      { title: 'Excel 表头', key: 'header' },
      { title: '关联字段', key: 'field' },
      { title: '填写权限', key: 'permission', width: 110 },
    ];
    const filtered = computed(() =>
      templates.templates.value.filter((t) =>
        [t.name, t.workflow_name, t.target_node_name].some((value) =>
          value?.toLowerCase().includes(keyword.value.trim().toLowerCase()),
        ),
      ),
    );
    function openTemplate(template?: WorkbookTemplate, tab = 'details') {
      if (busy.value || templates.saving.value) return;
      templates.templateId.value = template?.id ?? '';
      resetPreview();
      sheetPreview.value = undefined;
      sampleIds.value = '';
      detailTab.value = tab;
      detailOpen.value = true;
    }
    function closeDetail() {
      if (busy.value || templates.saving.value) return;
      detailOpen.value = false;
      templates.editing.value = undefined;
      resetPreview();
    }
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
    const categories = ref<{ id: string; name: string }[]>([]),
      importCategory = ref('');
    onMounted(() => {
      void loadHistory();
      request<{ rows: { id: string; name: string }[] }>('master/categories/lookup')
        .then((data) => (categories.value = data.rows))
        .catch(() => {});
    });
    const needsImportCategory = computed(
      () =>
        templates.chosen.value?.mode === 'batch_create' &&
        !(templates.chosen.value.columns_json ?? []).some((c) => c.field_key === 'category_id'),
    );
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
              ...(needsImportCategory.value ? { categoryId: importCategory.value } : {}),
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
      importCategory.value = '';
      templates.resetTemplate();
      commitMode.value = 'atomic';
      preview.value = undefined;
      importState.fileName = '';
    }
    watch(() => templates.chosen.value?.version, resetPreview);
    return {
      ...templates,
      canImport,
      canExport,
      canDownload,
      sourceOpen,
      keyword,
      detailOpen,
      detailTab,
      sheetPreview,
      sheetLoading,
      sheetGrid,
      openTemplate,
      closeDetail,
      modeLabels,
      templateColumns,
      mappingColumns,
      filtered,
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
      categories,
      importCategory,
      needsImportCategory,
      commit,
    };
  },
  template: `
    <div class="page-stack">
      <page-header title="Excel 管理" />
      <a-tabs>
        <a-tab-pane key="templates" tab="Excel 模板">
          <data-table :columns="templateColumns" :rows="filtered" :loading="loading" :pagination="{pageSize:10}" :scroll="{x:850}">
            <template #actions>
              <a-input-search v-model:value="keyword" placeholder="搜索模板、流程或节点" allow-clear style="width:240px" />
              <a-button @click="load" :loading="loading">刷新</a-button>
              <a-button v-if="canExport||canImport" @click="openTemplate(undefined,'transfer')">基础台账</a-button>
              <a-button type="primary" v-if="manage" @click="sourceOpen=true">样品详情导出模板</a-button>
            </template>
            <template #bodyCell="{column,record}">
              <a-button v-if="column.key==='name'" type="link" class="excel-name-link" @click="openTemplate(record)">{{record.name}}</a-button>
              <template v-else-if="column.key==='workflow'">{{record.workflow_name}}<small v-if="record.workflow_number" class="excel-secondary">V{{record.workflow_number}}</small></template>
              <template v-else-if="column.key==='node'">{{record.target_node_name || record.target_node_key}}</template>
              <template v-else-if="column.key==='version'">V{{record.version}}</template>
              <a-tag v-else-if="column.key==='status'" :color="record.enabled?'green':'default'">{{record.enabled?'启用':'停用'}}</a-tag>
              <a-space v-else-if="column.key==='actions'">
                <a-button type="link" @click="openTemplate(record)">详情</a-button>
                <a-button type="link" v-if="record.enabled&&(canImport||can([permissionCode.excelTemplateDownload,permissionCode.sampleExportXlsx]))" @click="openTemplate(record,'transfer')">导入导出</a-button>
              </a-space>
            </template>
          </data-table>
        </a-tab-pane>
        <a-tab-pane key="history" tab="操作记录">
          <data-table :rows="history" :columns="historyColumns" :pagination="{pageSize:10}">
            <template #actions><a-button @click="loadHistory">刷新</a-button></template>
            <template #bodyCell="{column,record}">
              <template v-if="column.key==='action'">{{({'excel.exportTemplate':'下载模板','excel.ledger':'导出台账','excel.preview':'导入预检','excel.commit':'确认导入','excel.previewImport':'导入预检','excel.commitImport':'确认导入','excel.books.preview':'导入预检','excel.books.commit':'确认导入'})[record.action] || record.action}}</template>
              <template v-else-if="column.key==='job'">
                <a-button type="link" v-if="record.hasReceipt && can(permissionCode.sampleImportXlsx)" @click="receipt(record.object_id,record.template_id)">下载回执</a-button>
                <span v-else>{{record.object_id || '—'}}</span>
              </template>
              <template v-else-if="column.key==='time'">{{new Date(record.created_at).toLocaleString()}}</template>
            </template>
          </data-table>
        </a-tab-pane>
      </a-tabs>
      <a-drawer v-if="manage" v-model:open="sourceOpen" width="min(720px, 100vw)" title="样品详情导出模板">
        <sample-template-source />
      </a-drawer>
      <a-drawer :open="detailOpen" width="min(960px, 100vw)" :title="chosen?.name || '基础台账'" @close="closeDetail" :closable="!busy&&!saving" :mask-closable="!busy&&!saving">
        <template #extra v-if="chosen&&manage">
          <a-space>
            <a-popconfirm :title="chosen.enabled?'确认停用此模板？':'确认启用此模板？'" @confirm="configure(true)">
              <a-button :disabled="busy||saving">{{chosen.enabled?'停用':'启用'}}</a-button>
            </a-popconfirm>
            <a-button type="primary" :disabled="busy||saving" @click="edit">编辑模板</a-button>
          </a-space>
        </template>
        <a-tabs v-model:activeKey="detailTab">
          <a-tab-pane v-if="chosen" key="details" tab="模板详情">
            <a-descriptions bordered :column="2" size="small">
              <a-descriptions-item label="模板名称">{{chosen.name}}</a-descriptions-item>
              <a-descriptions-item label="状态"><a-tag :color="chosen.enabled?'green':'default'">{{chosen.enabled?'启用':'停用'}}</a-tag></a-descriptions-item>
              <a-descriptions-item label="关联流程">{{chosen.workflow_name}} <span v-if="chosen.workflow_number">V{{chosen.workflow_number}}</span></a-descriptions-item>
              <a-descriptions-item label="办理节点">{{chosen.target_node_name||chosen.target_node_key}}</a-descriptions-item>
              <a-descriptions-item label="模板版本">V{{chosen.version}}</a-descriptions-item>
              <a-descriptions-item label="用途">{{modeLabels[chosen.mode]||chosen.mode}}</a-descriptions-item>
              <a-descriptions-item label="工作簿类型">{{chosen.layout_type==='structured_form'?'结构化表单':'列表模板'}}</a-descriptions-item>
              <a-descriptions-item label="模板文件">{{chosen.uploaded?'已上传工作簿':'系统模板'}}</a-descriptions-item>
            </a-descriptions>
            <template v-if="chosen.layout_type==='list_table'">
              <h3 class="excel-section-title">字段映射</h3>
              <a-table size="small" :columns="mappingColumns" :data-source="chosen.columns_json||[]" row-key="column_key" :pagination="false">
                <template #bodyCell="{column,record}">
                  <template v-if="column.key==='header'">{{record.header_label}}</template>
                  <template v-else-if="column.key==='field'">{{record.field_label || record.field_key}}</template>
                  <a-tag v-else-if="column.key==='permission'" :color="record.is_editable?'blue':'default'">{{record.is_key_column?'主键 · 只读':record.is_editable?'可填写':'只读'}}</a-tag>
                </template>
              </a-table>
            </template>
            <template v-else>
              <h3 class="excel-section-title">填写方式</h3>
              <p class="excel-preview-caption">按「{{chosen.source_sheet || (chosen.template_code==='food_bom_form' ? '食品BOM表' : '非食品BOM表')}}」工作表的行列结构填写，切换「表格预览」查看完整表格。</p>
            </template>
          </a-tab-pane>
          <a-tab-pane v-if="chosen" key="sheet" tab="表格预览">
            <a-spin v-if="sheetLoading" />
            <template v-else-if="sheetPreview">
              <p class="excel-preview-caption">工作表：{{ sheetPreview.sheet }}（空白单元格为填写项）</p>
              <div class="excel-sheet-preview">
                <table v-if="sheetPreview.layout === 'list_table'" class="excel-preview-table">
                  <thead><tr><th v-for="(col, ci) in sheetPreview.columns" :key="ci">{{ col.label }}</th></tr></thead>
                  <tbody>
                    <tr v-for="(row, ri) in sheetPreview.rows" :key="ri">
                      <td v-for="(cell, ci) in row" :key="ci" :class="{ 'is-input': sheetPreview.inputs[ri]?.[ci] }">{{ cell }}</td>
                    </tr>
                  </tbody>
                </table>
                <table v-else class="excel-preview-table is-structured">
                  <tbody>
                    <tr v-for="(row, ri) in sheetPreview.rows" :key="ri">
                      <template v-for="(cell, ci) in row" :key="ci">
                        <td v-if="!sheetGrid?.covered.has(ri + ',' + ci)"
                          :rowspan="sheetGrid?.spans.get(ri + ',' + ci)?.[0] ?? 1"
                          :colspan="sheetGrid?.spans.get(ri + ',' + ci)?.[1] ?? 1"
                          :class="{ 'is-input': sheetPreview.inputs[ri]?.[ci], 'is-section': /^[一二三四五六七八九十]+、/.test(cell) }">{{ cell }}</td>
                      </template>
                    </tr>
                  </tbody>
                </table>
              </div>
            </template>
            <a-empty v-else description="暂无表格预览" />
          </a-tab-pane>
          <a-tab-pane v-if="!chosen || (chosen.enabled && (canImport || canDownload))" key="transfer" tab="导入导出">
      <div class="excel-transfer-grid">
        <a-card v-if="canDownload || (!chosen && canExport)" :bordered="false" class="work-card">
          <h3>下载工作簿</h3>
          <a-select v-if="chosen && nodeOptions.length>1" v-model:value="nodeKey" :options="nodeOptions" allow-clear placeholder="选择办理节点" style="width:100%;margin-bottom:12px"/>
          <a-form layout="vertical" v-if="chosen?.mode!=='batch_create'"><a-form-item label="样品 ID"><a-textarea v-model:value="sampleIds" :rows="4" :placeholder="chosen?.layout_type==='structured_form'?'填写一个样品 ID':chosen?'多个用逗号或换行分隔':'多个用逗号或换行分隔，导出台账可留空'" /></a-form-item></a-form>
          <a-space wrap class="panel-actions">
            <a-button v-if="!chosen && canExport" type="primary" :loading="busy" @click="exportFile('ledger')">导出台账 XLSX</a-button>
            <a-button v-if="canDownload" :disabled="busy || chosen?.enabled===false || ((!sampleIds.trim() && chosen?.mode!=='batch_create'))" @click="exportFile('template')">下载模板</a-button>
          </a-space>

        </a-card>
        <a-card v-if="canImport" :bordered="false" class="work-card">
          <h3>上传并导入</h3>
          <div v-if="chosen?.mode==='batch_create' && fileFields.length">
            <p>新样品附件 · 上传后将标识填入模板对应列，24 小时内提交。</p>
            <a-space wrap><a-select v-model:value="attachmentField" :options="fileFields" style="width:180px" placeholder="选择附件字段" @change="attachmentId=''"/>
            <a-button :disabled="!attachmentField || saving || busy" :loading="saving" @click="$refs.attachmentFile.click()">上传附件</a-button><input ref="attachmentFile" hidden type="file" @change="uploadAttachment"/></a-space>
            <a-typography-paragraph v-if="attachmentId" copyable>{{attachmentId}}</a-typography-paragraph>
            <a-divider/>
          </div>
          <a-form layout="vertical" v-if="needsImportCategory">
            <a-form-item label="样品分类" required>
              <a-select v-model:value="importCategory" placeholder="选择本次导入样品的类别" style="width:240px" show-search option-filter-prop="label" :options="categories.map(c=>({value:c.id,label:c.name}))" />
            </a-form-item>
          </a-form>
          <a-button :disabled="busy||chosen?.enabled===false||(needsImportCategory&&!importCategory)" @click="$refs.importFile.click()" :loading="busy">选择 Excel 文件</a-button><input ref="importFile" hidden type="file" accept=".xlsx" @change="selectFile" />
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
          </a-tab-pane>
        </a-tabs>
      </a-drawer>
      <a-drawer v-if="editing" :open="!!editing" width="min(780px, 100vw)" title="编辑模板" :closable="!saving" :mask-closable="!saving" @close="!saving&&(editing=undefined)">
        <template #footer><a-space style="display:flex;justify-content:flex-end"><a-button :disabled="saving" @click="editing=undefined">取消</a-button><a-button type="primary" :loading="saving" :disabled="editLoading" @click="configure(false)">保存新版本</a-button></a-space></template>
        <a-form layout="vertical">
          <a-form-item label="模板名称" required><a-input v-model:value="editing.name" :maxlength="128"/></a-form-item>
          <a-form-item label="流程版本"><a-select :value="editing.workflow_version_id" :options="workflowOptions" :loading="editLoading" :disabled="editLoading||saving" @change="selectWorkflowVersion" /></a-form-item>
          <a-form-item label="办理节点" required><a-select v-model:value="editing.target_node_key" :options="editNodeOptions" :disabled="editLoading||saving" /></a-form-item>
          <a-form-item label="更新工作簿" :extra="editing.layout_type==='list_table'?'使用本人下载的当前模板更新表头及列宽。':'使用本人下载的当前模板更新列宽。'">
            <a-space><a-button :disabled="saving" @click="$refs.sourceFile.click()">选择 XLSX 文件</a-button><span>{{source?.name||'未选择文件'}}</span></a-space>
            <input ref="sourceFile" hidden type="file" accept=".xlsx" @change="selectSource" />
          </a-form-item>
          <a-form-item v-if="editing.layout_type==='list_table'" label="字段映射">
            <a-table size="small" :columns="mappingColumns" :data-source="editing.columns_json||[]" row-key="column_key" :pagination="false">
              <template #bodyCell="{column,record}">
                <a-input v-if="column.key==='header'" v-model:value="record.header_label" :maxlength="128" />
                <a-select v-else-if="column.key==='field'" v-model:value="record.field_key" :options="editFieldOptions" show-search option-filter-prop="label" :disabled="record.is_key_column||editLoading||saving" style="width:100%" />
                <a-checkbox v-else-if="column.key==='permission'" v-model:checked="record.is_editable" :disabled="record.is_key_column">可填写</a-checkbox>
              </template>
            </a-table>
          </a-form-item>
        </a-form>
      </a-drawer>
    </div>`,
});
