import { preparationExportForms } from '@senche/database/preparation-export';
import { Inject, Injectable } from '@nestjs/common';
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { permissionCode } from '@senche/constants';
import { assertDatabaseWorkspace } from '@senche/database/workspace';
import { transaction, type TransactionContext } from '@senche/database/database';
import {
  assertSampleAccess,
  requirePermissions,
  conflict,
  denied,
  loadAccess,
  type Actor,
} from '@senche/database/rbac-access';
import {
  checkMapping,
  fillOriginal,
  openOriginal,
  templateSheet,
  hasVisibleForm,
  type VisibleForm,
  type TemplateSheet,
} from '@senche/database/sample-template-workbook';
import { standardDefinitionId } from '@senche/database/flow-preset';
import { context, selectNode, form, ownerTask } from '@senche/database/flow-runtime/context';
import { boundViews } from '@senche/database/flow-runtime/bound-forms';
import { fail, projectFields, versionKey } from '@senche/database/flow-fields';
import type { NativeStorage } from './native-storage.js';
import { StageTwoService } from './stage-two.service.js';
import { validatePrincipal, type AuthRequest } from './auth.guard.js';
import type { Runtime } from './runtime.js';

const registration = z.strictObject({
  workflowVersionId: versionKey,
  expectedRevision: z.number().int().nonnegative(),
  contentBase64: z.string().min(4).max(5592408),
  sheets: z.array(templateSheet).min(1).max(32),
});

@Injectable()
export class SampleTemplateService {
  constructor(
    @Inject('SENCHE_RUNTIME') private readonly rt: Runtime,
    @Inject(StageTwoService) private readonly stage: StageTwoService,
    @Inject('SENCHE_STORAGE') private readonly storage: NativeStorage,
  ) {}

  private run<T>(req: AuthRequest, work: (tx: TransactionContext, actor: Actor) => Promise<T>) {
    if (this.rt.shared) fail('UNAVAILABLE', '当前部署尚未接入共享表单投影', 503);
    return transaction(this.rt.pool, async (tx) => {
      await assertDatabaseWorkspace(tx, this.rt.workspace);
      return work(tx, await validatePrincipal(tx, req));
    });
  }

  async register(req: AuthRequest, input: unknown) {
    const parsed = registration.safeParse(input);
    if (!parsed.success)
      fail('INVALID_ARGUMENT', '请提供原工作簿及节点、表单版本、字段和单元格映射');
    const p = parsed.data;
    return this.run(req, async (tx, actor) => {
      await requirePermissions(tx, actor, ['workflow:def:manage']);
      const bytes = Buffer.from(p.contentBase64, 'base64');
      const book = await openOriginal(bytes);
      checkMapping(book, p.sheets);
      const existing = await tx.query(
        'SELECT revision FROM wf_sample_template_source WHERE workflow_version_id=$1 FOR UPDATE',
        [p.workflowVersionId],
      );
      if ((existing.rows[0]?.revision ?? 0) !== p.expectedRevision) conflict();
      const path =
        'excel/' +
        createHash('sha256').update(this.rt.workspace).digest('hex').slice(0, 16) +
        '/sources/' +
        randomUUID() +
        '.xlsx';
      const file = await this.storage.upload(path, bytes);
      try {
        const result = p.expectedRevision
          ? await tx.query(
              'UPDATE wf_sample_template_source SET file_id=$2,sheets=$3,revision=revision+1 WHERE workflow_version_id=$1 AND revision=$4 RETURNING revision',
              [p.workflowVersionId, file, JSON.stringify(p.sheets), p.expectedRevision],
            )
          : await tx.query(
              'INSERT INTO wf_sample_template_source(workflow_version_id,file_id,sheets) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING revision',
              [p.workflowVersionId, file, JSON.stringify(p.sheets)],
            );
        if (!result.rowCount) conflict();
        return result.rows[0];
      } catch (error) {
        await this.storage.remove(file).catch(() => undefined);
        throw error;
      }
    });
  }

