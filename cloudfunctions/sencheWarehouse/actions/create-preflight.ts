import { errorCode } from '@senche/constants';
import { createHash } from 'node:crypto';
import { canReadSample, createWarehouseApi, categoryCatalog, selectedCategory, typeShared, typeSelectable, typeVisible, typeCategory, mayViewSensitive } from '@senche/database/warehouse';
import { createEntryShape, storedEntry, isDigest, SEAL_REASON } from './create-receipts.ts';
import { canonicalCreate, flatText, flatName, reviewToken, type CreateFields } from './create-signature.ts';
import { readScope } from './request-scope.ts';
import { errorResult } from './error-result.ts';

type Entity = { id: string };
type CreateState = { samples: Entity[]; users: Entity[]; units: { sampleId: string; typeId: string; status: string }[];
  types: { id: string; name: string; code: string; spec?: string; archived?: boolean }[] };
type WarehouseDoc = { state: CreateState; createRequests?: Record<string, unknown> };
type Intent = Exclude<ReturnType<typeof readCreateIntent>, false | null>;
type Preflight = { data: WarehouseDoc; userId: string; fields: CreateFields; intent: ReturnType<typeof readCreateIntent>;
  requestId: string; env: NodeJS.ProcessEnv; envId: unknown; derivedKey: string };
const signingTrusted = (env: NodeJS.ProcessEnv, envId: unknown) => Boolean(env.SENCHE_WAREHOUSE_SIGNING_KEY) ||
  /(^|[^a-z])(test|isolated)([^a-z]|$)/i.test(String(envId || ''));
// 兼容期旧入口开关：灰度结束后置 block 即可停写旧客户端建档，不用改代码重发
const legacyCreate = (env: NodeJS.ProcessEnv) => (env.SENCHE_LEGACY_CREATE || 'allow') !== 'block';
export function sampleOpenable(data: WarehouseDoc, userId: string, id: string) {
  const sample = data.state.samples.find((entry) => entry.id === id);
  const user = data.state.users.find((entry) => entry.id === userId);
  return canReadSample(sample, user);
}

// 只读查询与封存共用同一判定：终态优先，残缺条目报无法核实而不是当成未提交
export function createRequestState(data: WarehouseDoc, userId: string, requestId: string) {
  const entry = storedEntry(data.createRequests || {}, `${userId}:${requestId}`);
  const shape = createEntryShape(entry);
  if (shape === 'sealed') return { status: 'rejectedFinal', reason: SEAL_REASON };
  if (shape === 'committed' || shape === 'legacy') {
    const { id } = entry as { id: string };
    return { status: 'committed', id, canOpen: sampleOpenable(data, userId, id) };
  }
  if (shape === 'corrupt') return { status: 'pending', reason: 'unverifiable' };
  return { status: 'pending' };
}

// 意图必须放在 args[0] 之外：旧摘要只对 args[0] 取摘要，旧成功记录才可按原字段回放
export function readCreateIntent(input: unknown) {
  const value = input as { intent?: unknown; review?: unknown; scope?: unknown } | null;
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return false;
  if (value.intent !== 'useExisting' && value.intent !== 'createNew') return false;
  const review = value.review === undefined || value.review === null ? '' : value.review;
  if (typeof review !== 'string' || (review && !isDigest(review))) return false;
  return { intent: value.intent, review, scope: readScope(value.scope) };
}

// 候选与选用资格在同一份 state、同一 revision 内按共享权限判定；可用件只计已上架且可交付的单件
function createCandidates(state: CreateState, fields: CreateFields, viewer: Entity | undefined) {
  const name = flatName(fields.name);
  if (!name) return [];
  const selection = selectedCategory(categoryCatalog(state), fields);
  const category = selection ? selection.path.join(' / ') : (Array.isArray(fields.category) ? fields.category.join(' / ') : '');
  const visibleIds = new Set(state.samples.filter(sample => canReadSample(sample, viewer)).map(sample => sample.id));
  return state.types
    // 只列有共享依据的档案：因历史寄样获得的查阅资格不能变成他人的新选资格
    .filter((type) => typeShared(state, type, viewer) && flatName(type.name) === name)
    .map((type) => ({
      id: type.id, name: type.name, code: type.code, spec: type.spec || '',
      category: typeCategory(state, type, viewer), archived: Boolean(type.archived),
      selectable: typeSelectable(state, type, viewer),
      availableQuantity: state.units.filter((unit) => visibleIds.has(unit.sampleId) && unit.typeId === type.id && unit.status === 'stored').length,
    }))
    .filter((row) => !row.category || !category || row.category === category)
    .sort((a, b) => (a.id < b.id ? -1 : (a.id > b.id ? 1 : 0)));
}

