import { computed, defineComponent, nextTick, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { transitionSample } from './sample-transition.ts';
import { message } from 'ant-design-vue';
import {
  receiptQr,
  intakeRows,
  type IntakeRow,
  permissionCode,
  preparationLabels,
  sampleReviewLabels,
} from '@senche/constants';
import { ApiError, request, uploadAttachment } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import { batchStatus, inboundBlocker } from '../pending-receipts.ts';
import { samplePages } from '../sample-pages.ts';
import type {
  Option,
  Page,
  Sample,
  Receipt,
  SampleWorkspace,
  WorkflowAction,
  WorkflowView,
} from '../model.ts';
import { statusColor, statusLabel } from '../model.ts';
import { displaySampleStatus, formatSampleTime, workflowActionLabels } from '../sample-format.ts';
import PageHeader from '../components/page-header.ts';
import FlowCanvas from '../components/flow-canvas.ts';
import SamplePreparation from '../components/sample-preparation.ts';
import X6FlowCanvas, { type X6Node } from '../components/x6-flow-canvas.ts';
import SampleTimeline from '../components/sample-timeline.ts';
import SampleWorkflowForm from '../components/sample-workflow-form.ts';
import SampleEditor from './sample-editor.ts';

export default defineComponent({
  components: {
    PageHeader,
    X6FlowCanvas,
    FlowCanvas,
    SamplePreparation,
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
    const timelinePage = ref(1);
    const confirm = reactive({
      receiptBatchId: undefined as string | undefined,
      shelfId: undefined as string | undefined,
      manufacturedOn: '',
      expiresOn: '',
    });
    const sampleId = computed(() => (typeof route.params.id === 'string' ? route.params.id : ''));
    const sample = computed(() => workspace.value?.sample);
    const x6Nodes = computed<X6Node[]>(
      () =>
        workspace.value?.flow.nodes.map((node) => ({
          ...node,
          node_key: node.key,
          stage_code: node.key,
          assignee_policy: node.assigneePolicy ?? { kind: 'owner' },
          allowed_actions: node.allowedActions ?? [],
          field_permissions: {},
        })) ?? [],
    );
    const pendingBatches = computed(
      () =>
        workspace.value?.batches.filter((batch) => ['pending', 'late'].includes(batch.state)) ?? [],
    );
    const can = session.can;
    const view = ref('task');
    const canViewPreparation = computed(
      () =>
        !workspace.value?.blind &&
        sample.value?.reviewStatus === 'approved' &&
        ['N4_CONFIRM_MEETING', 'N5_PRODUCT_MEETING'].includes(sample.value.selectionStage ?? '') &&
        session.state.profile?.roleIds.some((id) =>
          ['warehouse_manager', 'internal_buyer', 'super_admin'].includes(id),
        ),
    );
    watch(canViewPreparation, (available) => {
      if (!available && view.value === 'prep') view.value = 'task';
    });
    watch(
      () => workspace.value?.blind,
      (blind) => {
        if (blind && view.value === 'files') view.value = 'task';
      },
    );
    const stockAction = ref('');
    const stockActions = computed(() => {
      const row = sample.value;
      if (!row || row.archivedAt || workspace.value?.blind) return [];
      const actions = [];
      if (pendingBatches.value.length && can(permissionCode.inboundConfirm))
        actions.push({ value: 'confirm', label: '确认入库' });
      if (can(permissionCode.inboundReceive)) actions.push({ value: 'receive', label: '登记收样' });
      if (can(permissionCode.inboundClaim)) actions.push({ value: 'claim', label: '认领快递' });
      if (row.stockByShelf?.length && can(permissionCode.sampleLocationUpdate))
        actions.push({ value: 'move', label: '移库' });
      if (
        can(permissionCode.inboundReceive) &&
        row.remainingQuantity &&
        row.remainingQuantity > 0 &&
        !row.shortClose
      )
        actions.push({ value: 'close', label: '短收结案' });
      return actions;
    });
    watch(stockActions, (options) => {
      if (!options.some((o) => o.value === stockAction.value))
        stockAction.value = options[0]?.value ?? '';
      if (!options.length && view.value === 'inventory') view.value = 'info';
    });
    watch(
      () => route.hash,
      (hash) => {
        if (hash === '#inventory' && stockActions.value.length) view.value = 'inventory';
      },
    );
    const workflowUsers = computed(() => {
      if (users.value.length || workspace.value?.blind) return users.value;
      const current = sample.value;
      return current?.ownerId
        ? [{ id: current.ownerId, name: current.ownerName || current.ownerId }]
        : [];
    });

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
    let readId = 0;
    async function loadWorkflow(nodeKey?: string) {
      if (!sampleId.value) return;
      const current = revision;
      const read = ++readId;
      workflowLoading.value = true;
      workflowError.value = '';
      try {
        const data = await request<WorkflowView | null>(`samples/${sampleId.value}/workflow`, {
          params: { nodeKey },
        });
        if (current === revision && read === readId) workflow.value = data ?? undefined;
      } catch (cause) {
        if (current === revision && read === readId) {
          workflow.value = undefined;
          workflowError.value = cause instanceof Error ? cause.message : '当前节点表单加载失败';
        }
      } finally {
        if (current === revision && read === readId) workflowLoading.value = false;
      }
    }
    async function refresh() {
      const results = await Promise.allSettled([loadWorkspace(), loadWorkflow()]);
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
      actionType: WorkflowAction;
      payload: Record<string, unknown>;
      comment?: string;
    }) {
      if (busy.value || workflowLoading.value || !workflow.value) return;
      const current = revision;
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
        if (current !== revision) return;
        message.success(
          input.actionType === 'approve'
            ? '审批结果已保存'
            : workflowActionLabels[input.actionType] + '成功',
        );
        await initialLoad();
      } catch (cause) {
        if (current === revision) await operationFailed(cause, '流程操作失败');
      } finally {
        if (current === revision) busy.value = '';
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
    async function evidence(file: File) {
      if (busy.value || receive.evidenceFiles.length >= 12) return false;
      busy.value = 'upload';
      const current = revision;
      try {
        const key = await uploadAttachment(file);
        if (current === revision) receive.evidenceFiles.push(key);
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '凭证上传失败');
      } finally {
        if (current === revision) busy.value = '';
      }
      return false;
    }
    async function inventory(
      action: 'inspect' | 'review' | 'receive' | 'confirm' | 'move' | 'shortClose' | 'claim',
      body: object,
    ) {
      if (busy.value || !sample.value) return;
      const current = revision;
      const path = {
        inspect: 'inbound/inspect',
        review: 'inbound/submit-review',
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
            inspect: '已保存质检结果',
            review: '已提交审核',
            receive: '已登记收样',
            confirm: '已确认入库',
            move: '移库完成',
            shortClose: '短收已结案',
            claim: '已认领快递',
          }[action],
        );
        inspection.value = undefined;
        if (action === 'receive') Object.assign(receive, newReceipt());
        if (action === 'claim') claimOpen.value = false;
        if (action === 'move') resetMove();
        if (action === 'shortClose') closureReason.value = '';
        if (path) {
          confirmSubmitted.value = false;
          Object.assign(confirm, {
            receiptBatchId: action === 'confirm' ? undefined : result.id,
            shelfId: undefined,
            manufacturedOn: '',
            expiresOn: '',
          });
        }
        await initialLoad();
        if (
          current === revision &&
          (action === 'receive' || action === 'claim') &&
          stockActions.value.some((o) => o.value === 'confirm')
        )
          stockAction.value = 'confirm';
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
    const confirmBlocker = computed(() =>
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
      if (!batch || confirmBlocker.value || Object.keys(confirmErrors.value).length) return;
      return inventory('confirm', {
        receiptBatchId: batch.id,
        version: batch.version,
        shelfId: confirm.shelfId,
        manufacturedOn: confirm.manufacturedOn || undefined,
        expiresOn: confirm.expiresOn || undefined,
      });
    }
    const checklist = computed(() =>
      sample.value?.intake && !workspace.value?.blind
        ? intakeRows(sample.value.intake, sample.value.reviewStatus)
        : [],
    );
    const inspection = ref<Receipt>();
    const outcome = ref('');
    const reason = ref('');
    async function intakeAction(row: IntakeRow) {
      const current = sample.value;
      if (!current || busy.value) return;
      if (row.action === 'edit') return edit();
      if (row.action === 'submit')
        return inventory('review', { sampleId: current.id, version: current.version });
      if (row.action === 'inspect') {
        inspection.value = pendingBatches.value.find((b) => b.id === row.batchId);
        outcome.value = reason.value = '';
        return;
      }
      if (row.action === 'form') {
        view.value = 'task';
        if (!row.form?.formVersionId) await loadWorkflow(row.form?.nodeKey);
      } else if (row.action === 'receive' || row.action === 'confirm') {
        view.value = 'inventory';
        stockAction.value = row.action;
        Object.assign(confirm, {
          receiptBatchId: row.batchId,
          shelfId: undefined,
          manufacturedOn: '',
          expiresOn: '',
        });
      }
      await nextTick();
      const target =
        row.form?.formVersionId &&
        document.getElementById('bound-' + row.form.taskId + '-' + row.form.formVersionId);
      (target || document.getElementById('inventory'))?.scrollIntoView({ block: 'start' });
    }
    function inspect() {
      const batch = inspection.value;
      if (!batch || !outcome.value || (outcome.value !== 'passed' && !reason.value.trim())) return;
      return inventory('inspect', {
        receiptBatchId: batch.id,
        version: batch.version,
        outcome: outcome.value,
        reason: outcome.value === 'passed' ? undefined : reason.value.trim(),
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
        inspection.value = undefined;
        view.value = 'task';
        stockAction.value = '';
        selected.value = undefined;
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
            if (sampleId.value !== id) return;
            if (
              stockActions.value.length &&
              (route.hash === '#inventory' || sample.value?.selectionStage === 'N2_WAREHOUSE_IN')
            )
              view.value = 'inventory';
            else if (!workflow.value && !workflowError.value) view.value = 'info';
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
      checklist,
      intakeAction,
      inspection,
      reason,
      outcome,
      inspect,
      attachmentLabels: computed(() => {
        let position = 0,
          documentIndex = 0;
        return workspace.value?.attachments.map((file) => {
          if (file.kind === 'document')
            return sample.value?.material?.documents?.[documentIndex++]?.name || '办公附件';
          if (file.kind === 'product')
            return sample.value?.material?.photoKinds?.[position++] || '未分类图片';
          return file.kind === 'qualification'
            ? '资质'
            : file.kind === 'receipt'
              ? '收样凭证'
              : '资料';
        });
      }),
      x6Nodes,
      workflow,
      loading,
      workflowLoading,
      loadWorkflow,
      canViewPreparation,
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
      confirmErrors,
      confirmBlocker,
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
      view,
      stockAction,
      stockActions,
      submitConfirm,
      transition,
      edit,
      saved,
      downloadAttachment,
      preparationLabels,
      sampleReviewLabels,
      statusColor,
      statusLabel,
      batchStatus,
      displaySampleStatus,
      formatSampleTime,
      receiptQr,
      batchColumns: [
        { title: '批次', key: 'id', width: 210 },
        { title: '数量', key: 'quantity', width: 70 },
        { title: '状态', key: 'state', width: 110 },
        { title: '入库货位', key: 'shelf', width: 120 },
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
        <page-header kicker="SAMPLE DETAIL" :title="sample?.name || '样品详情'" :description="sample ? (sample.productCode || sample.code) : ''">
          <a-popover v-if="sample && !denied" trigger="click" title="样品二维码">
            <template #content><a-qrcode :value="sample.qrCode || sample.productCode || sample.code" :size="192" /></template>
            <a-button>样品二维码</a-button>
          </a-popover>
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
          <a-card v-if="checklist.length" :bordered="false" size="small" title="入库前准备">
            <template #extra><a-tag color="blue">{{sample.intake.label}}</a-tag></template>
            <a-list size="small" :data-source="checklist">
              <template #renderItem="{item}">
                <a-list-item>
                  <a-space wrap><strong>{{item.title}}</strong><a-tag :color="item.done ? 'green' : 'orange'">{{item.status}}</a-tag></a-space>
                  <template #actions v-if="item.action"><a-button type="link" size="small" :disabled="!!busy || loading || workflowLoading" @click="intakeAction(item)">{{item.button}}</a-button></template>
                </a-list-item>
              </template>
            </a-list>
          </a-card>
          <a-modal :open="!!inspection" :title="'寄样质检 · ' + inspection?.id.slice(-8) + ' · ' + inspection?.quantity + ' 件'"
            @cancel="inspection=undefined" ok-text="保存质检结果" :confirm-loading="busy==='inspect'" @ok="inspect"
            :ok-button-props="{disabled:!outcome || (outcome!=='passed' && !reason.trim())}">
            <a-form layout="vertical">
              <a-form-item label="质检结果" required><a-radio-group v-model:value="outcome">
                <a-radio value="passed">合格</a-radio><a-radio value="failed">不合格</a-radio>
                <a-radio v-if="inspection?.inspections?.at(-1)?.outcome==='failed'" value="closed">关单</a-radio>
              </a-radio-group></a-form-item>
              <a-form-item v-if="outcome && outcome!=='passed'" label="原因" required><a-textarea v-model:value="reason" :maxlength="500"/></a-form-item>
            </a-form>
          </a-modal>
          <a-card :bordered="false" class="flow-card">
            <div class="panel-title"><div><h3>选品进度</h3></div>
              <a-space class="flow-legend"><a-tag color="green">已完成</a-tag><a-tag color="blue">当前阶段</a-tag><a-tag>未到达</a-tag></a-space>
            </div>
            <flow-canvas v-if="sample.selectionStage" readonly :completed-nodes="workspace.flow.completedNodes" :nodes="x6Nodes" :transitions="workspace.flow.transitions" />
            <x6-flow-canvas v-else readonly :nodes="x6Nodes" :transitions="workspace.flow.transitions" />
          </a-card>
          <div class="sample-detail-grid">
            <a-card :bordered="false" class="timeline-card">
              <div class="panel-title"><div><h3>操作记录</h3></div></div>
              <div class="timeline-scroll" tabindex="0" role="region" aria-label="操作记录" :key="timelinePage"><sample-timeline :events="workspace.timeline.slice((timelinePage-1)*30,timelinePage*30)" /></div>
              <a-pagination v-if="workspace.timeline.length>30" simple v-model:current="timelinePage" :page-size="30" :total="workspace.timeline.length" />
            </a-card>
            <div class="sample-detail-main">
              <a-card :bordered="false" class="work-card" id="inventory">
              <a-tabs v-model:activeKey="view">
                <a-tab-pane key="task" tab="当前任务">
                  <a-spin :spinning="workflowLoading && !workflow">
                <a-space v-if="workflow?.activeNodes?.length > 1" class="task-choices" wrap>
                  <a-button v-for="task in workflow.activeNodes" :key="task.nodeKey" :type="task.nodeKey===workflow.nodeKey?'primary':'default'" :disabled="!!busy || workflowLoading" @click="loadWorkflow(task.nodeKey)">{{task.title}}{{task.status==="ready" ? " · 已完成" : ""}}</a-button>
                </a-space>
                <a-button v-if="sample.selectionStage==='N2_WAREHOUSE_IN' && stockActions.length && !sample.intake?.forms?.length" type="primary" @click="view='inventory'">办理收样与入库</a-button>
                <a-alert v-else-if="workflowError"  type="warning" show-icon :message="workflowError" />
                <sample-workflow-form v-else-if="workflow" :sample-id="sampleId" :workflow="workflow"
                  :categories="categories" :shelves="shelves" :suppliers="suppliers" :users="workflowUsers" :busy="!!busy || workflowLoading" @run="runWorkflow" />
                <a-empty v-else description="暂无待办任务" />
                  </a-spin>
                </a-tab-pane>
                <a-tab-pane key="info" tab="样品信息">
                <div class="panel-title"><div><h3>基础信息</h3></div>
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
                  <a-descriptions-item v-if="sample.reviewStatus" label="样品审核">{{sampleReviewLabels[sample.reviewStatus]}}</a-descriptions-item>
                  <a-descriptions-item v-if="sample.selectionLabel" label="选品进度">{{sample.selectionLabel}}</a-descriptions-item>
                  <a-descriptions-item v-else-if="sample.preparationStatus" label="选品进度">{{preparationLabels[sample.preparationStatus]}}</a-descriptions-item>
                  <a-descriptions-item label="收样状态"><a-tag :color="statusColor[displaySampleStatus(sample)]">{{ statusLabel[displaySampleStatus(sample)] || displaySampleStatus(sample) }}</a-tag></a-descriptions-item>
                  <a-descriptions-item v-if="sample.inventoryStatus" label="库存状态">{{statusLabel[sample.inventoryStatus]}}</a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind" label="负责人">{{ sample.ownerName || sample.ownerId || '—' }}</a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind" label="供应商">{{ sample.supplier || sample.supplierId || '—' }}</a-descriptions-item>
                  <a-descriptions-item label="申报 / 实收 / 待收">{{ sample.expectedQuantity ?? '—' }} / {{ sample.actualReceivedQuantity ?? '—' }} / {{ sample.remainingQuantity ?? '—' }}</a-descriptions-item>
                  <a-descriptions-item label="待入库 / 隔离">{{ sample.pendingInboundQuantity ?? '—' }} / {{ sample.quarantinedQuantity ?? '—' }}</a-descriptions-item>
                  <a-descriptions-item label="累计入库 / 当前在库">{{ sample.stockedQuantity ?? '—' }} / {{ sample.stockByShelf?.reduce((sum,row)=>sum+row.quantity,0) ?? '—' }}</a-descriptions-item>
                  <a-descriptions-item label="当前货位"><a-tag v-for="row in sample.stockByShelf" :key="row.shelfId">{{ shelfName(row.shelfId) }} · {{row.quantity}} 件</a-tag><span v-if="!sample.stockByShelf?.length">—</span></a-descriptions-item>
                  <a-descriptions-item v-if="sample.shortClose" label="短收结案" :span="2">{{formatSampleTime(sample.shortClose.closedAt)}} · 历史差额 {{sample.shortClose.gap}} 件 · {{sample.shortClose.reason}}</a-descriptions-item>
                  <a-descriptions-item label="提报方式">{{ sample.deliveryMode === 'courier' ? '快递寄样' : '现场提报' }}</a-descriptions-item>
                  <a-descriptions-item label="更新时间">{{ formatSampleTime(sample.updatedAt) }}</a-descriptions-item>
                  <a-descriptions-item label="标签"><a-tag v-for="tag in sample.tags" :key="tag">{{ tag }}</a-tag><span v-if="!sample.tags?.length">—</span></a-descriptions-item>
                  <a-descriptions-item label="核实状态">{{ sample.verified ? '已核实' : '未核实' }}</a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind && sample.material?.parameters" label="产品参数" :span="2">{{ sample.material.parameters }}</a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind && sample.material?.notes" label="补充说明" :span="2">{{ sample.material.notes }}</a-descriptions-item>
                </a-descriptions>
                </a-tab-pane>
                <a-tab-pane v-if="canViewPreparation" key="prep" tab="会前资料">
              <sample-preparation :key="sampleId+sample.selectionStage" :sample-id="sampleId" :selection-stage="sample.selectionStage" />
                </a-tab-pane>
                <a-tab-pane v-if="stockActions.length" key="inventory" tab="收样与库存">
                  <a-radio-group v-model:value="stockAction" :options="stockActions" option-type="button" button-style="solid" :disabled="!!busy" />
                <div v-if="stockAction === 'receive'" class="stock-form">

                  <a-form layout="vertical" class="form-grid" @submit.prevent="submitReceive">
                    <a-form-item label="实收件数" required><a-input-number v-model:value="receive.quantity" :min="1" :max="10000" /></a-form-item>
                    <a-form-item label="到货状态"><a-select v-model:value="receive.state" :options="[{ value: 'pending', label: '已收样待质检' }, { value: 'late', label: '补到待上架' }, { value: 'quarantined', label: '异常隔离' }]" /></a-form-item>
                    <a-form-item label="运单"><a-input v-model:value="receive.trackingNumber" :placeholder="sample.trackingNumber||'选填'" /></a-form-item>
                    <a-upload :show-upload-list="false" :before-upload="evidence" accept="image/jpeg,image/png,image/webp,application/pdf"><a-button :loading="busy==='upload'">上传凭证 ({{ receive.evidenceFiles.length }})</a-button></a-upload>
                    <a-form-item label="备注"><a-input v-model:value="receive.note" :maxlength="500" /></a-form-item>
                    <a-button type="primary" html-type="submit" :loading="busy === 'receive'">登记收样</a-button>
                  </a-form>
                </div>
                <div v-if="stockAction === 'confirm'" class="stock-form">

                  <a-alert v-if="workspace.missingFields?.length" type="warning" :message="'请先补齐 '+workspace.missingFields.join('、')" />
                  <a-alert v-if="confirmBlocker" type="warning" :message="confirmBlocker" />
                  <a-form layout="vertical" class="form-grid" @submit.prevent="submitConfirm">
                    <a-form-item :help="confirmErrors.receiptBatchId" :validate-status="confirmErrors.receiptBatchId ? 'error' : undefined" label="收样批次" required><a-select v-model:value="confirm.receiptBatchId"  @change="confirm.manufacturedOn=confirm.expiresOn=''" :options="pendingBatches.map(row => ({ value: row.id, label: batchStatus(row)+' · '+row.quantity+' 件 · '+formatSampleTime(row.receivedAt)+' · '+row.id.slice(-8) }))" /></a-form-item>
                    <a-form-item :help="confirmErrors.shelfId" :validate-status="confirmErrors.shelfId ? 'error' : undefined" label="目标货位"><a-select allow-clear v-model:value="confirm.shelfId" :options="shelves.filter(row=>row.enabled!==false).map(row => ({ value: row.id, label: row.name }))" placeholder="可稍后补录货位" /><a-alert v-if="!confirm.shelfId" type="warning" message="未分配货位，件数仍计入总库存" /></a-form-item>
                    <a-form-item :help="confirmErrors.manufacturedOn" :validate-status="confirmErrors.manufacturedOn ? 'error' : undefined" label="生产日期"><a-input v-model:value="confirm.manufacturedOn" type="date" /></a-form-item>
                    <a-form-item :help="confirmErrors.expiresOn" :validate-status="confirmErrors.expiresOn ? 'error' : undefined" label="到期日期"><a-input v-model:value="confirm.expiresOn" type="date" /></a-form-item>
                    <a-button type="primary" html-type="submit" :disabled="!!confirmBlocker || !!workspace.missingFields?.length || sample.intake?.ready===false || !confirm.receiptBatchId" :loading="busy === 'confirm'">{{sample.reviewStatus === 'pending' ? '通过并入库' : '确认本批入库'}}</a-button>
                  </a-form>
                </div>
                <div v-if="stockAction === 'claim'" class="stock-form">
                  <a-button @click="findParcels">查找待认领快递</a-button>
                  <a-modal v-model:open="claimOpen" title="认领并关联当前样品" :footer="null">
                    <a-input-search v-model:value="tracking" placeholder="按运单号查询" @search="findParcels" />
                    <a-list :data-source="parcels" :pagination="{pageSize:8}">
                      <template #renderItem="{item}"><a-list-item>{{item.tracking_number}} · {{item.quantity}} 件
                        <a-button type="link" :disabled="!!busy" @click="inventory('claim',{sampleId,receiptBatchId:item.id,version:item.version})">认领</a-button>
                      </a-list-item></template>
                    </a-list>
                  </a-modal>
                </div>
                <div v-if="stockAction === 'close'" class="stock-form">
                  <h4>短收结案 · 差额 {{sample.remainingQuantity}} 件</h4>
                  <a-space><a-input v-model:value="closureReason" :maxlength="200" placeholder="填写结案原因" />
                    <a-button :disabled="!closureReason.trim()" :loading="busy==='shortClose'" @click="inventory('shortClose',{shortClose:{reason:closureReason,actualReceivedQuantity:sample.actualReceivedQuantity}})">确认按实收结案</a-button>
                  </a-space>
                </div>
                <div v-if="stockAction === 'move'" class="stock-form">
                  <h4>选择要移动的实物</h4>
                  <a-form layout="vertical" class="form-grid" @submit.prevent="inventory('move',{move})">
                    <a-form-item label="来源"><a-select v-model:value="move.fromShelfId" @change="loadUnits" :options="sample.stockByShelf.map(row=>({value:row.shelfId,label:shelfName(row.shelfId)+' · '+row.quantity+' 件'}))" /></a-form-item>
                    <a-form-item label="实物"><a-select v-model:value="move.unitIds" mode="multiple" :max-tag-count="2" show-search option-filter-prop="label" :options="units.map(row=>({value:row.id,label:row.name}))" /></a-form-item>
                    <a-form-item label="目标"><a-select v-model:value="move.shelfId" :options="shelves.filter(row=>row.id!==move.fromShelfId&&row.enabled!==false).map(row=>({value:row.id,label:row.name}))" /></a-form-item>
                    <a-button html-type="submit" :loading="busy==='move'" :disabled="!move.unitIds.length||!move.shelfId">移库 {{move.unitIds.length}} 件</a-button>
                  </a-form>
                </div>
                </a-tab-pane>
                <a-tab-pane key="batches" :tab="'收样批次 (' + workspace.batches.length + ')'">
                <a-table :columns="batchColumns" :data-source="workspace.batches" :pagination="false" :scroll="{ x: 720 }" size="small" row-key="id">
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
                </a-tab-pane>
                <a-tab-pane v-if="!workspace.blind" key="files" :tab="'附件 (' + workspace.attachments.length + ')'">
                  <a-empty v-if="!workspace.attachments.length" description="暂无附件" />
                  <div v-for="(file, i) in workspace.attachments" :key="file.id" class="attachment-row">
                    <a-tag>{{ attachmentLabels[i] }}</a-tag><span>附件 {{i+1}}</span>
                    <a-button type="link" @click="downloadAttachment(file.fileId)">查看</a-button>
                  </div>
                </a-tab-pane>
              </a-tabs>
              </a-card>
            </div>
          </div>
        </template>
        <sample-editor v-if="editing && sample" :key="editorKey" :sample="sample" :shelves="shelves" :categories="categories" :suppliers="suppliers"
          @saved="saved" @close="editing = false" />
      </template>
    </div>`,
});
