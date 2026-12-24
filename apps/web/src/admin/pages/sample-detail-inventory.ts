import { computed, reactive, ref, watch, type Ref } from 'vue';
import { message } from 'ant-design-vue';
import { officeMime, permissionCode, intakeRows, type BatchFormTemplate } from '@senche/constants';
import { request, uploadAttachment } from '../../request/admin-api.ts';
import type { Option, Receipt } from '../model.ts';
import type { Detail } from '../dossier.ts';
import { inboundBlocker } from '../pending-receipts.ts';
import { session } from '../session.ts';
import type { DetailContext } from './sample-detail-context.ts';

export function useDetailInventory(
  {
    sample,
    sampleId,
    workspace,
    revision,
    view,
    busy,
    initialLoad,
    operationFailed,
  }: DetailContext,
  record: Ref<Detail | undefined>,
  workspaceError: Ref<string>,
) {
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
  const confirm = reactive({
    receiptBatchId: undefined as string | undefined,
    shelfId: undefined as string | undefined,
    manufacturedOn: '',
    expiresOn: '',
  });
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
  const stockAction = ref('');
  const stockActions = computed(() => {
    const row = sample.value;
    if (!row || row.archivedAt || workspace.value?.blind) return [];
    const actions: { value: string; label: string }[] = [];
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
  function resetMove() {
    Object.assign(move, { fromShelfId: '', shelfId: '', unitIds: [] });
    units.value = [];
  }
  async function loadUnits(fromShelfId: string) {
    const current = revision.value;
    units.value = [];
    move.unitIds = [];
    move.shelfId = '';
    if (fromShelfId === '__unplaced') return;
    try {
      const data = await request<Option[]>(`samples/${sampleId.value}/units`, {
        params: { shelfId: fromShelfId },
      });
      if (current === revision.value && move.fromShelfId === fromShelfId) units.value = data;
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
    const current = revision.value;
    try {
      const key = await uploadAttachment(
        file,
        sampleId.value,
        officeMime[ext as keyof typeof officeMime] ?? file.type,
      );
      if (current === revision.value && files === target.evidenceFiles && !files.includes(key)) {
        files.push(key);
        fileNames[key] = file.name;
      }
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : '凭证上传失败');
    } finally {
      if (current === revision.value) busy.value = '';
    }
    return false;
  }
  async function inventory(
    action: 'inspect' | 'receive' | 'confirm' | 'assign' | 'move' | 'shortClose',
    body: object,
  ) {
    if (busy.value || !sample.value) return;
    const current = revision.value;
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
      if (current !== revision.value) return;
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
      if (current !== revision.value || workspaceError.value) return;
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
      if (current === revision.value) await operationFailed(cause, '库存操作失败');
    } finally {
      if (current === revision.value) busy.value = '';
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
    if (confirmSubmitted.value && !selectedBatch.value) errors.receiptBatchId = '请选择待入库批次';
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

  function startInspection(batchId?: string) {
    inspection.value = pendingBatches.value.find((b) => b.id === batchId);
    Object.assign(inspectionFields, newFields());
    outcome.value = reason.value = '';
  }
  function syncInventory() {
    placement.batchId = unplaced.value[0]?.id;
    placement.shelfId = undefined;
    resetMove();
    if (sample.value?.shortClose && receive.state === 'pending') receive.state = 'late';
    if (!pendingBatches.value.some((batch) => batch.id === confirm.receiptBatchId))
      confirm.receiptBatchId = pendingBatches.value[0]?.id;
  }
  function resetInventory() {
    startInspection();
    for (const key of Object.keys(fileNames)) delete fileNames[key];
    placement.batchId = placement.shelfId = undefined;
    stockAction.value = '';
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
  }
  return {
    startInspection,
    resetInventory,
    syncInventory,
    resetMove,
    checklist,
    receiptForm,
    inspectionForm,
    inspection,
    reason,
    outcome,
    inspect,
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
    submitReceive,
    inventory,
    closureReason,
    units,
    move,
    loadUnits,
    evidence,
    inspectionFields,
    fileNames,
    stockAction,
    stockActions,
    submitConfirm,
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
}