  private async projected(req: AuthRequest, sampleId: string) {
    const source = await this.run(req, async (tx, actor) => {
      await assertSampleAccess(tx, actor, permissionCode.sampleExportXlsx, sampleId);
      await assertSampleAccess(tx, actor, permissionCode.sampleListView, sampleId);
      const c = await context(tx, sampleId);
      const { rows } = await tx.query<{ file_id: string; sheets: TemplateSheet[] }>(
        `SELECT file_id,sheets FROM wf_sample_template_source WHERE workflow_version_id=coalesce($1,
         (SELECT active_version_id FROM wf_definition WHERE id=$2 AND state='active' AND deleted_at IS NULL))`,
        [c?.instance.version_id ?? null, standardDefinitionId],
      );
      if (!rows.length) return null;
      const access = await loadAccess(tx, actor.userId, actor.clientScope);
      const views: VisibleForm[] = c ? await boundViews(tx, c, actor, access) : [];
      const current = c && selectNode(c, actor, access.roleIds);
      if (
        c &&
        current &&
        ['N6A_BUYER_DETAIL', 'N6B_PRICING_BOM'].includes(current.node_key) &&
        current.form_version_id &&
        c.tasks.some((t) => t.node_id === current.node_key && ownerTask(t, actor, access.roleIds))
      ) {
        views.push({
          nodeKey: current.node_key,
          formVersionId: current.form_version_id,
          fields: projectFields(current, form(c, current), c.values, access.roleIds),
        });
      }
      const maps = rows[0].sheets.filter(
        (m) => !m.categoryFamily || m.categoryFamily === c?.values.category_family,
      );
      return { file: rows[0].file_id, maps, views };
    });
    if (!source) return null;
    const { file, maps, views } = source;
    if (maps.some((m) => [m, ...m.cells].some((b) => b.nodeKey === 'premeeting'))) {
      const { data } = await this.stage
        .run(req, 'inbound.premeeting.list', { sampleId })
        .catch((error) => {
          if (error?.code === 'FORBIDDEN' || error?.status === 403) return { data: { rows: [] } };
          throw error;
        });
      for (const kind of ['risk', 'quote']) {
        const currentByActor = new Map<string, Record<string, unknown>>();
        for (const row of data.rows) {
          if (row.kind === kind && !currentByActor.has(row.actor_id))
            currentByActor.set(row.actor_id, row.fields);
        }
        const records = [...currentByActor.values()];
        if (records.length)
          views.push({
            nodeKey: 'premeeting',
            formVersionId: kind + '/1',
            fields: [
              { field_key: 'records', type: 'rows', value: records },
              ...Object.entries(records[0]).map(([field_key, value]) => ({
                field_key,
                type: typeof value,
                value,
              })),
            ],
          });
      }
    }
    if (maps.some((m) => [m, ...m.cells].some((b) => b.nodeKey === 'preparation'))) {
      const { data } = await this.stage
        .run(req, 'inbound.preparation.list', { sampleId })
        .catch((error) => {
          if (error?.code === 'FORBIDDEN' || error?.status === 403) return { data: { forms: [] } };
          throw error;
        });
      views.push(...preparationExportForms(data.forms));
    }
    const sheets = maps.filter((m) => hasVisibleForm(m, views));
    return { file, sheets, views };
  }

  async options(req: AuthRequest, sampleId: string) {
    if (this.rt.shared) return [];
    return (await this.projected(req, sampleId))?.sheets.map((s) => s.sheetName) ?? [];
  }

  async download(req: AuthRequest, sampleId: string, sheet?: string) {
    const config = await this.projected(req, sampleId);
    if (!config) denied();
    const sheets = config.sheets.filter((s) => sheet === undefined || s.sheetName === sheet);
    if (!sheets.length) denied();
    if (!this.storage.read) fail('UNAVAILABLE', '模板私有存储不可读', 503);
    return fillOriginal(await this.storage.read(config.file), sheets, config.views);
  }
}
