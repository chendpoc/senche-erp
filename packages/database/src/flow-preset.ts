import { nonnegativeNumber, sumMeasuredValues } from '@senche/utils/numbers';
export const selectionDefinitionId = 'standard-sample-v21';
export const specialistKeys = ['N6A_BUYER_DETAIL','N6B_PRICING_BOM','N6C_QC_AUDIT','N6D_DESIGN','N6E_LOGISTICS'];
export const standardDefinitionId = 'standard-sample-v1';
export const standardFormId = 'standard-sample-form';
export type BusinessValues = Record<string, unknown>;

// The default catalog has stable identifiers. Custom catalogs supply their server-read ancestry.
export function pricingCategoryRouter(
  categoryId: string | null,
  categoryName: string | readonly string[],
  isFood?: boolean,
) {
  const path = Array.isArray(categoryName) ? categoryName : [categoryName];
  const food =
    isFood ??
    (/^initial-category-1(?:-|$)/.test(categoryId ?? '') ||
      path.some(
        (item) => typeof item === 'string' && /^(?:食品(?:饮料)?|食品与饮料|食品及饮料)$/.test(item.trim()),
      ));
  return food ? 'pricing_food' : 'pricing_nonfood';
}
const warehouseFees = [
  'destination_linehaul_fee',
  'unloading_fee',
  'inbound_fee',
  'storage_fee',
  'outbound_fee',
] as const;
function cost(values: BusinessValues, key: string) {
  return nonnegativeNumber(values[key]);
}
function sum(parts: (number | null)[]) {
  const subtotal = sumMeasuredValues(parts);
  return subtotal === null ? null : Math.round((subtotal + Number.EPSILON) * 100) / 100;
}
// Each amount is per selling unit. BOM guidance is tax-inclusive, before freight,
// courier consumables or warehouse charges. Compare both routes without adding them to each other.
export function standardPricing(values: BusinessValues) {
  const base = cost(values, 'pricing_guidance_price');
  const material = cost(values, 'courier_material_fee');
  function freight(mode: 'direct' | 'destination') {
    const carrier = values[mode + '_carrier'];
    return carrier === 'jd' || carrier === 'third_party'
      ? cost(values, mode + '_' + carrier + '_avg_freight')
      : null;
  }
  const direct = sum([base, material, freight('direct')]);
  const destination = sum([
    base,
    material,
    freight('destination'),
    ...warehouseFees.map((key) => cost(values, key)),
  ]);
  const final_price =
    values.picked_fulfilment === 'direct'
      ? direct
      : values.picked_fulfilment === 'destination'
        ? destination
        : null;
  const pricingComplete =
    final_price !== null &&
    cost(values, 'buyer_quoted_price') !== null &&
    cost(values, 'buyer_bom_quote') !== null;
  return {
    pricingComplete,
    final_price: pricingComplete ? final_price : null,
    price_scenarios: { direct, destination },
  };
}
export function standardJoinReady(completedNodes: readonly string[], values: BusinessValues) {
  const complete = new Set(completedNodes);
  return (
    ['N6A_BUYER_DETAIL', 'N6B_PRICING_BOM', 'N6C_QC_AUDIT', 'N6D_DESIGN', 'N6E_LOGISTICS'].every((k) => complete.has(k)) &&
    values.qc_passed === 'yes' &&
    values.design_confirmed === 'yes' &&
    standardPricing(values).pricingComplete
  );
}
