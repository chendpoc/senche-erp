import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { TransactionContext as Tx } from './database.ts';
import { assertSampleAccess, conflict, denied, requirePermissions, type Actor } from './rbac-access.ts';
import { fail, versionKey } from './flow-fields.ts';
import { claimExcelFiles } from './excel-files.ts';
import { executeFlowAction, startFlowInstance } from './flow-runtime.ts';
import { actionFor, grant, parse, summarize, type Detail, type Template } from './excel-shared.ts';
import { schema, template, type Binding } from './excel-template.ts';

async function createSample(tx: Tx, actor: Actor, t: Template, b: Binding, d: Detail) {
  const id = 'sample-' + randomUUID(),
    typeId = 'type-' + randomUUID();
  const seq = (await tx.query("SELECT nextval('excel_sample_code') AS n")).rows[0].n;
  const source = d.payload;
  const category = String(source.category_id ?? '');
  const cats = category
    ? (
        await tx.query(
          `WITH RECURSIVE path AS (SELECT name,parent_id,1 AS depth FROM biz_category WHERE id=$1 AND deleted_at IS NULL UNION ALL SELECT c.name,c.parent_id,p.depth+1 FROM biz_category c JOIN path p ON c.id=p.parent_id) SELECT name FROM path ORDER BY depth DESC`,
          [category],
        )
      ).rows.map((r) => r.name)
    : [];
  const code = 'EX-' + String(seq).padStart(8, '0'),
    now = new Date().toISOString();
  const extra = {
    quantity: Number(source.sample_quantity ?? 1),
    category: cats,
    typeId,
    submitterId: actor.userId,
    settled: false,
    parcelId: '',
    carrier: '',
    trackingNo: '',
    createdAt: now,
    updatedAt: now,
    receipt: null,
    deleted: false,
  };
  if (!Number.isInteger(extra.quantity) || extra.quantity < 1 || extra.quantity > 10000)
    fail('FIELD_INVALID', '样品数量无效');
  const path = '["state","types"]';
  const ty = {
    id: typeId,
    code: 'EX-T-' + seq,
    name: String(source.name ?? code),
    spec: String(source.product_parameters ?? source.name ?? code),
    category: cats,
    categoryId: category || undefined,
    ownerId: actor.userId,
    visibility: 'public',
    archived: false,
    nextUnit: 0,
  };
  await tx.query(
    `INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES($1,'',jsonb_build_object('kind','array','ids',jsonb_build_array($2::text))) ON CONFLICT(path,entry) DO UPDATE SET body=jsonb_set(gateway_warehouse_fragment.body,'{ids}',(gateway_warehouse_fragment.body->'ids') || jsonb_build_array($2::text)),version=gateway_warehouse_fragment.version+1`,
    [path, typeId],
  );
  await tx.query('INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES($1,$2,$3)', [
    path,
    '/' + typeId,
    JSON.stringify(ty),
  ]);
  await tx.query(
    "INSERT INTO biz_sample(id,code,name,status,owner_id,delivery_mode,extra_data) VALUES($1,$2,'','onsite',$3,'onsite',$4)",
    [id, code, actor.userId, JSON.stringify(extra)],
  );
  await startFlowInstance(
    tx,
    actor,
    { sampleId: id, definitionId: b.definitionId, versionId: t.workflow_version_id },
    true,
  );
  await claimExcelFiles(tx, actor, id, b.node.node_key, b.form, source);
  await executeFlowAction(
    tx,
    actor,
    { sampleId: id, nodeKey: b.node.node_key, expectedVersion: 2, actionType: 'submit', payload: source },
    'excel_import',
  );
  return id;
}
export async function commit(tx: Tx, actor: Actor, input: unknown) {
  await requirePermissions(tx, actor, ['sample:import:xlsx']);
  const p = parse(z.object({ jobId: versionKey, commitMode: z.enum(['atomic', 'partial']) }), input);
  const job = (
    await tx.query(
      'SELECT * FROM biz_excel_import_job WHERE id=$1 AND actor_id=$2 AND deleted_at IS NULL FOR UPDATE',
      [p.jobId, actor.userId],
    )
  ).rows[0];
  if (!job) denied();
  if (job.status === 'committed') return { jobId: job.id, status: job.status, ...job.summary };
  const t = await template(tx, job.template_id);
  if (t.version !== job.template_version) conflict();
  const b = await schema(tx, t, job.node_key);
  await requirePermissions(tx, actor, [grant(t.mode)]);
  const rows = (
    await tx.query<{ detail: Detail }>(
      'SELECT detail FROM biz_excel_import_row_log WHERE job_id=$1 ORDER BY row_number',
      [job.id],
    )
  ).rows.map((r) => r.detail);
  if (p.commitMode === 'atomic' && rows.some((r) => r.errors.length))
    fail('INVALID_ROWS', '整批提交须先修正所有错误行', 409);
  let committed = 0;
  for (const row of rows) {
    if (row.errors.length) continue;
    if (p.commitMode === 'partial') await tx.query('SAVEPOINT excel_row');
    try {
      if (t.mode === 'batch_create') row.sampleId = await createSample(tx, actor, t, b, row);
      else {
        await assertSampleAccess(tx, actor, 'sample:import:xlsx', row.sampleId!, 'update');
        await executeFlowAction(
          tx,
          actor,
          {
            sampleId: row.sampleId,
            nodeKey: b.node.node_key,
            expectedVersion: row.expectedVersion,
            actionType: actionFor(t.mode),
            payload: row.payload,
          },
          'excel_import',t.layout==='structured_form'?(t.template_code==='food_bom_form'?'food':'nonfood'):undefined,
        );
      }
      row.status = 'committed';
      committed++;
    } catch (error) {
      if (p.commitMode === 'atomic' || !(error instanceof Error) || !('status' in error)) throw error;
      await tx.query('ROLLBACK TO SAVEPOINT excel_row');
      row.status = 'invalid';
      row.errors.push(String((error as { code?: string }).code ?? 'ROW_INVALID'));
    }
    if (p.commitMode === 'partial') await tx.query('RELEASE SAVEPOINT excel_row');
  }
  await tx.query(
    `UPDATE biz_excel_import_row_log r SET status=v->>'status',detail=v,version=version+1,updated_at=now() FROM jsonb_array_elements($2::jsonb) v WHERE r.job_id=$1 AND r.row_number=(v->>'rowNumber')::int`,
    [job.id, JSON.stringify(rows)],
  );
  const summary = { ...summarize(rows), committed };
  await tx.query(
    "UPDATE biz_excel_import_job SET status='committed',summary=$2,version=version+1,updated_at=now() WHERE id=$1",
    [job.id, JSON.stringify(summary)],
  );
  await tx.query(
    "INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail) VALUES($1,$2,'excel.commitImport',$3,$4)",
    [randomUUID(), actor.userId, job.id, JSON.stringify({ ...summary, mode: p.commitMode })],
  );
  return { jobId: job.id, status: 'committed', ...summary };
}
