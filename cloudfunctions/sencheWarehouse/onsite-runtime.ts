import { errorCode } from '@senche/constants';
import { createHash } from 'node:crypto';
import type { OnsiteCommand, OnsitePhase, OnsiteRelease, onsiteFormForShelves, parseOnsiteActionValues } from './workflow/onsite-definition.ts';

type BoundWorkflow = { releaseId: string; currentNodeId: string; revision: number };
type Batch = { id: string; deleted?: boolean; onsiteWorkflow?: BoundWorkflow };
type RuntimeData = { state: { samples: Batch[]; shelves: { id: string; name: string; deleted?: boolean }[] } };
type Receipt = { status: 'applied' | 'replayed' | 'alreadyApplied'; factId: string; quantity: number | null; revision: number; phase: OnsitePhase };
type ResultRequest = { sampleId: string; operationId: string; requestId: string; digest?: string };
type ActionRequest = ResultRequest & { releaseId: string; nodeId: string; expectedRevision: number; command: OnsiteCommand;
  nextNodeId: string; reviewNodeId?: string; values: ReturnType<typeof parseOnsiteActionValues> };
type Release = { releaseId: string; releaseTag: string; definition: OnsiteRelease };
type Runtime = { loadRelease(workspaceId: string, releaseId: string): Promise<Release>; formForShelves: typeof onsiteFormForShelves;
  parseActionValues: typeof parseOnsiteActionValues };
type Warehouse = {
  getSample(sampleId: string): Promise<{ sample: { onsiteProgress?: { label: string; receivedQuantity: number | null; stockedQuantity: number } } } | null>;
  getOnsiteActionResult(request: ResultRequest): Promise<Receipt | null>;
  applyOnsiteAction(request: ActionRequest): Promise<Receipt>;
};
type RuntimeRequest = { action: string; input: Record<string, unknown> | null; onsite: Runtime | null; workspaceId: string;
  warehouse: Warehouse; operationFor(sampleId: string, command: OnsiteCommand): string; phaseFor(batch: Batch): OnsitePhase | null;
  data: RuntimeData; warehousePayloadLimit?: number; scope: string; member: { role: string }; revision: number; commit(revision: number, value: string): Promise<boolean> };

const invalid = { ok: false, code: errorCode.onsiteInvalid, message: '现场办理参数无效。' };
const unavailable = { ok: false, code: errorCode.onsiteSetup, message: '该批次的流程版本暂不可用，请稍后核实。' };
const forbidden = { ok: false, code: 'ONSITE_ACCESS', message: '当前批次或操作不可访问。' };
const conflict = { ok: false, code: errorCode.onsiteConflict, message: '批次或可办操作已变化，请刷新后核对。' };
const requestPattern = /^[a-z0-9-]{16,96}$/i;
const samplePattern = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const ok = (data: unknown) => ({ ok: true, data });

export function bindOnsite(sample: Batch, release: Release) {
  sample.onsiteWorkflow = { releaseId: release.releaseId, currentNodeId: release.definition.initialNodeId, revision: 1 };
}

export function boundCreateResult<T extends { id?: string }>(data: RuntimeData, result: T, mayOpen: boolean) {
  if (!mayOpen || !result?.id) return result;
  const releaseId = data.state.samples.find(sample => sample.id === result.id)?.onsiteWorkflow?.releaseId;
  return releaseId ? { ...result, releaseId } : result;
}

