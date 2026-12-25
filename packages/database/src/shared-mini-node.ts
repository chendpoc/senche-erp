import { warehouseAction } from '@senche/constants';
import { z } from 'zod';
import { AppError } from './actions/app-error.ts';
import { FlowError } from './flow-fields.ts';
import { reviewedAttachment } from './flow-runtime/stage-overview.ts';
import { selectionRpc } from './selection-rpc.ts';
import { failure, sharedRpc, targetEnvironment } from './shared-rpc.ts';

export type SignPhotoUrls = (fileIds: string[]) => Promise<ReadonlyMap<string, string>>;
export const nodeActions: ReadonlySet<string> = new Set([
  warehouseAction.workflowCurrentNode,
  warehouseAction.workflowPreviewFields,
  warehouseAction.workflowExecuteAction,
]);

const nodeInput = z.looseObject({
  sampleId: z.string().trim().min(1).max(160),
  nodeKey: z.string().trim().min(1).max(160).optional(),
  overview: z.boolean().optional(),
  attachmentKey: z.string().startsWith(`cloud://${targetEnvironment}.`).max(2048).optional(),
  stageKey: z.string().trim().min(1).max(160).optional(),
  historyPage: z.number().int().min(1).max(100000).optional(),
});

export async function sharedMiniNode(
  action: string,
  args: unknown[],
  { workspace, app_id: appId, identity_hash: identity }: { workspace: string; app_id: string; identity_hash: string },
  apiKey: string,
  request: typeof fetch,
  signPhotoUrls?: SignPhotoUrls,
) {
  const writing = action === warehouseAction.workflowExecuteAction;
  const payload = nodeInput.safeParse(args[0]);
  if (!payload.success || args.length !== (writing ? 2 : 1)) return failure('INVALID_ARGUMENT');
  const key = typeof args[1] === 'string' ? args[1] : undefined;
  if (writing && (!key || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)))
    return failure('INVALID_IDEMPOTENCY_KEY');
  try {
    if (payload.data.dossier) {
      const body = payload.data.dossier as Record<string,unknown>;
      if (writing === ['detail','list','config','preview'].includes(String(body.op))) return failure('INVALID_ARGUMENT');
      const response = await sharedRpc('senche_dossier_v1', {
        workspace, app_id:appId, client:'miniprogram', access_hash:identity,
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
    const data = await selectionRpc(apiKey, workspace, identity, 'miniprogram',
      payload.data.sampleId, writing ? payload.data : undefined, writing ? key : undefined,
      writing ? undefined : payload.data.nodeKey, request, appId,
      action === warehouseAction.workflowPreviewFields ? payload.data : undefined,
      action === warehouseAction.workflowCurrentNode && payload.data.overview ? {stageKey: payload.data.stageKey, historyPage:payload.data.historyPage} : undefined);
    if (action === warehouseAction.workflowCurrentNode && payload.data.attachmentKey) {
      const file = reviewedAttachment(data,payload.data.attachmentKey);
      if (!signPhotoUrls) return failure('UNAVAILABLE');
      const url = await signPhotoUrls([file.object_key]).then(urls => urls.get(file.object_key)).catch(() => undefined);
      if (!url) return failure('UNAVAILABLE');
      return {ok: true as const, data: {...file,url}};
    }
    if (action === warehouseAction.workflowPreviewFields) return { ok: true as const, data: { fields: data?.fields ?? [] } };
    return { ok: true as const, data: !writing && data && typeof data==='object' ? {...data, shared:true} : data };
  } catch (error) {
    if (error instanceof AppError || error instanceof FlowError)
      return { ok: false as const, status: error.status, code: error.code, message: error.message };
    return failure('UNAVAILABLE');
  }
}
