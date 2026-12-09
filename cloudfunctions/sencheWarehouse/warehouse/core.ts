import type { Parcel, Receipt, Sample, Unit, WarehouseState, WarehouseStatus } from './types.ts';

const int = (value: unknown) => Number.isSafeInteger(Number(value)) && Number(value) > 0 && Number(value) <= 10000;
const text = (value: unknown) => String(value || '').trim();
const assert: (value: unknown, message: string) => asserts value = (value, message) => { if (!value) throw new Error(message); };
// 编号冲突是唯一需要页面区分处理的业务错误：handler 只透传带此码的错误
const conflict = (message: string): never => { const error = new Error(message); Object.assign(error, { code: 'RECEIPT_CONFLICT' }); throw error; };
const STATUSES: Record<WarehouseStatus, string> = require('@senche/constants').sampleStatusLabels;
const CATEGORIES = [
  { name: '家居生活', children: ['杯壶器皿', '家纺收纳', '清洁日用'] },
  { name: '食品饮料', children: ['休闲零食', '茶饮冲调'] },
  { name: '个护美妆', children: ['身体护理', '护肤彩妆'] },
];

// 落库与回包都要完整序列化：解析失败时按数据损坏报错，不能静默变成 undefined
function clone<Value>(value: Value): Value {
  try { return JSON.parse(JSON.stringify(value)) as Value; } catch { throw new Error('本地数据格式异常，请保留数据并联系管理员'); }
}
// 新建规格档案的默认共享范围：档案是仓库内共用资料，新建由买手显式选择「新建规格档案」并在界面说明可见范围
const NEW_TYPE_VISIBILITY = 'public' as const;
// 三态比较器：查重后两侧不会相等，但违反比较器约定换引擎就可能翻车
const byKey = (a: Array<string | number>, b: Array<string | number>) => (a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0));
// 收货操作标识只留在库内用于对账，对买手与重放返回都无意义
const OPERATION_FIELDS = ['commandId', 'commandBy'];
const stripOperation = <Row extends Receipt | null | undefined>(receipt: Row): Row => {
  if (!receipt) return receipt;
  const copy = { ...receipt };
  OPERATION_FIELDS.forEach((key) => delete copy[key as keyof Receipt]);
  return copy as Row;
};
const now = () => {
  const date = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};
const numberPrefixes = (state: WarehouseState) => ({ sample: 'SY', type: 'YP', ...state.numberPrefixes });
function issueNumber(state: WarehouseState, kind: 'sample' | 'type') {
  const prefix = numberPrefixes(state)[kind];
  const month = kind === 'type' ? '-' + now().slice(0, 7).replace('-', '') : '';
  // Imported labels can have sequence values outside the current allocator.
  const taken = new Set([...state.samples, ...state.types, ...state.units, ...state.shelves].flatMap(row => [row.id, row.code]));
  let id = '';
  let code = '';
  do {
    id = key(state, kind);
    code = prefix + month + '-' + state.sequence;
  } while (taken.has(id) || taken.has(code));
  return { id, code };
}
function key(state: WarehouseState, prefix: string) { state.sequence += 1; return `${prefix}-${state.sequence}`; }
function parcel(state: WarehouseState, carrierValue: unknown, trackingValue: unknown): Parcel {
  const carrier = text(carrierValue);
  const trackingNo = text(trackingValue).replace(/\s/g, '').toUpperCase();
  assert(carrier && trackingNo, '请填写快递公司和运单号');
  let found = state.parcels.find((value) => value.carrier === carrier && value.trackingNo === trackingNo);
  if (!found) { found = { id: key(state, 'parcel'), carrier, trackingNo }; state.parcels.push(found); }
  return found;
}
function mintUnit(state: WarehouseState, sample: Sample, fields: Partial<Unit>) {
  const type = state.types.find(item => item.id === sample.typeId)!;
  type.nextUnit += 1;
  const code = type.code + '-' + String(type.nextUnit).padStart(5, '0');
  const unit = { id: key(state, 'unit'), code, typeId: type.id, sampleId: sample.id, ...fields } as Unit;
  state.units.push(unit);
  return unit;
}
function mint(state: WarehouseState, sample: Sample, receipt: { quantity: unknown; shelfId?: string; receivedAt?: unknown }) {
  for (let i = 0; i < Number(receipt.quantity); i += 1) {
    mintUnit(state, sample, { shelfId: receipt.shelfId, status: 'stored', receivedAt: receipt.receivedAt });
  }
}
const unitLabels: Record<string, string> = { stored: '在库', consumed: '已领用', returned: '已退样', scrapped: '已报废',
  pendingShelf: '待上架', quarantined: '隔离待处置', voided: '已冲销' };
function sheetName(name: unknown) {
  return typeof name === 'string' && name.length <= 100 &&
    !/[\/\\\x00-\x1f\x7f]/.test(name) && /\.(pdf|xlsx?)$/i.test(name) && name.trim() === name;
}

const core = { int, text, assert, conflict, STATUSES, CATEGORIES, clone, NEW_TYPE_VISIBILITY, byKey,
  stripOperation, now, numberPrefixes, issueNumber, key, parcel, mintUnit, mint, unitLabels, sheetName };
export type Core = typeof core;
module.exports = core;
