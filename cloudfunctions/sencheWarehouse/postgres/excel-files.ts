import { z } from "zod";
import type { TransactionContext } from "./database.mts";
import {
  denied,
  loadAccess,
  requirePermissions,
  type Actor,
} from "./rbac-access.mts";
import {
  fail,
  key,
  projectFields,
  versionKey,
  type NodeConfig,
  type FormSchema,
  type Values,
} from "./flow-fields.mts";
import {
  uploadFormAttachment,
  type AttachmentUpload,
} from "./flow-attachment.mts";

export async function stageExcelFile(
  tx: TransactionContext,
  actor: Actor,
  input: unknown,
  upload?: AttachmentUpload,
) {
  await requirePermissions(tx, actor, [
    "sample:import:xlsx",
    "sample:record:create",
    "workflow:node:submit",
  ]);
  const parsed = z
    .strictObject({
      templateId: versionKey,
      fieldKey: key,
      fileName: z.string().regex(/^[^/\\\x00-\x1f]{1,160}$/),
      contentBase64: z.string().min(4).max(2796204),
    })
    .safeParse(input);
  if (!parsed.success) fail("INVALID_ARGUMENT", "附件请求无效", 400);
  const p = parsed.data;
  const row = (
    await tx.query<{ node: NodeConfig; form: FormSchema }>(
      `
    SELECT node.data AS node,fv.snapshot AS form FROM biz_excel_template t
    JOIN wf_definition_version v ON v.id=t.workflow_version_id AND v.deleted_at IS NULL
    JOIN wf_definition d ON d.active_version_id=v.id AND d.state='active' AND d.deleted_at IS NULL
    CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') node(data)
    JOIN wf_form_version fv ON fv.id=node.data->>'form_version_id' AND fv.deleted_at IS NULL
    WHERE t.id=$1 AND t.enabled AND t.mode='batch_create' AND t.deleted_at IS NULL
    AND node.data->>'node_key'=t.target_node_key AND EXISTS
      (SELECT 1 FROM jsonb_array_elements(t.columns_json) c WHERE c->>'field_key'=$2 AND (c->>'is_editable')::boolean)
    FOR SHARE OF t,v,d,fv`,
      [p.templateId, p.fieldKey],
    )
  ).rows[0];
  const field = row?.form.fields.find((f) => f.field_key === p.fieldKey);
  if (
    !field ||
    !["image", "file"].includes(field.type) ||
    !row.node.allowed_actions.includes("submit")
  )
    denied();
  const access = await loadAccess(tx, actor.userId, actor.clientScope);
  const perm =
    projectFields(row.node, row.form, {}, access.roleIds).find(
      (f) => f.field_key === p.fieldKey,
    )?.permission ?? "hidden";
  if (!["fill_once", "editable", "supplement_only"].includes(perm)) denied();
  const { fileId, byteSize } = await uploadFormAttachment(
    field.type,
    p.fileName,
    p.contentBase64,
    "workflow/import",
    upload,
  );
  const { rows } = await tx.query(
    "INSERT INTO biz_excel_staged_file(file_id,actor_id,node_key,field_key,byte_size) VALUES ($1,$2,$3,$4,$5) RETURNING expires_at",
    [fileId, actor.userId, row.node.node_key, p.fieldKey, byteSize],
  );
  return { fileId, expiresAt: rows[0].expires_at };
}

export async function listStagedExcelFiles(
  tx: TransactionContext,
  actor: Actor,
  nodeKey: string,
) {
  const result = new Map<string, Set<string>>();
  const { rows } = await tx.query(
    "SELECT field_key,file_id FROM biz_excel_staged_file WHERE actor_id=$1 AND node_key=$2 AND expires_at>now()",
    [actor.userId, nodeKey],
  );
  for (const { field_key, file_id } of rows) {
    const files = result.get(field_key) ?? new Set<string>();
    files.add(file_id);
    result.set(field_key, files);
  }
  return result;
}

export async function claimExcelFiles(
  tx: TransactionContext,
  actor: Actor,
  sampleId: string,
  nodeKey: string,
  form: FormSchema,
  payload: Values,
) {
  for (const f of form.fields) {
    const raw = payload[f.field_key];
    if (!["file", "image"].includes(f.type) || raw == null || raw === "")
      continue;
    const ids = Array.isArray(raw) ? raw : [raw];
    if (
      ids.length > 12 ||
      ids.some((id) => typeof id !== "string") ||
      new Set(ids).size !== ids.length
    )
      fail("FILE_INVALID", "导入附件无效");
    const moved = await tx.query(
      `WITH claimed AS (
        DELETE FROM biz_excel_staged_file WHERE actor_id=$1 AND node_key=$2 AND field_key=$3
          AND file_id=ANY($4::text[]) AND expires_at>now() RETURNING *
      ) INSERT INTO wf_field_attachment(file_id,sample_id,node_key,field_key,actor_id,byte_size)
        SELECT file_id,$5,node_key,field_key,actor_id,byte_size FROM claimed`,
      [actor.userId, nodeKey, f.field_key, ids, sampleId],
    );
    if (moved.rowCount !== ids.length)
      fail("FILE_FORBIDDEN", "附件已使用、过期或不属于当前填报字段", 403);
  }
}
