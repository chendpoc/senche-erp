export const deliveryMode = {
  courier: 'courier',
  onsite: 'onsite',
} as const;

export type DeliveryMode = typeof deliveryMode[keyof typeof deliveryMode];

export const sampleStatus = {
  onsite: 'onsite',
  pending: 'pending',
  transit: 'transit',
  stored: 'stored',
} as const;

export const sampleStatusLabels = {
  onsite: '现场提报 · 未入库',
  pending: '待寄出',
  transit: '运输中',
  stored: '核收结算',
} as const;

export const onsitePhase = {
  awaitingReceipt: 'awaitingReceipt',
  awaitingStock: 'awaitingStock',
  needsReview: 'needsReview',
  stocked: 'stocked',
} as const;

export type OnsitePhase = typeof onsitePhase[keyof typeof onsitePhase];

export const onsitePhaseLabels = {
  [onsitePhase.awaitingReceipt]: '待管理员收样',
  [onsitePhase.awaitingStock]: '已收样，未入库',
  [onsitePhase.needsReview]: '待核对',
  [onsitePhase.stocked]: '现场已入库',
} as const;

export type SampleStatus = keyof typeof sampleStatus;

export const sampleReviewLabels = {
  draft: '草稿',
  pending: '待审核',
  approved: '审核通过',
} as const;

export const preparationLabels = {
  unselected: '待初筛',
  preparing: '初筛通过 · 准备中',
  ready: '待上会',
  reselect: '待重新初筛',
  eliminated: '选品淘汰',
} as const;

export function preparationLabel(status: keyof typeof preparationLabels, canReady = false) {
  return status === 'preparing' && canReady ? '初筛通过' : preparationLabels[status] ?? '';
}

export const meetingDecisionLabels = {
  keep_sample: '留样',
  selected: '定品',
  eliminated: '产品会淘汰',
} as const;

export function receiptLabel(state: string, outcome?: string | null) {
  if (state === 'confirmed') return '已入库';
  if (state === 'quarantined') return '异常隔离';
  if (outcome === 'closed') return '已关单';
  if (state === 'voided') return '已作废';
  if (state !== 'pending' && state !== 'late') return '—';
  const label = outcome === 'passed' ? '待入库' : outcome === 'failed' ? '质检不合格'
    : outcome === '' ? '待质检' : '已收样';
  return state === 'late' ? label + ' · 补到' : label;
}

// The receipt UUID is the permanent label identity, including before inspection.
export const receiptQr = (id: string) => 'senche://receipt/' + id;

export interface BatchFormTemplate {
  id: string;
  title: string;
  fields: {
    field_key: string;
    label: string;
    type: 'short_text' | 'long_text' | 'number' | 'decimal' | 'date' | 'select' | 'multi_select';
    validation?: {required?: boolean; min?: number; max?: number; options?: string[]; placeholder?: string};
  }[];
}

export interface IntakeProgress {
  receiptForm?: BatchFormTemplate | null;
  inspectionForm?: BatchFormTemplate | null;
  label: string;
  ready: boolean;
  missing?: string[] | null;
  categoryRequired: boolean;
  waitingForOthers: boolean;
  edit: boolean;
  receive: boolean;
  confirm: boolean;
  forms: { title: string; done: boolean; required: boolean; nodeKey: string; taskId: string; formVersionId?: string }[];
  batches: { id: string; quantity: number; outcome: string }[];
}

export interface IntakeRow {
  title: string;
  status: string;
  done: boolean;
  action?: 'edit' | 'form' | 'receive' | 'inspect' | 'confirm';
  button?: string;
  batchId?: string;
  form?: IntakeProgress['forms'][number];
}

