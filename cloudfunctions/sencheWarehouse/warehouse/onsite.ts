import type { OnsiteFact, OnsiteInput, Sample, User, WarehouseState } from './types.ts';
const { text, key, now, mint } = require('./core.ts') as import('./core.ts').Core;

const ONSITE_COMMANDS: Record<string, 'receipt' | 'stock'> = { registerOnsiteReceipt: 'receipt', confirmOnsiteStock: 'stock' };
const { onsitePhase: onsitePhaseValue } = require('@senche/constants');
const ONSITE_LABELS: Record<string, string> = { ...require('@senche/constants').onsitePhaseLabels, [onsitePhaseValue.stocked]: '已入库' };
const ONSITE_REQUEST = /^[a-z0-9-]{16,96}$/i;
const ONSITE_DIGEST = /^[a-f0-9]{64}$/;
const ONSITE_NODE = /^[a-z0-9][a-z0-9-]{0,95}$/i;
const onsiteMatch = (value: unknown, pattern: RegExp) => typeof value === 'string' && pattern.test(value);
function onsiteOperationId(sampleId: string, command: string) {
  return `onsite:${sampleId}:${command}`;
}
function onsitePhase(sample: Sample) {
  const workflow = sample?.onsiteWorkflow;
  if (!workflow) return null;
  if (workflow.stock) return onsitePhaseValue.stocked;
  if (!workflow.receipt) return onsitePhaseValue.awaitingReceipt;
  return workflow.receipt.reviewReason ? onsitePhaseValue.needsReview : onsitePhaseValue.awaitingStock;
}
function onsiteQuantity(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 10000;
}
function validOnsiteWorkflow(sample: Sample, state: WarehouseState) {
  const workflow = sample.onsiteWorkflow;
  if (workflow === undefined) return true;
  if (!workflow || sample.deliveryMode !== 'onsite' || !onsiteMatch(workflow.releaseId, ONSITE_DIGEST) ||
      !onsiteMatch(workflow.currentNodeId, ONSITE_NODE) || !Number.isSafeInteger(workflow.revision) || workflow.revision < 1) return false;
  const { receipt, stock } = workflow;
  const factValid = (fact: OnsiteFact | undefined) => Boolean(fact && text(fact.id) && text(fact.actor) && text(fact.at) &&
    state.users.some(member => member.id === fact.actorId) && onsiteMatch(fact.requestId, ONSITE_REQUEST) &&
    onsiteMatch(fact.digest, ONSITE_DIGEST) && Number.isSafeInteger(fact.revision) && fact.revision >= 2 && fact.revision <= workflow.revision);
  if (receipt !== undefined && (!factValid(receipt) || (receipt.quantity === null ? !receipt.reviewReason : !onsiteQuantity(receipt.quantity)) ||
      (!receipt.reviewReason && receipt.quantity !== sample.quantity))) return false;
  return stock === undefined || Boolean(factValid(stock) && receipt && !receipt.reviewReason &&
    stock.revision > receipt.revision && stock.quantity === receipt.quantity &&
    state.shelves.some(shelf => shelf.id === stock.shelfId) && text(stock.shelfName));
}
function onsiteProgress(sample: Sample, currentStockQuantity: number) {
  const { receipt, stock } = sample.onsiteWorkflow!;
  const phase = onsitePhase(sample)!;
  const history: Array<Record<string, unknown>> = [];
  if (receipt) {
    const { id, quantity, actor, at, reviewReason } = receipt;
    history.push({ id, command: 'registerOnsiteReceipt', quantity, actor, at, ...(reviewReason ? { reviewReason } : {}) });
  }
  if (stock) {
    const { id, quantity, actor, at, shelfId, shelfName } = stock;
    history.push({ id, command: 'confirmOnsiteStock', quantity, actor, at, shelfId, shelfName });
  }
  return { phase, label: ONSITE_LABELS[phase], receivedQuantity: receipt?.quantity ?? null,
    stockedQuantity: stock?.quantity ?? 0, currentStockQuantity, history,
    ...(receipt?.reviewReason ? { reviewReason: receipt.reviewReason } : {}) };
}
function onsiteAssert(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw Object.assign(new Error(message), { onsiteCode: `ONSITE_${code}` });
}
function onsiteAdminSample(state: WarehouseState, sampleId: string): { member: User; sample: Sample } {
  const member = state.users.find(user => user.id === state.userId && user.active && user.role === 'admin');
  const sample = state.samples.find(row => row.id === sampleId);
  onsiteAssert(member && sample?.onsiteWorkflow, 'ACCESS', '当前批次或操作不可访问。');
  return { member, sample };
}
function onsiteResult(fact: OnsiteFact, slot: 'receipt' | 'stock', status: string, operationId: string) {
  const phase = slot === 'stock' ? 'stocked' : fact.reviewReason ? 'needsReview' : 'awaitingStock';
  return { status, operationId, factId: fact.id, quantity: fact.quantity, revision: fact.revision, phase };
}
function findOnsiteResult(state: WarehouseState, input: OnsiteInput) {
  const { sample, member } = onsiteAdminSample(state, input.sampleId);
  const command = Object.keys(ONSITE_COMMANDS).find(name => onsiteOperationId(sample.id, name) === input.operationId);
  onsiteAssert(command && onsiteMatch(input.requestId, ONSITE_REQUEST) &&
    (input.digest === undefined || onsiteMatch(input.digest, ONSITE_DIGEST)),
  'INVALID', '现场办理参数无效。');
  const target = ONSITE_COMMANDS[command];
  const workflow = sample.onsiteWorkflow!;
  const previous = [workflow.receipt, workflow.stock].find(fact => fact?.actorId === member.id && fact.requestId === input.requestId);
  if (previous) {
    onsiteAssert(previous === workflow[target] && (input.digest === undefined || previous.digest === input.digest),
      'CONFLICT', '操作编号已用于其他办理内容。');
    return onsiteResult(previous, target, 'replayed', input.operationId);
  }
  return workflow[target] ? onsiteResult(workflow[target], target, 'alreadyApplied', input.operationId) : null;
}
function applyOnsiteAction(state: WarehouseState, input: OnsiteInput) {
  const { sample, member } = onsiteAdminSample(state, input.sampleId);
  const workflow = sample.onsiteWorkflow!;
  const receiptAction = input.command === 'registerOnsiteReceipt';
  onsiteAssert(!sample.deleted, 'ACCESS', '已归档批次不可办理。');
  onsiteAssert(workflow.releaseId === input.releaseId && workflow.currentNodeId === input.nodeId &&
    workflow.revision === input.expectedRevision && onsitePhase(sample) === (receiptAction ? 'awaitingReceipt' : 'awaitingStock'),
  'CONFLICT', '批次或可办操作已变化，请刷新后核对。');
  onsiteAssert(onsiteMatch(input.nextNodeId, ONSITE_NODE) && (!receiptAction || onsiteMatch(input.reviewNodeId, ONSITE_NODE)),
  'INVALID', '现场办理去向无效。');
  const values = input.values || {};
  const note = values.note === undefined ? '' : values.note;
  onsiteAssert(typeof note === 'string' && note.length <= 500, 'INVALID', '办理备注最多 500 字。');
  const fields = { actorId: member.id, actor: member.name, at: now(), requestId: input.requestId, digest: input.digest,
    revision: workflow.revision + 1, ...(note ? { note } : {}) };

  if (receiptAction) {
    const { receivedQuantity, receiptDecision } = values;
    onsiteAssert((['verified', 'partial', 'unknown'] as unknown[]).includes(receiptDecision), 'INVALID', '请选择收样核对结果。');
    onsiteAssert(receivedQuantity === undefined ? receiptDecision !== 'verified' : onsiteQuantity(receivedQuantity),
      'INVALID', '实收数量应为 0 至 10000 的整数。');
    const quantity = (receivedQuantity ?? null) as number | null;
    const reviewReason = receiptDecision === 'partial' ? '部分合格' : receiptDecision === 'unknown' ? '数量待核对' :
      quantity !== sample.quantity ? '实收与申报不符' : '';
    const fact: OnsiteFact = { id: key(state, 'onsite-receipt'), quantity, ...fields, ...(reviewReason ? { reviewReason } : {}) };
    workflow.receipt = fact;
    workflow.currentNodeId = reviewReason ? input.reviewNodeId! : input.nextNodeId!;
    workflow.revision = fact.revision;
    log(state, sample, '登记现场收样', reviewReason || `实收 ${quantity} 件`);
    return onsiteResult(fact, 'receipt', 'applied', input.operationId);
  }

  const { stockQuantity, shelfId } = values;
  const shelf = state.shelves.find(row => row.id === shelfId && !row.deleted);
  onsiteAssert(onsiteQuantity(stockQuantity) && stockQuantity === workflow.receipt!.quantity && (stockQuantity as number) > 0 && shelf,
    'INVALID', '请按已核对实收量确认，并选择有效货位。');
  const quantity = stockQuantity as number;
  const fact: OnsiteFact = { id: key(state, 'onsite-stock'), quantity, shelfId: shelf.id, shelfName: shelf.name, ...fields };
  mint(state, sample, { quantity: fact.quantity, shelfId: fact.shelfId, receivedAt: workflow.receipt!.at });
  workflow.stock = fact;
  workflow.currentNodeId = input.nextNodeId!;
  workflow.revision = fact.revision;
  log(state, sample, '确认现场入库', `入库 ${fact.quantity} 件，货位 ${fact.shelfName}`);
  return onsiteResult(fact, 'stock', 'applied', input.operationId);
}
const { log } = require('./access.ts') as import('./access.ts').Access;

const onsite = { ONSITE_COMMANDS, ONSITE_LABELS, onsiteOperationId, onsitePhase, validOnsiteWorkflow, onsiteProgress,
  onsiteAssert, findOnsiteResult, applyOnsiteAction };
export type Onsite = typeof onsite;
module.exports = onsite;
