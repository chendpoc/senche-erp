import { basicExcelCommit } from './basic-excel-import.ts';
import { AppError } from './actions/app-error.ts';
import type { TransactionContext } from './database.ts';
import { databaseFailure } from './shared-rpc.ts';
import { dispatchRbac } from './rbac.ts';
import type { Actor } from './rbac-access.ts';
import { idempotentWrite, writeFingerprint } from './stage-write.ts';

const reads = new Set([
  'samples.list',
  'samples.pool',
  'samples.detail',
  'inbound.batches',
  'master.categories.lookup',
  'master.categories.get',
  'master.shelves.lookup',
  'master.shelves.get',
  'master.suppliers.lookup',
  'qrcode.resolve',
  'audit.list',
  'operations.result',
  'excel.ledger',
  'excel.ledgerWorkbook',
  'rbac.users.list',
]);
const writes = new Set([
  'samples.create',
  'samples.update',
  'samples.archive',
  'samples.reassign',
  'inbound.receipts',
  'inbound.confirm',
  'inbound.claim',
  'master.categories.create',
  'master.categories.update',
  'master.categories.delete',
  'master.shelves.create',
  'master.shelves.update',
  'master.shelves.delete',
  'excel.previewImport',
  'excel.commitImport',
  'rbac.users.create',
  'rbac.users.update',
]);
const material = new Set([...reads, ...writes].filter(action => !action.startsWith('rbac.')));
const invalid = () => new AppError('INVALID_ARGUMENT', '请求字段无效', 400);

export function supportsMiniStage(action: string) {
  return material.has(action) || action === 'rbac.users.list' || writes.has(action) && action.startsWith('rbac.users.');
}

export function miniStageArgs(action: string, args: unknown[]) {
  if (!supportsMiniStage(action) || args.length !== (reads.has(action) ? 1 : 2)) throw invalid();
  if (reads.has(action)) return { input: args[0], key: undefined };
  const key = args[1];
  if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(key))
    throw new AppError('INVALID_IDEMPOTENCY_KEY', '请提供有效的幂等键', 400);
  if (action === 'excel.commitImport') {
    const parsed = basicExcelCommit.safeParse(args[0]);
    if (!parsed.success) throw invalid();
    return { input: parsed.data, key };
  }
  return { input: args[0], key };
}

export async function dispatchMiniStage(
  tx: TransactionContext,
  actor: Actor,
  action: string,
  input: unknown,
  key: unknown,
  phoneSecret: string,
) {
  if (action === 'excel.ledgerWorkbook') {
    const data = await dispatchMiniStage(tx, actor, 'excel.ledger', input, undefined, phoneSecret) as { rows: Record<string, unknown>[] };
    const { buildLedgerWorkbook } = await import('./excel-ledger.ts');
    return { fileName: '样品台账.xlsx', base64: (await buildLedgerWorkbook(data.rows)).toString('base64') };
  }
  const read = reads.has(action) || action === 'excel.templateContext';
  if (!material.has(action) && action !== 'excel.templateContext') throw invalid();
  if (writes.has(action) && (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)))
    throw new AppError('INVALID_IDEMPOTENCY_KEY', '请提供有效的幂等键', 400);
  const fingerprint = writes.has(action) ? writeFingerprint(input, phoneSecret) : null;
  try {
    const result = await tx.query<{ data: unknown }>(
      `SELECT stage_material_v1((SELECT workspace_id FROM gateway_workspace WHERE singleton),$1,$2,$3,$4,$5,$6) AS data`,
      [
        actor.userId,
        actor.clientScope,
        action,
        input,
        read ? null : key,
        fingerprint,
      ],
    );
    return result.rows[0].data;
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (typeof code !== 'string') throw error;
    const mapped = databaseFailure(code, error instanceof Error ? error.message : '');
    throw new AppError(mapped.code, mapped.message, mapped.status);
  }
}

export async function dispatchMiniRbac(
  tx: TransactionContext,
  actor: Actor,
  action: string,
  input: unknown,
  key: unknown,
  phoneSecret: string,
) {
  if (!['rbac.users.list', 'rbac.users.create', 'rbac.users.update'].includes(action)) throw invalid();
  const run = () => dispatchRbac(tx, actor, action, input, phoneSecret);
  if (reads.has(action)) return run();
  const workspace = await tx.query<{ workspace_id: string }>(
    'SELECT workspace_id FROM gateway_workspace WHERE singleton',
  );
  return idempotentWrite(tx, {
    workspace: workspace.rows[0]?.workspace_id ?? '',
    actor: actor.userId,
    operation: action,
    key: typeof key === 'string' ? key : undefined,
    input,
    fingerprintSecret: phoneSecret,
  }, run);
}