export async function handleOnsite({ action, input, onsite, workspaceId, warehouse, operationFor, phaseFor,
  data, scope, member, revision, commit, warehousePayloadLimit = 384 * 1024 }: RuntimeRequest) {
  if (!input || typeof input.sampleId !== 'string' || !samplePattern.test(input.sampleId)) return invalid;
  const { sampleId, operationId, requestId, expectedRevision, actionId, values: enteredValues } = input;
  const sample = data.state.samples.find(row => row.id === sampleId);
  let current;
  try { current = await warehouse.getSample(sampleId); }
  catch { return forbidden; }
  if (!current?.sample) return forbidden;
  const workflow = sample?.onsiteWorkflow;
  if (!sample || !workflow) return action === 'onsite.getRuntime' ? ok(null) : forbidden;
  if (action === 'onsite.getRuntime' && !current.sample.onsiteProgress) return forbidden;
  if (action !== 'onsite.getRuntime' && member.role !== 'admin') return forbidden;

  try {
    const submitting = action === 'onsite.apply';
    let digest;
    if (action !== 'onsite.getRuntime') {
      if (typeof requestId !== 'string' || !requestPattern.test(requestId) || typeof operationId !== 'string' || operationId.length > 140) return invalid;
      if (submitting) {
        if (!Number.isSafeInteger(expectedRevision) || typeof actionId !== 'string' || !enteredValues ||
            typeof enteredValues !== 'object' || Array.isArray(enteredValues)) return invalid;
        const values = Object.entries(enteredValues).sort(([left], [right]) => left.localeCompare(right));
        const contents = JSON.stringify([actionId, expectedRevision, values]);
        if (Buffer.byteLength(contents) > 8_000) return invalid;
        digest = createHash('sha256').update(contents).digest('hex');
      }
      const receipt = await warehouse.getOnsiteActionResult({ sampleId, operationId, requestId, digest });
      if (receipt || !submitting) return ok(receipt ? { ...receipt, operationId } : null);
    }
    if (!onsite) return unavailable;
    const release = await onsite.loadRelease(workspaceId, workflow.releaseId);
    const shelves = data.state.shelves.filter(shelf => !shelf.deleted).map(shelf => ({ label: shelf.name, value: shelf.id }));
    const phase = phaseFor(sample);
    const node = release.definition.nodes.find(candidate => candidate.id === workflow.currentNodeId);
    if (!node || node.phase !== phase) return unavailable;
    const eligible = member.role === 'admin' && !sample.deleted ? release.definition.actions.filter(candidate =>
      candidate.fromNodeId === node.id && candidate.roles.includes('admin') &&
      (candidate.command !== 'confirmOnsiteStock' || shelves.length)) : [];
    if (action === 'onsite.getRuntime') {
      const progress = current.sample.onsiteProgress;
      return ok({ ...progress, phase, label: progress?.label || node.title, stateTitle: node.title, releaseId: release.releaseId, releaseTag: release.releaseTag,
        currentNodeId: node.id, revision: workflow.revision, scope,
        remainingQuantity: phase === 'awaitingStock' ? Math.max(0, (progress?.receivedQuantity ?? 0) - (progress?.stockedQuantity ?? 0)) : 0,
        actions: eligible.map(candidate => {
          const choosingShelf = candidate.command === 'confirmOnsiteStock';
          return { id: candidate.id, title: candidate.title, operationId: operationFor(sample.id, candidate.command),
            form: choosingShelf ? { ...candidate.form, fields: candidate.form.fields.filter(field => field.key !== 'shelfId') } : candidate.form,
            ...(choosingShelf ? { shelfOptions: shelves } : {}) };
        }) });
    }
    const selected = eligible.find(candidate => candidate.id === actionId);
    if (!selected || expectedRevision !== workflow.revision || operationId !== operationFor(sample.id, selected.command) || typeof requestId !== 'string') return conflict;
    let values;
    try { values = onsite.parseActionValues(selected, enteredValues, shelves); }
    catch (error) { return { ...invalid, message: error instanceof Error ? error.message : invalid.message }; }
    const result = await warehouse.applyOnsiteAction({ sampleId: sample.id, releaseId: release.releaseId, nodeId: node.id,
      expectedRevision, command: selected.command, nextNodeId: selected.nextNodeId, reviewNodeId: selected.reviewNodeId,
      operationId, requestId, digest, values });
    const resultWithOperation = { ...result, operationId };
    if (result.status !== 'applied') return ok(resultWithOperation);
    const contents = JSON.stringify(data);
    if (Buffer.byteLength(contents) > warehousePayloadLimit) return { ok: false, code: 'CAPACITY', message: '试点仓库已达容量上限。' };
    return await commit(revision, contents) ? ok(resultWithOperation) : null;
  } catch (error) {
    if (error instanceof Error && 'onsiteCode' in error && typeof error.onsiteCode === 'string')
      return { ok: false, code: error.onsiteCode, message: error.message };
    return unavailable;
  }
}
