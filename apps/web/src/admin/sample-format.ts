import type { Sample, SampleTimelineEvent } from './model.ts';
import { workflowActionLabels } from '@senche/utils/workflow-stage';
export { workflowActionLabels, canWriteWorkflowField } from '@senche/utils/workflow-stage';

const actionLabels: Record<string, string> = {
  'samples.create': '提报样品',
  'samples.update': '更新信息',
  'samples.supplement': '补录信息',
  'samples.archive': '归档样品',
  'samples.restart': '重新启用',
  'samples.reassign': '转派负责人',
  'inbound.receipts': '收样登记',
  'inbound.submitReview': '提交审核',
  'inbound.inspect': '寄样质检',
  'inbound.assignShelf': '补货位',
  'inbound.confirm': '确认入库',
  'inbound.claim': '认领包裹',
  'workflow.reviewStage': '查看流程资料',
  'workflow.submit': '已提交',
  'workflow.approve': workflowActionLabels.approve,
  'workflow.reject': workflowActionLabels.reject,
  'workflow.meetingReturnUpgrade': '启用产品会打回',
  'workflow.skip': '本品跳过',
  'workflow.supplement': workflowActionLabels.supplement,
  'workflow.update': workflowActionLabels.update,
};
export function sampleLocationPatch(
  sample: Pick<Sample, 'shelfId' | 'status'>,
  form: { shelfId?: string; status?: string },
) {
  return {
    ...(form.shelfId && form.shelfId !== sample.shelfId ? { shelfId: form.shelfId } : {}),
    ...(form.status && form.status !== sample.status ? { status: form.status } : {}),
  };
}

export function displaySampleStatus(
  sample: Pick<Sample, 'status' | 'deliveryMode' | 'selectionStage' | 'inventoryStatus'>,
) {
  if (sample.selectionStage) return sample.inventoryStatus ?? 'pending';
  return sample.deliveryMode === 'onsite' && !['stored', 'sealed'].includes(sample.status)
    ? 'onsite'
    : sample.status;
}

export function formatSampleTime(value?: string) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}
export function sampleActionLabel(action: string) {
  return actionLabels[action] ?? action;
}
function text(value: unknown) {
  if (value === null || value === undefined || value === '') return '空';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}
export function sampleEventSummary(event: SampleTimelineEvent) {
  if (event.comment) return event.comment;
  if (Array.isArray(event.detail)) {
    const changes = event.detail.slice(0, 3).map((item) => {
      if (!item || typeof item !== 'object') return text(item);
      const diff = item as Record<string, unknown>;
      return `${text(diff.field_key)}：${text(diff.old_value)} → ${text(diff.new_value)}`;
    });
    return changes.join('；') + (event.detail.length > 3 ? ` 等 ${event.detail.length} 项` : '');
  }
  if (event.detail && typeof event.detail === 'object') {
    const detail = event.detail as Record<string, unknown>;
    if (Array.isArray(detail.unitIds))
      return `移库 ${detail.quantity} 件 · ${detail.fromShelfId} → ${detail.shelfId}`;
    if (detail.gap != null) return `短收结案 · 差额 ${detail.gap} 件 · ${detail.reason}`;
    if (Array.isArray(detail.fields)) return '更新字段：' + detail.fields.map(text).join('、');
    const entries = Object.entries(detail);
    if (entries.length)
      return entries
        .slice(0, 3)
        .map(([key, value]) => `${key}：${text(value)}`)
        .join('；');
  }
  return '';
}
