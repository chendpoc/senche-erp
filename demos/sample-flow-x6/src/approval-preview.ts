export const mockApprovalMembers = [
  { id: 'mock-zhang-san', name: '张三' },
  { id: 'mock-li-si', name: '李四' },
  { id: 'mock-wang-an-shi', name: '王安石' },
] as const;

export type ApprovalPreviewResult = { approver: string; at: string };

export function previewApproval(current: ApprovalPreviewResult | null, candidates: readonly string[], selectedId: string, now: string) {
  const actor = mockApprovalMembers.find(member => member.id === selectedId);
  return current ?? (actor && candidates.includes(actor.id) ? { approver: actor.name, at: now } : null);
}
