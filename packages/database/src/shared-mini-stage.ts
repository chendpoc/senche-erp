import { permissionCode } from '@senche/constants';
import { AppError } from './actions/app-error.ts';
import { basicExcelPreviewResult, basicExcelReceiptPath, miniExcelPreviewBytes, prepareBasicExcelPreview } from './basic-excel-import.ts';
import type { ExcelFiles } from './excel-shared.ts';
import { FlowError } from './flow-fields.ts';
import { sharedNativeAuth } from './shared-native-auth.ts';
import { z } from 'zod';
import type { NativeContext } from './native-auth.ts';
import { nativeIdentityDigest } from './native-auth.ts';
import { miniStageArgs, supportsMiniStage } from './stage.ts';
import { writeFingerprint } from './stage-write.ts';
import { failure, sharedRpc, targetEnvironment } from './shared-rpc.ts';

const hash = nativeIdentityDigest;

export function supportsSharedMiniStage(env: string, action: unknown): action is string {
  return env === targetEnvironment && typeof action === 'string' &&
    !action.startsWith('rbac.') && supportsMiniStage(action);
}

export async function sharedMiniStage(
  event: { action?: unknown; args?: unknown },
  ctx: NativeContext,
  workspace: string,
  apiKey: string | undefined,
  phoneSecret: string,
  request: typeof fetch = fetch,
  excelFiles?: ExcelFiles,
) {
  if (
    ctx.client !== 'miniprogram' ||
    !ctx.openId ||
    !/^[A-Za-z0-9_-]{20,128}$/.test(ctx.openId) ||
    !ctx.appId ||
    !/^wx[A-Za-z0-9]{16,32}$/.test(ctx.appId)
  )
    return failure('UNAUTHORIZED');
  if (!apiKey) return failure('AUTH_SETUP');
  if (!supportsSharedMiniStage(targetEnvironment, event.action) || !Array.isArray(event.args))
    return failure('INVALID_ARGUMENT');

  let staged: ReturnType<typeof miniStageArgs>;
  try {
    staged = miniStageArgs(event.action, event.args);
  } catch (error) {
    return failure(error instanceof AppError && error.code === 'INVALID_IDEMPOTENCY_KEY'
      ? 'INVALID_IDEMPOTENCY_KEY' : 'INVALID_ARGUMENT');
  }

  const send = (operation: string, input: unknown, key?: string, expectedActor?: string) => sharedRpc('senche_native_material_v1', {
    workspace,
    app_id: ctx.appId,
    identity_hash: hash(ctx.appId!, ctx.openId!),
    operation,
    input: expectedActor === undefined ? input : { ...(input as Record<string, unknown>), expectedActor },
    request_key: key ?? null,
    fingerprint: key === undefined ? null : writeFingerprint(input, phoneSecret),
  }, apiKey, request);
  if (event.action === 'excel.previewImport') {
    if (!excelFiles) return failure('EXCEL_SETUP');
    const session = await sharedNativeAuth('auth.mpSession', [], ctx, workspace, apiKey, request);
    if (!session.ok) return session;
    if (!session.data.permissions.includes(permissionCode.sampleImportXlsx)) return failure('FORBIDDEN');
    const expectedActor = session.data.user.id;
    try {
      const { jobId, fileHash, rows, receipt } = await prepareBasicExcelPreview(
        staged.input, workspace, expectedActor, excelFiles.secret,
        async sampleIds => {
          const context = await send('excel.templateContext', { sampleIds }, undefined, expectedActor);
          if (!context.ok) throw new AppError(context.code, context.message, context.status);
          return context.body;
        }, ['miniprogram'],
      );
      const receiptFileId = await excelFiles.upload(basicExcelReceiptPath(workspace, jobId), receipt);
      const preview = await send(event.action, { jobId, fileHash, receiptFileId, rows }, staged.key, expectedActor);
      if (!preview.ok) return preview;
      if (!preview.body || typeof preview.body !== 'object' || Array.isArray(preview.body)) return failure('UNAVAILABLE');
      return { ok: true as const, data: {
        ...preview.body,
        ...basicExcelPreviewResult(rows, await excelFiles.url(receiptFileId), miniExcelPreviewBytes),
      } };
    } catch (error) {
      if (error instanceof AppError || error instanceof FlowError)
        return { ok: false as const, status: error.status, code: error.code, message: error.message };
      return failure('UNAVAILABLE');
    }
  }
  let reply: Awaited<ReturnType<typeof send>>;
  try {
    reply = await send(event.action === 'excel.ledgerWorkbook' ? 'excel.ledger' : event.action, staged.input, staged.key);
  } catch {
    return failure('INVALID_ARGUMENT');
  }
  if (!reply.ok) return reply;
  if (!reply.body || typeof reply.body !== 'object' || Array.isArray(reply.body)) return failure('UNAVAILABLE');
  if (event.action === 'excel.ledgerWorkbook') {
    const rows = z.object({ rows: z.array(z.record(z.string(), z.unknown())) }).safeParse(reply.body);
    if (!rows.success) return failure('UNAVAILABLE');
    const { buildLedgerWorkbook } = await import('./excel-ledger.ts');
    return { ok: true as const, data: { fileName: '样品台账.xlsx', base64: (await buildLedgerWorkbook(rows.data.rows)).toString('base64') } };
  }
  return { ok: true as const, data: reply.body };
}
