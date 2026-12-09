const WORKSPACE_ID_SHAPE = /^[0-9a-f]{16}$/;
const ACCOUNT_ID_SHAPE = /^[0-9a-f]{64}$/;
const MEMBER_ID_SHAPE = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
// 本轮确认的范围：工作区、成员与已验证账号三项都要匹配，缺项或坏形状都按不匹配处理
type RequestScope = { id: string; memberId: string; accountId: string };
export function readScope(value: unknown): RequestScope | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { id, memberId, accountId } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !WORKSPACE_ID_SHAPE.test(id)) return null;
  if (typeof memberId !== 'string' || !MEMBER_ID_SHAPE.test(memberId)) return null;
  if (typeof accountId !== 'string' || !ACCOUNT_ID_SHAPE.test(accountId)) return null;
  return { id, memberId, accountId };
}
export const sameScope = (expected: RequestScope | null, actual: RequestScope | null) => Boolean(expected && actual &&
  expected.id === actual.id && expected.memberId === actual.memberId && expected.accountId === actual.accountId);
