import { z } from 'zod';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { permissionCode } from '@senche/constants';
import { AppError } from './actions/app-error.ts';
import { basicExcelCommit, basicExcelPreviewResult, basicExcelReceiptPath, prepareBasicExcelPreview } from './basic-excel-import.ts';
import { FlowError } from './flow-fields.ts';
import { sharedNativeAuth } from './shared-native-auth.ts';
import type { NativeContext } from './native-auth.ts';
import { nativeIdentityDigest } from './native-auth.ts';
import { miniStageArgs, supportsMiniStage } from './stage.ts';
import { writeFingerprint } from './stage-write.ts';
import { failure, sharedRpc, targetEnvironment } from './shared-rpc.ts';

const hash = nativeIdentityDigest;
const uploadInput = z.strictObject({
  fileId: z.string().max(512),
  ticket: z.string().regex(/^[0-9a-f]{64}$/),
});
type ImportStorage = {
  bucket: string;
  secret: string;
  download: (fileId: string) => Promise<Buffer>;
  upload: (path: string, bytes: Buffer) => Promise<string>;
  url: (fileId: string) => Promise<string>;
};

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
  storage?: ImportStorage,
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
  const { input, key } = staged;
  const identity = hash(ctx.appId, ctx.openId);
  const send = (operation: string, payload: unknown, requestKey?: string) => sharedRpc('senche_native_material_v1', {
    workspace,
    app_id: ctx.appId,
    identity_hash: identity,
    operation,
    input: payload,
    request_key: requestKey ?? null,
    fingerprint: requestKey === undefined ? null : writeFingerprint(payload, phoneSecret),
  }, apiKey, request);

  if (event.action === 'excel.reserveImport' || event.action === 'excel.previewImport') {
    if (!storage?.secret) return failure('EXCEL_SETUP');
    const session = await sharedNativeAuth('auth.mpSession', [], ctx, workspace, apiKey, request);
    if (!session.ok) return session;
    if (!session.data.permissions.includes(permissionCode.sampleImportXlsx)) return failure('FORBIDDEN');
    const actor = session.data.user.id;
    const directory = `excel/${workspace}/incoming/${ctx.openId}/`;
    const prefix = `cloud://${targetEnvironment}.${storage.bucket}/${directory}`;
    const sign = (fileId: string) => createHmac('sha256', storage.secret)
      .update(JSON.stringify(['excel-upload-v1', workspace, actor, identity, fileId])).digest();
    if (event.action === 'excel.reserveImport') {
      if (!z.strictObject({}).safeParse(input).success) return failure('INVALID_ARGUMENT');
      const name = `${Date.now()}-${randomUUID()}.xlsx`;
      const fileId = prefix + name;
      return { ok: true as const, data: { cloudPath: `${storage.bucket}/${directory}${name}`, fileId, ticket: sign(fileId).toString('hex') } };
    }

    const parsed = uploadInput.safeParse(input);
    if (!parsed.success) return failure('INVALID_ARGUMENT');
    const { fileId, ticket } = parsed.data;
    const object = fileId.startsWith(prefix) && /^(\d{13})-[0-9a-f-]{36}\.xlsx$/.exec(fileId.slice(prefix.length));
    if (!object || !timingSafeEqual(sign(fileId), Buffer.from(ticket, 'hex')))
      return { ...failure('FORBIDDEN'), message: '上传凭据与当前成员不匹配' };
    if (Date.now() - Number(object[1]) > 30 * 60 * 1000)
      return { ...failure('INVALID_ARGUMENT'), message: '上传凭据已过期，请重新选择文件' };
    try {
      const workbook = await storage.download(fileId);
      const { jobId, fileHash, rows, receipt } = await prepareBasicExcelPreview(
        workbook, workspace, actor, storage.secret,
        async (sampleIds) => {
          const context = await send('excel.templateContext', { sampleIds, expectedActor: actor });
          if (!context.ok) throw new AppError(context.code, context.message, context.status);
          return context.body;
        }, ['miniprogram'],
      );
      const receiptFileId = await storage.upload(`${storage.bucket}/${basicExcelReceiptPath(workspace, jobId)}`, receipt);
      const reply = await send('excel.previewImport', { jobId, fileHash, rows, receiptFileId, expectedActor: actor }, key);
      if (!reply.ok) return reply;
      if (!reply.body || typeof reply.body !== 'object' || Array.isArray(reply.body)) return failure('UNAVAILABLE');
      return { ok: true as const, data: { ...reply.body, ...basicExcelPreviewResult(rows, await storage.url(receiptFileId)) } };
    } catch (error) {
      if (error instanceof AppError || error instanceof FlowError)
        return { ok: false as const, status: error.status, code: error.code, message: error.message };
      return failure('UNAVAILABLE');
    }
  }
  if (event.action === 'excel.commitImport' && !basicExcelCommit.safeParse(input).success) return failure('INVALID_ARGUMENT');

  let reply: Awaited<ReturnType<typeof send>>;
  try {
    reply = await send(event.action === 'excel.ledgerWorkbook' ? 'excel.ledger' : event.action, input, key);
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
