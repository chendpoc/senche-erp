import { createHash, createHmac } from 'node:crypto';
import { CREATE_PROTOCOL } from './create-receipts.ts';

export type CreateFields = Record<string, unknown> & { sheetChange?: { op?: unknown; name?: unknown; fileId?: unknown; visibility?: unknown } };
type Candidate = { id: string; name: string; category: string; code: string; spec: string; selectable: boolean };

export function flatText(value: unknown) {
  if (value === undefined || value === null) return '';
  return (typeof value === 'string' ? value : String(value)).trim();
}
const flatList = (value: unknown) => (Array.isArray(value) ? value.map(flatText) : []);
export const flatName = (value: unknown) => flatText(value).replace(/\s+/g, ' ').toLowerCase();
const CREATE_FIELDS = ['typeId', 'name', 'brand', 'category', 'spec', 'quantity', 'supplier', 'description', 'sellingPoints', 'carrier', 'trackingNo', 'images'];
const ADMIN_FIELDS = ['cost', 'contact'];
// 稳定字段序、类型和缺省值：同内容不同书写顺序或库存动态数变化不会造成伪冲突
export function canonicalCreate(fields: CreateFields, intent: { intent: string }, admin: boolean) {
  const source = fields || {};
  const normalized: Record<string, unknown> = {};
  for (const field of (admin ? CREATE_FIELDS.concat(ADMIN_FIELDS) : CREATE_FIELDS)) {
    if (field === 'quantity') {
      const quantity = Number(source[field]);
      normalized[field] = Number.isFinite(quantity) ? quantity : flatText(source[field]);
    } else if (field === 'category' || field === 'images') {
      normalized[field] = flatList(source[field]);
    } else normalized[field] = flatText(source[field]);
  }
  if (source.deliveryMode && source.deliveryMode !== 'courier') normalized.deliveryMode = source.deliveryMode;
  if (source.categoryId) normalized.categoryId = source.categoryId;
  // 只对实际图片的分组签名；无分组时保留既有请求的原始摘要。
  if (Array.isArray(source.photoKinds) && source.photoKinds.some(Boolean)) {
    normalized.photoKinds = source.photoKinds;
  }
  // 核对令牌是易变的签发凭证，不进内容指纹：否则同号重放会因令牌刷新被误判成「已用于其他内容」
  if (source.sheetChange) {
    const { op, name, fileId, visibility } = source.sheetChange;
    normalized.sheetChange = { op, name, fileId, visibility };
  }
  return { v: 2, intent: intent.intent, fields: normalized };
}

// 规范化后的新建档案资料：只含辨认字段，不含库存动态数与申报件数
function profileDigest(fields: CreateFields) {
  return createHash('sha256').update(JSON.stringify({
    v: CREATE_PROTOCOL, name: flatName(fields.name), category: flatList(fields.category),
    spec: flatName(fields.spec), brand: flatName(fields.brand),
  })).digest('hex');
}

// 只绑定身份与辨认字段（名字、分类、编号、规格、可选资格），不含库存动态数
function reviewDigest(candidates: Candidate[]) {
  return createHash('sha256')
    .update(JSON.stringify({ v: CREATE_PROTOCOL, rows: candidates.map((row) => [row.id, row.name, row.category, row.code, row.spec, row.selectable]) }))
    .digest('hex');
}

// 服务端签名令牌：绑定会员与原号、本次规范化档案资料与当次有权候选快照
export function reviewToken(createKey: string, fields: CreateFields, candidates: Candidate[], key: string) {
  return createHmac('sha256', key)
    .update(JSON.stringify({ v: CREATE_PROTOCOL, key: createKey, profile: profileDigest(fields), rows: reviewDigest(candidates) }))
    .digest('hex');
}
