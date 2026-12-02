import { confirmationGroups, confirmationProgress, confirmationValues, productPhase, scaledValue } from './product.ts';
import { actors, canRead, type Actor, type Sample } from './sample.ts';

export const orderStages = {
  draft: '草稿', returned: '已退回', pending: '待审核', approved: '待下单', placed: '已下单',
} as const;
type OrderStage = keyof typeof orderStages;
export const currencies = { CNY: '人民币', USD: '美元', EUR: '欧元' } as const;
type Currency = keyof typeof currencies;

type OrderFields = {
  factory: string;
  quantity: string;
  unitPrice: string;
  currency: string;
  delivery: string;
  contract: string;
};
type OrderEvent = { action: 'submitted' | 'returned' | 'approved' | 'placed' | 'note'; at: string; actor: Actor['id']; note?: string; values?: OrderFields };
type OrderNotice = { at: string; recipient: string; message: string };
export type OrderRecord = {
  id: string;
  spec: string;
  values: OrderFields;
  stage: OrderStage;
  events: OrderEvent[];
  notices: OrderNotice[];
};
export type SampleOrder = { id: string; records: OrderRecord[] };

const fieldNames = ['factory', 'quantity', 'unitPrice', 'currency', 'delivery', 'contract'] as const;
export const orderReady = (sample: Sample) =>
  productPhase(sample) === 'confirmed' && confirmationProgress(sample) === confirmationGroups.length;

export function orderProgress(sample: Sample) {
  const records = sample.order?.records ?? [];
  const placed = records.filter(record => record.stage === 'placed').length;
  return { total: records.length, placed, inProgress: records.length - placed };
}

export const canViewOrders = (actor: Actor, sample: Sample) =>
  canRead(actor, sample) && (actor.role === 'admin' || actor.role === 'buyer' || actor.role === 'reviewer');
export const canPrepareOrder = (actor: Actor, sample: Sample) =>
  canRead(actor, sample) && (actor.role === 'admin' || actor.role === 'buyer');

export function orderBuyer(sample: Sample) {
  return actors.find(actor => actor.id === sample.submitterId && actor.role === 'buyer') ?? actors[0];
}

export function orderTotal(values: Pick<OrderFields, 'quantity' | 'unitPrice'>) {
  const quantity = Number(values.quantity);
  const unitPrice = scaledValue(values.unitPrice, 2);
  if (!/^\d+$/.test(values.quantity) || !Number.isSafeInteger(quantity) || quantity <= 0 || unitPrice === null || unitPrice <= 0) return null;
  const total = quantity * unitPrice;
  return Number.isSafeInteger(total) ? total : null;
}

export function formatOrderAmount(amount: number, currency: Currency) {
  return new Intl.NumberFormat('zh-CN', { style: 'currency', currency }).format(amount / 100);
}

export function contractLink(value: string) {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function newOrderValues(sample: Sample): OrderFields {
  const basic = confirmationValues(sample, 'basic');
  return { factory: basic.supplier || sample.supplier, quantity: '', unitPrice: '', currency: 'CNY', delivery: '', contract: '' };
}

function validateOrder(values: OrderFields) {
  if (!values.factory) throw new Error('请填写工厂。');
  if (orderTotal(values) === null) throw new Error('请填写有效的订货数量和单价。');
  if (!Object.hasOwn(currencies, values.currency)) throw new Error('请选择币种。');
  const date = new Date(values.delivery);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.delivery) || !Number.isFinite(date.getTime())
    || date.toISOString().slice(0, 10) !== values.delivery) throw new Error('请填写有效的交期。');
  if (!contractLink(values.contract)) throw new Error('请填写可打开的合同链接。');
}

export function saveOrderRecord(sample: Sample, actor: Actor, data: FormData, submit: boolean, recordId?: string): Sample {
  if (!canPrepareOrder(actor, sample)) throw new Error('当前角色无法录入该样品的订货记录。');
  if (!orderReady(sample)) throw new Error('请先完善详细信息。');
  const order = sample.order ?? { id: `PO-${sample.id}`, records: [] };
  const existing = order.records.find(record => record.id === recordId);
  if (recordId && !existing) throw new Error('订货记录已变更，请重新打开。');
  if (existing && existing.stage !== 'draft' && existing.stage !== 'returned') throw new Error('当前记录已送审或下单。');
  const values = Object.fromEntries(fieldNames.map(name => [name, String(data.get(name) ?? '').trim()])) as OrderFields;
  if (submit) validateOrder(values);
  const record: OrderRecord = {
    id: existing?.id ?? `${order.id}-${String(order.records.length + 1).padStart(2, '0')}`,
    spec: confirmationValues(sample, 'basic').spec || sample.spec,
    values,
    stage: submit ? 'pending' : existing?.stage ?? 'draft',
    events: existing?.events ?? [],
    notices: existing?.notices ?? [],
  };
  if (submit) record.events = [...record.events, { action: 'submitted', at: new Date().toISOString(), actor: actor.id, values }];
  const records = existing ? order.records.map(row => row.id === record.id ? record : row) : [...order.records, record];
  return { ...sample, order: { ...order, records } };
}

export function advanceOrder(
  sample: Sample, actor: Actor, recordId: string, action: 'approve' | 'return' | 'place' | 'note', note = '',
): Sample {
  const order = sample.order;
  const record = order?.records.find(row => row.id === recordId);
  if (!order || !record || !canViewOrders(actor, sample)) throw new Error('无法处理这笔订货。');
  const at = new Date().toISOString();
  const comment = note.trim();
  const buyer = orderBuyer(sample);
  const event = { actor: actor.id, at, note: comment || undefined };
  let next: OrderRecord;
  if (action === 'approve' || action === 'return') {
    if (actor.role !== 'reviewer' || record.stage !== 'pending') throw new Error('只有审核专员可处理待审核记录。');
    if (action === 'return' && !comment) throw new Error('请填写退回原因。');
    next = {
      ...record,
      stage: action === 'approve' ? 'approved' : 'returned',
      events: [...record.events, { ...event, action: action === 'approve' ? 'approved' : 'returned' }],
      notices: action === 'approve'
        ? [...record.notices, { at, recipient: buyer.name, message: '审核通过，待发单' }] : record.notices,
    };
  } else if (action === 'place') {
    if (actor.id !== buyer.id || record.stage !== 'approved') throw new Error('只有责任买手可发出已审核的订货单。');
    next = {
      ...record, stage: 'placed', events: [...record.events, { ...event, action: 'placed' }],
      notices: [...record.notices,
        { at, recipient: record.values.factory, message: '订货单已发出' },
        { at, recipient: buyer.name, message: '订货单已发出' }],
    };
  } else {
    if (!canPrepareOrder(actor, sample) || record.stage !== 'placed' || !comment) throw new Error('请填写下单后的跟进说明。');
    next = { ...record, events: [...record.events, { ...event, action: 'note' }] };
  }
  return { ...sample, order: { ...order, records: order.records.map(row => row.id === recordId ? next : row) } };
}
