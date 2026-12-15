import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { httpHeader, errorCode } from '@senche/constants';
import { AuthError } from '@senche/database/auth';
import { transaction } from '@senche/database/database';
import { dispatchExcel, type ExcelFiles } from '@senche/database/excel-service';
import { idempotentWrite } from '@senche/database/stage-write';
import { assertDatabaseWorkspace } from '@senche/database/workspace';
import { requirePermissions } from '@senche/database/rbac-access';
import { validatePrincipal, type AuthRequest } from './auth.guard.js';
import type { Runtime } from './runtime.js';
import type { NativeStorage } from './native-storage.js';

@Injectable()
export class ExcelWorkflowService {
  constructor(
    @Inject('SENCHE_RUNTIME') private readonly rt: Runtime,
    @Inject('SENCHE_STORAGE') private readonly storage: NativeStorage,
  ) {}

  async run(req: AuthRequest, action: string, input: Record<string, unknown>) {
    if (this.rt.shared) {
      if (action === 'excel.listTemplates') return { ok: true, data: { shared: true, rows: [] } };
      throw new AuthError(errorCode.unavailable, '共享网关暂不支持流程工作簿，请使用基础台账', 503);
    }
    const data = await transaction(this.rt.pool, async (tx) => {
      await assertDatabaseWorkspace(tx, this.rt.workspace);
      const actor = await validatePrincipal(tx, req);
      // Direct PostgreSQL can serve a generated workbook inline. Reopening a job regenerates the receipt with current visibility.
      let workbook: Buffer;
      const files: ExcelFiles = {
        secret: this.rt.excelSecret,
        workspaceId: this.rt.workspace,
        upload: async (path, bytes) => {
          if (action === 'excel.stageAttachment') return this.storage.upload(path, bytes);
          workbook = bytes;
          return createHash('sha256').update(bytes).digest('hex');
        },
        url: async () =>
          'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' +
          workbook.toString('base64'),
      };
      const run = async () => {
        const result = (await dispatchExcel(tx, actor, action, input, files)) as Record<
          string,
          unknown
        >;
        if (!['excel.listTemplates', 'excel.getJob', 'excel.commitImport'].includes(action)) {
          const { total, failed, version } = result;
          await tx.query(
            'INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail) VALUES($1,$2,$3,$4,$5)',
            [
              randomUUID(),
              actor.userId,
              action,
              result.jobId ?? result.id ?? input.templateId,
              { total, failed, version },
            ],
          );
        }
        return result;
      };
      if (['excel.listTemplates', 'excel.exportTemplate', 'excel.getJob'].includes(action))
        return run();
      const manage = ['excel.saveTemplate', 'excel.toggleTemplate'].includes(action);
      await requirePermissions(tx, actor, [manage ? 'workflow:def:manage' : 'sample:import:xlsx']);
      const scope = {
        workspace: this.rt.workspace,
        actor: actor.userId,
        operation: action,
        key: req.get(httpHeader.idempotencyKey),
        input,
        fingerprintSecret: this.rt.phoneSecret,
      };
      if (action !== 'excel.previewImport') return idempotentWrite(tx, scope, run);
      let preview: Record<string, unknown> | undefined;
      const reference = await idempotentWrite(tx, scope, async () => {
        preview = await run();
        return { jobId: preview.jobId };
      });
      return preview ?? dispatchExcel(tx, actor, 'excel.getJob', reference, files);
    });
    return { ok: true, data };
  }
}
