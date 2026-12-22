import { uploadFormAttachment } from '../flow-attachment.ts';
import { z } from 'zod';
import type { TransactionContext as Tx } from '../database.ts';
import { assertSampleAccess, loadAccess, denied, type Actor } from '../rbac-access.ts';
import { fail,projectFields, versionKey } from '../flow-fields.ts';
import { permission, parse } from './policy.ts';
import { correctionTask,ownerTask, context, form, selectNode } from './context.ts';
import { boundViews } from './bound-forms.ts';
import { previewFields } from './commands.ts';

export type Upload = (path: string, data: Buffer) => Promise<string>;

export async function attach(tx: Tx, actor: Actor, input: unknown, upload?: Upload) {
  const p = parse(
    z.object({
      sampleId: versionKey,
      nodeKey: versionKey,
      fieldKey: versionKey,
      formVersionId: versionKey.optional(),
      taskId: versionKey.optional(),
      payload: z.record(z.string(), z.unknown()).optional(),
      expectedVersion: z.number().int().positive().optional(),
      fileName: z.string().regex(/^[^/\\\x00-\x1f]{1,160}$/),
      contentBase64: z
        .string()
        .min(4)
        .max(2796204)
        .regex(/^[A-Za-z0-9+/]+={0,2}$/),
    }),
    input,
  );
  await assertSampleAccess(tx, actor, 'sample:list:view', p.sampleId);
  const c = await context(tx, p.sampleId);
  if (!c) denied();
  const access = await loadAccess(tx, actor.userId, actor.clientScope);
  if (p.formVersionId || p.taskId) {
    const record = (await boundViews(tx, c, actor, access)).find(r =>
      r.nodeKey === p.nodeKey && r.formVersionId === p.formVersionId && r.taskId === p.taskId);
    const field = record?.fields.find(f => f.field_key === p.fieldKey);
    if (!record || !field || (field.type !== 'image' && field.type !== 'file') || !record.allowedActions.length) denied();
    await assertSampleAccess(tx, actor, permission[record.allowedActions[0]], p.sampleId);
    if (record.history.length) await assertSampleAccess(tx, actor, permission.update, p.sampleId);
    const { fileId, byteSize } = await uploadFormAttachment(field.type, p.fileName, p.contentBase64, 'workflow', upload);
    await tx.query('INSERT INTO wf_bound_attachment(file_id,task_id,form_version_id,field_key,actor_id,byte_size) VALUES($1,$2,$3,$4,$5,$6)',
      [fileId,record.taskId,record.formVersionId,p.fieldKey,actor.userId,byteSize]);
    return { fileId };
  }
  const { roleIds, permissions } = access;
  const n = selectNode(c, actor, roleIds, p.nodeKey);
  const task = c.tasks.find((t) => t.node_id === n.node_key && ownerTask(t, actor, roleIds)) ?? correctionTask(c,p.nodeKey,actor,roleIds);
  if (p.fieldKey.endsWith('_bom_file') && !/\.xlsx?$/i.test(p.fileName)) fail('FILE_INVALID','请上传 Excel 文件');
  const visible = p.payload
    ? (
        await previewFields(tx, actor, {
          sampleId: p.sampleId,
          nodeKey: p.nodeKey,
          expectedVersion: p.expectedVersion,
          payload: p.payload,
        })
      ).fields
    : projectFields(n, form(c, n), c.values, roleIds);
  const field = visible.find((f) => f.field_key === p.fieldKey);
  if (!task || !field || !['image', 'file'].includes(field.type) || field.permission === 'readonly') denied();
  if (
    ['supplement_only', 'fill_once'].includes(field.permission) &&
    field.value != null &&
    field.value !== ''
  )
    denied();
  const allowed = n.allowed_actions.filter(
    (a) =>
      permissions.includes(permission[a]) &&
      a !== 'reject' &&
      (a === 'approve' ||
        a === 'submit' ||
        (a === 'supplement' && field.permission === 'supplement_only') ||
        (a === 'update' && field.permission === 'editable')),
  );
  if (!allowed.length) denied();
  await assertSampleAccess(tx, actor, permission[allowed[0]], p.sampleId);
  const { fileId, byteSize } = await uploadFormAttachment(
    field.type,
    p.fileName,
    p.contentBase64,
    'workflow',
    upload,
  );
  await tx.query(
    'INSERT INTO wf_field_attachment(file_id,sample_id,node_key,field_key,actor_id,byte_size) VALUES($1,$2,$3,$4,$5,$6)',
    [fileId, p.sampleId, p.nodeKey, p.fieldKey, actor.userId, byteSize],
  );
  return { fileId };
}
