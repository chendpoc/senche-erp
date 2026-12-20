export function isBlindReviewNode(nodeKey: string): boolean {
  return nodeKey === 'N6B_PRICING_BOM' || nodeKey === 'N6C_QC_AUDIT';
}

export function hasBlindReviewRole(roles: string[]) {
  return roles.some(id => ['pricing_food','pricing_nonfood','quality_control'].includes(id));
}
