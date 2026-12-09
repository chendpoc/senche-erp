export function isBlindReviewNode(nodeKey: string): boolean {
  return nodeKey === 'N6B_PRICING_BOM' || nodeKey === 'N6C_QC_AUDIT';
}
