import type { CreateFields } from './create-signature.ts';
import { errorResult } from './error-result.ts';
import type { DocumentWrite } from './document-write.ts';
import { CREATE_READ } from './request-policy.ts';
import { readScope, sameScope } from './request-scope.ts';
import { createPaused, DERIVED_SIGNING_KEY, SCOPE_ERROR } from './warehouse-target.ts';
import { boundCreateResult } from '../onsite-runtime.ts';
import { createRequestState, readCreateIntent, sampleOpenable, preflightCreate, dryRunCreate } from './create-preflight.ts';
import { CREATE_PROTOCOL, SEAL_LIMITS, SEALED_STATE, SEAL_REASON, createEntryShape, sealQuota } from './create-receipts.ts';

type Data = Parameters<typeof createRequestState>[0] & Parameters<typeof boundCreateResult>[0];
type Scope = NonNullable<ReturnType<typeof readScope>>;
export async function handleCreateReceipt(action: string, [requestId, expected]: [string, unknown], data: Data, scope: Scope,
  { revision, commit, warehousePayloadLimit, report }: DocumentWrite) {
  if (!sameScope(readScope(expected), scope)) return SCOPE_ERROR;
  const userId = scope.memberId;
  const terminal = createRequestState(data, userId, requestId);
  if (action === CREATE_READ || terminal.status !== 'pending' || terminal.reason === 'unverifiable') {
    return { ok: true, data: { ...boundCreateResult(data, terminal, Boolean(terminal.canOpen)), scope, createProtocol: CREATE_PROTOCOL } };
  }
  const sealedKey = `${userId}:${requestId}`;
  const limit = sealQuota(data, userId, sealedKey);
  if (limit) {
    report('seal_quota', { code: `CAPACITY_${limit.toUpperCase()}` });
    return { ok: true, data: { status: 'pending', reason: 'capacity', code: 'CAPACITY', scope, createProtocol: CREATE_PROTOCOL } };
  }
  data.createRequests = data.createRequests || {};
  data.createRequests[sealedKey] = { status: 'rejectedFinal', reason: SEAL_REASON };
  const sealedPayload = JSON.stringify(data);
  if (Buffer.byteLength(sealedPayload, 'utf8') > warehousePayloadLimit) {
    return { ok: true, data: { status: 'pending', reason: 'capacity', code: 'CAPACITY', scope, createProtocol: CREATE_PROTOCOL } };
  }
  if (!await commit(revision, sealedPayload)) return null;
  const requests = data.createRequests;
  const sealedKeys = Object.keys(requests)
    .filter((entryKey) => createEntryShape(requests[entryKey]) === 'sealed');
  if (sealedKeys.length >= SEAL_LIMITS.workspaceEntries * 0.75 ||
    sealedKeys.filter((entryKey) => entryKey.startsWith(`${userId}:`)).length >= SEAL_LIMITS.memberEntries * 0.75) {
    report('seal_quota', { code: 'SEAL_QUOTA_75' });
  }
  // 整文档额度也要到人预警：只按封存条数预警会漏掉「条数未满但字节已近上限」
  if (Buffer.byteLength(sealedPayload, 'utf8') >= warehousePayloadLimit * 0.75) {
    report('seal_quota', { code: 'PAYLOAD_QUOTA_75' });
  }
  return { ok: true, data: { ...SEALED_STATE, scope, createProtocol: CREATE_PROTOCOL } };
}

type CreateRequest = {
  data: Data; userId: string; fields: CreateFields; intent: ReturnType<typeof readCreateIntent>; requestId: string;
  createEnv: NodeJS.ProcessEnv; envId: string; env: NodeJS.ProcessEnv; scope: Scope;
  creating: boolean; reviewing: boolean; demoRelease?: unknown; checkCreateImages: () => void; checkSheetUpload: () => void;
};
export async function reviewCreateRequest({ data, userId, fields, intent, requestId, createEnv, envId, env, scope, creating, reviewing,
  demoRelease, checkCreateImages, checkSheetUpload }: CreateRequest) {
  // 意图形状在终态之后判定；范围只对合法意图校验，坏形状不会把已有终态变成 ACTION
  if (intent) {
    if (!sameScope(intent.scope, scope)) return SCOPE_ERROR;
  }
  if (reviewing && !intent) return { ok: false, code: 'ACTION', message: '建档意图无效' };
  // 顺序固定：先按原号定终态 → 再识别合法成功记录 → 最后才是新提交的意图、授权、字段与候选校验
  const pre = preflightCreate({ data, userId, fields: fields || {}, intent, requestId, env: createEnv, envId: envId, derivedKey: DERIVED_SIGNING_KEY });
  if (pre.error) return { ok: false, ...pre.error };
  if (pre.sealed) {
    // 旧在途函数和旧客户端只认 CONFLICT；新协议才拿结构化终态
    if (!intent && creating) return { ok: false, code: 'CONFLICT', message: '这次建档请求已用于其他内容' };
    return { ok: true, data: { ...SEALED_STATE, scope, createProtocol: CREATE_PROTOCOL } };
  }
  if (pre.terminal) return { ok: true, data: { ...boundCreateResult(data, pre.terminal,
    sampleOpenable(data, userId, pre.terminal.id)), scope, createProtocol: CREATE_PROTOCOL } };
  // 停写闸门只挡写入与预核：回滚窗口内旧客户端与已打开的新页面都不得再建档，终态与查询照常
  if (createPaused(env)) return { ok: false, code: 'PAUSE', message: '建档已暂停，请联系管理员后再提交' };
  try { checkSheetUpload(); } catch (error) { return errorResult(error); }
  if (demoRelease) {
    try { checkCreateImages(); }
    catch (error) { return errorResult(error); }
  }
  if (reviewing) {
    // 预核用真实保存逻辑在克隆状态上校验字段与档案资格：坏字段在写槽与正式提交之前就挡住
    const invalid = await dryRunCreate(data, fields);
    if (invalid) return invalid;
    if (pre.review) return { ok: true, data: { ...pre.review, scope, createProtocol: CREATE_PROTOCOL } };
    return { ok: true, data: { status: 'pending', candidates: [], reviewToken: '', scope, createProtocol: CREATE_PROTOCOL } };
  }
  if (pre.review) return { ok: true, data: { ...pre.review, scope, createProtocol: CREATE_PROTOCOL } };
  return { digest: pre.digest };
}
