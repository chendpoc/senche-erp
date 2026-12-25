export type ReceiptViewRow = {
  [key: string]: unknown;
  id?: string;
  name?: string;
  code?: string;
  version?: number;
  receiptBatchId?: string;
  quantity?: number | string | null;
  stockQuantity?: number | string | null;
  remainingQuantity?: number | string | null;
  independent?: boolean;
  outcome?: string | null;
  state?: string;
  missingFields?: string[];
  inboundIssue?: string;
  receivedAt?: string;
  manufacturedOn?: string;
  expiresOn?: string;
  resultStatus?: string;
  resultLabel?: string;
  resultTone?: string;
  resultMeta?: string;
};

type ViewPermissions = {
  independent?: boolean;
  canReceive?: boolean;
  canConfirm?: boolean;
};

type PendingReceipt = { rows: ReceiptViewRow[] };

const blank = (value: unknown) => value === '' || value === null || value === undefined || String(value).trim() === '';

export function actualTime(value: string | Date) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (number: number) => String(number).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' +
    pad(date.getHours()) + ':' + pad(date.getMinutes());
}

export function batchDisplay(row: ReceiptViewRow, permissions: ViewPermissions = {}) {
  const independent = Boolean(row.independent || permissions.independent);
  const outcome = row.outcome || '';
  const missingFields = Array.isArray(row.missingFields) ? row.missingFields : [];
  const outstandingMissingFields = missingFields.filter(field =>
    !(/生产日期/.test(field) && !blank(row.manufacturedOn)) && !(/到期日期/.test(field) && !blank(row.expiresOn)));
  const inboundIssue = missingFields.length
    ? outstandingMissingFields.length ? '入库前请补齐' + outstandingMissingFields.join('、') : ''
    : row.inboundIssue || '';
  const qualityReady = independent || outcome === 'passed';
  const inspectionLabel = independent ? '已登记' : outcome === 'passed' ? '质检合格'
    : outcome === 'failed' ? '质检不合格' : outcome === 'closed' ? '已关单' : '质检待检';
  const actionLabel = outcome === 'closed' || row.state === 'voided' ? '已关单'
    : !independent && permissions.canReceive && outcome !== 'passed' ? (outcome === 'failed' ? '去复检' : '待质检')
      : !permissions.canConfirm ? '待入库' : inboundIssue ? '查看缺项' : '去入库';
  const receivedLabel = row.receivedAt ? '登记于 ' + actualTime(row.receivedAt) : '登记时间待核实';
  return {
    ...row,
    independent,
    outcome,
    missingFields,
    outstandingMissingFields,
    requireManufacturedOn: missingFields.some(field => /生产日期/.test(field)),
    requireExpiresOn: missingFields.some(field => /到期日期/.test(field)),
    inboundIssue,
    inboundReady: !inboundIssue && qualityReady,
    inspectionLabel,
    inspectionTone: outcome === 'passed' || independent ? 'success' : outcome === 'failed' ? 'error' : '',
    actionLabel,
    receivedLabel,
    resultStatus: row.resultStatus || 'registered',
    resultLabel: row.resultLabel || '已登记',
    resultTone: row.resultTone || 'success',
    resultMeta: row.resultMeta || '实收 ' + Number(row.quantity || 0) + ' 件 · ' + receivedLabel,
  };
}

export function completedRows(rows: ReceiptViewRow[], previousRows: ReceiptViewRow[], samples?: Map<string, ReceiptViewRow>) {
  return rows.map((row, index) => {
    const previous = previousRows.find(item => item.receiptBatchId === row.receiptBatchId) || previousRows[index] || {};
    const quantity = Number(row.quantity ?? previous.quantity ?? 0);
    const stockQuantity = row.stockQuantity ?? previous.stockQuantity;
    const remainingQuantity = row.remainingQuantity ?? previous.remainingQuantity;
    const meta = ['确认入库 ' + quantity + ' 件'];
    if (stockQuantity !== null && stockQuantity !== undefined) meta.push('当前在库 ' + stockQuantity + ' 件');
    if (Number(remainingQuantity) > 0) meta.push('待收 ' + remainingQuantity + ' 件');
    const sample = row.id ? samples?.get(row.id) : undefined;
    return {
      ...previous, ...row, id: row.id || previous.id, name: row.name || previous.name || sample?.name || row.id,
      code: row.code || previous.code || sample?.code || '', quantity, state: 'confirmed',
      stockQuantity, remainingQuantity, finished: true, verificationPending: false,
      resultStatus: 'confirmed', resultLabel: '已入库', resultTone: 'success', resultMeta: meta.join(' · '),
    };
  });
}

export function pendingVerificationRows(pending: PendingReceipt, currentRows: ReceiptViewRow[]) {
  return pending.rows.map(row => {
    const current = currentRows.find(item => item.id === row.id && item.receiptBatchId);
    return current || {
      ...row, receiptBatchId: '', state: '', quantity: null, submittedQuantity: row.quantity,
      resultStatus: 'unverified', resultLabel: '待核实', resultTone: 'warning', verificationPending: true,
      resultMeta: '登记结果待核实 · 提交数量 ' + row.quantity + ' 件（非实收确认）',
    };
  });
}
