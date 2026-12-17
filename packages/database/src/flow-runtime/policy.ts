import { permissionCode } from '@senche/constants';
import { z } from 'zod';
import { fail, versionKey, type ActionType } from '../flow-fields.ts';

export const live = "('active','ready','needs_rework')";

export const operation = z.object({
  sampleId: versionKey,
  nodeKey: versionKey,
  formVersionId: versionKey.optional(),
  actionType: z.enum(['submit', 'approve', 'reject', 'supplement', 'update']),
  expectedVersion: z.number().int().positive(),
  payload: z.record(z.string(), z.unknown()).default({}),
  skip: z.boolean().optional(),
  returnNodeKeys: z.array(versionKey).min(1).max(5).optional(),
  comment: z.string().trim().max(1000).optional(),
});

export const permission: Record<ActionType, string> = {
  submit: permissionCode.workflowNodeSubmit,
  approve: permissionCode.workflowNodeApprove,
  reject: permissionCode.workflowNodeApprove,
  update: permissionCode.sampleRecordUpdate,
  supplement: permissionCode.sampleRecordSupplement,
};

export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) fail('INVALID_ARGUMENT', '请求参数无效', 400);
  return r.data;
}
