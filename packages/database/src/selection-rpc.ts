import type { StageQuery } from '@senche/utils/workflow-stage';
import { AuthError } from './auth.ts';
import { sharedRpc } from './shared-rpc.ts';
import { selectionPlan, selectionView } from './selection-plan.ts';

type Snapshot = Parameters<typeof selectionPlan>[0];
type Reply = { saved?: boolean; snapshot?: Snapshot; stamp?: string };

export async function selectionRpc(
  apiKey: string, workspace: string, accessHash: string, client: 'web' | 'miniprogram',
  sampleId: string, input?: unknown, key?: string, nodeKey?: string, request = fetch, appId?: string, preview?: unknown, review?: StageQuery,
) {
  if (input != null && (!key || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)))
    throw new AuthError('INVALID_IDEMPOTENCY_KEY', '请提供有效的请求编号', 400);
  async function call(body: unknown, stamp: string | null = null, change: unknown = null) {
    const response = review && input == null && preview === undefined
      ? await sharedRpc('senche_stage_view_v1', {
          workspace, access_hash: accessHash, client, app_id: appId ?? null, sid: sampleId,
          stage_key: review.stageKey ?? null, history_page:review.historyPage ?? 1,
        }, apiKey, request)
      : await sharedRpc('senche_selection_v1', {
      workspace, access_hash: accessHash, client, app_id: appId ?? null, sid: sampleId,
      body: body ?? null, request_key: body == null ? null : key, stamp, change,
    }, apiKey, request);
    if (!response.ok) throw new AuthError(response.code, response.message, response.status);
    return response.body as Reply | null;
  }
  let reply = await call(input);
  if (input != null) {
    if (!reply?.saved) {
      if (!reply?.snapshot || !reply.stamp) throw new AuthError('NOT_FOUND', '未找到流程', 404);
      const plan = selectionPlan(reply.snapshot, input);
      const done = await call(input, reply.stamp, plan);
      if (!done?.saved) throw new AuthError('VERSION_CONFLICT', '记录已更新，请刷新后重试', 409);
    }
    reply = await call(null);
  }
  return reply?.snapshot ? selectionView(reply.snapshot, input == null ? nodeKey : undefined, preview) : null;
}
