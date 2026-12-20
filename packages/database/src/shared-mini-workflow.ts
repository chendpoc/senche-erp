import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { warehouseAction, webAction } from '@senche/constants';
import { AppError } from './actions/app-error.ts';
import { renderTemplate, type ExcelContext } from './excel-plan.ts';
import { hash, limit } from './excel-shared.ts';
import { FlowError, versionKey } from './flow-fields.ts';
import { failure, sharedRpc } from './shared-rpc.ts';

const page = z.strictObject({
  page: z.number().int().min(1).max(1000000).default(1),
  pageSize: z.number().int().min(1).max(100).default(30),
});
const templates = page.extend({ sampleId: versionKey.optional() });
const tasks = page.extend({ bucket: z.enum(['submit', 'supplement', 'approve', 'rework']).optional() });
const template = z.strictObject({
  templateId: versionKey,
  nodeKey: versionKey.optional(),
  sampleIds: z.array(versionKey).max(limit).default([]),
});

export const miniWorkflowActions: ReadonlySet<string> = new Set([
  warehouseAction.workflowListTasks,
  webAction.excel.listTemplates,
  webAction.excel.exportTemplate,
]);

export type MiniExcelStorage = {
  secret: string;
  bucket: string;
  download: (fileId: string) => Promise<Buffer>;
  upload: (path: string, bytes: Buffer) => Promise<string>;
  url: (fileId: string) => Promise<string>;
};

export async function sharedMiniWorkflow(
  action: string,
  args: unknown[],
  identity: { workspace: string; app_id: string; identity_hash: string },
  apiKey: string,
  request: typeof fetch,
  storage?: MiniExcelStorage,
) {
  if (args.length !== 1) return failure('INVALID_ARGUMENT');
  const send = (operation: string, input: object) =>
    sharedRpc('senche_native_workflow_v1', { ...identity, operation, input }, apiKey, request);
  if (action === warehouseAction.workflowListTasks || action === webAction.excel.listTemplates) {
    const parsed = (action === warehouseAction.workflowListTasks ? tasks : templates).safeParse(args[0]);
    if (!parsed.success) return failure('INVALID_ARGUMENT');
    const reply = await send(action, parsed.data);
    if (!reply.ok) return reply;
    if (!Array.isArray(reply.body)) return failure('UNAVAILABLE');
    const { pageSize } = parsed.data;
    return {
      ok: true as const,
      data: {
        ...parsed.data,
        rows: reply.body.slice(0, pageSize),
        hasMore: reply.body.length > pageSize,
      },
    };
  }
  const parsed = template.safeParse(args[0]);
  if (action !== webAction.excel.exportTemplate || !parsed.success) return failure('INVALID_ARGUMENT');
  if (!storage?.secret || !storage.bucket) return failure('EXCEL_SETUP');
  const context = parsed.data;
  const reply = await send('excel.templateExportContext', { context });
  if (!reply.ok) return reply;
  const ctx = reply.body as ExcelContext & { userId: string };
  if (!ctx?.userId || !ctx.stamp || !ctx.t || !Array.isArray(ctx.samples)) return failure('UNAVAILABLE');
  if (
    ctx.t.mode !== 'batch_create' &&
    (!context.sampleIds.length || ctx.samples.length !== new Set(context.sampleIds).size)
  )
    return { ...failure('FORBIDDEN'), message: '所选样品不在当前模板的可导出范围内' };
  try {
    const { bytes, total } = await renderTemplate(
      ctx,
      { userId: ctx.userId, clientScope: 'miniprogram' },
      identity.workspace,
      storage.secret,
      id => storage.download(id),
    );
    const fileId = await storage.upload(
      `${storage.bucket}/excel/${hash(identity.workspace).slice(0, 16)}/templates/${randomUUID()}.xlsx`,
      bytes,
    );
    // Re-check the binding, permissions and frozen data before returning a temporary URL.
    const recorded = await send('excel.recordTemplateExport', {
      context,
      userId: ctx.userId,
      stamp: ctx.stamp,
      fileId,
      total,
    });
    if (!recorded.ok) return recorded;
    return {
      ok: true as const,
      data: { fileName: ctx.t.name + '.xlsx', url: await storage.url(fileId), expiresIn: 300 },
    };
  } catch (error) {
    if (error instanceof FlowError || error instanceof AppError)
      return { ok: false as const, code: error.code, message: error.message, status: error.status };
    return failure('UNAVAILABLE');
  }
}
