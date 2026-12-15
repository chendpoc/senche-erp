import { computed, defineComponent, nextTick, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { transitionSample } from './sample-transition.ts';
import { message } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { ApiError, download, request, uploadAttachment } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import { inboundBlocker } from '../pending-receipts.ts';
import { samplePages } from '../sample-pages.ts';
import type {
  Option,
  Page,
  Sample,
  SampleBatch,
  Inspection,
  Receipt,
  SampleWorkspace,
  WorkflowAction,
  WorkflowView,
} from '../model.ts';
import { statusColor, statusLabel } from '../model.ts';
import { displaySampleStatus, formatSampleTime, workflowActionLabels } from '../sample-format.ts';
import PageHeader from '../components/page-header.ts';
import SampleFlowCanvas from '../components/sample-flow-canvas.ts';
import SampleTimeline from '../components/sample-timeline.ts';
import SampleWorkflowForm from '../components/sample-workflow-form.ts';
import SamplePreparation from '../components/sample-preparation.ts';
import PremeetingForms from '../components/premeeting-forms.ts';
import SampleEditor from './sample-editor.ts';

const batchStateLabels: Record<SampleBatch['state'], string> = {
  pending: '待入库',
  late: '补到待入库',
  quarantined: '异常隔离',
  confirmed: '已入库',
  voided: '已作废',
};

export default defineComponent({
  components: {
    SamplePreparation,
    PremeetingForms,
    PageHeader,
    SampleFlowCanvas,
    SampleTimeline,
    SampleWorkflowForm,
    SampleEditor,
  },
  setup() {
    const route = useRoute(),
      router = useRouter();
    const samples = ref<Sample[]>([]),
      selected = ref<string>(),
      workspace = ref<SampleWorkspace>(),
      workflow = ref<WorkflowView>(),
      loading = ref(false),
      workflowLoading = ref(false),
      choosing = ref(false),
      denied = ref(false),
      workspaceError = ref(''),
      workflowError = ref(''),
      editing = ref(false),
      editorKey = ref(0),
      busy = ref('');
    const categories = ref<Option[]>([]),
      shelves = ref<Option[]>([]),
      suppliers = ref<Option[]>([]),
      users = ref<Option[]>([]);
    const newReceipt = () => ({
      quantity: 1,
      state: 'pending',
      note: '',
      trackingNumber: '',
      evidenceFiles: [] as string[],
    });
    const receive = reactive(newReceipt());
    const closureReason = ref(''),
      units = ref<Option[]>([]),
      parcels = ref<Receipt[]>([]),
      claimOpen = ref(false),
      tracking = ref('');
    const move = reactive({ fromShelfId: '', shelfId: '', unitIds: [] as string[] });
    const inspectionFiles = ref<string[]>([]);
    const inspecting = ref<SampleBatch>();
    const outcome = ref<Inspection['outcome']>();
    const reason = ref('');
    function openInspection(batch: SampleBatch) {
      inspecting.value = batch;
      inspectionFiles.value = [];
      outcome.value = undefined;
      reason.value = '';
    }
    function submitInspection() {
      const batch = inspecting.value;
      if (!batch || !outcome.value || (outcome.value !== 'passed' && !reason.value.trim())) return;
      return inventory('inspect', {
        receiptBatchId: batch.id,
        version: batch.version,
        outcome: outcome.value,
        evidenceFiles: inspectionFiles.value,
        reason: reason.value.trim() || undefined,
      });
    }
    const targets = ref<Record<string, string>>({});
    const timelinePage = ref(1);
    const confirm = reactive({
      receiptBatchId: undefined as string | undefined,
      shelfId: undefined as string | undefined,
      manufacturedOn: '',
      expiresOn: '',
    });
    const sampleId = computed(() => (typeof route.params.id === 'string' ? route.params.id : ''));
    const sample = computed(() => workspace.value?.sample);
    const pendingBatches = computed(
      () =>
        workspace.value?.batches.filter((batch) => ['pending', 'late'].includes(batch.state)) ?? [],
    );
    const workflowUsers = computed(() => {
      if (users.value.length || workspace.value?.blind) return users.value;
      const current = sample.value;
      return current?.ownerId
        ? [{ id: current.ownerId, name: current.ownerName || current.ownerId }]
        : [];
    });
    const can = session.can;
    let revision = 0;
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
    async function loadReferences() {
      try {
        [categories.value, shelves.value, suppliers.value] = await Promise.all([
          request<{ rows: Option[] }>('master/categories/lookup').then((data) => data.rows),
          request<{ rows: Option[] }>('master/shelves/lookup').then((data) => data.rows),
          request<{ rows: Option[] }>('master/suppliers/lookup').then((data) => data.rows),
        ]);
        if (can(permissionCode.sysUserManage))
          users.value = (
            await request<Page<Option>>('rbac/users', { params: { pageSize: 200 } })
          ).rows;
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '表单引用数据加载失败');
      }
    }
    async function loadWorkspace() {
      if (!sampleId.value) return;
      const current = revision;
      loading.value = true;
      denied.value = false;
      workspaceError.value = '';
      try {
        const data = await request<SampleWorkspace>(`samples/${sampleId.value}/workspace`);
        if (current !== revision) return;
        workspace.value = data;
        targets.value = {};
        inspecting.value = undefined;
        resetMove();
        timelinePage.value = 1;
        if (data.sample.shortClose && receive.state === 'pending') receive.state = 'late';
        if (!pendingBatches.value.some((batch) => batch.id === confirm.receiptBatchId))
          confirm.receiptBatchId = pendingBatches.value[0]?.id;
      } catch (cause) {
        if (current === revision) {
          denied.value = cause instanceof ApiError && [403, 404].includes(cause.status);
          if (!denied.value)
            workspaceError.value =
              cause instanceof Error && cause.message ? cause.message : '样品详情加载失败';
          workspace.value = undefined;
        }
        throw cause;
      } finally {
        if (current === revision) loading.value = false;
      }
    }
    const exportSheets = ref<string[]>([]);
    async function exportForms(sheet?: string) {
      try {
        await download(
          'excel/sample-forms/download',
          { sampleId: sampleId.value, sheet },
          (sheet || '样品表单') + '.xlsx',
        );
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '表单下载失败');
      }
    }
    async function loadExportSheets() {
      const current = revision;
      exportSheets.value = [];
      if (!sampleId.value || !session.can(permissionCode.sampleExportXlsx)) return;
      try {
        const names = await request<string[]>('excel/sample-forms/options', {
          params: { sampleId: sampleId.value },
        });
        if (current === revision) exportSheets.value = names;
      } catch (cause) {
        if (current === revision)
          message.error(cause instanceof Error ? cause.message : '导出模板加载失败');
      }
    }
    async function loadWorkflow() {
      if (!sampleId.value) return;
      const current = revision;
      workflowLoading.value = true;
      workflowError.value = '';
      try {
        const data = await request<WorkflowView | null>(`samples/${sampleId.value}/workflow`);
        if (current === revision) workflow.value = data ?? undefined;
      } catch (cause) {
        if (current === revision) {
          workflow.value = undefined;
          workflowError.value = cause instanceof Error ? cause.message : '当前节点表单加载失败';
        }
      } finally {
        if (current === revision) workflowLoading.value = false;
      }
    }
    async function refresh() {
      const results = await Promise.allSettled([
        loadWorkspace(),
        loadWorkflow(),
        loadExportSheets(),
      ]);
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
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
        await initialLoad();
        confirm.receiptBatchId = undefined;
        resetMove();
      } else {
        message.error(cause instanceof Error ? cause.message : fallback);
      }
    }
    async function runWorkflow(input: {
      formVersionId?: string;
      actionType: WorkflowAction;
      payload: Record<string, unknown>;
      comment?: string;
    }) {
      if (busy.value || !workflow.value) return;
      busy.value = 'workflow';
      try {
        await request(`samples/${sampleId.value}/workflow`, {
          method: 'POST',
          body: {
            sampleId: sampleId.value,
            nodeKey: workflow.value.nodeKey,
            expectedVersion: workflow.value.expectedVersion,
            ...input,
          },
        });
        message.success(
          input.formVersionId
            ? input.actionType === 'update'
              ? '草稿已保存'
              : '附表已提交'
            : workflowActionLabels[input.actionType] + '成功',
        );
        await initialLoad();
      } catch (cause) {
        await operationFailed(cause, '流程操作失败');
      } finally {
        busy.value = '';
      }
    }
    function resetMove() {
      Object.assign(move, { fromShelfId: '', shelfId: '', unitIds: [] });
      units.value = [];
    }
    async function loadUnits(fromShelfId: string) {
      const current = revision;
      units.value = [];
      move.unitIds = [];
      move.shelfId = '';
      try {
        const data = await request<Option[]>(`samples/${sampleId.value}/units`, {
          params: { shelfId: fromShelfId },
        });
        if (current === revision && move.fromShelfId === fromShelfId) units.value = data;
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '实物清单读取失败');
      }
    }
    async function findParcels() {
      const current = revision;
      claimOpen.value = true;
      parcels.value = [];
      try {
        const trackingNumber = tracking.value.trim();
        const rows: Receipt[] = [];
        for (;;) {
          const result = await request<Page<Receipt>>('inbound/unclaimed', {
            params: { trackingNumber, limit: 200, after: rows.at(-1)?.id },
          });
          if (current !== revision || trackingNumber !== tracking.value.trim()) return;
          rows.push(...result.rows);
          if (result.rows.length < 200) break;
        }
        parcels.value = rows;
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '快递查询失败');
      }
    }
    async function evidence(file: File, files = receive.evidenceFiles) {
      if (busy.value || files.length >= 12) return false;
      busy.value = 'upload';
      const current = revision;
      try {
        const key = await uploadAttachment(file);
        if (current === revision) files.push(key);
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '凭证上传失败');
      } finally {
        if (current === revision) busy.value = '';
      }
      return false;
    }
    async function inventory(
      action:
        | 'submitReview'
        | 'inspect'
        | 'assignShelf'
        | 'receive'
        | 'confirm'
        | 'move'
        | 'shortClose'
        | 'claim',
      body: object,
    ) {
      if (busy.value || !sample.value) return;
      const current = revision;
      const path = {
        submitReview: 'inbound/submit-review',
        inspect: 'inbound/inspect',
        assignShelf: 'inbound/assign-shelf',
        receive: 'inbound/receipts',
        confirm: 'inbound/confirm',
        claim: 'inbound/claim',
        move: '',
        shortClose: '',
      }[action];
      busy.value = action;
      try {
        const result = await request<Receipt>(
          path || `samples/${sampleId.value}`,
          path
            ? { method: 'POST', body }
            : { method: 'PATCH', body: { version: sample.value.version, ...body } },
        );
        if (current !== revision) return;
        message.success(
          {
            submitReview: '样品已提交，等待审核',
            inspect: '已保存本次质检记录',
            assignShelf: '已补货位，库存总量不变',
            receive: '已登记收样',
            confirm: '已确认入库',
            move: '移库完成',
            shortClose: '短收已结案',
            claim: '已认领快递',
          }[action],
        );
        if (action === 'receive') Object.assign(receive, newReceipt());
        if (action === 'claim') claimOpen.value = false;
        if (action === 'move') resetMove();
        if (action === 'shortClose') closureReason.value = '';
        if (path && action !== 'assignShelf') {
          confirmSubmitted.value = false;
          Object.assign(confirm, {
            receiptBatchId: action === 'confirm' ? undefined : result.id,
            shelfId: undefined,
            manufacturedOn: '',
            expiresOn: '',
          });
        }
        await initialLoad();
      } catch (cause) {
        if (current === revision) await operationFailed(cause, '库存操作失败');
      } finally {
        if (current === revision) busy.value = '';
      }
    }
    function submitReceive() {
      return inventory('receive', {
        ...receive,
        sampleId: sampleId.value,
        trackingNumber: receive.trackingNumber.trim() || undefined,
        note: receive.note || undefined,
      });
    }
    const confirmSubmitted = ref(false);
    const selectedBatch = computed(() =>
      pendingBatches.value.find((item) => item.id === confirm.receiptBatchId),
    );
    const blocker = computed(() =>
      inboundBlocker(
        sample.value?.reviewStatus,
        selectedBatch.value,
        can(permissionCode.workflowNodeApprove),
      ),
    );
    const confirmErrors = computed(() => {
      const errors: Record<string, string> = {};
      if (!confirmSubmitted.value) return errors;
      if (!selectedBatch.value) errors.receiptBatchId = '请选择待入库批次';
      const { manufacturedOn, expiresOn } = confirm;
      if (expiresOn && !manufacturedOn) errors.manufacturedOn = '请补充生产日期';
      if (manufacturedOn && !expiresOn) errors.expiresOn = '请补充到期日期';
      if (expiresOn && expiresOn < manufacturedOn) errors.expiresOn = '到期日期不能早于生产日期';
      return errors;
    });
    function submitConfirm() {
      confirmSubmitted.value = true;
      const batch = selectedBatch.value;
      if (blocker.value || !batch || Object.keys(confirmErrors.value).length) return;
      return inventory('confirm', {
        receiptBatchId: batch.id,
        version: batch.version,
        shelfId: confirm.shelfId,
        manufacturedOn: confirm.manufacturedOn || undefined,
        expiresOn: confirm.expiresOn || undefined,
      });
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
    async function downloadAttachment(fileId: string) {
      try {
        const result = await request<{ url: string }>('attachments/url', {
          params: { key: fileId },
        });
        window.open(result.url, '_blank', 'noopener,noreferrer');
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '附件地址获取失败');
      }
    }
    watch(
      sampleId,
      (id) => {
        revision++;
        selected.value = undefined;
        inspecting.value = undefined;
        workspaceError.value = '';
        denied.value = false;
        workspace.value = undefined;
        workflow.value = undefined;
        editing.value = false;
        busy.value = '';
        Object.assign(receive, newReceipt());
        confirmSubmitted.value = false;
        Object.assign(confirm, {
          receiptBatchId: undefined,
          shelfId: undefined,
          manufacturedOn: '',
          expiresOn: '',
        });
        resetMove();
        closureReason.value = '';
        claimOpen.value = false;
        tracking.value = '';
        parcels.value = [];
        if (id) {
          initialLoad().then(async () => {
            await nextTick();
            if (route.hash === '#inventory')
              document.getElementById('inventory')?.scrollIntoView({ block: 'center' });
          });
          loadReferences();
        } else loadChoices();
      },
      { immediate: true },
    );
    return {
      permissionCode,
      sampleId,
      samples,
      selected,
      workspace,
      sample,
      workflow,
      loading,
      workflowLoading,
      choosing,
      denied,
      workspaceError,
      workflowError,
      editing,
      editorKey,
      busy,
      categories,
      shelves,
      suppliers,
      workflowUsers,
      receive,
      confirm,
      inspecting,
      inspectionFiles,
      preparationVisible: computed(() =>
        session.state.profile?.roleIds.some((role) =>
          ['internal_buyer', 'super_admin', 'warehouse_manager'].includes(role),
        ),
      ),
      premeetingVisible: computed(
        () =>
          session.state.profile?.roleIds.includes('internal_buyer') ||
          session.can(permissionCode.warehouseSupplierManage),
      ),
      outcome,
      reason,
      openInspection,
      submitInspection,
      inspectionLabels: { passed: '合格', failed: '不合格', closed: '已关单' },
      targets,
      blocker,
      confirmErrors,
      pendingBatches,
      can,
      open,
      refresh,
      initialLoad,
      runWorkflow,
      submitReceive,
      inventory,
      closureReason,
      units,
      move,
      loadUnits,
      shelfName,
      claimOpen,
      parcels,
      findParcels,
      tracking,
      evidence,
      timelinePage,
      submitConfirm,
      transition,
      edit,
      saved,
      downloadAttachment,
      exportSheets,
      exportForms,
      statusColor,
      statusLabel,
      batchStateLabels,
      displaySampleStatus,
      formatSampleTime,
      batchColumns: [
        { title: '批次', key: 'id', width: 210 },
        { title: '数量', key: 'quantity', width: 70 },
        { title: '状态', key: 'state', width: 110 },
        { title: '批次质检', key: 'inspection', width: 240 },
        { title: '入库货位', key: 'shelf', width: 210 },
        { title: '收样人', dataIndex: 'receivedByName', width: 100 },
        { title: '快递单号', dataIndex: 'trackingNumber', width: 140 },
        { title: '凭证', key: 'evidence', width: 110 },
        { title: '收样时间', key: 'receivedAt', width: 170 },
      ],
    };
  },
  template: `
    <div class="page-stack">
      <template v-if="!sampleId">
        <page-header kicker="SAMPLE DETAIL" title="选择样品" description="按样品名或产品编码搜索，选中后进入对应样品详情。" />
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
        <page-header kicker="SAMPLE DETAIL" :title="sample?.name || '样品详情'" :description="sample ? (sample.productCode || sample.code) : '正在读取样品工作台'">
          <a-button @click="$router.push('/samples')">返回列表</a-button>
          <a-button v-if="!denied" @click="initialLoad" :loading="loading || workflowLoading">刷新</a-button>
        </page-header>
        <a-result v-if="denied && !loading" status="403" title="无权限查看此样品" sub-title="样品不存在，或当前账号没有该样品的数据权限。">
          <template #extra><a-button type="primary" @click="$router.push('/samples/detail')">重新选择样品</a-button></template>
        </a-result>
        <a-alert v-if="workspaceError" type="error" show-icon :message="workspaceError">
          <template #action><a-button size="small" @click="initialLoad">重试</a-button></template>
        </a-alert>
        <a-spin v-if="!workspace && loading" class="detail-loading" />
        <template v-if="workspace && sample">
          <a-card v-if="exportSheets.length" title="原模板表单下载">
            <a-space wrap><a-button v-for="sheet in exportSheets" :key="sheet" @click="exportForms(sheet)">{{sheet}}</a-button>
              <a-button type="primary" @click="exportForms()">合并下载</a-button></a-space>
          </a-card>
          <a-card :bordered="false" class="flow-card">
            <div class="panel-title"><div><h3>状态节点流程</h3><p>只读展示完整流程，当前阶段自动高亮。</p></div>
              <a-space class="flow-legend"><a-tag color="green">已完成</a-tag><a-tag color="blue">当前阶段</a-tag><a-tag>未到达</a-tag></a-space>
            </div>
            <sample-flow-canvas :flow="workspace.flow" />
          </a-card>
          <div class="sample-detail-grid">
            <a-card :bordered="false" class="timeline-card">
              <div class="panel-title"><div><h3>状态操作时间轴</h3><p>最新记录置顶，操作人按盲审规则脱敏。</p></div></div>
              <sample-timeline :events="workspace.timeline.slice((timelinePage-1)*30,timelinePage*30)" />
              <a-pagination v-if="workspace.timeline.length>30" simple v-model:current="timelinePage" :page-size="30" :total="workspace.timeline.length" />
            </a-card>
            <div class="sample-detail-main">
              <a-card :bordered="false" class="work-card">
                <div class="panel-title"><div><h3>基础信息</h3><p>数据版本 v{{ sample.version }}，写操作将校验此版本。</p></div>
                  <a-space>
                    <a-button v-if="can(permissionCode.sampleRecordUpdate) && !workspace.blind && !sample.archivedAt" @click="edit">补录 / 修改信息</a-button>
                    <a-button v-if="can(permissionCode.sampleRecordDelete) && !sample.archivedAt" danger @click="transition('archive')">归档</a-button>
                    <a-button v-if="can(permissionCode.sampleRecordDelete) && sample.archivedAt" @click="transition('restart')">重新启用</a-button>
                  </a-space>
                </div>
                <a-descriptions bordered :column="2" size="small">
                  <a-descriptions-item label="样品名">{{ sample.name }}</a-descriptions-item>
                  <a-descriptions-item label="产品编码">{{ sample.productCode || sample.code }}</a-descriptions-item>
                  <a-descriptions-item label="品类">{{ sample.categoryName || sample.categoryId || '—' }}</a-descriptions-item>
                  <a-descriptions-item label="当前状态"><a-tag :color="statusColor[displaySampleStatus(sample)]">{{ statusLabel[displaySampleStatus(sample)] || displaySampleStatus(sample) }}</a-tag></a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind" label="负责人">{{ sample.ownerName || sample.ownerId || '—' }}</a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind" label="供应商">{{ sample.supplier || sample.supplierId || '—' }}</a-descriptions-item>
                  <a-descriptions-item label="申报 / 实收 / 待收">{{ sample.expectedQuantity ?? '—' }} / {{ sample.actualReceivedQuantity ?? '—' }} / {{ sample.remainingQuantity ?? '—' }}</a-descriptions-item>
                  <a-descriptions-item label="待入库 / 隔离">{{ sample.pendingInboundQuantity ?? '—' }} / {{ sample.quarantinedQuantity ?? '—' }}</a-descriptions-item>
                  <a-descriptions-item label="累计入库 / 当前在库">{{ sample.stockedQuantity ?? '—' }} / {{ sample.currentStockQuantity ?? '—' }}</a-descriptions-item>
                  <a-descriptions-item label="当前货位"><a-tag v-for="row in sample.stockByShelf" :key="row.shelfId">{{ shelfName(row.shelfId) }} · {{row.quantity}} 件</a-tag><span v-if="!sample.stockByShelf?.length">—</span></a-descriptions-item>
                  <a-descriptions-item v-if="sample.shortClose" label="短收结案" :span="2">{{formatSampleTime(sample.shortClose.closedAt)}} · 历史差额 {{sample.shortClose.gap}} 件 · {{sample.shortClose.reason}}</a-descriptions-item>
                  <a-descriptions-item label="提报方式">{{ sample.deliveryMode === 'courier' ? '快递寄样' : '现场提报' }}</a-descriptions-item>
                  <a-descriptions-item label="更新时间">{{ formatSampleTime(sample.updatedAt) }}</a-descriptions-item>
                  <a-descriptions-item label="标签"><a-tag v-for="tag in sample.tags" :key="tag">{{ tag }}</a-tag><span v-if="!sample.tags?.length">—</span></a-descriptions-item>
                  <a-descriptions-item label="核实状态">{{ sample.verified ? '已核实' : '未核实' }}</a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind && sample.material?.parameters" label="产品参数" :span="2">{{ sample.material.parameters }}</a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind && sample.material?.notes" label="补充说明" :span="2">{{ sample.material.notes }}</a-descriptions-item>
                </a-descriptions>
              </a-card>
              <a-card :bordered="false" class="work-card" :loading="workflowLoading && !workflow">
                <a-alert v-if="workflowError" type="warning" show-icon :message="workflowError" />
                <sample-workflow-form v-else-if="workflow" :sample-id="sampleId" :workflow="workflow"
                  :categories="categories" :shelves="shelves" :users="workflowUsers" :busy="busy === 'workflow'" @run="runWorkflow" />
                <a-empty v-else description="此样品尚未绑定可办理流程，当前展示仓储状态。" />
              </a-card>
              <a-card :bordered="false" class="work-card">
                <div id="inventory" class="panel-title"><div><h3>状态操作</h3><p>按当前角色与批次状态展示可执行动作。</p></div></div>
                <a-space v-if="sample.reviewStatus && !workspace.blind && !sample.archivedAt" class="operation-section">
                  <span>样品审核 · {{ {draft:'未送审',pending:'待审核',approved:'已通过'}[sample.reviewStatus] }}</span>
                  <a-button v-if="sample.reviewStatus==='draft' && can(permissionCode.sampleRecordCreate) && can(permissionCode.workflowNodeSubmit)" :disabled="!!busy" @click="inventory('submitReview',{sampleId,version:sample.version})">提交审核</a-button>
                </a-space>
                <div v-if="can(permissionCode.inboundReceive) && !workspace.blind && !sample.archivedAt" class="operation-section">
                  <h4>收样登记</h4>
                  <a-form layout="inline" @submit.prevent="submitReceive">
                    <a-form-item label="实收件数" required><a-input-number v-model:value="receive.quantity" :min="1" :max="10000" /></a-form-item>
                    <a-form-item label="到货状态"><a-select v-model:value="receive.state" :options="[{ value: 'pending', label: '已收样待入库' }, { value: 'late', label: '补到待上架' }, { value: 'quarantined', label: '异常隔离' }]" /></a-form-item>
                    <a-form-item label="运单"><a-input v-model:value="receive.trackingNumber" :placeholder="sample.trackingNumber||'选填'" /></a-form-item>
                    <a-upload :show-upload-list="false" :before-upload="file => evidence(file)" accept="image/jpeg,image/png,image/webp,application/pdf"><a-button :loading="busy==='upload'">上传凭证 ({{ receive.evidenceFiles.length }})</a-button></a-upload>
                    <a-form-item label="备注"><a-input v-model:value="receive.note" :maxlength="500" /></a-form-item>
                    <a-button type="primary" html-type="submit" :loading="busy === 'receive'">登记收样</a-button>
                  </a-form>
                </div>
                <div v-if="can(permissionCode.inboundConfirm) && !workspace.blind && pendingBatches.length && !sample.archivedAt" class="operation-section">
                  <h4>确认入库</h4>
                  <a-alert v-if="blocker" type="warning" :message="blocker" />
                  <a-alert v-if="workspace.missingFields?.length" type="warning" :message="'请先补齐 '+workspace.missingFields.join('、')" />
                  <a-form layout="inline" @submit.prevent="submitConfirm">
                    <a-form-item :help="confirmErrors.receiptBatchId" :validate-status="confirmErrors.receiptBatchId ? 'error' : undefined" label="待入库批次" required><a-select v-model:value="confirm.receiptBatchId" style="min-width:310px" @change="confirm.manufacturedOn=confirm.expiresOn=''" :options="pendingBatches.map(row => ({ value: row.id, label: batchStateLabels[row.state]+' · '+row.quantity+' 件 · '+formatSampleTime(row.receivedAt)+' · '+row.id.slice(-8) }))" /></a-form-item>
                    <a-form-item :help="confirm.shelfId ? undefined : '货位待补，仍计入总库存'" label="目标货位"><a-select allow-clear v-model:value="confirm.shelfId" :options="shelves.filter(row=>row.enabled!==false).map(row => ({ value: row.id, label: row.name }))" placeholder="请选择货位" /></a-form-item>
                    <a-form-item :help="confirmErrors.manufacturedOn" :validate-status="confirmErrors.manufacturedOn ? 'error' : undefined" label="生产日期"><a-input v-model:value="confirm.manufacturedOn" type="date" /></a-form-item>
                    <a-form-item :help="confirmErrors.expiresOn" :validate-status="confirmErrors.expiresOn ? 'error' : undefined" label="到期日期"><a-input v-model:value="confirm.expiresOn" type="date" /></a-form-item>
                    <a-button type="primary" html-type="submit" :disabled="!!blocker || !!workspace.missingFields?.length" :loading="busy === 'confirm'">{{ sample.reviewStatus==='pending' ? '通过并入库' : '确认入库' }}</a-button>
                  </a-form>
                </div>
                <div v-if="can(permissionCode.inboundClaim)&&!sample.archivedAt&&!workspace.blind" class="operation-section">
                  <a-button @click="findParcels">认领快递</a-button>
                  <a-modal v-model:open="claimOpen" title="认领并关联当前样品" :footer="null">
                    <a-input-search v-model:value="tracking" placeholder="按运单号查询" @search="findParcels" />
                    <a-list :data-source="parcels" :pagination="{pageSize:8}">
                      <template #renderItem="{item}"><a-list-item>{{item.tracking_number}} · {{item.quantity}} 件
                        <a-button type="link" :disabled="!!busy" @click="inventory('claim',{sampleId,receiptBatchId:item.id,version:item.version})">认领</a-button>
                      </a-list-item></template>
                    </a-list>
                  </a-modal>
                </div>
                <div v-if="can(permissionCode.inboundReceive)&&sample.remainingQuantity>0&&!sample.shortClose&&!sample.archivedAt" class="operation-section">
                  <h4>短收结案 · 差额 {{sample.remainingQuantity}} 件</h4>
                  <a-space><a-input v-model:value="closureReason" :maxlength="200" placeholder="填写结案原因" />
                    <a-button :disabled="!closureReason.trim()" :loading="busy==='shortClose'" @click="inventory('shortClose',{shortClose:{reason:closureReason,actualReceivedQuantity:sample.actualReceivedQuantity}})">按实收结案</a-button>
                  </a-space>
                </div>
                <div v-if="can(permissionCode.sampleLocationUpdate)&&sample.stockByShelf?.length&&!sample.archivedAt" class="operation-section">
                  <h4>移库</h4>
                  <a-form layout="inline" @submit.prevent="inventory('move',{move})">
                    <a-form-item label="来源"><a-select v-model:value="move.fromShelfId" @change="loadUnits" :options="sample.stockByShelf.map(row=>({value:row.shelfId,label:shelfName(row.shelfId)+' · '+row.quantity+' 件'}))" /></a-form-item>
                    <a-form-item label="实物"><a-select v-model:value="move.unitIds" mode="multiple" :max-tag-count="2" show-search option-filter-prop="label" :options="units.map(row=>({value:row.id,label:row.name}))" /></a-form-item>
                    <a-form-item label="目标"><a-select v-model:value="move.shelfId" :options="shelves.filter(row=>row.id!==move.fromShelfId&&row.enabled!==false).map(row=>({value:row.id,label:row.name}))" /></a-form-item>
                    <a-button html-type="submit" :loading="busy==='move'" :disabled="!move.unitIds.length||!move.shelfId">移库 {{move.unitIds.length}} 件</a-button>
                  </a-form>
                </div>
                <a-alert v-if="!can(permissionCode.inboundReceive) && !can(permissionCode.inboundConfirm) && !workflow?.allowedActions.length" type="info" show-icon message="当前账号没有可执行的仓储操作。" />
              </a-card>
              <a-card :bordered="false" class="work-card">
                <div class="panel-title"><div><h3>批次入库</h3><p>{{ workspace.batches.length }} 条收样批次记录</p></div></div>
                <a-table :columns="batchColumns" :data-source="workspace.batches" :pagination="false" :scroll="{ x: 720 }" size="small" row-key="id">
                  <template #bodyCell="{ column, record }">
                    <template v-if="column.key === 'id'"><code>{{ record.id }}</code></template>
                    <template v-else-if="column.key === 'quantity'">{{ record.quantity }}</template>
                    <template v-else-if="column.key === 'state'"><a-tag :color="record.state === 'confirmed' ? 'green' : record.state === 'quarantined' ? 'red' : 'gold'">{{ batchStateLabels[record.state] }}</a-tag></template>
                    <template v-else-if="column.key === 'inspection'">
                      <details v-if="record.inspections?.length">
                        <summary>{{ inspectionLabels[record.inspections.at(-1).outcome] }} · 共 {{ record.inspections.length }} 条</summary>
                        <p v-for="item in record.inspections" :key="item.revision">
                          #{{ item.revision }} {{ inspectionLabels[item.outcome] }} {{ item.reason }}<br>
                          {{ item.actorId }} · {{ formatSampleTime(item.recordedAt) }}
                        </p>
                      </details>
                      <a-button v-if="record.inspections && can(permissionCode.inboundReceive) && !workspace.blind && !sample.archivedAt && ['pending','late'].includes(record.state)" type="link" :disabled="!!busy" @click="openInspection(record)">
                        {{ record.inspections.length ? '复检' : '质检' }}{{ record.inspections.at(-1)?.outcome==='failed' ? ' / 关单' : '' }}
                      </a-button>
                    </template>
                    <template v-else-if="column.key === 'shelf'">
                      <span v-if="record.shelfId">{{ shelfName(record.shelfId) }}</span>
                      <span v-else-if="record.assignedShelfId">后补 · {{ shelfName(record.assignedShelfId) }}</span>
                      <template v-else-if="record.state==='confirmed'">
                        <a-space v-if="can(permissionCode.sampleLocationUpdate) && !workspace.blind && !sample.archivedAt">
                          <a-select style="width:120px" placeholder="货位待补" v-model:value="targets[record.id]" :options="shelves.filter(row=>row.enabled!==false).map(row=>({ value:row.id,label:row.name }))" />
                          <a-button :disabled="!!busy || !targets[record.id]" @click="inventory('assignShelf',{ receiptBatchId:record.id, version:record.version, shelfId:targets[record.id] })">补货位</a-button>
                        </a-space>
                        <span v-else>货位待补</span>
                      </template>
                      <span v-else>—</span>
                    </template>
                    <template v-else-if="column.key === 'evidence'"><a-button v-for="(file,i) in record.evidenceFiles" :key="file" type="link" @click="downloadAttachment(file)">凭证 {{i+1}}</a-button></template>
                    <template v-else-if="column.key === 'receivedAt'">{{ formatSampleTime(record.receivedAt) }}</template>
                  </template>
                </a-table>
                <a-modal :open="!!inspecting" title="寄样质检" @cancel="inspecting=undefined" @ok="submitInspection" :confirm-loading="busy==='inspect'" :ok-button-props="{disabled: !outcome || (outcome!=='passed' && !reason.trim())}">
                  <a-form v-if="inspecting" layout="vertical">
                    <p>{{ inspecting.id }} · 实收 {{ inspecting.quantity }} 件</p>
                    <a-form-item label="结果" required>
                      <a-radio-group v-model:value="outcome">
                        <a-radio value="passed">合格</a-radio><a-radio value="failed">不合格</a-radio>
                        <a-radio v-if="inspecting.inspections.at(-1)?.outcome==='failed'" value="closed">关单，不入库</a-radio>
                      </a-radio-group>
                    </a-form-item>
                    <a-upload :before-upload="file => evidence(file, inspectionFiles)" :show-upload-list="false" accept="image/jpeg,image/png,image/webp,application/pdf"><a-button :loading="busy==='upload'">照片或报告（选填，已传 {{ inspectionFiles.length }} 个）</a-button></a-upload>
                    <a-form-item label="原因或备注" :required="outcome!=='passed'"><a-textarea v-model:value="reason" :maxlength="500" /></a-form-item>
                  </a-form>
                </a-modal>
              </a-card>
              <sample-preparation v-if="preparationVisible && !workspace.blind" :key="'preparation-'+sample.id" :sample-id="sample.id" />
              <premeeting-forms v-if="premeetingVisible && !workspace.blind" :key="sample.id" :sample-id="sample.id" :writable="can(permissionCode.sampleRecordUpdate) && !sample.archivedAt" />
              <a-card :bordered="false" class="work-card">
                <div class="panel-title"><div><h3>附件信息</h3><p>{{ workspace.attachments.length }} 个样品资料附件</p></div></div>
                <a-empty v-if="!workspace.attachments.length" description="暂无附件" />
                <div v-for="file in workspace.attachments" :key="file.id" class="attachment-row">
                  <a-tag>{{ file.kind === 'qualification' ? '资质' : file.kind === 'receipt' ? '收样凭证' : '资料' }}</a-tag><code>{{ file.fileId }}</code>
                  <a-button type="link" @click="downloadAttachment(file.fileId)">查看</a-button>
                </div>
              </a-card>
            </div>
          </div>
        </template>
        <sample-editor v-if="editing && sample" :key="editorKey" :sample="sample" :shelves="shelves" :categories="categories" :suppliers="suppliers"
          @saved="saved" @close="editing = false" />
      </template>
    </div>`,
});
