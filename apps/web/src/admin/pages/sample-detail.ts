import { useDetailWorkflow } from './sample-detail-workflow.ts';
import { useDetailInventory } from './sample-detail-inventory.ts';
import { useDetailAttachments } from './sample-detail-attachments.ts';
import SampleExport from '../components/sample-export.ts';
import DossierDetail from '../components/dossier-detail.ts';
import { dossier, type Detail } from '../dossier.ts';
import { computed, defineComponent, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { transitionSample } from './sample-transition.ts';
import { message } from 'ant-design-vue';
import {
  receiptQr,
  type IntakeRow,
  permissionCode,
  preparationLabels,
  sampleReviewLabels,
  sampleListStage,
} from '@senche/constants';
import { ApiError, request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import { batchStatus } from '../pending-receipts.ts';
import { samplePages } from '../sample-pages.ts';
import type { Option, Page, Sample, SampleWorkspace } from '../model.ts';
import { statusColor, statusLabel } from '../model.ts';
import { displaySampleStatus, formatSampleTime } from '../sample-format.ts';
import PageHeader from '../components/page-header.ts';
import SampleTimeline from '../components/sample-timeline.ts';
import BatchFields from '../components/batch-fields.ts';
import SampleStageOverview from '../components/sample-stage-overview.ts';
import SampleWorkflowForm from '../components/sample-workflow-form.ts';
import SampleEditor from './sample-editor.ts';

export default defineComponent({
  components: {
    DossierDetail,
    SampleExport,
    PageHeader,
    SampleTimeline,
    SampleWorkflowForm,
    SampleStageOverview,
    BatchFields,
    SampleEditor,
  },
  setup() {
    const route = useRoute(),
      router = useRouter();
    const samples = ref<Sample[]>([]),
      selected = ref<string>(),
      workspace = ref<SampleWorkspace>(),
      loading = ref(false),
      choosing = ref(false),
      denied = ref(false),
      workspaceError = ref(''),
      editing = ref(false),
      editorKey = ref(0),
      busy = ref('');
    const categories = ref<Option[]>([]),
      shelves = ref<Option[]>([]),
      suppliers = ref<Option[]>([]),
      users = ref<Option[]>([]);
    const timelinePage = ref(1);
    const sampleId = computed(() => (typeof route.params.id === 'string' ? route.params.id : ''));
    const sample = computed(() => workspace.value?.sample);
    const can = session.can;
    const record = ref<Detail>();
    const view = ref('basic');

    const revision = ref(0);
    const context = {
      sample,
      sampleId,
      workspace,
      revision,
      view,
      busy,
      initialLoad,
      operationFailed,
    };
    const { resetWorkflow, ...flow } = useDetailWorkflow(context, users, denied, loadWorkspace);
    const { resetInventory, syncInventory, resetMove, startInspection, ...stock } =
      useDetailInventory(context, record, workspaceError);
    const attachments = useDetailAttachments(context);
    const { stockAction, stockActions, confirm } = stock;
    const { workflow, workflowEdit, openBound, handleStage, loadWorkflow } = flow;
    watch(
      () => route.hash,
      (hash) => {
        if (hash === '#inventory' || hash === '#receive') {
          view.value = 'basic';
          stockAction.value =
            hash === '#receive' && stockActions.value.some((a) => a.value === 'receive')
              ? 'receive'
              : (stockActions.value[0]?.value ?? '');
        }
      },
    );
    async function loadChoices() {
      choosing.value = true;
      try {
        samples.value = await samplePages((page, pageSize) =>
          request<Page<Sample>>('samples', { params: { page, pageSize } }),
        );
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '样品选项加载失败');
      } finally {
        choosing.value = false;
      }
    }
    function open(id: string) {
      if (id) router.push({ name: 'SampleDetail', params: { id } });
    }
    async function loadOptions(target: typeof categories, path: string) {
      const current = revision.value;
      try {
        const data = await request<{ rows: Option[] }>(path);
        if (current === revision.value) target.value = data.rows;
      } catch (cause) {
        if (current === revision.value)
          message.error(cause instanceof Error ? cause.message : '表单引用数据加载失败');
      }
    }
    async function loadWorkspace(keepOnFailure = false, includeRecord = false) {
      if (!sampleId.value) return;
      const current = revision.value;
      loading.value = true;
      denied.value = false;
      workspaceError.value = '';
      try {
        const [data, detail] = await Promise.all([
          request<SampleWorkspace>(`samples/${sampleId.value}/workspace`),
          includeRecord ? dossier<Detail>(sampleId.value, 'detail') : undefined,
        ]);
        if (current !== revision.value) return;
        if (includeRecord) {
          if (!detail?.enabled && (!workspace.value || record.value)) {
            void loadOptions(suppliers, 'master/suppliers/lookup');
            if (can(permissionCode.sysUserManage))
              void loadOptions(users, 'rbac/users?pageSize=200');
          }
          if (detail?.enabled && !record.value) resetWorkflow();
          record.value = detail?.enabled ? detail : undefined;
        }
        workspace.value = data;
        syncInventory();
        timelinePage.value = 1;
      } catch (cause) {
        if (current === revision.value) {
          denied.value = cause instanceof ApiError && [401, 403, 404].includes(cause.status);
          if (denied.value) resetWorkflow();
          else if (keepOnFailure) throw cause;
          if (!denied.value)
            workspaceError.value =
              cause instanceof Error && cause.message ? cause.message : '样品详情加载失败';
          workspace.value = undefined;
        }
        throw cause;
      } finally {
        if (current === revision.value) loading.value = false;
      }
    }
    async function reloadRecord() {
      const token = revision.value;
      try {
        const next = await dossier<Detail>(sampleId.value, 'detail');
        if (token === revision.value && next.enabled) record.value = next;
      } catch {
        message.warning('已提交，请刷新查看最新资料');
      }
    }
    async function refresh() {
      const token = revision.value;
      await loadWorkspace(false, true);
      if (token === revision.value && !record.value) await loadWorkflow();
    }
    async function initialLoad() {
      try {
        await refresh();
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '样品详情加载失败');
      }
    }
    async function operationFailed(cause: unknown, fallback: string) {
      if (cause instanceof ApiError && cause.status === 409) {
        message.warning('数据已被他人更新，请刷新后再操作');
        const current = revision.value;
        await initialLoad();
        if (current !== revision.value) return;
        confirm.receiptBatchId = undefined;
        resetMove();
      } else {
        message.error(cause instanceof Error ? cause.message : fallback);
      }
    }
    async function intakeAction(row: IntakeRow) {
      const current = sample.value;
      if (!current || busy.value) return;
      if (row.action === 'edit') return edit();
      if (row.action === 'inspect') return startInspection(row.batchId);
      if (row.action === 'form') {
        if (row.form?.formVersionId) {
          if (
            !workflow.value?.boundForms?.some(
              (f) => f.taskId === row.form?.taskId && f.formVersionId === row.form?.formVersionId,
            )
          ) {
            return message.warning('当前无法打开此表单，请刷新后重试');
          }
          openBound(row.form);
        } else {
          if (row.form?.nodeKey) await handleStage(row.form.nodeKey);
        }
      } else if (row.action === 'receive' || row.action === 'confirm') {
        view.value = 'basic';
        stockAction.value = row.action;
        Object.assign(confirm, {
          receiptBatchId: row.batchId,
          shelfId: undefined,
          manufacturedOn: '',
          expiresOn: '',
        });
      }
      await nextTick();
      if (!workflowEdit.value)
        document.getElementById('inventory')?.scrollIntoView({ block: 'start' });
    }
    function transition(action: 'archive' | 'restart') {
      if (sample.value && !busy.value) transitionSample(sample.value, action, initialLoad);
    }
    function shelfName(id: string) {
      return shelves.value.find((row) => row.id === id)?.name || id || '未分配';
    }
    function edit() {
      editing.value = true;
      editorKey.value++;
    }
    async function saved() {
      editing.value = false;
      await refresh();
    }
    onBeforeUnmount(() => {
      revision.value++;
      attachments.closeAttachmentPreview();
    });
    watch(
      sampleId,
      (id) => {
        revision.value++;
        record.value = undefined;
        attachments.closeAttachmentPreview();
        view.value = 'basic';
        resetWorkflow();
        resetInventory();
        categories.value = [];
        shelves.value = [];
        suppliers.value = [];
        users.value = [];
        selected.value = undefined;
        workspaceError.value = '';
        denied.value = false;
        workspace.value = undefined;
        editing.value = false;
        busy.value = '';
        if (id) {
          void loadOptions(categories, 'master/categories/lookup');
          void loadOptions(shelves, 'master/shelves/lookup');
          initialLoad().then(async () => {
            if (sampleId.value !== id) return;
            if (
              route.hash === '#receive' &&
              stockActions.value.some((a) => a.value === 'receive')
            ) {
              view.value = 'basic';
              stockAction.value = 'receive';
            } else if (route.hash === '#inventory') {
              view.value = 'basic';
              stockAction.value = stockActions.value[0]?.value ?? '';
            }
            await nextTick();
            if (['#receive', '#inventory'].includes(route.hash))
              document.getElementById('inventory')?.scrollIntoView({ block: 'center' });
          });
        } else loadChoices();
      },
      { immediate: true },
    );
    function backToList() {
      if (history.state?.fromDossierList) router.back();
      else router.push('/samples');
    }
    return {
      backToList,
      permissionCode,
      record,
      reloadRecord,
      sampleId,
      samples,
      selected,
      workspace,
      sample,
      ...flow,
      ...stock,
      ...attachments,
      intakeAction,
      loading,
      choosing,
      denied,
      workspaceError,
      editing,
      editorKey,
      busy,
      categories,
      shelves,
      suppliers,
      can,
      open,
      refresh,
      initialLoad,
      shelfName,
      timelinePage,
      view,
      transition,
      edit,
      saved,
      preparationLabels,
      sampleReviewLabels,
      sampleListStage,
      statusColor,
      statusLabel,
      batchStatus,
      displaySampleStatus,
      formatSampleTime,
      receiptQr,
    };
  },
  template: `
    <div class="page-stack">
      <template v-if="!sampleId">
        <page-header kicker="SAMPLE DETAIL" title="选择样品" />
        <a-card :bordered="false" class="sample-picker-card">
          <a-form layout="vertical" aria-label="选择样品">
            <a-form-item label="样品" required>
              <a-select v-model:value="selected" :loading="choosing" show-search option-filter-prop="label"
                :options="samples.map(row => ({ value: row.id, label: row.name + ' / ' + (row.productCode || row.code) }))"
                placeholder="输入样品名或产品编码" not-found-content="没有匹配的授权样品" @change="open" />
            </a-form-item>
          </a-form>
        </a-card>
      </template>
      <template v-else>
        <page-header kicker="SAMPLE DETAIL" :title="sample?.name || '样品详情'" :description="record?(sample?.productCode || record.code):sample ? (sample.productCode || sample.code) + ' · ' + (sampleListStage(sample) || statusLabel[displaySampleStatus(sample)] || '') : ''">
          <sample-export v-if="record && sample && !sample.archivedAt && !workspace?.blind && !denied && can(permissionCode.sampleExportXlsx)" :key="record.id" :sample-id="record.id" :disabled="!!busy || loading || !!workspaceError"/>
          <a-popover v-if="sample && !denied" trigger="click" title="样品二维码">
            <template #content><a-qrcode :value="sample.qrCode || sample.productCode || sample.code" :size="192" /></template>
            <a-button>样品二维码</a-button>
          </a-popover>
          <a-button v-if="record && sample && !workspace?.blind && can(permissionCode.sampleRecordDelete)" :danger="!sample.archivedAt" :disabled="!!busy" @click="transition(sample.archivedAt?'restart':'archive')">{{sample.archivedAt?'重新启用':'归档'}}</a-button>
          <a-button @click="backToList">返回列表</a-button>
          <a-button v-if="!denied" @click="retryDraft ? refreshDraft() : initialLoad()" :loading="loading || workflowLoading">刷新</a-button>
        </page-header>
        <a-result v-if="denied && !loading" status="403" title="无权限查看此样品" sub-title="样品不存在，或当前账号没有该样品的数据权限。">
          <template #extra><a-button type="primary" @click="$router.push('/samples/detail')">重新选择样品</a-button></template>
        </a-result>
        <a-alert v-if="workspaceError" type="error" show-icon :message="workspaceError">
          <template #action><a-button size="small" @click="initialLoad">重试</a-button></template>
        </a-alert>
        <a-spin v-if="!workspace && loading" class="detail-loading" />
        <template v-if="workspace && sample">

          <dossier-detail v-if="record" :refreshing="loading || !!busy || !!workspaceError" :record="record" :categories="categories" :reload="reloadRecord">
            <template #summary><a-space wrap><a-tag v-for="row in sample.stockByShelf" :key="row.shelfId">{{shelfName(row.shelfId)}} · {{row.quantity}} 件</a-tag></a-space></template>
          </dossier-detail>
          <a-card v-else :bordered="false" size="small" class="sample-detail-summary">
            <a-descriptions :column="4" size="small" layout="vertical">
              <a-descriptions-item v-if="!workspace.blind" label="供应商">{{sample.supplier || '—'}}</a-descriptions-item>
              <a-descriptions-item v-if="!workspace.blind" label="负责人">{{sample.ownerName || '—'}}</a-descriptions-item>
              <a-descriptions-item label="实收 / 在库">{{sample.actualReceivedQuantity ?? '—'}} / {{sample.currentStockQuantity ?? sample.stockByShelf?.reduce((sum,row)=>sum+row.quantity,0) ?? '—'}} 件</a-descriptions-item>
              <a-descriptions-item v-if="workflow?.highlights" label="供应商风险"><a-tag :color="workflow.highlights.risk==='no'?'red':'default'">{{workflow.highlights.risk==='no'?'有风险':workflow.highlights.risk==='yes'?'无风险':'待填写'}}</a-tag></a-descriptions-item>
              <a-descriptions-item v-if="workflow?.highlights" label="供应商资质">{{workflow.highlights.credentials==='yes'?'齐全':workflow.highlights.credentials==='no'?'不齐全':'待填写'}}</a-descriptions-item>
              <a-descriptions-item v-if="workflow?.highlights" label="报价">{{workflow.highlights.quote ?? sample.material?.referencePrice ?? '—'}} · {{workflow.highlights.bom?'BOM 已上传':'BOM 未上传'}}</a-descriptions-item>
              <a-descriptions-item label="当前待办"><a-space wrap>
                <a-button v-for="tab in dataTabs.filter(t=>t.pending && (t.key!=='schedule' || t.nodes.some(n=>n.actionable && n.key.startsWith('node_'))))" :key="tab.key" type="link" size="small" @click="view=tab.key">{{tab.title}}</a-button>
                <a-button v-if="checklist.some(row=>!row.done)" type="link" size="small" @click="view='basic'">入库前缺项</a-button>
                <span v-if="!dataTabs.some(t=>t.pending) && !checklist.some(row=>!row.done)">暂无待办</span>
              </a-space></a-descriptions-item>
            </a-descriptions>
          </a-card>
          <a-card v-if="workflow?.allowedActions.length && !workflow.nodeKey.startsWith('info_') && ['N3_SAMPLE_AUDIT','N4_PRE_PRICING','N4_CONFIRM_MEETING','N5_PRODUCT_MEETING','END_KEEP','N8_CEO_APPROVE'].includes(workflow.nodeKey)" class="information-group" size="small" :bordered="false">
            <div class="panel-title"><h3>{{workflow.nodeKey==='N4_PRE_PRICING'?'BOM 审核':workflow.nodeKey==='END_KEEP'?'已留样':workflow.title}}</h3>
            <a-button v-if="workflow.manageRecords && ['N3_SAMPLE_AUDIT','N4_PRE_PRICING'].includes(workflow.nodeKey)" type="link" @click="goToRecord">{{workflow.nodeKey==='N3_SAMPLE_AUDIT'?'查看工厂资料':'查看 BOM'}}</a-button></div>
            <sample-workflow-form hide-title :sample-id="sampleId" :workflow="workflow" :decision-only="workflow.manageRecords" :categories="categories" :shelves="shelves" :suppliers="suppliers" :users="workflowUsers" :busy="!!busy || workflowLoading" @run="runWorkflow" @open="downloadAttachment" />
          </a-card>
          <div :class="record?'':'sample-detail-grid information-detail'">
            <a-card v-if="!record" :bordered="false" class="timeline-card">
              <div class="panel-title"><div><h3>操作记录</h3></div></div>
              <div class="timeline-scroll" tabindex="0" role="region" aria-label="操作记录" :key="timelinePage"><sample-timeline :events="workspace.timeline.slice((timelinePage-1)*30,timelinePage*30)" /></div>
              <a-pagination v-if="workspace.timeline.length>30" simple v-model:current="timelinePage" :page-size="30" :total="workspace.timeline.length" />
            </a-card>
            <div class="sample-detail-main">
              <a-card :bordered="false" class="work-card" id="inventory">
              <a-alert v-if="workflowError" type="warning" show-icon :message="workflowError">
                <template #action><a-button size="small" @click="initialLoad">重试</a-button></template>
              </a-alert>
              <a-tabs v-model:activeKey="view" @change="closeWorkflow" :tab-bar-gutter="16">
                <a-tab-pane v-for="tab in (record?[{key:'basic',title:'收样与库存',nodes:[],pending:0}]:dataTabs)" :key="tab.key">
                  <template #tab>{{tab.title}}<a-badge v-if="tab.pending" :count="tab.pending" size="small" class="information-tab-badge"/></template>
                  <template v-if="view===tab.key">
                    <template v-if="!record && tab.key==='basic'">
                      <section class="information-group">
                <div class="panel-title"><div><h3>产品信息</h3></div>
                  <a-space>
                    <a-button v-if="can(permissionCode.sampleRecordUpdate) && !workspace.blind && !sample.archivedAt" @click="edit">编辑样品</a-button>
                    <a-button v-if="can(permissionCode.sampleRecordDelete) && !sample.archivedAt" danger @click="transition('archive')">归档</a-button>
                    <a-button v-if="can(permissionCode.sampleRecordDelete) && sample.archivedAt" @click="transition('restart')">重新启用</a-button>
                  </a-space>
                </div>
                <a-descriptions bordered :column="2" size="small">
                  <a-descriptions-item label="样品名">{{ sample.name }}</a-descriptions-item>
                  <a-descriptions-item label="产品编码">{{ sample.productCode || sample.code }}</a-descriptions-item>
                  <a-descriptions-item label="品类">{{ sample.categoryName || sample.categoryId || '—' }}</a-descriptions-item>
                  <a-descriptions-item label="申报样品数量">{{ sample.expectedQuantity ?? sample.material?.quantity ?? '—' }}</a-descriptions-item>
                  <a-descriptions-item v-if="sample.reviewStatus" label="样品审核">{{sampleReviewLabels[sample.reviewStatus]}}</a-descriptions-item>
                  <a-descriptions-item v-if="sample.selectionLabel" label="选品进度">{{sampleListStage(sample)}}</a-descriptions-item>
                  <a-descriptions-item v-else-if="sample.preparationStatus" label="选品进度">{{preparationLabels[sample.preparationStatus]}}</a-descriptions-item>
                  <a-descriptions-item label="收样状态"><a-tag :color="statusColor[displaySampleStatus(sample)]">{{ statusLabel[displaySampleStatus(sample)] || displaySampleStatus(sample) }}</a-tag></a-descriptions-item>
                  <a-descriptions-item v-if="sample.inventoryStatus" label="库存状态">{{statusLabel[sample.inventoryStatus]}}</a-descriptions-item>
                  <a-descriptions-item label="提报方式">{{ sample.deliveryMode === 'courier' ? '快递寄样' : '现场提报' }}</a-descriptions-item>
                  <a-descriptions-item label="更新时间">{{ formatSampleTime(sample.updatedAt) }}</a-descriptions-item>
                  <a-descriptions-item label="标签"><a-tag v-for="tag in sample.tags" :key="tag">{{ tag }}</a-tag><span v-if="!sample.tags?.length">—</span></a-descriptions-item>
                  <a-descriptions-item label="核实状态">{{ sample.verified ? '已核实' : '未核实' }}</a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind" label="产品参数" :span="2">{{ sample.material?.parameters || '—' }}</a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind" label="补充说明" :span="2">{{ sample.material?.notes || '—' }}</a-descriptions-item>
                </a-descriptions>
                      </section>
                    </template>
                    <template v-if="tab.key==='qualification'">
                      <section v-if="!workspace.blind" class="information-group">
                        <div class="panel-title"><h3>工厂信息</h3><a-button v-if="can(permissionCode.sampleRecordUpdate) && !sample.archivedAt" @click="edit">编辑工厂信息</a-button></div>
                        <a-descriptions bordered :column="2" size="small">
                          <a-descriptions-item label="工厂名称">{{sample.supplier || sample.supplierId || '—'}}</a-descriptions-item>
                          <a-descriptions-item label="负责人">{{sample.ownerName || sample.ownerId || '—'}}</a-descriptions-item>
                          <a-descriptions-item label="工厂背书">{{sample.material?.factoryEndorsement || '—'}}</a-descriptions-item>
                          <a-descriptions-item label="产能">{{sample.material?.capacity || '—'}}</a-descriptions-item>
                          <a-descriptions-item label="快递单号">{{sample.trackingNumber || '—'}}</a-descriptions-item>
                          <a-descriptions-item label="补充说明">{{sample.material?.notes || '—'}}</a-descriptions-item>
                        </a-descriptions>
                      </section>
                    </template>
                    <template v-if="!record && ['basic','qualification'].includes(tab.key)">
                      <section v-if="!workspace.blind" class="information-group">
                        <div class="panel-title"><h3>附件</h3></div>
                  <a-empty v-if="!workspace.attachments.length" description="暂无附件" />
                  <div v-for="(file, i) in workspace.attachments" :key="file.id" class="attachment-row">
                    <a-tag>{{ attachmentLabels[i] }}</a-tag><span>附件 {{i+1}}</span>
                    <a-button type="link" @click="downloadAttachment(file.fileId)">查看</a-button>
                  </div>
                      </section>
                    </template>
                    <template v-if="tab.key==='basic'">
                      <section class="information-group">
                        <div class="panel-title"><h3>收样及库存</h3></div>
                        <a-descriptions bordered :column="2" size="small">
                          <a-descriptions-item label="提报方式">{{sample.deliveryMode==='courier'?'快递寄样':'现场提报'}}</a-descriptions-item>
                          <a-descriptions-item label="快递单号">{{sample.trackingNumber || '—'}}</a-descriptions-item>
                  <a-descriptions-item :label="sample.shortClose?'申报 / 实收 / 剩余差额':'申报 / 实收 / 待收'">{{ sample.expectedQuantity ?? '—' }} / {{ sample.actualReceivedQuantity ?? '—' }} / {{ sample.remainingQuantity ?? '—' }}</a-descriptions-item>
                  <a-descriptions-item label="待入库 / 隔离">{{ sample.pendingInboundQuantity ?? '—' }} / {{ sample.quarantinedQuantity ?? '—' }}</a-descriptions-item>
                  <a-descriptions-item label="累计入库 / 当前在库">{{ sample.stockedQuantity ?? '—' }} / {{ sample.currentStockQuantity ?? '—' }}</a-descriptions-item>
                  <a-descriptions-item label="当前货位"><a-tag v-for="row in sample.stockByShelf" :key="row.shelfId">{{ shelfName(row.shelfId) }} · {{row.quantity}} 件</a-tag><a-tag v-if="unplacedCount" color="orange">未分配货位 · {{unplacedCount}} 件</a-tag><span v-else-if="!sample.stockByShelf?.length">—</span></a-descriptions-item>
                  <a-descriptions-item v-if="sample.shortClose" label="短收结案" :span="2">{{formatSampleTime(sample.shortClose.closedAt)}} · 历史差额 {{sample.shortClose.gap}} 件 · {{sample.shortClose.reason}}</a-descriptions-item>
                        </a-descriptions>
                      </section>
          <a-card v-if="!record && checklist.length" :bordered="false" size="small" title="入库前资料">
            <template #extra><a-tag color="blue">{{sample.intake.label}}</a-tag></template>
            <a-list size="small" :data-source="checklist">
              <template #renderItem="{item}">
                <a-list-item>
                  <a-space wrap><strong>{{item.title}}</strong><a-tag :color="item.done ? 'green' : 'orange'">{{item.status}}</a-tag></a-space>
                  <template #actions v-if="item.action"><a-button type="link" size="small" :disabled="!!busy || loading || workflowLoading" @click="intakeAction(item)">{{item.button}}</a-button>
                  <a-button v-if="item.action==='confirm' && sample.intake?.receive" type="link" size="small" :disabled="!!busy || loading || workflowLoading" @click="intakeAction({...item,action:'inspect'})">记录质检</a-button></template>
                </a-list-item>
              </template>
            </a-list>
          </a-card>
          <a-card v-if="inspection" size="small" :title="'质检记录 · '+inspection.id.slice(-8)">
            <a-form layout="vertical">
              <a-alert v-if="inspectionBlocker" type="info" :message="inspectionBlocker" />
              <a-form-item label="质检结果" required><a-radio-group v-model:value="outcome">
                <a-radio value="passed">合格</a-radio><a-radio value="failed">不合格</a-radio>
                <a-radio v-if="inspection?.inspections?.at(-1)?.outcome==='failed'" value="closed">关单</a-radio>
              </a-radio-group></a-form-item>
              <a-form-item v-if="outcome && outcome!=='passed'" label="原因" required><a-textarea v-model:value="reason" :maxlength="500"/></a-form-item>
                <batch-fields :fields="outcome==='closed'?[]:inspectionForm?.fields" :values="inspectionFields.formValues" :files="inspectionFields.evidenceFiles" :names="fileNames" :busy="!!busy" :upload="file=>evidence(file,inspectionFields)" @change="(k,v)=>inspectionFields.formValues[k]=v" @remove="inspectionFields.evidenceFiles.splice($event,1)" @open="downloadAttachment" />
            </a-form>
            <a-space><a-button @click="inspection=undefined">取消</a-button><a-button type="primary" :disabled="!!busy || !!inspectionBlocker" @click="inspect">保存质检结果</a-button></a-space>
          </a-card>
                      <section v-if="stockActions.length"  class="information-group">
                        <div class="panel-title"><h3>仓储操作</h3></div>
                  <a-radio-group v-model:value="stockAction" :options="stockActions" option-type="button" button-style="solid" :disabled="!!busy" />
                <div v-if="stockAction === 'receive'" class="stock-form">

                  <a-form layout="vertical" class="form-grid" @submit.prevent="submitReceive">
                    <a-form-item label="实收件数" required><a-input-number v-model:value="receive.quantity" :min="1" :max="10000" /></a-form-item>
                    <a-form-item label="到货状态"><a-select v-model:value="receive.state" :options="[sample.shortClose ? { value:'late', label:'已收样' } : { value: 'pending', label: '已收样' }, { value: 'quarantined', label: '异常隔离' }]" /></a-form-item>
                    <a-form-item label="运单"><a-input v-model:value="receive.trackingNumber" :placeholder="sample.trackingNumber||'选填'" /></a-form-item>

                    <a-form-item label="备注"><a-input v-model:value="receive.note" :maxlength="500" /></a-form-item>
                <batch-fields :fields="receiptForm?.fields" :values="receive.formValues" :files="receive.evidenceFiles" :names="fileNames" :busy="!!busy" :upload="file=>evidence(file,receive)" @change="(k,v)=>receive.formValues[k]=v" @remove="receive.evidenceFiles.splice($event,1)" @open="downloadAttachment" />
                    <a-alert v-if="receiveBlocker" type="info" :message="receiveBlocker" /><a-button type="primary" html-type="submit" :disabled="!!busy || !!receiveBlocker" :loading="busy === 'receive'">登记收样</a-button>
                  </a-form>
                </div>
                <div v-if="stockAction === 'confirm'" class="stock-form">

                  <a-alert v-if="(!record && (workspace.missingFields?.length || sample.intake?.ready===false))" type="warning" :message="workspace.missingFields?.length?'请先补齐 '+workspace.missingFields.join('、'):'请先补齐入库资料'">
                    <template #action><a-button size="small" @click="stockAction=''">查看缺项</a-button></template>
                  </a-alert>
                  <a-alert v-if="confirmBlocker" type="warning" :message="confirmBlocker" />
                  <a-form layout="vertical" class="form-grid" @submit.prevent="submitConfirm">
                    <a-form-item :help="confirmErrors.receiptBatchId" :validate-status="confirmErrors.receiptBatchId ? 'error' : undefined" label="收样批次" required><a-select v-model:value="confirm.receiptBatchId"  @change="confirm.manufacturedOn=confirm.expiresOn=''" :options="pendingBatches.map(row => ({ value: row.id, label: batchStatus(row)+' · '+row.quantity+' 件 · '+formatSampleTime(row.receivedAt)+' · '+row.id.slice(-8) }))" /></a-form-item>
                    <a-form-item :help="confirmErrors.shelfId" :validate-status="confirmErrors.shelfId ? 'error' : undefined" label="目标货位" :extra="!confirm.shelfId?'未选货位仍计入库存，可在移库时分配':undefined"><a-select allow-clear v-model:value="confirm.shelfId" :options="shelves.filter(row=>row.enabled!==false).map(row => ({ value: row.id, label: row.name }))" placeholder="请选择货位" /></a-form-item>
                    <a-form-item :help="confirmErrors.manufacturedOn" :validate-status="confirmErrors.manufacturedOn ? 'error' : undefined" label="生产日期"><a-input v-model:value="confirm.manufacturedOn" type="date" /></a-form-item>
                    <a-form-item :help="confirmErrors.expiresOn" :validate-status="confirmErrors.expiresOn ? 'error' : undefined" label="到期日期"><a-input v-model:value="confirm.expiresOn" type="date" /></a-form-item>
                    <a-button type="primary" html-type="submit" :disabled="!!confirmBlocker || !!(!record && (workspace.missingFields?.length || sample.intake?.ready===false)) || !confirm.receiptBatchId || !!Object.keys(confirmErrors).length" :loading="busy === 'confirm'">{{!record && sample.reviewStatus === 'pending' ? '通过并入库' : '确认本批入库'}}</a-button>
                  </a-form>
                </div>
                <div v-if="stockAction === 'close'" class="stock-form">
                  <h4>短收结案 · 差额 {{sample.remainingQuantity}} 件</h4>
                  <a-space><a-input v-model:value="closureReason" :maxlength="200" placeholder="填写结案原因" />
                    <a-button :disabled="!closureReason.trim()" :loading="busy==='shortClose'" @click="inventory('shortClose',{shortClose:{reason:closureReason,actualReceivedQuantity:sample.actualReceivedQuantity}})">确认按实收结案</a-button>
                  </a-space>
                </div>
                <a-form v-if="stockAction==='move'" class="stock-form" layout="vertical">
                    <a-form-item label="来源货位"><a-select v-model:value="move.fromShelfId" @change="loadUnits" :options="(sample.stockByShelf||[]).map(row=>({value:row.shelfId,label:shelfName(row.shelfId)+' · '+row.quantity+' 件'})).concat(record && unplaced.length?[{value:'__unplaced',label:'未分配货位 · '+unplacedCount+' 件'}]:[])" /></a-form-item>
                </a-form>
                <div v-if="stockAction === 'assign' || (stockAction==='move' && move.fromShelfId==='__unplaced')" class="stock-form">
                  <a-form layout="vertical" class="form-grid" @submit.prevent="targetBatch && placement.shelfId && inventory('assign',{receiptBatchId:targetBatch.id,version:targetBatch.version,shelfId:placement.shelfId})">
                    <a-form-item label="未分配货位的批次" required><a-select v-model:value="placement.batchId" :options="unplaced.map(row=>({value:row.id,label:formatSampleTime(row.receivedAt)+' · '+row.quantity+' 件 · '+row.id.slice(-8)}))"/></a-form-item>
                    <a-form-item label="货位" required><a-select v-model:value="placement.shelfId" :options="shelves.filter(row=>row.enabled!==false).map(row=>({value:row.id,label:row.name}))"/></a-form-item>
                    <a-button type="primary" html-type="submit" :loading="busy==='assign'" :disabled="!!busy||!targetBatch||!placement.shelfId">{{stockAction==='move'?'确认移库':'确认补货位'}}</a-button>
                  </a-form>
                </div>
                <div v-if="stockAction === 'move' && move.fromShelfId && move.fromShelfId!=='__unplaced'" class="stock-form">

                  <a-form layout="vertical" class="form-grid" @submit.prevent="inventory('move',{move})">
                    <a-form-item label="实物"><a-select v-model:value="move.unitIds" mode="multiple" :max-tag-count="2" show-search option-filter-prop="label" :options="units.map(row=>({value:row.id,label:row.name}))" /></a-form-item>
                    <a-form-item label="目标货位"><a-select v-model:value="move.shelfId" :options="shelves.filter(row=>row.id!==move.fromShelfId&&row.enabled!==false).map(row=>({value:row.id,label:row.name}))" /></a-form-item>
                    <a-button html-type="submit" :loading="busy==='move'" :disabled="!move.unitIds.length||!move.shelfId">移库 {{move.unitIds.length}} 件</a-button>
                  </a-form>
                </div>
                      </section>
                      <section class="information-group">
                        <div class="panel-title"><h3>收样批次 ({{workspace.batches.length}})</h3></div>
                <a-table :columns="batchColumns" :data-source="workspace.batches" :pagination="false" :scroll="{ x: 720 }" size="small" row-key="id">
                  <template #expandedRowRender="{record}">
                    <a-descriptions size="small" title="收样登记" :column="2">
                      <a-descriptions-item label="实收件数">{{record.quantity}}</a-descriptions-item>
                      <a-descriptions-item label="备注">{{record.note||'—'}}</a-descriptions-item>
                      <a-descriptions-item v-for="f in record.formVersionId===receiptForm?.id?receiptForm?.fields:[]" :key="f.field_key" :label="f.label">{{record.formValues?.[f.field_key] ?? '—'}}</a-descriptions-item>
                    </a-descriptions>
                    <a-descriptions v-for="(r,index) in record.inspections" :key="r.revision" size="small" :title="'寄样质检 · 第 '+(index+1)+' 次'" :column="2">
                      <a-descriptions-item label="质检结果">{{({passed:'合格',failed:'不合格',closed:'关单'})[r.outcome]}}</a-descriptions-item>
                      <a-descriptions-item v-if="r.reason" label="原因">{{r.reason}}</a-descriptions-item>
                      <a-descriptions-item v-for="f in r.formVersionId===inspectionForm?.id?inspectionForm?.fields:[]" :key="f.field_key" :label="f.label">{{r.formValues?.[f.field_key] ?? '—'}}</a-descriptions-item>
                      <a-descriptions-item v-if="r.evidenceFiles?.length" label="附件"><a-button v-for="(file,i) in r.evidenceFiles" :key="file" type="link" @click="downloadAttachment(file)">附件 {{i+1}}</a-button></a-descriptions-item>
                    </a-descriptions>
                  </template>
                  <template #bodyCell="{ column, record }">
                    <template v-if="column.key === 'id'"><span>{{ record.id.slice(-8) }}</span>
                      <a-popover v-if="record.state !== 'voided'" trigger="click" :title="'批次 ' + record.id.slice(-8) + ' · ' + record.quantity + ' 件'">
                        <template #content><a-qrcode :value="receiptQr(record.id)" :size="192" /></template>
                        <a-button type="link" size="small">批次码</a-button>
                      </a-popover></template>
                    <template v-else-if="column.key === 'quantity'">{{ record.quantity }}</template>
                    <template v-else-if="column.key === 'state'"><a-tag :color="record.state === 'confirmed' ? 'green' : record.state === 'quarantined' ? 'red' : 'gold'">{{ batchStatus(record) }}</a-tag></template>
                    <template v-else-if="column.key === 'shelf'">{{ shelves.find(row => row.id === record.shelfId)?.name || record.shelfId || '—' }}</template>
                    <template v-else-if="column.key === 'evidence'"><a-button v-for="(file,i) in record.evidenceFiles" :key="file" type="link" @click="downloadAttachment(file)">凭证 {{i+1}}</a-button></template>
                    <template v-else-if="column.key === 'receivedAt'">{{ formatSampleTime(record.receivedAt) }}</template>
                  </template>
                </a-table>
                      </section>
                    </template>
                    <section v-if="tab.key==='pricing' && !workspace.blind && sample.material?.referencePrice != null" class="information-group">
                      <div class="panel-title"><h3>样品报价</h3></div>
                      <a-descriptions bordered :column="2" size="small">
                        <a-descriptions-item label="参考价格">{{sample.material.referencePrice}}</a-descriptions-item>
                      </a-descriptions>
                    </section>
                    <section id="editable-record" class="information-group" v-if="recordView && !workflowEdit">
                      <div class="panel-title"><h3>{{!record && tab.key==='basic'?'其他信息':tab.title}}</h3></div>
                      <sample-workflow-form :key="tab.key" hide-title :sample-id="sampleId" :workflow="recordView"
                        :categories="categories" :shelves="shelves" :suppliers="suppliers" :users="workflowUsers"
                        :busy="!!busy || workflowLoading" @run="runWorkflow({...$event,nodeKey:recordView.nodeKey})" @open="downloadAttachment" />
                    </section>
                    <section v-if="view===tab.key && workflowEdit && inlineWorkflow" class="information-group">
                      <div class="panel-title"><h3>{{inlineWorkflow.title}}</h3><a-button type="link" :disabled="!!busy" @click="closeWorkflow">收起</a-button></div>
            <a-alert v-if="retryDraft" type="warning" show-icon message="未能读取最新内容，填写内容已保留">
              <template #action><a-button size="small" :loading="workflowLoading" @click="refreshDraft">重新核对</a-button></template>
            </a-alert>
            <sample-workflow-form v-if="workflowEdit && inlineWorkflow" :sample-id="sampleId" :workflow="inlineWorkflow" hide-title
              v-show="!retryDraft" :categories="categories" :shelves="shelves" :suppliers="suppliers" :users="workflowUsers"
              :busy="!!busy || workflowLoading" :recover-draft="recoverDraft" @conflict="refreshDraft"
              @revoked="clearRevokedWorkflow" @run="runWorkflow" @open="downloadAttachment" />
                    </section>
                    <a-list v-else-if="(!recordView && tab.nodes.length) || boundForTab(tab.key).length || tab.nodes.some(n=>n.actionable && !['N3_SAMPLE_AUDIT','N4_PRE_PRICING','N4_CONFIRM_MEETING','N5_PRODUCT_MEETING','END_KEEP','N8_CEO_APPROVE'].includes(n.key))" class="information-list" :data-source="tab.nodes" size="small">
                      <template #renderItem="{item:node}">
                        <a-list-item>
                          <sample-stage-overview v-show="!record" v-if="node.overview" :overview="node.overview" :field-tab="tab.key" :group-title="tab.key==='schedule' && tab.nodes.length>1 ? node.title : undefined" compact :busy="!!busy || loading || workflowLoading"
                            @handle="handleStage" @refresh="initialLoad"/>
                          <div v-else class="panel-title"><h3>{{node.title}}</h3><a-button type="link" :disabled="!!busy || workflowLoading" @click="handleStage(node.key)">{{node.actionable?'填写':'查看'}}</a-button></div>
                        </a-list-item>
                      </template>
                      <template #footer v-if="boundForTab(tab.key).length">
                        <a-list size="small" :data-source="boundForTab(tab.key)">
                          <template #renderItem="{item:b}"><a-list-item><a-space>{{b.title}}<a-tag>{{b.history?.length?'已提交':b.formRevision?'已暂存':'待填写'}}</a-tag></a-space><template #actions><a-button type="link" :disabled="!!busy || workflowLoading" @click="openBound(b)">{{b.allowedActions.length?'填写':'查看'}}</a-button></template></a-list-item></template>
                        </a-list>
                      </template>
                    </a-list>
                    <a-empty v-else-if="!recordView && tab.key!=='basic' && !workflowLoading" description="暂无可查看资料" />
                    <a-spin v-if="workflowLoading" size="small" />
                  </template>
                </a-tab-pane>
              </a-tabs>
              </a-card>
            </div>
          </div>

        </template>
        <a-modal :open="!!attachmentPreview" :title="attachmentPreview?.name" :footer="null" :width="800" @cancel="closeAttachmentPreview">
          <img v-if="attachmentPreview" :src="attachmentPreview.url" :alt="attachmentPreview.name" style="display:block;max-width:100%;max-height:70vh;margin:auto;object-fit:contain" />
        </a-modal>
        <sample-editor v-if="editing && sample" :key="editorKey" :sample="sample" :shelves="shelves" :categories="categories" :suppliers="suppliers"
          @saved="saved" @close="editing = false" />
      </template>
    </div>`,
});
