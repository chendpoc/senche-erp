import { miniWorkflowActions, sharedMiniWorkflow, type MiniExcelStorage } from './shared-mini-workflow.ts';
import { reviewedAttachment } from './flow-runtime/stage-overview.ts';
import { selectionRpc } from './selection-rpc.ts';
import { z } from 'zod';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { permissionCode, sampleStatusLabels } from '@senche/constants';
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
type ImportStorage = MiniExcelStorage & { physicalBucket: string };
type SignPhotoUrls = (fileIds: string[]) => Promise<ReadonlyMap<string, string>>;
const photoMaterial = z.object({
  preparationStatus: z.string().nullish(),
  selectionMeetingReady: z.boolean().nullish(),
  material: z.object({
    photoKinds: z.array(z.string()).nullish(),
    productImages: z.array(z.string()).optional(),
    documents: z.array(z.object({ fileId: z.string() })).optional(),
  }),
});
const evidence = z.object({ evidenceFiles: z.array(z.string()).optional() });
const receiptEvidence = z.array(evidence.extend({ inspections: z.array(evidence).nullish() }));
const samplePage = z.looseObject({ rows: z.array(z.unknown()) });
const ledgerRows = z.array(z.record(z.string(), z.unknown()));
const ledgerQuery = z.record(z.string(), z.unknown());
const ledgerPreview = z.strictObject({ query: ledgerQuery });
const ledgerDownload = ledgerPreview.extend({ previewToken: z.string().regex(/^[0-9a-f]{64}$/) });
const filteredLedger = z.object({
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  rows: ledgerRows,
});
const miniLedgerMaxBytes = 512 * 1024;
const photoUrlBatchSize = 50;

function photoIds(row: unknown, thumbnailOnly: boolean) {
  const parsed = photoMaterial.safeParse(row);
  const images = parsed.success ? parsed.data.material.productImages ?? [] : [];
  const documents = parsed.success ? parsed.data.material.documents ?? [] : [];
  const refs = thumbnailOnly ? images.slice(0, 1) : images.concat(documents.map(doc => doc.fileId));
  // Keep the library cover. A meeting card can only show a product shot.
  if (thumbnailOnly && parsed.success && (parsed.data.selectionMeetingReady ?? parsed.data.preparationStatus === 'ready')) {
    const index = parsed.data.material.photoKinds?.indexOf('样品实拍') ?? -1;
    if (index > 0 && images[index]) refs.push(images[index]);
  }
  if (!thumbnailOnly && row && typeof row === 'object') {
    const batches = receiptEvidence.safeParse('batches' in row ? row.batches : 'rows' in row ? row.rows : []);
    if (batches.success) for (const batch of batches.data) {
      refs.push(...batch.evidenceFiles ?? []);
      for (const inspection of batch.inspections ?? []) refs.push(...inspection.evidenceFiles ?? []);
    }
  }
  return refs.filter(fileId => fileId.startsWith(`cloud://${targetEnvironment}.`));
}

async function presentSamplePhotos(action: string, body: object, signPhotoUrls: SignPhotoUrls) {
  const page = action === 'samples.detail' || action === 'inbound.batches' ? undefined : samplePage.safeParse(body);
  if (page && !page.success) return body;
  const rows = page?.data.rows ?? [body];
  const refs = rows.map(row => photoIds(row, page !== undefined));
  const uniqueIds = [...new Set(refs.flat())];
  const batches: string[][] = [];
  for (let start = 0; start < uniqueIds.length; start += photoUrlBatchSize) {
    batches.push(uniqueIds.slice(start, start + photoUrlBatchSize));
  }
  const results = await Promise.allSettled(batches.map(async batch => signPhotoUrls(batch)));
  const urls = new Map<string, string>();
  for (const [index, result] of results.entries()) {
    if (result.status !== 'fulfilled') continue;
    for (const fileId of batches[index]) {
      const url = result.value.get(fileId);
      if (url) urls.set(fileId, url);
    }
  }
  const projected = rows.map((row, index) => {
    if (!row || typeof row !== 'object' || !refs[index].length) return row;
    const photoUrls = Object.fromEntries(refs[index].flatMap(fileId => {
      const url = urls.get(fileId);
      return url ? [[fileId, url]] : [];
    }));
    return { ...row, photoUrls };
  });
  return page ? { ...body, rows: projected } : projected[0] as object;
}

