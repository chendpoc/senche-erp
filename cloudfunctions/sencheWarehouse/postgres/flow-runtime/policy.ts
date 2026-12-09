import { z } from 'zod';
import { fail, versionKey, type ActionType } from '../flow-fields.ts';

export const live = "('active','ready','needs_rework')";

export const operation = z.object({
  sampleId: versionKey,
  nodeKey: versionKey,
  actionType: z.enum(['submit', 'approve', 'reject', 'supplement', 'update']),
  expectedVersion: z.number().int().positive(),
  payload: z.record(z.string(), z.unknown()).default({}),
  comment: z.string().trim().max(1000).optional(),
});

export const permission: Record<ActionType, string> = {
  submit: 'workflow:node:submit',
  approve: 'workflow:node:approve',
  reject: 'workflow:node:approve',
  update: 'sample:record:update',
  supplement: 'sample:record:supplement',
};

export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) fail('INVALID_ARGUMENT', '请求参数无效', 400);
  return r.data;
}
