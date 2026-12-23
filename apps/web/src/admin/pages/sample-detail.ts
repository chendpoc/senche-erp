import SampleExport from '../components/sample-export.ts';
import DossierDetail from '../components/dossier-detail.ts';
import { dossier, type Detail } from '../dossier.ts';
import { computed, defineComponent, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { transitionSample } from './sample-transition.ts';
import { message } from 'ant-design-vue';
import {
  receiptQr,
  officeMime,
  intakeRows,
  type IntakeRow,
  type BatchFormTemplate,
  permissionCode,
  preparationLabels,
  sampleReviewLabels,
  sampleListStage,
} from '@senche/constants';
import { ApiError, download, request, uploadAttachment } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import { canRetryWorkflowRead, workflowVersionConflict } from '@senche/utils/workflow-stage';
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
import SampleTimeline from '../components/sample-timeline.ts';
import BatchFields from '../components/batch-fields.ts';
import SampleStageOverview from '../components/sample-stage-overview.ts';
import SampleWorkflowForm from '../components/sample-workflow-form.ts';
import SampleEditor from './sample-editor.ts';
import { informationTabs, primaryInformationTab } from '../sample-information-tabs.ts';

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
      workflow = ref<WorkflowView>(),
      loading = ref(false),
      workflowLoading = ref(false),
      recoverDraft = ref(false),
      retryDraft = ref(false),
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
    const newFields = () => ({
      formValues: {} as Record<string, unknown>,
      evidenceFiles: [] as string[],
    });
    const inspectionFields = reactive(newFields());
    const fileNames = reactive<Record<string, string>>({});
    const newReceipt = () => ({
      quantity: 1,
      state: 'pending',
      note: '',
      trackingNumber: '',
      ...newFields(),
    });
    const receive = reactive(newReceipt());
    const closureReason = ref(''),
      units = ref<Option[]>([]);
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
    const unplaced = computed(
      () =>
        workspace.value?.batches.filter(
          (batch) => batch.state === 'confirmed' && !batch.shelfId && !batch.assignedShelfId,
        ) ?? [],
    );
    const unplacedCount = computed(() =>
      Math.max(
        0,
        (sample.value?.currentStockQuantity ?? 0) -
          (sample.value?.stockByShelf ?? []).reduce((sum, row) => sum + row.quantity, 0),
      ),
    );
    const placement = reactive<{ batchId?: string; shelfId?: string }>({});
    const targetBatch = computed(() => unplaced.value.find((row) => row.id === placement.batchId));
    const pendingBatches = computed(
      () =>
        workspace.value?.batches.filter((batch) => ['pending', 'late'].includes(batch.state)) ?? [],
    );
    const can = session.can;
    const record = ref<Detail>();
    const view = ref('basic');
    const workflowEdit = ref(false);
    const recordView = computed(() => {
      const w = workflow.value;
      const key = 'info_' + view.value;
      const fields = w?.records?.[key];
      if (!w || !fields || workspace.value?.blind) return;
      return {
        ...w,
        nodeKey: key,
        fields,
        allowedActions: ['update'] as WorkflowAction[],
        history: [],
        boundForms: [],
        activeNodes: [],
        title: '编辑资料',
      };
    });
    function goToRecord() {
      view.value = workflow.value?.nodeKey === 'N3_SAMPLE_AUDIT' ? 'qualification' : 'pricing';
      void nextTick(() =>
        document.getElementById('editable-record')?.scrollIntoView({ block: 'center' }),
      );
    }
    const selectedBound = ref('');
    const dataTabs = computed(() =>
      informationTabs(workflow.value).map((tab) => ({
        ...tab,
        nodes: tab.nodes.map((node) => ({
          ...node,
          overview: workflow.value?.overview
            ? {
                ...workflow.value.overview,
                infos: workflow.value.overview.infos.filter((n) => n.id === node.key),
              }
            : undefined,
        })),
      })),
    );
    const boundTab = (form: { taskId?: string; formVersionId?: string }) =>
      'form:' + form.taskId + ':' + form.formVersionId;
    const inlineWorkflow = computed(() => {
      if (!workflow.value) return;
      if (!selectedBound.value) return workflow.value;
      const b = workflow.value.boundForms?.find((form) => boundTab(form) === selectedBound.value);
      return (
        b &&
        ({
          ...b,
          shared: true,
          instanceId: workflow.value.instanceId,
          sampleId: sampleId.value,
          expectedVersion: workflow.value.expectedVersion,
        } as WorkflowView)
      );
    });
    function openBound(form: { taskId?: string; formVersionId?: string }) {
      selectedBound.value = boundTab(form);
      workflowEdit.value = true;
    }
    function boundForTab(key: string) {
      return (
        workflow.value?.boundForms?.filter(
          (form) => primaryInformationTab(form.nodeKey, workflow.value?.overview) === key,
        ) ?? []
      );
    }
    function closeWorkflow() {
      workflowEdit.value = false;
      selectedBound.value = '';
    }
    watch(dataTabs, (tabs) => {
      if (!tabs.some((tab) => tab.key === view.value)) view.value = 'basic';
    });
    const stockAction = ref('');
    const stockActions = computed(() => {
      const row = sample.value;
      if (!row || row.archivedAt || workspace.value?.blind) return [];
      const actions = [];
      if (pendingBatches.value.length && can(permissionCode.inboundConfirm))
        actions.push({ value: 'confirm', label: '确认入库' });
      if (can(permissionCode.inboundReceive)) actions.push({ value: 'receive', label: '登记收样' });
      if (
        !record.value &&
        unplacedCount.value &&
        unplaced.value.length &&
        can(permissionCode.sampleLocationUpdate)
      )
        actions.push({ value: 'assign', label: '补货位' });
      if (
        (row.stockByShelf?.length || (record.value && unplaced.value.length)) &&
        can(permissionCode.sampleLocationUpdate)
      )
        actions.push({ value: 'move', label: '移库' });
      if (
        !record.value &&
        can(permissionCode.inboundReceive) &&
        row.remainingQuantity &&
        row.remainingQuantity > 0 &&
        !row.shortClose
      )
        actions.push({ value: 'close', label: '短收结案' });
      return actions;
    });
    watch(stockActions, (options) => {
      if (!options.some((o) => o.value === stockAction.value)) stockAction.value = '';
    });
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
    async function loadWorkspace(keepOnFailure = false, includeRecord = false) {
      if (!sampleId.value) return;
      const current = revision;
      loading.value = true;
      denied.value = false;
      workspaceError.value = '';
      try {
        const [data, detail] = await Promise.all([
          request<SampleWorkspace>(`samples/${sampleId.value}/workspace`),
          includeRecord ? dossier<Detail>(sampleId.value, 'detail') : undefined,
        ]);
        if (current !== revision) return;
        if (includeRecord) record.value = detail?.enabled ? detail : undefined;
        workspace.value = data;
        placement.batchId = unplaced.value[0]?.id;
        placement.shelfId = undefined;
        resetMove();
        timelinePage.value = 1;
        if (data.sample.shortClose && receive.state === 'pending') receive.state = 'late';
        if (!pendingBatches.value.some((batch) => batch.id === confirm.receiptBatchId))
          confirm.receiptBatchId = pendingBatches.value[0]?.id;
      } catch (cause) {
        if (current === revision) {
          denied.value = cause instanceof ApiError && [401, 403, 404].includes(cause.status);
          if (denied.value) workflow.value = undefined;
          else if (keepOnFailure) throw cause;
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
    async function loadWorkflow(nodeKey?: string, recover = false) {
      if (!sampleId.value) return;
      const current = revision;
      const read = ++readId;
      workflowLoading.value = true;
      workflowError.value = '';
      try {
        const data = await request<WorkflowView | null>(`samples/${sampleId.value}/workflow`, {
          params: { nodeKey, overview: 1 },
        });
        if (current === revision && read === readId) {
          retryDraft.value = false;
          recoverDraft.value = recover;
          workflow.value = data ?? undefined;
          if (
            recover &&
            !data?.allowedActions.length &&
            !data?.boundForms?.some((b) => b.allowedActions.length)
          )
            message.warning('任务已变更，请查看当前进度');
        }
      } catch (cause) {
        if (current === revision && read === readId) {
          if (recover && cause instanceof ApiError && canRetryWorkflowRead(cause)) {
            retryDraft.value = true;
            return;
          }
          retryDraft.value = false;
          workflow.value = undefined;
          workflowError.value = cause instanceof Error ? cause.message : '当前节点表单加载失败';
        }
      } finally {
        if (current === revision && read === readId) {
          workflowLoading.value = false;
        }
      }
    }
    async function handleStage(key: string) {
      if (
        busy.value ||
        workflowLoading.value ||
        !dataTabs.value.some((tab) => tab.nodes.some((node) => node.key === key && node.selectable))
      )
        return;
      const current = revision;
      await loadWorkflow(key);
      if (current === revision && workflow.value?.nodeKey === key) {
        selectedBound.value = '';
        workflowEdit.value = true;
      }
    }
    async function refreshDraft() {
      if (!workflow.value || workflowLoading.value) return;
      const current = revision;
      await loadWorkflow(workflow.value.nodeKey, true);
      if (current !== revision || retryDraft.value) return;
      try {
        await loadWorkspace(true);
      } catch {
        if (current === revision && !denied.value)
          message.warning('样品信息加载失败，请刷新后重试');
      }
    }
    async function clearRevokedWorkflow() {
      closeWorkflow();
      workflow.value = undefined;
      retryDraft.value = false;
      await initialLoad();
      message.warning('办理权限已变化，请查看当前任务');
    }
    async function reloadRecord() {
      const token = revision;
      try {
        const next = await dossier<Detail>(sampleId.value, 'detail');
        if (token === revision && next.enabled) record.value = next;
      } catch {
        message.warning('已提交，请刷新查看最新资料');
      }
    }
    async function refresh() {
      const token = revision;
      await loadWorkspace(false, true);
      if (token === revision && !record.value) await loadWorkflow();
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
        closeWorkflow();
        await initialLoad();
      } catch (cause) {
        if (current !== revision) return;
        if (workflowVersionConflict(cause)) await refreshDraft();
        else if (cause instanceof ApiError && [401, 403, 404].includes(cause.status))
          await clearRevokedWorkflow();
        else await operationFailed(cause, '流程操作失败');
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
      if (fromShelfId === '__unplaced') return;
      try {
        const data = await request<Option[]>(`samples/${sampleId.value}/units`, {
          params: { shelfId: fromShelfId },
        });
        if (current === revision && move.fromShelfId === fromShelfId) units.value = data;
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '实物清单读取失败');
      }
    }
    async function evidence(file: File, target: ReturnType<typeof newFields>) {
      if (busy.value || target.evidenceFiles.length >= 12) return false;
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      if (
        !['pdf', 'xls', 'xlsx', 'doc', 'docx', 'jpg', 'jpeg', 'png'].includes(ext) ||
        !file.size ||
        file.size > 10485760
      ) {
        message.warning('请选择 10 MB 以内的 PDF、Excel、Word、JPG 或 PNG 文件');
        return false;
      }
      const files = target.evidenceFiles;
      busy.value = 'upload';
      const current = revision;
      try {
        const key = await uploadAttachment(
          file,
          sampleId.value,
          officeMime[ext as keyof typeof officeMime] ?? file.type,
        );
        if (current === revision && files === target.evidenceFiles && !files.includes(key)) {
          files.push(key);
          fileNames[key] = file.name;
        }
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '凭证上传失败');
      } finally {
        if (current === revision) busy.value = '';
      }
      return false;
    }
    async function inventory(
      action: 'inspect' | 'receive' | 'confirm' | 'assign' | 'move' | 'shortClose',
      body: object,
    ) {
      if (busy.value || !sample.value) return;
      const current = revision;
      const path = {
        inspect: 'inbound/inspect',
        receive: 'inbound/receipts',
        confirm: 'inbound/confirm',
        assign: 'inbound/assign-shelf',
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
        inspection.value = undefined;
        if (action === 'receive') Object.assign(receive, newReceipt());
        if (action === 'move') resetMove();
        if (action === 'shortClose') closureReason.value = '';
        if (path) {
          confirmSubmitted.value = false;
          Object.assign(confirm, {
            receiptBatchId: action === 'confirm' || action === 'assign' ? undefined : result.id,
            shelfId: undefined,
            manufacturedOn: '',
            expiresOn: '',
          });
        }
        await initialLoad();
        if (current !== revision || workspaceError.value) return;
        message.success(
          {
            inspect: '已保存质检结果',
            receive: '已登记收样',
            confirm: '已确认入库',
            assign: record.value ? '移库完成' : '已补货位',
            move: '移库完成',
            shortClose: '短收已结案',
          }[action],
        );
        if (['receive', 'inspect', 'confirm'].includes(action)) view.value = 'basic';
      } catch (cause) {
        if (current === revision) await operationFailed(cause, '库存操作失败');
      } finally {
        if (current === revision) busy.value = '';
      }
    }
    function batchFormIssue(
      template: BatchFormTemplate | null | undefined,
      values: Record<string, unknown>,
    ) {
      for (const field of template?.fields ?? []) {
        const value = values[field.field_key];
        const rules = field.validation;
        if (value == null || !String(value).trim()) {
          if (rules?.required) return '请填写' + field.label;
          continue;
        }
        if (['number', 'decimal'].includes(field.type)) {
          const number = Number(value);
          if (
            !Number.isFinite(number) ||
            (field.type === 'number' && !Number.isInteger(number)) ||
            (rules?.min != null && number < rules.min) ||
            (rules?.max != null && number > rules.max)
          )
            return field.label + '数值不符合要求';
        }
      }
      return '';
    }
    const receiveBlocker = computed(() => {
      const quantity = receive.quantity;
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10000)
        return '请输入 1 至 10000 的整数件数';
      return batchFormIssue(receiptForm.value, receive.formValues);
    });
    function submitReceive() {
      if (receiveBlocker.value || busy.value) return;
      return inventory('receive', {
        ...receive,
        formVersionId: receiptForm.value?.id,
        formValues: receiptForm.value ? receive.formValues : undefined,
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
        !!record.value?.enabled,
      ),
    );
    const confirmErrors = computed(() => {
      const errors: Record<string, string> = {};
      if (confirmSubmitted.value && !selectedBatch.value)
        errors.receiptBatchId = '请选择待入库批次';
      const { manufacturedOn, expiresOn } = confirm;
      if (expiresOn && !manufacturedOn) errors.manufacturedOn = '请补充生产日期';
      if (manufacturedOn && !expiresOn) errors.expiresOn = '请补充到期日期';
      if (expiresOn && expiresOn < manufacturedOn) errors.expiresOn = '到期日期不能早于生产日期';
      return errors;
    });
    function submitConfirm() {
      confirmSubmitted.value = true;
      const batch = selectedBatch.value;
      if (
        !batch ||
        confirmBlocker.value ||
        (!record.value &&
          (workspace.value?.missingFields?.length || sample.value?.intake?.ready === false)) ||
        Object.keys(confirmErrors.value).length
      )
        return;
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
    const receiptForm = computed(
      () => sample.value?.intake?.receiptForm ?? sample.value?.receiptForm,
    );
    const inspectionForm = computed(
      () => sample.value?.intake?.inspectionForm ?? sample.value?.inspectionForm,
    );
    const inspection = ref<Receipt>();
    const outcome = ref('');
    const reason = ref('');
    const inspectionBlocker = computed(() =>
      !outcome.value
        ? '请选择质检结果'
        : outcome.value !== 'passed' && !reason.value.trim()
          ? '请填写质检说明'
          : outcome.value === 'closed'
            ? ''
            : batchFormIssue(inspectionForm.value, inspectionFields.formValues),
    );
    async function intakeAction(row: IntakeRow) {
      const current = sample.value;
      if (!current || busy.value) return;
      if (row.action === 'edit') return edit();
      if (row.action === 'inspect') {
        inspection.value = pendingBatches.value.find((b) => b.id === row.batchId);
        Object.assign(inspectionFields, newFields());
        outcome.value = reason.value = '';
        return;
      }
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
    function inspect() {
      const batch = inspection.value;
      if (!batch || inspectionBlocker.value || busy.value) return;
      const template = outcome.value === 'closed' ? undefined : inspectionForm.value;
      return inventory('inspect', {
        receiptBatchId: batch.id,
        version: batch.version,
        ...inspectionFields,
        formVersionId: template?.id,
        formValues: template ? inspectionFields.formValues : undefined,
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
    const attachmentPreview = ref<{ url: string; name: string }>();
    function closeAttachmentPreview() {
      if (attachmentPreview.value) URL.revokeObjectURL(attachmentPreview.value.url);
      attachmentPreview.value = undefined;
    }
    onBeforeUnmount(() => {
      revision++;
      closeAttachmentPreview();
    });
    async function downloadAttachment(fileId: string) {
      const current = revision;
      try {
        await download('attachments/download', { key: fileId }, '附件', (blob, name) => {
          if (current !== revision) return;
          closeAttachmentPreview();
          attachmentPreview.value = { url: URL.createObjectURL(blob), name };
        });
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '附件打开失败');
      }
    }
    watch(
      sampleId,
      (id) => {
        revision++;
        record.value = undefined;
        closeAttachmentPreview();
        inspection.value = undefined;
        view.value = 'basic';
        closeWorkflow();
        stockAction.value = '';
        selected.value = undefined;
        workspaceError.value = '';
        denied.value = false;
        workspace.value = undefined;
        workflow.value = undefined;
        retryDraft.value = false;
        recoverDraft.value = false;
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
        if (id) {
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
          loadReferences();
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
      checklist,
      intakeAction,
      dataTabs,
      boundTab,
      boundForTab,
      openBound,
      workflowEdit,
      inlineWorkflow,
      recordView,
      goToRecord,
      closeWorkflow,
      receiptForm,
      inspectionForm,
      inspection,
      reason,
      outcome,
      inspect,
      attachmentLabels: computed(() => {
        let position = 0,
          documentIndex = 0;
        return workspace.value?.attachments.map((file) => {
          if (file.kind === 'document') {
            const doc = sample.value?.material?.documents?.[documentIndex++];
            return doc ? [doc.kind, doc.name].filter(Boolean).join(' · ') : '文件附件';
          }
          if (file.kind === 'product')
            return sample.value?.material?.photoKinds?.[position++] || '未分类图片';
          return file.kind === 'qualification'
            ? '资质'
            : file.kind === 'receipt'
              ? '收样凭证'
              : '资料';
        });
      }),

      workflow,
      loading,
      workflowLoading,
      recoverDraft,
      retryDraft,
      clearRevokedWorkflow,
      refreshDraft,
      loadWorkflow,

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
      receiveBlocker,
      inspectionBlocker,
      confirmBlocker,
      unplaced,
      unplacedCount,
      placement,
      targetBatch,
      pendingBatches,
      can,
      open,
      refresh,
      initialLoad,
      runWorkflow,
      handleStage,
      submitReceive,
      inventory,
      closureReason,
      units,
      move,
      loadUnits,
      shelfName,
      evidence,
      inspectionFields,
      fileNames,
      timelinePage,
      view,
      stockAction,
      stockActions,
      submitConfirm,
      transition,
      edit,
      saved,
      downloadAttachment,
      attachmentPreview,
      closeAttachmentPreview,
      preparationLabels,
      sampleReviewLabels,
      sampleListStage,
      statusColor,
      statusLabel,
      batchStatus,
      displaySampleStatus,
      formatSampleTime,
      receiptQr,
      officeMime,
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
