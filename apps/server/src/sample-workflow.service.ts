import { sharedRpc, databaseFailure } from '@senche/database/shared-rpc';
import type { StageQuery } from '@senche/utils/workflow-stage';
import { createHash } from 'node:crypto';
import { selectionRpc } from '@senche/database/selection-rpc';
import { errorCode, httpHeader, warehouseAction } from '@senche/constants';
import { Inject, Injectable } from '@nestjs/common';
import { AuthError } from '@senche/database/auth';
import { transaction } from '@senche/database/database';
import { dispatchFlowRuntime } from '@senche/database/flow-runtime';
import { idempotentWrite } from '@senche/database/stage-write';
import { assertDatabaseWorkspace } from '@senche/database/workspace';
import { validatePrincipal, type AuthRequest } from './auth.guard.js';
import type { Runtime } from './runtime.js';
import type { Response } from 'express';
import { reviewedAttachment } from '@senche/database/flow-runtime/stage-overview';
import { sendAttachment } from './upload.module.js';
import type { NativeStorage } from './native-storage.js';

@Injectable()
export class SampleWorkflowService {
  constructor(
    @Inject('SENCHE_RUNTIME') private readonly rt: Runtime,
    @Inject('SENCHE_STORAGE') private readonly storage: NativeStorage,
  ) {}

  async dossierFile(req: AuthRequest, sid: string, key: string, res: Response) {
    const view = (await this.dossier(req, sid, { op: 'detail' })).data as {
      files?: Record<string, { mime: string; name: string }>;
    };
    if (!view.files || !Object.hasOwn(view.files, key))
      throw new AuthError('FORBIDDEN', '附件不可用', 403);
    return sendAttachment(this.storage, res, key, {
      mime: view.files[key].mime,
      original_name: view.files[key].name,
    });
  }
  async dossier(req: AuthRequest, sid: string, body: unknown) {
    const key = req.get(httpHeader.idempotencyKey) || null;
    if (!body || typeof body !== 'object' || Array.isArray(body))
      throw new AuthError('INVALID_ARGUMENT', '请求无效', 400);
    if (this.rt.shared) {
      const reply = await sharedRpc(
        'senche_dossier_v1',
        {
          workspace: this.rt.workspace,
          access_hash: createHash('sha256').update(req.auth.accessToken).digest('hex'),
          client: 'web',
          app_id: null,
          sid,
          body,
          request_key: key,
        },
        this.rt.shared.apiKey,
        this.rt.shared.request,
      );
      if (!reply.ok) throw new AuthError(reply.code, reply.message, reply.status);
      return { ok: true, data: reply.body };
    }
    const data = await transaction(this.rt.pool, async (tx) => {
      await assertDatabaseWorkspace(tx, this.rt.workspace);
      const actor = await validatePrincipal(tx, req);
      await tx.query("SELECT set_config('senche.client_scope','web',true)");
      try {
        return (
          await tx.query<{ data: unknown }>('SELECT senche.dossier_run($1,$2,$3,$4,$5) AS data', [
            actor.userId,
            actor.roleIds,
            sid,
            body,
            key,
          ])
        ).rows[0].data;
      } catch (e) {
        if (!(e instanceof Error && 'code' in e)) throw e;
        const reason = databaseFailure(String(e.code), e.message);
        throw new AuthError(reason.code, reason.message, reason.status);
      }
    });
    return { ok: true, data };
  }

  async current(
    req: AuthRequest,
    sampleId: string,
    nodeKey?: string,
    preview?: Record<string, unknown>,
    review?: StageQuery,
  ) {
    if (this.rt.shared) {
      const hash = createHash('sha256').update(req.auth.accessToken).digest('hex');
      const data = await selectionRpc(
        this.rt.shared.apiKey,
        this.rt.workspace,
        hash,
        'web',
        sampleId,
        undefined,
        undefined,
        nodeKey,
        this.rt.shared.request,
        undefined,
        preview,
        review,
      );
      if (preview) return { ok: true, data: { fields: data?.fields ?? [] } };
      return {
        ok: true,
        data: data && typeof data === 'object' ? { ...data, shared: true } : data,
      };
    }
    const data = await transaction(this.rt.pool, async (tx) => {
      await assertDatabaseWorkspace(tx, this.rt.workspace);
      const actor = await validatePrincipal(tx, req);
      if (preview)
        return dispatchFlowRuntime(tx, actor, warehouseAction.workflowPreviewFields, preview);
      return dispatchFlowRuntime(tx, actor, warehouseAction.workflowCurrentNode, {
        sampleId,
        nodeKey,
        ...(review
          ? { overview: true, stageKey: review.stageKey, historyPage: review.historyPage }
          : {}),
      });
    });
    return { ok: true, data };
  }

  async downloadStage(
    req: AuthRequest,
    sampleId: string,
    stageKey: string,
    key: string,
    historyPage: number,
    res: Response,
  ) {
    const { data } = await this.current(req, sampleId, undefined, undefined, {
      stageKey,
      historyPage,
    });
    const file = reviewedAttachment(data, key);
    return sendAttachment(this.storage, res, key, file);
  }

  async execute(req: AuthRequest, input: Record<string, unknown>) {
    const key = req.get(httpHeader.idempotencyKey);
    if (!key || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) {
      throw new AuthError('INVALID_IDEMPOTENCY_KEY', '请提供有效的幂等键', 400);
    }
    if (this.rt.shared) {
      const hash = createHash('sha256').update(req.auth.accessToken).digest('hex');
      const data = await selectionRpc(
        this.rt.shared.apiKey,
        this.rt.workspace,
        hash,
        'web',
        String(input.sampleId),
        input,
        key,
        undefined,
        this.rt.shared.request,
      );
      return { ok: true, data };
    }
    const data = await transaction(this.rt.pool, async (tx) => {
      await assertDatabaseWorkspace(tx, this.rt.workspace);
      const actor = await validatePrincipal(tx, req);
      return idempotentWrite(
        tx,
        {
          workspace: this.rt.workspace,
          actor: actor.userId,
          operation: warehouseAction.workflowExecuteAction,
          key,
          input,
          fingerprintSecret: this.rt.phoneSecret,
        },
        () => dispatchFlowRuntime(tx, actor, warehouseAction.workflowExecuteAction, input),
      );
    });
    return { ok: true, data };
  }

  async upload(req: AuthRequest, input: Record<string, unknown>) {
    if (this.rt.shared) {
      throw new AuthError(errorCode.unavailable, '当前部署暂不支持流程附件上传', 503);
    }
    const key = req.get(httpHeader.idempotencyKey);
    if (!key || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) {
      throw new AuthError('INVALID_IDEMPOTENCY_KEY', '请提供有效的幂等键', 400);
    }
    const data = await transaction(this.rt.pool, async (tx) => {
      await assertDatabaseWorkspace(tx, this.rt.workspace);
      const actor = await validatePrincipal(tx, req);
      return idempotentWrite(
        tx,
        {
          workspace: this.rt.workspace,
          actor: actor.userId,
          operation: warehouseAction.workflowUploadAttachment,
          key,
          input,
          fingerprintSecret: this.rt.phoneSecret,
        },
        () =>
          dispatchFlowRuntime(
            tx,
            actor,
            warehouseAction.workflowUploadAttachment,
            input,
            (path, bytes) => this.storage.upload(path, bytes),
          ),
      );
    });
    return { ok: true, data };
  }
}