// 建档前置判定：原号终态优先，其次意图形状，最后新提交的授权、字段与候选；本函数不写库、不推 revision
export function preflightCreate({ data, userId, fields, intent, requestId, env, envId, derivedKey }: Preflight) {
  const previous = storedEntry(data.createRequests || {}, `${userId}:${requestId}`);
  const shape = createEntryShape(previous);
  const legacyDigest = createHash('sha256').update(JSON.stringify(fields || {})).digest('hex');
  const creator = data.state.users.find((entry) => entry.id === userId);
  const contentDigest = (value: Intent, sensitive = mayViewSensitive(data.state, creator)) => createHash('sha256')
    .update(JSON.stringify(canonicalCreate(fields, value, sensitive))).digest('hex');
  if (shape === 'sealed') return { sealed: true };
  if (shape === 'corrupt') return { error: { code: 'CONFLICT', message: '该建档请求的原记录无法核实，请联系管理员' } };
  if (shape === 'committed' || shape === 'legacy') {
    const receipt = previous as { digest: string; id: string };
    // 意图形状不影响已成功的原号：先报告终态，无法比对内容时才拒绝并引导按原号查询
    const expected = shape === 'legacy' ? legacyDigest : (intent ? contentDigest(intent) : '');
    // A masking change after commit cannot invalidate the caller's original content receipt.
    const priorProjection = shape === 'committed' && intent && contentDigest(intent, !mayViewSensitive(data.state, creator));
    if (!expected || (receipt.digest !== expected && receipt.digest !== priorProjection)) {
      return { error: { code: 'CONFLICT', message: '这次建档请求已用于其他内容，请按原编号查询结果' } };
    }
    if (!intent) return { terminal: { id: receipt.id } };
    return { terminal: { status: 'committed', id: receipt.id, canOpen: sampleOpenable(data, userId, receipt.id) } };
  }
  if (intent === false) return { error: { code: 'ACTION', message: '建档意图无效' } };
  if (!intent) {
    // 旧客户端仍可显式选用已有档案，但不再允许空 typeId 隐式新建；兼容期可用开关停写旧入口
    if (!legacyCreate(env) || !flatText(fields.typeId)) {
      return { error: { code: 'REJECTED', message: '请升级小程序后再提交：新建规格档案前需核对同名候选' } };
    }
    return { digest: legacyDigest };
  }
  if (intent.intent === 'useExisting') {
    const typeId = flatText(fields.typeId);
    if (!typeId) return { error: { code: 'REJECTED', message: '请选择有效的规格档案' } };
    const type = data.state.types.find((entry) => entry.id === typeId);
    // 无权档案与不存在的档案同一提示：不得借错误文案暴露他人私有档案
    if (!type || !typeVisible(data.state, type, creator)) {
      return { error: { code: 'REJECTED', message: '请选择有效的规格档案' } };
    }
    if (!typeSelectable(data.state, type, creator)) {
      return { error: { code: 'REJECTED', message: '该规格档案已归档，不能用于新寄样' } };
    }
    return { digest: contentDigest(intent) };
  }
  if (flatText(fields.typeId)) return { error: { code: 'REJECTED', message: '新建规格档案不能同时选用已有档案' } };
  if (!flatText(fields.spec)) return { error: { code: 'REJECTED', message: '请填写可辨认规格' } };
  // 缺签名密钥时令牌不可信：关闭新建建档，而不是用可推导的缺省密钥签发
  if (!signingTrusted(env, envId)) return { error: { code: errorCode.signing, message: '云函数未配置签名密钥，已暂停新建规格档案，请联系管理员' } };
  const candidates = createCandidates(data.state, fields, creator);
  const token = candidates.length ? reviewToken(`${userId}:${requestId}`, fields, candidates, env.SENCHE_WAREHOUSE_SIGNING_KEY || derivedKey) : '';
  // 令牌绑定了本次资料与当次候选：候选新增、消失、归档或资料变化（含清空）都必须重新核对
  if (intent.review !== token) {
    return { review: { status: 'needsReview', reason: intent.review ? 'candidatesChanged' : 'candidatesFound', candidates, reviewToken: token } };
  }
  return { digest: contentDigest(intent) };
}

// 预核：用真实保存事务跑一次校验但丢弃结果（transaction 内部自行克隆状态，真实状态不被改写），只回报错误
export async function dryRunCreate(data: WarehouseDoc, fields: CreateFields) {
  const api = createWarehouseApi(() => data.state, () => {});
  try {
    await api.saveSample(fields, '');
    return null;
  } catch (error) {
    return errorResult(error);
  }
}