// Both clients render the same actor-scoped checklist. Never infer a pass from a missing inspection.
export function intakeRows(p: IntakeProgress, review?: string): IntakeRow[] {
  const rows: IntakeRow[] = [];
  const missing = p.missing || [];
  const canEdit = p.edit && missing.some(name => name !== '品类编码前缀');
  rows.push({ title: '样品基础信息', done: !missing.length,
    status: missing.length ? '缺少' + missing.join('、') : p.missing ? '已齐全' : '已建档',
    action: canEdit ? 'edit' : undefined, button: '编辑样品' });
  for (const form of p.forms) {
    rows.push({ title: form.title + (form.required ? '' : '（选填）'), form, done: form.done,
      status: form.done ? '已提交' : '未填写', action: 'form', button: form.done ? '查看' : '去填写' });
  }
  if (p.waitingForOthers) rows.push({ title: '其他必填表单', status: '待负责人提交', done: false });
  if (!p.batches.length) {
    if (p.receive || p.confirm) rows.push({ title: '收样登记', status: '待收样', done: false,
      action: p.receive ? 'receive' : undefined, button: '登记收样' });
    return rows;
  }
  for (const batch of p.batches) {
    const passed = batch.outcome === 'passed', failed = batch.outcome === 'failed';
    const confirm = passed && p.ready && p.confirm;
    rows.push({ title: '批次 ' + batch.id.slice(-8) + ' · ' + batch.quantity + ' 件',
      batchId: batch.id, done: passed,
      status: failed ? '质检不合格' : !passed ? '待质检' : !p.ready ? '质检合格' :
        review === 'pending' ? '质检合格 · 待入库审核' : '质检合格 · 待入库',
      action: confirm ? 'confirm' : !passed && p.receive ? 'inspect' : undefined,
      button: confirm ? (review === 'pending' ? '去审核' : '去入库') : failed ? '复检或关单' : '去质检' });
  }
  return rows;
}

export const inventoryStatusLabels = {
  not_stocked: '未入库', stored: '已入库',
} as const;

export const inventoryStatusOptions = Object.entries(inventoryStatusLabels).map(([value, label]) => ({ value, label }));

interface SampleListStatus {
  selectionLabel?: string;
  selectionStage?: string;
  meetingOutcome?: string | null;
  intake?: { label: string } | null;
  preparationStatus?: keyof typeof preparationLabels;
  preparationLabel?: string;
  reviewStatus?: keyof typeof sampleReviewLabels;
  inventoryStatus?: string;
}

export function sampleListStage(sample: SampleListStatus): string {
  if (sample.selectionStage === 'N4_CONFIRM_MEETING') return '初筛通过';
  return sample.selectionLabel || sample.intake?.label ||
    sample.preparationLabel || (sample.preparationStatus ? preparationLabels[sample.preparationStatus] : '') ||
    (sample.reviewStatus ? sampleReviewLabels[sample.reviewStatus] : '') || '';
}

const standardSampleStages = [
  '买手建档', '待完善资料', '待收样', '待质检', '质检不合格', '待入库审核', '待入库',
  '样品管理（资质审核）', '资质审核', '核价初筛', '初筛通过', '待上会', '定品后专项填报', '留样池（挂起）',
  '淘汰', '总办排期', '下单审批', '已批准下单', '未批准下单',
];

export const meetingOutcomeLabels = {
  selected: '产品会通过（定品）', returned: '产品会打回', keep_sample: '产品会留样', eliminated: '产品会淘汰',
} as const;

export function sampleStageMatches(sample: SampleListStatus, filter: string) {
  if (!filter) return true;
  if (filter.startsWith('meeting:')) return sample.meetingOutcome === filter.slice('meeting:'.length);
  return sampleListStage(sample) === filter;
}

export function sampleListStageOptions(samples: SampleListStatus[], selected = '') {
  const labels = [...new Set([...standardSampleStages, ...samples.map(sampleListStage), selected.startsWith('meeting:') ? '' : selected].filter(Boolean))];
  return [
    ...labels.map(label => ({ value: label, label })),
    ...Object.entries(meetingOutcomeLabels).map(([value, label]) => ({ value: 'meeting:' + value, label })),
  ];
}

// General receiving lists include the first intake stage; later follow-up receipts open from the sample.
export function sampleReceiptCandidate(sample: { status: string; selectionStage?: string }) {
  return sample.selectionStage ? sample.selectionStage === 'N2_WAREHOUSE_IN' :
    ['pending', 'transit', 'stored', 'sealed'].includes(sample.status);
}
