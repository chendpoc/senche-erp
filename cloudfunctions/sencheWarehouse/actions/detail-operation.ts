import { DETAIL_WRITE_ARITY } from './request-policy.ts';
import { memberKey, REQUEST_ID } from './warehouse-target.ts';

export function detailOperation(action: string, args: unknown[], identity: string, receipts: Record<string, string> | undefined,
  writeScope: () => string) {
  const arity = DETAIL_WRITE_ARITY.get(action);
  const detailOperationId = arity === undefined ? undefined : args[arity];
  if (action === 'addSampleNote' && (detailOperationId === undefined || args[arity! + 1] !== writeScope())) {
    return { result: { ok: false, code: 'SCOPE', message: '请重新打开样品后提交跟进' } };
  }
  let detailReceiptKey;
  let detailDigest;
  if (detailOperationId !== undefined) {
    if (typeof detailOperationId !== 'string' || !REQUEST_ID.test(detailOperationId)) {
      return { result: { ok: false, code: 'ACTION', message: '操作编号无效' } };
    }
    if (args[arity! + 1] !== undefined && args[arity! + 1] !== writeScope()) {
      return { result: { ok: false, code: 'SCOPE', message: '当前成员身份或仓库已变化' } };
    }
    detailReceiptKey = identity + ':' + detailOperationId;
    detailDigest = memberKey(JSON.stringify([action, ...args.slice(0, arity)]));
    const receipt = receipts?.[detailReceiptKey];
    if (receipt) {
      if (receipt !== detailDigest) return { result: { ok: false, code: 'CONFLICT', message: '操作编号已用于其他内容' } };
      return { result: { ok: true, data: { operationId: detailOperationId } } };
    }
  }
  return { detailOperationId, detailReceiptKey, detailDigest };
}