export function supportsSharedMiniStage(env: string, action: unknown): action is string {
  return env === targetEnvironment && typeof action === 'string' &&
    !action.startsWith('rbac.') && (supportsMiniStage(action) || miniWorkflowActions.has(action) || action === 'workflow.currentNode' || action === 'workflow.previewFields' || action === 'workflow.executeAction');
}

export async function sharedMiniStage(
  event: { action?: unknown; args?: unknown },
  ctx: NativeContext,
  workspace: string,
  apiKey: string | undefined,
  phoneSecret: string,
  request: typeof fetch = fetch,
  storage?: ImportStorage,
  signPhotoUrls?: SignPhotoUrls,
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

  if (miniWorkflowActions.has(event.action)) {
    return sharedMiniWorkflow(event.action, event.args, {
      workspace, app_id: ctx.appId, identity_hash: hash(ctx.appId, ctx.openId),
    }, apiKey, request, storage);
  }
  if (event.action === 'workflow.currentNode' || event.action === 'workflow.previewFields' || event.action === 'workflow.executeAction') {
    const writing = event.action === 'workflow.executeAction';
    const payload = z.looseObject({
      sampleId: z.string().trim().min(1).max(160),
      nodeKey: z.string().trim().min(1).max(160).optional(),
      overview: z.boolean().optional(),
      attachmentKey: z.string().startsWith(`cloud://${targetEnvironment}.`).max(2048).optional(),
      stageKey: z.string().trim().min(1).max(160).optional(),
      historyPage: z.number().int().min(1).max(100000).optional(),
    }).safeParse(event.args[0]);
    if (!payload.success || event.args.length !== (writing ? 2 : 1)) return failure('INVALID_ARGUMENT');
    const key = event.args[1];
    if (writing && (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)))
      return failure('INVALID_IDEMPOTENCY_KEY');
    try {
      if (payload.data.dossier) {
        const body = payload.data.dossier as Record<string,unknown>;
        if (writing === ['detail','list','config','preview'].includes(String(body.op))) return failure('INVALID_ARGUMENT');
        const response = await sharedRpc('senche_dossier_v1', {
          workspace, app_id:ctx.appId, client:'miniprogram', access_hash:hash(ctx.appId,ctx.openId),
          sid:payload.data.sampleId, body, request_key:writing?key:null,
        },apiKey,request);
        if (!response.ok) return response;
        if (payload.data.attachmentKey) {
          const fileId = payload.data.attachmentKey;
          const view = response.body as {files?:Record<string,unknown>};
          if (body.op!=='detail'||!view.files||!Object.hasOwn(view.files,fileId)||!signPhotoUrls) return failure('FORBIDDEN');
          const url = (await signPhotoUrls([fileId])).get(fileId);
          return url ? {ok:true as const,data:{url}} : failure('UNAVAILABLE');
        }
        return {ok:true as const,data:response.body};
      }
      const data = await selectionRpc(apiKey, workspace, hash(ctx.appId,ctx.openId), 'miniprogram',
        payload.data.sampleId, writing ? payload.data : undefined, writing ? key : undefined,
        writing ? undefined : payload.data.nodeKey, request, ctx.appId,
        event.action === 'workflow.previewFields' ? payload.data : undefined,
        event.action === 'workflow.currentNode' && payload.data.overview ? {stageKey: payload.data.stageKey, historyPage:payload.data.historyPage} : undefined);
      if (event.action === 'workflow.currentNode' && payload.data.attachmentKey) {
        const file = reviewedAttachment(data,payload.data.attachmentKey);
        if (!signPhotoUrls) return failure('UNAVAILABLE');
        const url = await signPhotoUrls([file.object_key]).then(urls => urls.get(file.object_key)).catch(() => undefined);
        if (!url) return failure('UNAVAILABLE');
        return {ok: true as const, data: {...file,url}};
      }
      if (event.action === 'workflow.previewFields') return { ok: true as const, data: { fields: data?.fields ?? [] } };
      return { ok: true as const, data: !writing && data && typeof data==='object' ? {...data, shared:true} : data };
    } catch (error) {
      if (error instanceof AppError || error instanceof FlowError)
        return { ok: false as const, status: error.status, code: error.code, message: error.message };
      return failure('UNAVAILABLE');
    }
  }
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
    if (!storage?.physicalBucket || !storage.secret) return failure('EXCEL_SETUP');
    const session = await sharedNativeAuth('auth.mpSession', [], ctx, workspace, apiKey, request);
    if (!session.ok) return session;
    if (!session.data.permissions.includes(permissionCode.sampleImportXlsx)) return failure('FORBIDDEN');
    const actor = session.data.user.id;
    const directory = `excel/${workspace}/incoming/${ctx.openId}/`;
    const prefix = `cloud://${targetEnvironment}.${storage.physicalBucket}/${storage.bucket}/${directory}`;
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

  if (event.action === 'excel.ledgerPreview' ||
      (event.action === 'excel.ledgerWorkbook' && input && typeof input === 'object' && 'query' in input)) {
    const preview = event.action === 'excel.ledgerPreview';
    const parsed = (preview ? ledgerPreview : ledgerDownload).safeParse(input);
    if (!parsed.success) return failure('INVALID_ARGUMENT');
    const reply = await send('excel.miniLedger', { query: parsed.data.query, preview });
    if (!reply.ok) return reply;
    const ledger = filteredLedger.safeParse(reply.body);
    if (!ledger.success) return failure('UNAVAILABLE');
    const { rows, total, limit, revision } = ledger.data;
    if (preview) {
      const summary = rows.map(row => {
        const status = String(row.status ?? '');
        return { code: String(row.productCode ?? ''), name: String(row.name ?? ''),
          status: row.selectionLabel ?? sampleStatusLabels[status as keyof typeof sampleStatusLabels] ?? status };
      });
      return { ok: true as const, data: { total, limit, revision, previewToken: revision, preview: summary } };
    }
    if (!('previewToken' in parsed.data) || parsed.data.previewToken !== revision) return failure('EXPORT_STALE');
    if (!total || total > limit) return failure('EXPORT_LIMIT');
    if (rows.length !== total) return failure('UNAVAILABLE');
    const { buildLedgerWorkbook } = await import('./excel-ledger.ts');
    const file = await buildLedgerWorkbook(rows);
    if (file.length > miniLedgerMaxBytes) return failure('EXPORT_LIMIT');
    const stamp = new Date().toISOString().slice(0, 19).replace(/\D/g, '');
    return { ok: true as const, data: { fileName: `样品台账_${stamp}.xlsx`, bytes: file.length,
      base64: file.toString('base64'), count: total, revision } };
  }

  let reply: Awaited<ReturnType<typeof send>>;
  try {
    reply = await send(event.action === 'excel.ledgerWorkbook' ? 'excel.ledger' : event.action, input, key);
  } catch {
    return failure('INVALID_ARGUMENT');
  }
  if (!reply.ok) return reply;
  if (!reply.body || typeof reply.body !== 'object' || Array.isArray(reply.body)) return failure('UNAVAILABLE');
  if (event.action === 'uploads.download') {
    const checked = z.object({ object_key: z.string().startsWith(`cloud://${targetEnvironment}.`),
      mime: z.string(), original_name: z.string().optional(), bytes: z.coerce.number() }).safeParse(reply.body);
    if (!checked.success || !signPhotoUrls) return failure('UNAVAILABLE');
    const file = checked.data.object_key;
    const url = await signPhotoUrls([file]).then(urls => urls.get(file)).catch(() => undefined);
    if (!url) return failure('UNAVAILABLE');
    return { ok: true as const, data: { ...checked.data, url } };
  }
  if (event.action === 'excel.ledgerWorkbook') {
    const rows = z.object({ rows: ledgerRows }).safeParse(reply.body);
    if (!rows.success) return failure('UNAVAILABLE');
    const { buildLedgerWorkbook } = await import('./excel-ledger.ts');
    return { ok: true as const, data: { fileName: '样品台账.xlsx', base64: (await buildLedgerWorkbook(rows.data.rows)).toString('base64') } };
  }
  if (signPhotoUrls && ['samples.list', 'samples.pool', 'samples.detail', 'inbound.batches'].includes(event.action)) {
    return { ok: true as const, data: await presentSamplePhotos(event.action, reply.body, signPhotoUrls) };
  }
  return { ok: true as const, data: reply.body };
}
